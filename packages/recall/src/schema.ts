/**
 * @module @x-agent-suite/recall/schema
 * Recall YAML v1：cases、文件内 plans 与全局/case context 的严格 Schema。
 * 不变量：context.plan 只引用当前文档 plans；plan/files 互斥，case context 整块覆盖；
 * install=false 禁止 destination，启用项必须有相对隔离工作区的目标。
 */
import { parseStrictYamlValue } from "./include-ast.ts";
import { expandRecallYamlFile } from "./include.ts";
import {
  normalizeResourceDestination,
  shouldInstallRecallResource,
} from "./resource-options.ts";
import {
  assertFields,
  isNonEmptyString,
  isPositiveInteger,
  isRecord,
  parseRequiredString,
  pathCollisionKey,
  schemaError,
  type RecallSchemaSource,
} from "./validation.ts";
import {
  parseRecallCaseExpect,
  type RecallCaseExpectDefinition,
} from "./assertion-dsl.ts";
import {
  parseRecallVariableDefinitions,
  type RecallVariableDefinitions,
} from "./recall-var.ts";

/** 场景资源类别。 */
export type RecallResourceKind = "file" | "directory";

interface RecallResourceFields {
  readonly source: string;
  readonly kind: RecallResourceKind;
  readonly readOnly: true;
}

/** Recall 资源声明：默认安装；显式跳过时不得指定目标。 */
export type RecallResourceDefinition = RecallResourceFields &
  (
    | {
        /** 省略或 true 时复制资源。 */
        readonly install?: true;
        /** 相对隔离工作区的安装位置。 */
        readonly destination: string;
      }
    | {
        /** 跳过该资源，不读取来源。 */
        readonly install: false;
        /** 禁用资源不具有安装位置。 */
        readonly destination?: never;
      }
  );

/** 文件内命名 ProvisionPlan。 */
export interface RecallProvisionPlanDefinition {
  /** 本计划声明的资源列表（展开后经 destination 冲突校验）。 */
  readonly resources: readonly RecallResourceDefinition[];
  /** 可选计划级静态变量声明层（优先级介于文档 vars 与 case vars 之间）。 */
  readonly vars?: RecallVariableDefinitions;
}

/** 全局或 case 的 context；files 与 plan 互斥。 */
export interface RecallContextDefinition {
  /** 相对 rootDir 的静态上下文文件列表；与 plan 互斥。 */
  readonly files?: readonly string[];
  /** 当前文档内已定义的 ProvisionPlan 名，或内置空计划 "none"；与 files 互斥。 */
  readonly plan?: string;
}

/** 一个 Recall case。 */
export interface RecallCaseDefinition {
  /** 单份考卷内唯一的 case 标识（与顶层 id 拼接构成 ScenarioSpec.id）。 */
  readonly id: string;
  /** 按顺序执行的交互轮次列表（非空）。 */
  readonly turns: readonly RecallTurnDefinition[];
  /** 可选单 case 超时毫秒数（正整数）。 */
  readonly timeoutMs?: number;
  /** 可选透传业务元数据对象。 */
  readonly metadata?: Record<string, unknown>;
  /** 可选 case 级 context（整块覆盖文档级 context）。 */
  readonly context?: RecallContextDefinition;
  /** 可选 case 级静态变量声明层（覆盖文档与 plan 同名变量）。 */
  readonly vars?: RecallVariableDefinitions;
  /** 可选 session 级断言块。 */
  readonly expect?: RecallCaseExpectDefinition;
}

/** 单轮声明；Judge 与 case 共用断言 DSL，按数组位置归因。 */
export interface RecallTurnDefinition {
  /** 发送给被测系统的原始提示词文本（非空，不做变量插值）。 */
  readonly send: string;
  /** 可选 turn 级断言块。 */
  readonly expect?: RecallCaseExpectDefinition;
  /** 可选单轮超时毫秒数（正整数）。 */
  readonly timeoutMs?: number;
}

/** 已校验的 Recall 文档。 */
export interface RecallDefinition {
  /** 考卷唯一标识。 */
  readonly id: string;
  /** 可选文档默认 context。 */
  readonly context?: RecallContextDefinition;
  /** 可选文档级静态变量声明层。 */
  readonly vars?: RecallVariableDefinitions;
  /** 可选文件内命名 ProvisionPlan 映射表（无原型对象）。 */
  readonly plans?: Readonly<Record<string, RecallProvisionPlanDefinition>>;
  /** 已校验的 case 列表（非空）。 */
  readonly cases: readonly RecallCaseDefinition[];
}

/**
 * 将变量定义校验错误收口到 Recall schema 错误边界。
 *
 * @behavior recall-schema-vars-error-boundary
 * Given: 可选 vars 原始值、考卷来源和声明位置。
 * When: 缺省时保留缺省，否则调用 recall-var 的完整定义校验。
 * Then: 返回合法变量记录，供顶层、plan 或 case 保留声明层。
 * Failure: 变量校验的 TypeError 包装为含考卷与声明位置的 schema Error，不静默忽略。
 */
function parseVars(value: unknown, source: RecallSchemaSource, at: string) {
  if (value === undefined) return undefined;
  try {
    return parseRecallVariableDefinitions(value, at);
  } catch (cause) {
    throw schemaError(source, (cause as Error).message, at, cause);
  }
}

function normalizeDestination(
  value: unknown,
  source: RecallSchemaSource,
  at: string,
): string {
  try {
    return normalizeResourceDestination(value);
  } catch (cause) {
    throw schemaError(source, at + "：" + String(cause), at, cause);
  }
}

function finalizeResource(
  fields: RecallResourceFields,
  value: Record<string, unknown>,
  source: RecallSchemaSource,
  at: string,
): RecallResourceDefinition {
  let install: boolean;
  try {
    install = shouldInstallRecallResource(value);
  } catch (cause) {
    throw schemaError(source, at + "：" + String(cause), at, cause);
  }
  if (!install) return { ...fields, install: false };
  return {
    ...fields,
    ...(value.install === true ? { install: true as const } : {}),
    destination: normalizeDestination(
      value.destination,
      source,
      at + ".destination",
    ),
  };
}

function parseResource(
  value: unknown,
  source: RecallSchemaSource,
  at: string,
): RecallResourceDefinition {
  if (!isRecord(value)) throw schemaError(source, at + " 必须是对象", at);
  assertFields(
    value,
    ["source", "destination", "kind", "readOnly", "install"],
    source,
    at,
  );
  const kind = value.kind === undefined ? "file" : value.kind;
  if (kind !== "file" && kind !== "directory") {
    throw schemaError(
      source,
      at + ".kind 必须是 file 或 directory",
      at + ".kind",
    );
  }
  if (value.readOnly !== undefined && value.readOnly !== true) {
    throw schemaError(
      source,
      at + ".readOnly 当前仅支持 true",
      at + ".readOnly",
    );
  }
  const fields: RecallResourceFields = {
    source: parseRequiredString(value.source, source, at + ".source"),
    kind,
    readOnly: true as const,
  };
  return finalizeResource(fields, value, source, at);
}

function assertNoDestinationConflicts(
  resources: readonly RecallResourceDefinition[],
  source: RecallSchemaSource,
  plan: string,
): void {
  const destinations = resources.flatMap((resource, index) =>
    resource.install === false
      ? []
      : [
          {
            index,
            value: resource.destination,
            key: pathCollisionKey(resource.destination),
          },
        ],
  );
  for (let left = 0; left < destinations.length; left += 1) {
    for (let right = left + 1; right < destinations.length; right += 1) {
      const a = destinations[left]!;
      const b = destinations[right]!;
      if (
        a.key === b.key ||
        a.key.startsWith(b.key + "/") ||
        b.key.startsWith(a.key + "/")
      ) {
        throw schemaError(
          source,
          "plans." + plan + " destination 冲突：" + a.value + " 与 " + b.value,
          `plans.${plan}.resources[${b.index}].destination`,
        );
      }
    }
  }
}

function parsePlans(value: unknown, source: RecallSchemaSource) {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw schemaError(source, "plans 必须是对象", "plans");
  const plans = Object.create(null) as Record<
    string,
    RecallProvisionPlanDefinition
  >;
  for (const [name, rawPlan] of Object.entries(value)) {
    const planAt = "plans." + name;
    if (!isNonEmptyString(name) || name === "none") {
      throw schemaError(source, "plans.none 为内置空计划，禁止覆盖", planAt);
    }
    if (!isRecord(rawPlan)) {
      throw schemaError(source, planAt + " 必须是对象", planAt);
    }
    assertFields(rawPlan, ["resources", "vars"], source, planAt);
    if (!Array.isArray(rawPlan.resources)) {
      throw schemaError(
        source,
        planAt + ".resources 必须是数组",
        planAt + ".resources",
      );
    }
    const resources = rawPlan.resources.map((resource, index) =>
      parseResource(resource, source, `${planAt}.resources[${index}]`),
    );
    assertNoDestinationConflicts(resources, source, name);
    plans[name] = {
      resources,
      ...(rawPlan.vars !== undefined
        ? { vars: parseVars(rawPlan.vars, source, planAt + ".vars") }
        : {}),
    };
  }
  return plans;
}

function parseContext(value: unknown, source: RecallSchemaSource, at: string) {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw schemaError(source, at + " 必须是对象", at);
  assertFields(value, ["files", "plan"], source, at);
  if (value.files !== undefined && value.plan !== undefined) {
    throw schemaError(source, at + ".files 与 plan 互斥", at);
  }
  if (
    value.files !== undefined &&
    (!Array.isArray(value.files) || !value.files.every(isNonEmptyString))
  ) {
    throw schemaError(
      source,
      at + ".files 必须是非空字符串路径数组",
      at + ".files",
    );
  }
  if (value.plan !== undefined && !isNonEmptyString(value.plan)) {
    throw schemaError(source, at + ".plan 必须是非空字符串", at + ".plan");
  }
  return {
    ...(value.files ? { files: value.files as string[] } : {}),
    ...(value.plan ? { plan: value.plan as string } : {}),
  };
}

function optionalTimeout(
  value: unknown,
  source: RecallSchemaSource,
  at: string,
) {
  if (value !== undefined && !isPositiveInteger(value)) {
    throw schemaError(
      source,
      at + ".timeoutMs 必须是正整数",
      at + ".timeoutMs",
    );
  }
  return value as number | undefined;
}

function parseTurn(
  value: unknown,
  source: RecallSchemaSource,
  caseAt: string,
  index: number,
) {
  const at = `${caseAt}.turns[${index}]`;
  if (!isRecord(value)) throw schemaError(source, at + " 必须是对象", at);
  assertFields(value, ["send", "expect", "timeoutMs"], source, at);
  if (typeof value.send !== "string" || value.send.length === 0) {
    throw schemaError(source, at + ".send 不得为空字符串", at + ".send");
  }
  const timeoutMs = optionalTimeout(value.timeoutMs, source, at);
  return {
    send: value.send,
    ...(value.expect !== undefined
      ? { expect: parseRecallCaseExpect(value.expect, source, at + ".expect") }
      : {}),
    ...(timeoutMs ? { timeoutMs } : {}),
  };
}

function parseCase(
  value: unknown,
  source: RecallSchemaSource,
  index: number,
): RecallCaseDefinition {
  const at = `cases[${index}]`;
  if (!isRecord(value)) throw schemaError(source, at + " 必须是对象", at);
  assertFields(
    value,
    ["id", "turns", "expect", "timeoutMs", "metadata", "context", "vars"],
    source,
    at,
  );
  const id = parseRequiredString(value.id, source, at + ".id");
  if (!Array.isArray(value.turns) || value.turns.length === 0) {
    throw schemaError(source, at + ".turns 必须是非空数组", at + ".turns");
  }
  if (value.metadata !== undefined && !isRecord(value.metadata)) {
    throw schemaError(source, at + ".metadata 必须是对象", at + ".metadata");
  }
  const turns = value.turns.map((turn, i) => parseTurn(turn, source, at, i));
  const timeoutMs = optionalTimeout(value.timeoutMs, source, at);
  const expect = parseRecallCaseExpect(value.expect, source, at + ".expect");
  const context = parseContext(value.context, source, at + ".context");
  const vars = parseVars(value.vars, source, at + ".vars");
  return {
    id,
    turns,
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(value.metadata ? { metadata: value.metadata } : {}),
    ...(expect !== undefined ? { expect } : {}),
    ...(context !== undefined ? { context } : {}),
    ...(vars !== undefined ? { vars } : {}),
  };
}

/**
 * 校验已完成 YAML 解析（及可选 $include 展开）的对象为合法 RecallDefinition。
 *
 * @behavior recall-definition-validate
 * Given: 展开后的文档值与来源（单文件路径或跨文件 AST 溯源表）。
 * When: 严格校验顶层字段、plans、cases、context、expect 与三层 vars。
 * Then: 返回完整 RecallDefinition；任何子文件错误精确定位到对应文件与行列。
 */
export function parseRecallDefinition(
  value: unknown,
  source: RecallSchemaSource,
): RecallDefinition {
  if (!isRecord(value)) throw schemaError(source, "顶层必须是对象", "顶层");
  assertFields(
    value,
    ["version", "id", "context", "plans", "cases", "vars"],
    source,
    "顶层",
  );
  if (value.version !== 1)
    throw schemaError(source, "version 必须为 1", "version");
  const id = parseRequiredString(value.id, source, "id", "顶层 id");
  if (!Array.isArray(value.cases) || value.cases.length === 0) {
    throw schemaError(source, "cases 必须是非空数组", "cases");
  }
  return {
    id,
    ...(value.context !== undefined
      ? { context: parseContext(value.context, source, "context") }
      : {}),
    ...(value.vars !== undefined
      ? { vars: parseVars(value.vars, source, "vars") }
      : {}),
    ...(value.plans !== undefined
      ? { plans: parsePlans(value.plans, source) }
      : {}),
    cases: value.cases.map((item, index) => parseCase(item, source, index)),
  };
}

/**
 * 读取考卷文件，完成编译期 $include 静态展开并校验为完整 RecallDefinition。
 * 任何被引入子文件的语法、安全或 Schema 错误均附带精确子文件行列溯源。
 */
export async function loadRecallDefinition(
  filePath: string,
  rootDir: string,
): Promise<RecallDefinition> {
  const expanded = await expandRecallYamlFile(filePath, rootDir);
  return parseRecallDefinition(expanded.value, expanded.provenance);
}

/**
 * 解析并完整校验一份单文件 Recall YAML（不执行文件系统 $include 展开）。
 * 保持纯文件路径后缀以兼容既有同步单文件解析契约，不额外构建跨文件位置表。
 *
 * @behavior recall-yaml-schema
 * Given: 一份 Recall YAML 文本及其逻辑文件路径。
 * When: 严格解析顶层、plans、cases、context 与三层 vars。
 * Then: 返回完整 RecallDefinition；context 整块覆盖语义不变，vars 保留声明层供编译合并。
 * Failure: YAML 重复键、自定义/扩展 Tag、未知字段、非法 provision、保留变量名或非 JSON vars 均显式拒绝，
 * 不返回部分定义，也不展开执行输入或变量值。
 */
export function parseRecallYaml(
  source: string,
  filePath: string,
): RecallDefinition {
  const value = parseStrictYamlValue(source, filePath);
  return parseRecallDefinition(value, filePath);
}
