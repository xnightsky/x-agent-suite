/**
 * @module @x-agent-suite/recall/assertion-dsl
 * turn/case 断言 DSL 与内部 Judge rubric 展开；作者分值不进入 Judge 裁定输入。
 * 不变量：机械判据声明原样透传；组合断言裸错误统一包装为 RecallSchemaError 以保留跨文件 AST 溯源。
 */
import {
  COMPOSITION_KINDS,
  COMPOSITION_PREFIXES,
  parseRecallComposition,
  type RecallCompositionDefinition,
} from "./composition-dsl.ts";
import type { ExpectBlock } from "@x-agent-suite/contracts";
import {
  parseAssertionScore,
  type AssertionScoreConfig,
} from "@x-agent-suite/assertions";
import {
  assertFields,
  isNonEmptyString,
  isPositiveInteger,
  isRecord,
  parseRequiredString,
  RecallSchemaError,
  schemaError,
  type RecallSchemaSource,
} from "./validation.ts";

/** Recall 作者分值声明；通用形状与校验归 @x-agent-suite/assertions。 */
export type RecallAssertionScore = AssertionScoreConfig;

/** 一个 AI rubric 的作者声明。 */
export interface RecallJudgeRubricDefinition {
  /** 评判准则文本。 */
  readonly rubric: string;
  /** 可选作者分值配置（不进入 Judge 提示词）。 */
  readonly score?: RecallAssertionScore;
}

/** turn/case 内置 Judge 配置；简写与完整形态统一归一为 rubrics + 执行参数。 */
export interface RecallJudgeDefinition {
  /** 命名 rubric 映射表。 */
  readonly rubrics: Readonly<Record<string, RecallJudgeRubricDefinition>>;
  /** 单次 Judge 调用超时（毫秒）。 */
  readonly timeoutMs?: number;
  /** Judge 调用失败最大重试次数。 */
  readonly maxRetries?: number;
  /** 可选附加评判说明。 */
  readonly instructions?: string;
}

/** 校验后的 case expect；机械值保持原始引用，judge 为内置归一配置。 */
export type RecallCaseExpectDefinition = Record<string, unknown> & {
  readonly judge?: RecallJudgeDefinition;
  readonly allOf?: RecallCompositionDefinition;
  readonly anyOf?: RecallCompositionDefinition;
  readonly firstOf?: RecallCompositionDefinition;
};

/** case expect 编译结果：Runner 输入与 Recall 私有 Judge 元数据。 */
export interface CompiledRecallCaseExpect {
  /** 供 Runner 调度的断言块（含内部 Judge 与组合私有键）。 */
  readonly expect?: ExpectBlock;
  /** 供 Recall 装配 Judge 判据使用的私有元数据。 */
  readonly judge?: RecallJudgeDefinition;
}

function parseScore(value: unknown, source: RecallSchemaSource, at: string) {
  if (value === undefined) return undefined;
  try {
    return parseAssertionScore(value, at);
  } catch (cause) {
    throw schemaError(source, (cause as Error).message, at, cause);
  }
}

function parseRubric(
  value: unknown,
  source: RecallSchemaSource,
  at: string,
): RecallJudgeRubricDefinition {
  if (!isRecord(value)) throw schemaError(source, at + " 必须是对象", at);
  assertFields(value, ["rubric", "score"], source, at);
  const score = parseScore(value.score, source, at + ".score");
  return {
    rubric: parseRequiredString(value.rubric, source, at + ".rubric"),
    ...(score ? { score } : {}),
  };
}

function parseRubrics(
  value: unknown,
  source: RecallSchemaSource,
  at: string,
): Readonly<Record<string, RecallJudgeRubricDefinition>> {
  if (!isRecord(value)) throw schemaError(source, at + " 必须是对象", at);
  const rubrics: [string, RecallJudgeRubricDefinition][] = [];
  for (const [name, rubric] of Object.entries(value)) {
    if (!isNonEmptyString(name) || name.includes(".")) {
      throw schemaError(source, at + " rubric 名必须非空且不含点号", at);
    }
    rubrics.push([name, parseRubric(rubric, source, at + "." + name)]);
  }
  if (rubrics.length === 0) {
    throw schemaError(source, at + " 至少声明一项 rubric", at);
  }
  return Object.fromEntries(rubrics);
}

function parseJudge(
  value: unknown,
  source: RecallSchemaSource,
  at: string,
): RecallJudgeDefinition {
  if (!isRecord(value)) throw schemaError(source, at + " 必须是对象", at);
  const reserved = ["rubrics", "timeoutMs", "maxRetries", "instructions"];
  const full = reserved.some((key) => Object.hasOwn(value, key));
  if (!full) return { rubrics: parseRubrics(value, source, at) };
  assertFields(value, reserved, source, at);
  if (value.timeoutMs !== undefined && !isPositiveInteger(value.timeoutMs)) {
    throw schemaError(
      source,
      at + ".timeoutMs 必须是正整数",
      at + ".timeoutMs",
    );
  }
  if (
    value.maxRetries !== undefined &&
    (!Number.isInteger(value.maxRetries) || (value.maxRetries as number) < 0)
  ) {
    throw schemaError(
      source,
      at + ".maxRetries 必须是非负整数",
      at + ".maxRetries",
    );
  }
  const instructions =
    value.instructions === undefined
      ? undefined
      : parseRequiredString(value.instructions, source, at + ".instructions");
  return {
    rubrics: parseRubrics(value.rubrics, source, at + ".rubrics"),
    ...(value.timeoutMs !== undefined
      ? { timeoutMs: value.timeoutMs as number }
      : {}),
    ...(value.maxRetries !== undefined
      ? { maxRetries: value.maxRetries as number }
      : {}),
    ...(instructions !== undefined ? { instructions } : {}),
  };
}

function parseCompositions(
  value: Record<string, unknown>,
  source: RecallSchemaSource,
  at: string,
): Record<string, RecallCompositionDefinition> {
  return Object.fromEntries(
    COMPOSITION_KINDS.flatMap((kind) => {
      if (value[kind] === undefined) return [];
      const compAt = at + "." + kind;
      try {
        const parsed = parseRecallComposition(
          kind,
          value[kind],
          (input, path, explicitScore) => {
            const child = parseRecallCaseExpect(input, source, path, {
              explicitScore,
            });
            if (!child) {
              throw schemaError(source, path + " 必须是非空 expect", path);
            }
            return child;
          },
          compAt,
        );
        return [[kind, parsed]];
      } catch (cause) {
        if (cause instanceof RecallSchemaError) throw cause;
        throw schemaError(source, (cause as Error).message, compAt, cause);
      }
    }),
  );
}

/** 解析 turn/case expect；机械判据声明不包装、不改写。 */
export function parseRecallCaseExpect(
  value: unknown,
  source: RecallSchemaSource,
  at: string,
  branch?: { readonly explicitScore: boolean },
): RecallCaseExpectDefinition | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw schemaError(source, at + " 必须是对象", at);
  if (Object.hasOwn(value, "decision")) {
    throw schemaError(
      source,
      at + ".decision 不属于一期 Recall DSL",
      at + ".decision",
    );
  }
  if (branch && COMPOSITION_KINDS.some((kind) => Object.hasOwn(value, kind))) {
    throw schemaError(source, at + " 不支持嵌套组合", at);
  }
  const judge =
    value.judge === undefined
      ? undefined
      : parseJudge(value.judge, source, at + ".judge");
  if (
    branch?.explicitScore &&
    Object.values(judge?.rubrics ?? {}).some((item) => item.score !== undefined)
  ) {
    throw schemaError(
      source,
      at + " 显式分支 score 与内部 rubric score 互斥",
      at + ".judge",
    );
  }
  return {
    ...value,
    ...(judge ? { judge } : {}),
    ...parseCompositions(value, source, at),
  } as RecallCaseExpectDefinition;
}

/** 生成 Recall 内部 rubric 判据键，避免与消费者机械判据争名。 */
export function recallJudgeCriterionName(name: string): string {
  return "__recall_judge__:" + name;
}

/** 将 turn/case expect 展开为 Runner 可调度形状，并保留私有 Judge 元数据。 */
export function compileRecallCaseExpect(
  definition: RecallCaseExpectDefinition | undefined,
): CompiledRecallCaseExpect {
  if (!definition) return {};
  const entries: [string, unknown][] = [];
  for (const [name, value] of Object.entries(definition)) {
    const kind = COMPOSITION_KINDS.find((candidate) => candidate === name);
    if (kind) {
      for (const [point, branches] of Object.entries(definition[kind]!))
        entries.push([COMPOSITION_PREFIXES[kind] + point, branches]);
      continue;
    }
    if (name !== "judge") {
      entries.push([name, value]);
      continue;
    }
    for (const [rubricName, rubric] of Object.entries(
      definition.judge!.rubrics,
    )) {
      entries.push([recallJudgeCriterionName(rubricName), rubric]);
    }
  }
  const expect = Object.fromEntries(entries);
  return {
    ...(entries.length > 0 ? { expect } : {}),
    ...(definition.judge ? { judge: definition.judge } : {}),
  };
}
