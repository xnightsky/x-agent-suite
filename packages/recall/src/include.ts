/**
 * @module @x-agent-suite/recall/include
 * Recall $include 编译期静态展开器：对象浅覆盖、数组拼接与值级单跳载入。
 * 不变量：仅识别保留键 $include（不占用任何业务修饰键名）；路径沙箱先于扩展名推断；
 * 子文件在隔离 provenance 表中展开并显式清理旧子树后重映射；属性写入防原型污染。
 */
import { realpath } from "node:fs/promises";
import { relative, sep } from "node:path";
import {
  formatRecallError,
  isNonEmptyString,
  isPlainObject,
  type RecallSourceLocation,
} from "./validation.ts";
import {
  encodePath,
  parseYamlWithProvenance,
  RecallProvenanceMap,
  type PathSegment,
} from "./include-ast.ts";
import {
  isInsidePath,
  MAX_INCLUDE_DEPTH,
  MAX_INCLUDE_FILES,
  readIncludeJson,
  readIncludeText,
  readIncludeYaml,
  readStrictUtf8File,
  resolveIncludeFormat,
  resolveIncludeTarget,
  resolveSandboxRoot,
  type ResolvedIncludeTarget,
} from "./include-io.ts";

const INCLUDE_KEY = "$include";

/** $include 展开后的文档值与跨文件 AST 溯源表。 */
export interface ExpandedRecallDocument {
  /** 展开完成、可直接进入 Schema 校验的纯数据结构。 */
  readonly value: unknown;
  /** 跨文件节点路径到精确 file:line:column 的溯源表。 */
  readonly provenance: RecallProvenanceMap;
}

/** $include 编译期可选限流覆盖（默认使用全局安全上限，测试可注入更小值）。 */
export interface IncludeLimits {
  /** 允许的最大嵌套深度（默认 16）。 */
  readonly maxDepth?: number;
  /** 单次编译累计允许展开/读取的 $include 文件次数上限（默认 512）。 */
  readonly maxFiles?: number;
}

interface ExpandState {
  readonly rootDir: string;
  readonly physicalEntry: string;
  readonly maxDepth: number;
  readonly maxFiles: number;
  rootReal?: string;
  readonly visiting: string[];
  readonly visitingDisplay: string[];
  fileCount: number;
}

interface FileFrame {
  readonly physicalFile: string;
  readonly displayFile: string;
  readonly locations: ReadonlyMap<string, RecallSourceLocation>;
}

interface ExpandContext {
  readonly frame: FileFrame;
  readonly targetPath: readonly PathSegment[];
  readonly provenance: RecallProvenanceMap;
  readonly depth: number;
  readonly state: ExpandState;
}

interface LoadedInclude {
  readonly value: unknown;
  readonly provenance: RecallProvenanceMap;
}

// 使用 defineProperty 写自有属性，防止被引入对象含 __proto__ 键触发原型污染。
function defineOwn(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function locOf(
  frame: FileFrame,
  segments: readonly PathSegment[],
): RecallSourceLocation {
  return (
    frame.locations.get(encodePath(segments)) ?? { file: frame.displayFile }
  );
}

// 仅在首次触发 $include 时强校验 rootDir 的 realpath，不破坏无 $include 的既有合成路径用例。
async function ensureRootReal(
  state: ExpandState,
  location: RecallSourceLocation,
): Promise<string> {
  if (state.rootReal !== undefined) return state.rootReal;
  const real = await resolveSandboxRoot(state.rootDir, location);
  state.rootReal = real;
  if (isInsidePath(real, state.physicalEntry)) {
    const rel = relative(real, state.physicalEntry).split(sep).join("/");
    if (rel) state.visitingDisplay[0] = rel;
  }
  return real;
}

function countIncludeFile(
  state: ExpandState,
  location: RecallSourceLocation,
): void {
  state.fileCount += 1;
  if (state.fileCount > state.maxFiles) {
    throw formatRecallError(
      `$include 累计展开文件数超出上限（${state.maxFiles}）`,
      location,
    );
  }
}

// 在隔离 provenance 表中展开子 YAML，合并时显式清理旧子树再重映射，彻底避免跨文件溯源串味。
async function loadYamlIsolated(
  target: ResolvedIncludeTarget,
  ctx: ExpandContext,
  location: RecallSourceLocation,
): Promise<LoadedInclude> {
  const cycleIndex = ctx.state.visiting.indexOf(target.physical);
  if (cycleIndex >= 0) {
    const chain = [
      ...ctx.state.visitingDisplay.slice(cycleIndex),
      target.display,
    ];
    throw formatRecallError(
      `检测到循环 $include：${chain.join(" -> ")}`,
      location,
    );
  }
  const nextDepth = ctx.depth + 1;
  if (nextDepth > ctx.state.maxDepth) {
    throw formatRecallError(
      `$include 嵌套深度超出上限（${ctx.state.maxDepth}）`,
      location,
    );
  }
  const parsed = await readIncludeYaml(target, location);
  const childProv = new RecallProvenanceMap(target.display);
  const childCtx: ExpandContext = {
    frame: {
      physicalFile: target.physical,
      displayFile: target.display,
      locations: parsed.locations,
    },
    targetPath: [],
    provenance: childProv,
    depth: nextDepth,
    state: ctx.state,
  };
  ctx.state.visiting.push(target.physical);
  ctx.state.visitingDisplay.push(target.display);
  try {
    const value = await expandNode(parsed.value, [], childCtx);
    return { value, provenance: childProv };
  } finally {
    ctx.state.visiting.pop();
    ctx.state.visitingDisplay.pop();
  }
}

async function loadIncludeEntry(
  declaredPath: string,
  allowText: boolean,
  ctx: ExpandContext,
  location: RecallSourceLocation,
): Promise<LoadedInclude> {
  const rootReal = await ensureRootReal(ctx.state, location);
  const target = await resolveIncludeTarget(
    declaredPath,
    ctx.frame.physicalFile,
    rootReal,
    location,
  );
  const format = resolveIncludeFormat(declaredPath, location);
  if (!allowText && format === "text") {
    throw formatRecallError(
      `对象位置 $include 必须指向 YAML 或 JSON 对象：${declaredPath}`,
      location,
    );
  }
  countIncludeFile(ctx.state, location);
  if (format === "yaml") {
    return loadYamlIsolated(target, ctx, location);
  }
  const leafProv = new RecallProvenanceMap(target.display);
  leafProv.set([], { file: target.display, line: 1, column: 1 });
  const value =
    format === "text"
      ? await readIncludeText(target, location)
      : await readIncludeJson(target, location);
  return { value, provenance: leafProv };
}

async function expandValueOp(
  rawPath: unknown,
  ctx: ExpandContext,
  location: RecallSourceLocation,
): Promise<unknown> {
  if (!isNonEmptyString(rawPath)) {
    throw formatRecallError("$include 路径必须是非空字符串", location);
  }
  const loaded = await loadIncludeEntry(rawPath, true, ctx, location);
  ctx.provenance.deleteSubtree(ctx.targetPath);
  loaded.provenance.copySubtree([], ctx.targetPath, ctx.provenance);
  return loaded.value;
}

function includePathList(
  raw: unknown,
  location: RecallSourceLocation,
): readonly string[] {
  if (isNonEmptyString(raw)) return [raw];
  if (Array.isArray(raw) && raw.length > 0 && raw.every(isNonEmptyString)) {
    return raw;
  }
  throw formatRecallError(
    "$include 必须是非空相对路径字符串或非空路径数组",
    location,
  );
}

async function applyIncludedObject(
  declaredPath: string,
  ctx: ExpandContext,
  location: RecallSourceLocation,
  merged: Record<string, unknown>,
): Promise<void> {
  const loaded = await loadIncludeEntry(declaredPath, false, ctx, location);
  if (!isPlainObject(loaded.value)) {
    throw formatRecallError(
      `对象位置 $include 目标必须是映射对象：${declaredPath}`,
      location,
    );
  }
  const fallbackLoc = loaded.provenance.get([]) ?? location;
  for (const [key, val] of Object.entries(loaded.value)) {
    const childTarget = [...ctx.targetPath, key];
    ctx.provenance.deleteSubtree(childTarget);
    loaded.provenance.copySubtree([key], childTarget, ctx.provenance);
    if (!ctx.provenance.get(childTarget)) {
      ctx.provenance.set(childTarget, fallbackLoc);
    }
    defineOwn(merged, key, val);
  }
}

async function expandObjectInclude(
  node: Record<string, unknown>,
  localPath: readonly PathSegment[],
  ctx: ExpandContext,
): Promise<unknown> {
  const location = locOf(ctx.frame, [...localPath, INCLUDE_KEY]);
  // 仅当对象只有 $include 单键且值为标量路径时走值级展开；含任意同层业务键或路径数组一律走对象浅覆盖。
  if (Object.keys(node).length === 1 && !Array.isArray(node[INCLUDE_KEY])) {
    return expandValueOp(node[INCLUDE_KEY], ctx, location);
  }
  const merged: Record<string, unknown> = {};
  for (const path of includePathList(node[INCLUDE_KEY], location)) {
    await applyIncludedObject(path, ctx, location, merged);
  }
  for (const [key, val] of Object.entries(node)) {
    if (key === INCLUDE_KEY) continue;
    const childTarget = [...ctx.targetPath, key];
    ctx.provenance.deleteSubtree(childTarget);
    ctx.provenance.set(childTarget, locOf(ctx.frame, [...localPath, key]));
    const expanded = await expandNode(val, [...localPath, key], {
      ...ctx,
      targetPath: childTarget,
    });
    defineOwn(merged, key, expanded);
  }
  return merged;
}

// 数组位置展开：数组按 O(E) 批量重映射并原位摊平；纯对象与文本（含 YAML 转发文本）作为单元素插入。
async function spliceArrayInclude(
  rawPath: string,
  ctx: ExpandContext,
  output: unknown[],
  location: RecallSourceLocation,
): Promise<void> {
  const loaded = await loadIncludeEntry(rawPath, true, ctx, location);
  const rootLoc = loaded.provenance.get([]) ?? location;
  if (Array.isArray(loaded.value)) {
    loaded.provenance.copyArrayItems(
      ctx.provenance,
      ctx.targetPath,
      output.length,
      loaded.value.length,
      rootLoc,
    );
    output.push(...loaded.value);
    return;
  }
  if (typeof loaded.value === "string" || isPlainObject(loaded.value)) {
    const dst = [...ctx.targetPath, output.length];
    loaded.provenance.copySubtree([], dst, ctx.provenance);
    if (!ctx.provenance.get(dst)) ctx.provenance.set(dst, rootLoc);
    output.push(loaded.value);
    return;
  }
  throw formatRecallError(
    `数组位置 $include 目标必须是数组、对象或文本：${rawPath}`,
    location,
  );
}

async function expandArrayItem(
  item: unknown,
  localIndex: number,
  localPath: readonly PathSegment[],
  ctx: ExpandContext,
  output: unknown[],
): Promise<void> {
  const itemLocal = [...localPath, localIndex];
  if (
    isPlainObject(item) &&
    Object.hasOwn(item, INCLUDE_KEY) &&
    Object.keys(item).length === 1
  ) {
    const location = locOf(ctx.frame, [...itemLocal, INCLUDE_KEY]);
    const rawPath = item[INCLUDE_KEY];
    if (!isNonEmptyString(rawPath)) {
      throw formatRecallError(
        "数组元素 $include 路径必须是非空字符串",
        location,
      );
    }
    await spliceArrayInclude(rawPath, ctx, output, location);
    return;
  }
  const nextTarget = [...ctx.targetPath, output.length];
  output.push(
    await expandNode(item, itemLocal, { ...ctx, targetPath: nextTarget }),
  );
}

async function expandNode(
  node: unknown,
  localPath: readonly PathSegment[],
  ctx: ExpandContext,
): Promise<unknown> {
  if (!ctx.provenance.get(ctx.targetPath)) {
    ctx.provenance.set(ctx.targetPath, locOf(ctx.frame, localPath));
  }
  if (Array.isArray(node)) {
    const output: unknown[] = [];
    for (let i = 0; i < node.length; i += 1) {
      await expandArrayItem(node[i], i, localPath, ctx, output);
    }
    return output;
  }
  if (isPlainObject(node)) {
    if (Object.hasOwn(node, INCLUDE_KEY)) {
      return expandObjectInclude(node, localPath, ctx);
    }
    const copy: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) {
      const childTarget = [...ctx.targetPath, key];
      ctx.provenance.set(childTarget, locOf(ctx.frame, [...localPath, key]));
      defineOwn(
        copy,
        key,
        await expandNode(value, [...localPath, key], {
          ...ctx,
          targetPath: childTarget,
        }),
      );
    }
    return copy;
  }
  return node;
}

/**
 * 读取入口 Recall YAML 并完成编译期 $include 静态展开与跨文件 AST 溯源。
 *
 * @behavior recall-include-expand
 * Given: 入口考卷路径、物理 rootDir 与可选限流配置。
 * When: 以严格 UTF-8/NUL 校验读取入口 YAML，并按对象浅覆盖、数组拼接与值级单跳规则展开全部 $include。
 * Then: 返回展开后的纯数据结构及精确到子文件行列的 provenance 表。
 * Failure: 路径逃逸、符号链接逃逸/循环、环依赖、超限、扩展 Tag、非法编码与 rootDir realpath 失败均显式报错，不回显源内容。
 */
export async function expandRecallYamlFile(
  filePath: string,
  rootDir: string,
  limits?: IncludeLimits,
): Promise<ExpandedRecallDocument> {
  // 入口路径解析失败沿用“无法读取 Recall 考卷”文案，保持既有单文件读取失败契约兼容。
  const physicalEntry = await realpath(filePath).catch((cause: unknown) => {
    throw new Error("无法读取 Recall 考卷：" + filePath, { cause });
  });
  const source = await readStrictUtf8File(
    physicalEntry,
    filePath,
    { file: filePath },
    "Recall 考卷",
  );
  const parsed = parseYamlWithProvenance(source, filePath);
  const provenance = new RecallProvenanceMap(filePath);
  const state: ExpandState = {
    rootDir,
    physicalEntry,
    maxDepth: limits?.maxDepth ?? MAX_INCLUDE_DEPTH,
    maxFiles: limits?.maxFiles ?? MAX_INCLUDE_FILES,
    visiting: [physicalEntry],
    visitingDisplay: [filePath],
    fileCount: 0,
  };
  const ctx: ExpandContext = {
    frame: {
      physicalFile: physicalEntry,
      displayFile: filePath,
      locations: parsed.locations,
    },
    targetPath: [],
    provenance,
    depth: 0,
    state,
  };
  const value = await expandNode(parsed.value, [], ctx);
  return { value, provenance };
}
