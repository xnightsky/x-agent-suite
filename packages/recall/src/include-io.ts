/**
 * @module @x-agent-suite/recall/include-io
 * Recall $include 的路径沙箱、白名单扩展名映射与单句柄安全读取。
 * 不变量：相对当前声明文件目录解析并词法+realpath 锁在 rootDir 内；
 * 使用 O_NOFOLLOW 单句柄限长读取，统一 1 MiB 上限、严格 UTF-8 与禁 NUL，报错只含脱敏路径且不回显源内容。
 */
import { constants } from "node:fs";
import { open, realpath, stat, type FileHandle } from "node:fs/promises";
import {
  dirname,
  extname,
  isAbsolute,
  relative,
  resolve,
  sep,
} from "node:path";
import {
  formatRecallError,
  isNonEmptyString,
  type RecallSourceLocation,
} from "./validation.ts";
import {
  parseYamlWithProvenance,
  type ParsedYamlDocument,
} from "./include-ast.ts";

/** $include 允许的最大嵌套深度。 */
export const MAX_INCLUDE_DEPTH = 16;
/** 单次编译累计允许展开/读取的 $include 文件次数上限。 */
export const MAX_INCLUDE_FILES = 512;
/** 单份 $include 文件（含 YAML / JSON / 文本）大小上限（1 MiB）。 */
export const MAX_INCLUDE_FILE_BYTES = 1_048_576;

/** $include 按扩展名推断支持的内容格式。 */
export type IncludeFormat = "text" | "yaml" | "json";

/** 已完成沙箱校验的目标文件物理路径与脱敏展示路径。 */
export interface ResolvedIncludeTarget {
  /** 通过 realpath 校验后的物理绝对路径，仅用于内部文件读取与环检测。 */
  readonly physical: string;
  /** 相对 rootDir 的 POSIX 展示路径，用于报错与溯源，不暴露宿主机绝对路径。 */
  readonly display: string;
}

const EXTENSION_FORMATS: Readonly<Record<string, IncludeFormat>> = {
  ".md": "text",
  ".txt": "text",
  ".yaml": "yaml",
  ".yml": "yaml",
  ".json": "json",
};

/** 判断 candidate 是否位于 root 目录内部（精确处理 .. 前缀文件名）。 */
export function isInsidePath(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return (
    rel === "" ||
    (!rel.startsWith(".." + sep) && rel !== ".." && !isAbsolute(rel))
  );
}

// 按 errno 收口文件系统错误为脱敏中文诊断，保留 cause 供内部排查且不泄露物理路径。
function fsError(
  subject: string,
  label: string,
  cause: unknown,
  location: RecallSourceLocation,
): Error {
  const code =
    cause && typeof cause === "object" && "code" in cause
      ? String((cause as { code?: unknown }).code)
      : undefined;
  const sp = /[A-Za-z0-9$]$/.test(subject) ? " " : "";
  if (code === "ENOENT" || code === "ENOTDIR") {
    return formatRecallError(
      `${subject}${sp}不存在：${label}`,
      location,
      cause,
    );
  }
  if (code === "ELOOP") {
    return formatRecallError(
      `${subject}${sp}符号链接循环：${label}`,
      location,
      cause,
    );
  }
  if (code === "EACCES" || code === "EPERM") {
    return formatRecallError(`无权访问 ${subject}：${label}`, location, cause);
  }
  return formatRecallError(`无法读取 ${subject}：${label}`, location, cause);
}

// 跨平台校验相对路径语法：拒绝首尾空白、NUL 字节、~/、POSIX/UNC 绝对路径与 Windows 盘符。
function assertRelativeIncludePath(
  declaredPath: string,
  location: RecallSourceLocation,
): void {
  if (!isNonEmptyString(declaredPath)) {
    throw formatRecallError("$include 路径必须是非空字符串", location);
  }
  if (declaredPath !== declaredPath.trim()) {
    throw formatRecallError(
      `$include 路径不得含首尾空白：${declaredPath}`,
      location,
    );
  }
  if (declaredPath.includes("\0")) {
    throw formatRecallError("$include 路径不得含非法 NUL 字节", location);
  }
  if (
    declaredPath === "~" ||
    declaredPath.startsWith("~/") ||
    declaredPath.startsWith("~\\")
  ) {
    throw formatRecallError(
      `$include 不支持主目录简写，必须使用相对路径：${declaredPath}`,
      location,
    );
  }
  if (
    isAbsolute(declaredPath) ||
    declaredPath.startsWith("\\") ||
    /^[a-zA-Z]:/.test(declaredPath)
  ) {
    throw formatRecallError(
      `$include 必须使用相对当前文件的路径：${declaredPath}`,
      location,
    );
  }
}

/** 解析并校验 $include 沙箱边界 rootDir 的物理真实路径，失败显式报错不降级。 */
export async function resolveSandboxRoot(
  rootDir: string,
  location: RecallSourceLocation,
): Promise<string> {
  let physical: string;
  try {
    physical = await realpath(rootDir);
  } catch (cause) {
    throw fsError("rootDir", rootDir, cause, location);
  }
  const info = await stat(physical).catch((cause: unknown) => {
    throw fsError("rootDir", rootDir, cause, location);
  });
  if (!info.isDirectory()) {
    throw formatRecallError(`rootDir 必须是目录：${rootDir}`, location);
  }
  return physical;
}

/** 按白名单扩展名推断 $include 格式（大小写不敏感）；未知扩展名显式拒绝。 */
export function resolveIncludeFormat(
  declaredPath: string,
  location: RecallSourceLocation,
): IncludeFormat {
  const ext = extname(declaredPath).toLowerCase();
  const inferred = Object.hasOwn(EXTENSION_FORMATS, ext)
    ? EXTENSION_FORMATS[ext]
    : undefined;
  if (!inferred) {
    throw formatRecallError(
      `$include 不支持的扩展名：${declaredPath}（仅支持 .yaml/.yml/.json/.md/.txt）`,
      location,
    );
  }
  return inferred;
}

/**
 * 解析 $include 相对路径并完成 rootDir 词法与 realpath 双重防逃逸校验。
 *
 * @behavior recall-include-sandbox
 * Given: 声明的相对路径、声明文件物理路径、已解析的 rootDir 物理路径及调用位置。
 * When: 依次校验相对路径语法、词法边界、realpath 真实边界与普通文件类型。
 * Then: 返回物理路径与相对 rootDir 的脱敏 POSIX 展示路径。
 * Failure: 逃逸、符号链接逃逸/循环、不存在、无权访问或目录均按 errno 精确分类报错且不暴露物理路径。
 */
export async function resolveIncludeTarget(
  declaredPath: string,
  fromFile: string,
  rootReal: string,
  location: RecallSourceLocation,
): Promise<ResolvedIncludeTarget> {
  assertRelativeIncludePath(declaredPath, location);
  const lexical = resolve(dirname(fromFile), declaredPath);
  if (!isInsidePath(rootReal, lexical)) {
    throw formatRecallError(
      `$include 路径逃逸 rootDir：${declaredPath}`,
      location,
    );
  }
  let physical: string;
  try {
    physical = await realpath(lexical);
  } catch (cause) {
    throw fsError("$include 目标文件", declaredPath, cause, location);
  }
  if (!isInsidePath(rootReal, physical)) {
    throw formatRecallError(
      `$include 符号链接逃逸 rootDir：${declaredPath}`,
      location,
    );
  }
  const info = await stat(physical).catch((cause: unknown) => {
    throw fsError("$include 目标文件", declaredPath, cause, location);
  });
  if (!info.isFile()) {
    throw formatRecallError(
      `$include 目标必须是普通文件：${declaredPath}`,
      location,
    );
  }
  const display = relative(rootReal, physical).split(sep).join("/");
  return { physical, display };
}

async function readBoundedBytes(
  fh: FileHandle,
  displayLabel: string,
  location: RecallSourceLocation,
  subject: string,
): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  let total = 0;
  const buf = Buffer.allocUnsafe(65_536);
  while (true) {
    let bytesRead: number;
    try {
      ({ bytesRead } = await fh.read(buf, 0, buf.length, null));
    } catch (cause) {
      throw fsError(subject, displayLabel, cause, location);
    }
    if (bytesRead === 0) break;
    total += bytesRead;
    if (total > MAX_INCLUDE_FILE_BYTES) {
      throw formatRecallError(
        `${subject}大小超出 1 MiB 上限：${displayLabel}`,
        location,
      );
    }
    chunks.push(Buffer.from(buf.subarray(0, bytesRead)));
  }
  return Buffer.concat(chunks, total);
}

function decodeStrictUtf8(
  bytes: Uint8Array,
  displayLabel: string,
  location: RecallSourceLocation,
  subject: string,
): string {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (cause) {
    throw formatRecallError(
      `${subject}不是合法 UTF-8 编码：${displayLabel}`,
      location,
      cause,
    );
  }
  if (text.includes("\0")) {
    throw formatRecallError(
      `${subject}包含非法 NUL 空字节：${displayLabel}`,
      location,
    );
  }
  return text;
}

/**
 * 通过 O_NOFOLLOW 单句柄读取严格 UTF-8 文本并强制 1 MiB 大小与 NUL 边界；错误仅含脱敏展示路径。
 *
 * @behavior recall-include-bounded-read
 * Given: 已通过 realpath 的目标物理路径、脱敏展示路径、调用位置与报错主语。
 * When: 使用 O_NOFOLLOW 打开单句柄，校验普通文件类型与初始体积，再限长分块读入并严格 UTF-8 解码。
 * Then: 返回不含 NUL 字节的合法 UTF-8 文本，并在 finally 中关闭句柄。
 * Failure: 句柄打开/读取异常、非普通文件、超限、非法 UTF-8 或 NUL 字节均按脱敏路径显式报错。
 */
export async function readStrictUtf8File(
  physical: string,
  displayLabel: string,
  location: RecallSourceLocation,
  subject = "$include 文件",
): Promise<string> {
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
  let fh: FileHandle;
  try {
    fh = await open(physical, flags);
  } catch (cause) {
    throw fsError(subject, displayLabel, cause, location);
  }
  try {
    const info = await fh.stat().catch((cause: unknown) => {
      throw fsError(subject, displayLabel, cause, location);
    });
    if (!info.isFile()) {
      throw formatRecallError(
        `${subject}必须是普通文件：${displayLabel}`,
        location,
      );
    }
    if (info.size > MAX_INCLUDE_FILE_BYTES) {
      throw formatRecallError(
        `${subject}大小超出 1 MiB 上限：${displayLabel}`,
        location,
      );
    }
    const bytes = await readBoundedBytes(fh, displayLabel, location, subject);
    return decodeStrictUtf8(bytes, displayLabel, location, subject);
  } finally {
    await fh.close();
  }
}

/** 读取单跳纯文本叶子并自动裁剪首尾空白；绝不回显源内容。 */
export async function readIncludeText(
  target: ResolvedIncludeTarget,
  location: RecallSourceLocation,
): Promise<string> {
  return (
    await readStrictUtf8File(target.physical, target.display, location)
  ).trim();
}

/** 读取单跳 JSON 数据叶子；解析错误不回显源内容。 */
export async function readIncludeJson(
  target: ResolvedIncludeTarget,
  location: RecallSourceLocation,
): Promise<unknown> {
  const text = await readStrictUtf8File(
    target.physical,
    target.display,
    location,
  );
  try {
    return JSON.parse(text);
  } catch (cause) {
    throw formatRecallError(
      `$include JSON 解析失败：${target.display}`,
      location,
      cause,
    );
  }
}

/** 读取并严格解析 YAML 片段（同受 1 MiB 上限与 UTF-8/NUL 保护），保留子文件 AST 行列位置。 */
export async function readIncludeYaml(
  target: ResolvedIncludeTarget,
  location: RecallSourceLocation,
): Promise<ParsedYamlDocument> {
  const text = await readStrictUtf8File(
    target.physical,
    target.display,
    location,
  );
  return parseYamlWithProvenance(text, target.display);
}
