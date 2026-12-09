/**
 * @module integrations/recall-include/fake
 * 模块化 $include 考卷的零 token 注册表：真实物化 provision、脚本化主输出与 Judge，禁止联网。
 * 不变量：只接受显式 fixture target；每次主/Judge attempt 独立创建、核对并清理 sandbox。
 */
import { access } from "node:fs/promises";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentDriver, SandboxContext } from "@x-agent-suite/contracts";
import { createSandbox, cleanupSandbox } from "@x-agent-suite/sandbox";
import { textContains } from "@x-agent-suite/assertions";
import {
  materializeRecallProvision,
  type RecallProfileDriverContext,
  type RecallRegistry,
} from "@x-agent-suite/recall";

function log(record: object): void {
  const path = process.env.XAS_INCLUDE_FIXTURE_LOG;
  if (path) appendFileSync(path, JSON.stringify(record) + "\n");
}

function scriptedJudge(prompt: string): string {
  const output = prompt.split("<Output>").at(-1)!.split("</Output>")[0]!;
  const pass = output.includes("INCLUDE_OK");
  return JSON.stringify({
    marker_present: {
      pass,
      reason: pass
        ? "脚本化零 token 裁定：包含 INCLUDE_OK"
        : "脚本化零 token 裁定：缺少 INCLUDE_OK",
    },
  });
}

function createFake(context: RecallProfileDriverContext): AgentDriver {
  if (context.target.carrier !== "fixture-carrier") {
    throw new Error("fake 示例只接受 fixture-carrier");
  }
  let sandbox: SandboxContext | undefined;
  const judge = context.spec.id === "recall/judge";
  return {
    async start() {
      sandbox = await createSandbox();
      if (!judge && context.spec.provision !== undefined) {
        await materializeRecallProvision(sandbox, context.spec.provision);
        await access(join(sandbox.cwd, "fixtures/rule-note.md"));
        log({ phase: "materialized", scenarioId: context.spec.id });
      }
    },
    async sendPrompt(prompt) {
      if (!sandbox) throw new Error("fake Driver 未启动");
      log({ phase: "send", judge, scenarioId: context.spec.id });
      const text = judge
        ? scriptedJudge(prompt)
        : prompt.split("：").at(-1)?.trim();
      if (!text) throw new Error("示例缺少固定状态码正文");
      return { text, toolCalls: [], toolCallsCount: 0, events: [] };
    },
    async *events() {},
    async close() {
      if (sandbox) {
        const current = sandbox;
        sandbox = undefined;
        await cleanupSandbox(current);
        log({ phase: "closed", judge, cwd: current.cwd });
      }
    },
  };
}

const registry: RecallRegistry = {
  criteria: [textContains],
  profiles: {
    "fixture-cli-0": { carrier: "fixture-carrier", createDriver: createFake },
  },
  effectsProfiles: {},
  transport: async () => {
    throw new Error("fake 示例禁止网络 transport");
  },
};
export default registry;
