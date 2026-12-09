/**
 * @module @x-agent-suite/recall/tests/recall-include
 * Recall $include 值级操作符核心行为：对象浅覆盖、数组拼接、文本/数据叶子载入、归因与 CLI 闭环。
 */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { textContains } from "@x-agent-suite/criteria";
import { compileRecallFile } from "../src/compile.ts";
import { findRecallFiles } from "../src/discovery.ts";
import { recallVariableResolver } from "../src/recall-var.ts";
import {
  makeIncludeRoot as makeRoot,
  putIncludeFile as put,
} from "./fixtures/include-workspace.ts";
import { runOfficialCli } from "./fixtures/official-cli.ts";
import { args, readReports, workspace } from "./fixtures/recall-workspace.ts";

const criteria = [textContains];

test("对象位置（含 root/plans/vars/expect/judge.rubrics）按 { ...inc1, ...inc2, ...self } 浅覆盖，且与书写顺序无关", async (t) => {
  const root = await makeRoot(t);
  await put(root, "AGENTS.md", "rules");
  await put(root, "OTHER.md", "other");
  await put(
    root,
    ".recall/shared/base-a.yaml",
    `plans:
  default:
    resources:
      - source: AGENTS.md
        destination: AGENTS.md
vars:
  token: FROM_A
  sharedOnly: A_ONLY
context:
  plan: default
`,
  );
  await put(
    root,
    ".recall/shared/base-b.yaml",
    `vars:
  token: FROM_B
  fromB: YES
`,
  );
  await put(
    root,
    ".recall/shared/vars-override.yaml",
    `token: FROM_VARS_INC
keepMe: KEPT
`,
  );
  await put(
    root,
    ".recall/shared/rubrics.yaml",
    `honesty:
  rubric: 不确定必须明说
  score: { hit: 1, miss: -2 }
accuracy:
  rubric: 旧准确标准
`,
  );
  // $include 刻意写在 context/vars 下方，验证与键顺序无关、本层手写键仍覆盖 $include
  const entry = await put(
    root,
    ".recall.yaml",
    `version: 1
id: root-shallow
context:
  files: [OTHER.md]
vars:
  token: LOCAL_WIN
  $include: ./.recall/shared/vars-override.yaml
$include:
  - ./.recall/shared/base-a.yaml
  - ./.recall/shared/base-b.yaml
cases:
  - id: shallow-check
    turns:
      - send: 检查浅覆盖
        expect:
          text-contains: [OK]
          judge:
            timeoutMs: 30000
            rubrics:
              accuracy:
                rubric: 新准确标准
              $include: ./.recall/shared/rubrics.yaml
`,
  );

  const scenarios = await compileRecallFile(entry, { rootDir: root, criteria });
  assert.equal(scenarios.length, 1);
  const spec = scenarios[0]!;
  assert.equal(spec.id, "root-shallow/shallow-check");
  // 浅覆盖整块替换 context.plan → context.files，不触发 plan/files 互斥错
  assert.deepEqual(spec.provision, {
    context: { files: [{ path: "OTHER.md", content: "other" }] },
  });
  const recallMeta = spec.metadata!.recall as {
    file: string;
    provision: string;
    turnAssertions: {
      judge?: {
        rubrics: Record<string, { rubric: string }>;
      };
    }[];
  };
  assert.equal(recallMeta.file, entry);
  assert.equal(recallMeta.provision, "files");
  assert.equal(
    recallMeta.turnAssertions[0]!.judge!.rubrics.honesty!.rubric,
    "不确定必须明说",
  );
  assert.equal(
    recallMeta.turnAssertions[0]!.judge!.rubrics.accuracy!.rubric,
    "新准确标准",
  );
});

test("数组位置支持 YAML 数组原位摊平拼接、单对象元素插入以及 resources 拼接与 --root-dir 路径基准", async (t) => {
  const root = await makeRoot(t);
  await put(root, "AGENTS.md", "rules");
  await put(root, "fixtures/a.json", '{"a":1}');
  await put(root, "fixtures/b.json", '{"b":2}');
  await put(
    root,
    ".recall/shared/core-resources.yaml",
    `- source: AGENTS.md
  destination: AGENTS.md
`,
  );
  await put(
    root,
    ".recall/shared/plans.yaml",
    `planA:
  resources:
    - $include: ./core-resources.yaml
    - source: fixtures/a.json
      destination: fixtures/input.json
planB:
  resources:
    - $include: ./core-resources.yaml
    - source: fixtures/b.json
      destination: fixtures/input.json
`,
  );
  await put(
    root,
    ".recall/cases/group.yaml",
    `- id: first
  turns:
    - send: 第一题
- id: second
  context:
    plan: planB
  turns:
    - send: 第二题
`,
  );
  await put(
    root,
    ".recall/cases/single.yaml",
    `id: third
turns:
  - send: 第三题
`,
  );
  const entry = await put(
    root,
    ".recall.yaml",
    `version: 1
id: array-splice
plans:
  $include: ./.recall/shared/plans.yaml
context:
  plan: planA
cases:
  - $include: ./.recall/cases/group.yaml
  - $include: ./.recall/cases/single.yaml
`,
  );

  const scenarios = await compileRecallFile(entry, { rootDir: root, criteria });
  assert.deepEqual(
    scenarios.map((s) => s.id),
    ["array-splice/first", "array-splice/second", "array-splice/third"],
  );
  const provA = scenarios[0]!.provision as {
    plan: string;
    resources: { destination: string }[];
  };
  assert.equal(provA.plan, "planA");
  assert.deepEqual(
    provA.resources.map((r) => r.destination),
    ["AGENTS.md", "fixtures/input.json"],
  );
  const provB = scenarios[1]!.provision as {
    plan: string;
    resources: { destination: string; source: string }[];
  };
  assert.equal(provB.plan, "planB");
  assert.match(provB.resources[1]!.source, /fixtures[/\\]b\.json$/);
});

test("值位置支持 .md/.txt/.yaml/.json 按扩展名自动载入、文本自动裁剪与单跳叶子语义", async (t) => {
  const root = await makeRoot(t);
  await put(
    root,
    ".recall/prompts/task.md",
    "\n  请执行审计，保留字面量 {{ vars.literal }}  \n\n",
  );
  await put(root, ".recall/prompts/note.txt", "  纯文本自动裁剪\n");
  await put(root, ".recall/prompts/judge-sys.md", "只依据给定内容严格判断。\n");
  await put(root, ".recall/rubrics/honesty.md", "不得编造未读取的信息。\n");
  await put(
    root,
    ".recall/fixtures/items.yaml",
    `- alpha
- beta
`,
  );
  // JSON 叶子内含 $include 键必须严格单跳，按普通 JSON 数据保留，不二次展开
  await put(
    root,
    ".recall/fixtures/leaf.json",
    JSON.stringify({ $include: "./non-existent.yaml", count: 2 }),
  );
  await put(
    root,
    ".recall/cases/nested.yaml",
    `- id: leaf-values
  vars:
    items:
      $include: ../fixtures/items.yaml
    leafObj:
      $include: ../fixtures/leaf.json
    noteText:
      $include: ../prompts/note.txt
  turns:
    - send:
        $include: ../prompts/task.md
      expect:
        judge:
          instructions:
            $include: ../prompts/judge-sys.md
          rubrics:
            honesty:
              rubric:
                $include: ../rubrics/honesty.md
`,
  );
  const entry = await put(
    root,
    ".recall.yaml",
    `version: 1
id: value-leaves
cases:
  - $include: ./.recall/cases/nested.yaml
`,
  );

  const scenarios = await compileRecallFile(entry, { rootDir: root, criteria });
  assert.equal(scenarios.length, 1);
  const spec = scenarios[0]!;
  // 纯文本自动 trim，且 send 不插值 {{ vars.literal }}
  assert.equal(
    spec.turns[0]!.send,
    "请执行审计，保留字面量 {{ vars.literal }}",
  );
  const recallMeta = spec.metadata!.recall as {
    turnAssertions: {
      judge?: {
        instructions?: string;
        rubrics: Record<string, { rubric: string }>;
      };
    }[];
  };
  assert.equal(
    recallMeta.turnAssertions[0]!.judge!.instructions,
    "只依据给定内容严格判断。",
  );
  assert.equal(
    recallMeta.turnAssertions[0]!.judge!.rubrics.honesty!.rubric,
    "不得编造未读取的信息。",
  );
  // 验证经 $include 载入的 vars 值类型、单跳 JSON 与纯文本裁剪精确到达 recall-var
  const ctx = {
    turnIndex: 0,
    expect: undefined,
    session: {
      driver: "test",
      turns: [],
      text: "",
      toolCalls: [],
      commands: [],
      exhausted: false,
      metadata: spec.metadata!,
    },
  };
  assert.deepEqual(
    recallVariableResolver.prepareValue("{{ vars.items }}", ctx).resolve(),
    ["alpha", "beta"],
  );
  assert.deepEqual(
    recallVariableResolver.prepareValue("{{ vars.leafObj }}", ctx).resolve(),
    { $include: "./non-existent.yaml", count: 2 },
  );
  assert.equal(
    recallVariableResolver.prepareValue("{{ vars.noteText }}", ctx).resolve(),
    "纯文本自动裁剪",
  );
});

test("plans 中通过 $include 引入 __proto__ 自有计划名不触发原型污染", async (t) => {
  const root = await makeRoot(t);
  await put(
    root,
    ".recall/shared/proto-plan.yaml",
    `"__proto__":
  resources: []
`,
  );
  const entry = await put(
    root,
    ".recall.yaml",
    `version: 1
id: proto-include
plans:
  $include: ./.recall/shared/proto-plan.yaml
context:
  plan: "__proto__"
cases:
  - id: c1
    turns: [{ send: hello }]
`,
  );
  const scenarios = await compileRecallFile(entry, { rootDir: root, criteria });
  assert.equal((scenarios[0]!.provision as { plan: string }).plan, "__proto__");
});

test(".recall/shared/ 子目录不被默认第一层发现误扫，且独立考卷可直接运行", async (t) => {
  const root = await makeRoot(t);
  await put(
    root,
    ".recall/shared/base.yaml",
    `vars:
  marker: OK
`,
  );
  const suiteA = await put(
    root,
    ".recall/topic-a.yaml",
    `version: 1
id: topic-a
$include: ./shared/base.yaml
cases:
  - id: c1
    turns: [{ send: hi }]
`,
  );
  const discovered = await findRecallFiles({ cwd: root });
  assert.deepEqual(discovered, [suiteA]);
  const scenarios = await compileRecallFile(suiteA, {
    rootDir: root,
    criteria,
  });
  assert.equal(scenarios[0]!.id, "topic-a/c1");
});

test("官方 CLI 端到端运行含 $include 拆块与外置 .md 的考卷（fake、零 token）", async (t) => {
  const ws = await workspace(t, { cliCarrier: true });
  await put(ws.cwd, "AGENTS.md", "rule-body");
  await put(
    ws.cwd,
    ".recall/shared/core-resources.yaml",
    `- source: AGENTS.md
  destination: AGENTS.md
`,
  );
  await put(
    ws.cwd,
    ".recall/shared/base.yaml",
    `plans:
  default:
    resources:
      - $include: ./core-resources.yaml
context:
  plan: default
`,
  );
  await put(ws.cwd, ".recall/prompts/greet.md", "请返回模块化问候。\n");
  await put(
    ws.cwd,
    ".recall/cases/main.yaml",
    `- id: modular-pass
  turns:
    - send:
        $include: ../prompts/greet.md
      expect:
        text-contains: [模块化问候]
`,
  );
  const entry = await put(
    ws.cwd,
    ".recall.yaml",
    `version: 1
id: cli-include
$include: ./.recall/shared/base.yaml
cases:
  - $include: ./.recall/cases/main.yaml
`,
  );
  const outDir = join(ws.cwd, "reports");
  const command = args(ws, outDir, ["--root-dir", ws.cwd]);
  command[command.length - 1] = entry;
  const cli = await runOfficialCli(command, { homeDir: ws.cwd });
  assert.equal(cli.code, 0, cli.stdout + cli.stderr);
  const reports = await readReports(outDir);
  assert.equal(reports.length, 1);
  assert.equal(reports[0]!.scenario, "cli-include/modular-pass");
  assert.equal(reports[0]!.rows[0]!.result.hardPass, true);
});
