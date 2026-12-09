/**
 * @module @x-agent-suite/recall/include-ast
 * Recall YAML 1.2 AST 严格解析与跨文件节点位置溯源；绝不回显源文本。
 * 不变量：强制 YAML 1.2 core schema 并禁用 merge（<<:）；仅允许 Core Schema 标签；
 * 拒绝非标量键、字符串化重复键、未知 Tag 与超限 alias 展开；路径编码零碰撞。
 */
import { LineCounter, isMap, isScalar, isSeq, parseDocument } from "yaml";
import {
  formatLocation,
  yamlErrorCategory,
  yamlErrorLocation,
  type RecallLocationLookup,
  type RecallSourceLocation,
} from "./validation.ts";

/** YAML 1.2 安全 alias 展开上限（防御指数级展开攻击）。 */
export const MAX_YAML_ALIAS_COUNT = 100;

/** 路径段序列（映射键为 string，数组下标为 number）。 */
export type PathSegment = string | number;

/** 解析一份 YAML 文本并收集全部节点源码位置。 */
export interface ParsedYamlDocument {
  /** 转成纯 JS 值的解析结果。 */
  readonly value: unknown;
  /** 编码路径到源文件 1-based 行列的只读映射。 */
  readonly locations: ReadonlyMap<string, RecallSourceLocation>;
}

interface ProvenanceEntry {
  readonly segments: readonly PathSegment[];
  readonly location: RecallSourceLocation;
}

// 仅放行 YAML 1.2 Core Schema 标签，拦阻 !!timestamp/!!binary/!!set 等扩展 Tag 避免静默数据损坏。
const CORE_YAML_TAGS = new Set([
  "!",
  "tag:yaml.org,2002:str",
  "tag:yaml.org,2002:int",
  "tag:yaml.org,2002:float",
  "tag:yaml.org,2002:bool",
  "tag:yaml.org,2002:null",
  "tag:yaml.org,2002:seq",
  "tag:yaml.org,2002:map",
]);

function startsWithSegments(
  target: readonly PathSegment[],
  prefix: readonly PathSegment[],
): boolean {
  if (target.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i += 1) {
    if (target[i] !== prefix[i]) return false;
  }
  return true;
}

/** 将路径段编码为无碰撞查找键（区分 string/number 且免疫含 NUL 等特殊键名）。 */
export function encodePath(segments: readonly PathSegment[]): string {
  return JSON.stringify(segments);
}

/** 展开后文档的路径位置表；支持按 schema 路径字符串向父级回退查源。 */
export class RecallProvenanceMap implements RecallLocationLookup {
  private readonly entries = new Map<string, ProvenanceEntry>();
  private readonly fallbackFile: string;

  constructor(fallbackFile: string) {
    this.fallbackFile = fallbackFile;
  }

  /** 记录一个路径段的源位置。 */
  set(segments: readonly PathSegment[], location: RecallSourceLocation): void {
    const copy = [...segments];
    this.entries.set(encodePath(copy), { segments: copy, location });
  }

  /** 读取精确路径的源位置。 */
  get(segments: readonly PathSegment[]): RecallSourceLocation | undefined {
    return this.entries.get(encodePath(segments))?.location;
  }

  /** 删除某路径前缀及其全部后代位置，避免覆写残留旧来源。 */
  deleteSubtree(prefix: readonly PathSegment[]): void {
    for (const [key, entry] of this.entries) {
      if (startsWithSegments(entry.segments, prefix)) {
        this.entries.delete(key);
      }
    }
  }

  /** 将 fromPrefix 下的全部条目重映射前缀到 toPrefix 并写入目标表。 */
  copySubtree(
    fromPrefix: readonly PathSegment[],
    toPrefix: readonly PathSegment[],
    dest: RecallProvenanceMap,
  ): void {
    for (const entry of this.entries.values()) {
      if (!startsWithSegments(entry.segments, fromPrefix)) continue;
      dest.set(
        [...toPrefix, ...entry.segments.slice(fromPrefix.length)],
        entry.location,
      );
    }
  }

  /** 单次遍历批量重映射数组元素子树到目标数组的 [startIndex, startIndex + count)。 */
  copyArrayItems(
    dest: RecallProvenanceMap,
    targetPath: readonly PathSegment[],
    startIndex: number,
    count: number,
    fallbackLoc: RecallSourceLocation,
  ): void {
    for (const entry of this.entries.values()) {
      const idx = entry.segments[0];
      if (typeof idx !== "number" || idx < 0 || idx >= count) continue;
      dest.set(
        [...targetPath, startIndex + idx, ...entry.segments.slice(1)],
        entry.location,
      );
    }
    for (let i = 0; i < count; i += 1) {
      const dst = [...targetPath, startIndex + i];
      if (!dest.get(dst)) dest.set(dst, fallbackLoc);
    }
  }

  /** 按 Recall schema 路径字符串查源；兼容数字点段并在缺失时回退父路径直至入口文件。 */
  lookup(at: string): RecallSourceLocation {
    const segments = parseSchemaAt(at);
    let current: PathSegment[] = [];
    let best = this.entries.get(encodePath(current))?.location;
    for (const seg of segments) {
      const exact = [...current, seg];
      const exactHit = this.entries.get(encodePath(exact));
      if (exactHit) {
        current = exact;
        best = exactHit.location;
        continue;
      }
      if (typeof seg === "string" && /^\d+$/.test(seg)) {
        const asNum = [...current, Number(seg)];
        const numHit = this.entries.get(encodePath(asNum));
        if (numHit) {
          current = asNum;
          best = numHit.location;
          continue;
        }
      }
      break;
    }
    return best ?? { file: this.fallbackFile };
  }
}

function parseSchemaAt(at: string): PathSegment[] {
  if (!at || at === "顶层") return [];
  const segments: PathSegment[] = [];
  for (const part of at.split(".")) {
    if (!part) continue;
    let cursor = 0;
    const bracket = /\[(\d+)\]/g;
    let match: RegExpExecArray | null;
    while ((match = bracket.exec(part)) !== null) {
      const head = part.slice(cursor, match.index);
      if (head) segments.push(head);
      segments.push(Number(match[1]));
      cursor = match.index + match[0].length;
    }
    const tail = part.slice(cursor);
    if (tail) segments.push(tail);
  }
  return segments;
}

function posFromRange(
  range: readonly number[] | null | undefined,
  lineCounter: LineCounter,
  file: string,
): RecallSourceLocation {
  const offset = range?.[0];
  if (typeof offset !== "number") return { file };
  const pos = lineCounter.linePos(offset);
  return { file, line: pos.line, column: pos.col };
}

function astError(
  reason: string,
  range: readonly number[] | null | undefined,
  lineCounter: LineCounter,
  file: string,
): Error {
  const loc = posFromRange(range, lineCounter, file);
  return new Error(`Recall 考卷无效：${reason}${formatLocation(loc)}`);
}

function assertCoreTag(
  node: unknown,
  lineCounter: LineCounter,
  file: string,
): void {
  if (!node || typeof node !== "object") return;
  const meta = node as {
    readonly range?: readonly number[] | null;
    readonly tag?: string | null;
  };
  if (meta.tag && !CORE_YAML_TAGS.has(meta.tag)) {
    throw astError(
      "不支持自定义或扩展 YAML 标签",
      meta.range,
      lineCounter,
      file,
    );
  }
}

// 校验映射节点：拦截键的扩展 Tag、非标量复合键及空键/字符串化重复键，并按需记录子键行列位置。
function visitMapNode(
  items: readonly { readonly key: unknown; readonly value: unknown }[],
  segments: readonly PathSegment[],
  lineCounter: LineCounter,
  file: string,
  out?: Map<string, RecallSourceLocation>,
): void {
  const seen = new Set<string>();
  for (const pair of items) {
    assertCoreTag(pair.key, lineCounter, file);
    const keyRange = (pair.key as { range?: readonly number[] | null } | null)
      ?.range;
    if (!isScalar(pair.key)) {
      throw astError("不支持非标量 YAML key", keyRange, lineCounter, file);
    }
    // 与 eemeli/yaml toJS() 对齐：null/undefined 标量键序列化为空字符串 ""。
    const key =
      pair.key.value === null || pair.key.value === undefined
        ? ""
        : String(pair.key.value);
    if (seen.has(key)) {
      throw astError("重复 YAML key", keyRange, lineCounter, file);
    }
    seen.add(key);
    const child = [...segments, key];
    if (out) {
      const range =
        keyRange ??
        (pair.value as { range?: readonly number[] | null } | null)?.range;
      out.set(encodePath(child), posFromRange(range, lineCounter, file));
    }
    visitAstNode(pair.value, child, lineCounter, file, out);
  }
}

function visitAstNode(
  node: unknown,
  segments: readonly PathSegment[],
  lineCounter: LineCounter,
  file: string,
  out?: Map<string, RecallSourceLocation>,
): void {
  if (!node || typeof node !== "object") return;
  assertCoreTag(node, lineCounter, file);
  const meta = node as { readonly range?: readonly number[] | null };
  if (out && !out.has(encodePath(segments))) {
    out.set(encodePath(segments), posFromRange(meta.range, lineCounter, file));
  }
  if (isMap(node)) {
    visitMapNode(node.items, segments, lineCounter, file, out);
    return;
  }
  if (isSeq(node)) {
    node.items.forEach((item, index) => {
      visitAstNode(item, [...segments, index], lineCounter, file, out);
    });
  }
}

function parseStrictYamlCore(
  source: string,
  filePath: string,
  collectLocations: boolean,
): ParsedYamlDocument {
  const lineCounter = new LineCounter();
  const doc = parseDocument(source, {
    strict: true,
    uniqueKeys: true,
    merge: false,
    schema: "core",
    lineCounter,
  });
  if (doc.errors.length > 0) {
    const first = doc.errors[0]!;
    const { line, column } = yamlErrorLocation(first);
    throw new Error(
      `Recall 考卷无效：${yamlErrorCategory(first)}${formatLocation({ file: filePath, line, column })}`,
    );
  }
  const tagWarning = doc.warnings.find((w) => w.code === "TAG_RESOLVE_FAILED");
  if (tagWarning) {
    const { line, column } = yamlErrorLocation(tagWarning);
    throw new Error(
      `Recall 考卷无效：不支持自定义 YAML 标签${formatLocation({ file: filePath, line, column })}`,
    );
  }
  const locations = collectLocations
    ? new Map<string, RecallSourceLocation>()
    : undefined;
  visitAstNode(doc.contents, [], lineCounter, filePath, locations);
  let value: unknown;
  try {
    value = doc.toJS({ maxAliasCount: MAX_YAML_ALIAS_COUNT });
  } catch (cause) {
    const msg =
      cause instanceof Error && /excessive alias/i.test(cause.message)
        ? `Recall 考卷无效：YAML alias 展开超出安全上限（${filePath}）`
        : `Recall 考卷无效：YAML 解析失败（${filePath}）`;
    throw new Error(msg, { cause });
  }
  return { value, locations: locations ?? new Map() };
}

/**
 * 严格解析一份 YAML 1.2 文档并提取各节点行列位置。
 *
 * @behavior recall-yaml-ast-parse
 * Given: YAML 原始文本及其脱敏展示文件路径。
 * When: 以 strict + uniqueKeys + merge:false + core schema 解析、校验标签与键并收集 AST 位置。
 * Then: 返回纯 JS 值与节点行列位置表，屏蔽 %YAML 1.1 merge、隐式布尔与扩展 Tag。
 * Failure: 语法错、重复键（含字符串化冲突）、非标量键、自定义/扩展 Tag 与超限 alias 均显式报错且不回显源行。
 */
export function parseYamlWithProvenance(
  source: string,
  filePath: string,
): ParsedYamlDocument {
  return parseStrictYamlCore(source, filePath, true);
}

/** 严格解析单份 YAML 1.2 文档为纯 JS 值（不收集全树位置表，供同步单文件解析复用）。 */
export function parseStrictYamlValue(
  source: string,
  filePath: string,
): unknown {
  return parseStrictYamlCore(source, filePath, false).value;
}
