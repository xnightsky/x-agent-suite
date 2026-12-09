/**
 * @module @x-agent-suite/recall/validation
 * Recall 内部共享的严格输入形状校验与 Schema 错误边界；不承载领域语义。
 * 不变量：无任何内部模块依赖（纯底层基础模块）；所有面向用户的 Recall 考卷错误均附带来源位置且不回显源文本；RecallSchemaError 标记已完成边界包装。
 */

/** 节点在源文件中的精确位置（1-based 行列）。 */
export interface RecallSourceLocation {
  /** 脱敏展示路径（子文件为相对 rootDir 的 POSIX 路径，入口为调用方传入路径）。 */
  readonly file: string;
  /** 1-based 行号；无 AST 范围时省略。 */
  readonly line?: number;
  /** 1-based 列号；无 AST 范围时省略。 */
  readonly column?: number;
}

/** 按 schema 路径字符串查询源码位置的最小只读契约。 */
export interface RecallLocationLookup {
  /** 按 Recall schema 路径查源，缺失时回退父路径直至入口文件。 */
  lookup(at: string): RecallSourceLocation;
}

/** Schema 报错来源：单文件路径或可按路径查源的 AST 溯源表。 */
export type RecallSchemaSource = string | RecallLocationLookup;

/** 已附带 Recall 来源位置信息的 Schema 边界错误；用于避免组合递归二次包装。 */
export class RecallSchemaError extends Error {
  constructor(message: string, options?: { readonly cause?: unknown }) {
    super(message, options);
    this.name = "RecallSchemaError";
  }
}

/** 将位置格式化为 Recall 标准括号后缀，不泄露任何源文本。 */
export function formatLocation(location: RecallSourceLocation): string {
  if (location.line !== undefined) {
    const col = location.column ?? "?";
    return `（${location.file}，line ${location.line}，column ${col}）`;
  }
  return `（${location.file}）`;
}

/** 格式化 $include 展开/读取阶段的带位置错误，绝不回显源文本。 */
export function formatRecallError(
  message: string,
  location: RecallSourceLocation,
  cause?: unknown,
): Error {
  const full = `Recall 考卷无效：${message}${formatLocation(location)}`;
  return cause !== undefined ? new Error(full, { cause }) : new Error(full);
}

/** 构造带单文件路径或跨文件 AST 溯源后缀的 Schema 错误。 */
export function schemaError(
  source: RecallSchemaSource,
  message: string,
  at?: string,
  cause?: unknown,
): RecallSchemaError {
  const suffix =
    typeof source === "string"
      ? `（${source}）`
      : formatLocation(source.lookup(at ?? ""));
  const full = `Recall 考卷无效：${message}${suffix}`;
  return cause !== undefined
    ? new RecallSchemaError(full, { cause })
    : new RecallSchemaError(full);
}

/** 校验对象仅包含允许字段，发现未知键时定位到对应子键位置。 */
export function assertFields(
  value: Record<string, unknown>,
  allowed: readonly string[],
  source: RecallSchemaSource,
  at: string,
): void {
  const unknown = Object.keys(value).find((key) => !allowed.includes(key));
  if (unknown === undefined) return;
  const keyAt = at === "顶层" ? unknown : `${at}.${unknown}`;
  throw schemaError(source, `${at} 含未知字段 ${unknown}`, keyAt);
}

/** 校验必填非空字符串并将错误收口到 RecallSchemaError。 */
export function parseRequiredString(
  value: unknown,
  source: RecallSchemaSource,
  at: string,
  label = at,
): string {
  try {
    return requiredString(value, label);
  } catch (cause) {
    throw schemaError(source, (cause as Error).message, at, cause);
  }
}

/** 判断普通记录对象。 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 判断纯普通对象（仅 Object.prototype 或 null 原型），排除 Date/Set/Uint8Array 等内置对象。 */
export function isPlainObject(
  value: unknown,
): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** 判断非空字符串（纯空白也拒绝）。 */
export function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** 判断正整数配置值。 */
export function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

/** 拒绝记录中的未知字段。 */
export function assertKnownFields(
  record: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) throw new Error(path + " 含未知字段 " + key);
  }
}

/** 读取必填非空字符串。 */
export function requiredString(value: unknown, path: string): string {
  if (!isNonEmptyString(value)) throw new Error(path + " 必须是非空字符串");
  return value;
}

/** 可选非空字符串：undefined 表示省略，其他非法值显式拒绝。 */
export function assertOptionalNonEmptyString(
  value: unknown,
  path: string,
): string | undefined {
  if (value === undefined) return undefined;
  if (!isNonEmptyString(value)) {
    throw new Error(path + " 必须是非空字符串");
  }
  return value;
}

/** 可选 boolean：undefined 表示省略，其他类型显式拒绝。 */
export function assertOptionalBoolean(
  value: unknown,
  path: string,
): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") {
    throw new Error(path + " 必须是 boolean");
  }
  return value;
}

/** 路径冲突比较键：统一 Unicode NFC 与大小写，覆盖跨平台大小写别名。 */
export function pathCollisionKey(value: string): string {
  return value.normalize("NFC").toLowerCase();
}

/** 编码报告路径的单个安全段；拒绝空段、. 与 .. 以及不可编码值。 */
export function encodeSafePathSegment(value: unknown, path: string): string {
  if (!isNonEmptyString(value)) {
    throw new Error(path + " 必须是非空路径段");
  }
  if (value === "." || value === "..") {
    throw new Error(path + " 不得是 . 或 ..");
  }
  let encoded: string;
  try {
    encoded = encodeURIComponent(value);
  } catch (cause) {
    throw new Error(path + " 无法编码为安全路径段", { cause });
  }
  if (!encoded || encoded === "." || encoded === "..") {
    throw new Error(path + " 必须编码为非空安全路径段");
  }
  return encoded;
}

/** YAML parser 错误中的 1-based 行列位置；不读取或返回源文本。 */
export function yamlErrorLocation(cause: unknown): {
  readonly line: number | undefined;
  readonly column: number | undefined;
} {
  if (typeof cause !== "object" || cause === null) {
    return { line: undefined, column: undefined };
  }
  const linePos = (cause as { linePos?: unknown }).linePos;
  if (!Array.isArray(linePos) || linePos.length === 0) {
    return { line: undefined, column: undefined };
  }
  const first = linePos[0] as { line?: unknown; col?: unknown } | undefined;
  const line =
    typeof first?.line === "number" &&
    Number.isInteger(first.line) &&
    first.line > 0
      ? first.line
      : undefined;
  const column =
    typeof first?.col === "number" &&
    Number.isInteger(first.col) &&
    first.col > 0
      ? first.col
      : undefined;
  return { line, column };
}

/** 将 YAML parser 错误收敛为固定类别，不读取或返回源文本。 */
export function yamlErrorCategory(cause: unknown): string {
  const code =
    typeof cause === "object" && cause !== null
      ? (cause as { code?: unknown }).code
      : undefined;
  return code === "DUPLICATE_KEY" ? "重复 YAML key" : "YAML 解析失败";
}
