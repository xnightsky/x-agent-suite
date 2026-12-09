/**
 * @module @x-agent-suite/recall/tests/recall-include-provenance
 * Recall $include 高危安全防线与跨文件溯源回归：业务键正交、YAML 扩展 Tag/重复键阻断、体积与编码限制、路径边角及浅覆盖/嵌套拼接溯源。
 */
import assert from "node:assert/strict";
import { symlink } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { textContains } from "@x-agent-suite/criteria";
import { compileRecallFile } from "../src/compile.ts";
import { encodePath } from "../src/include-ast.ts";
import { readStrictUtf8File } from "../src/include-io.ts";
import { recallVariableResolver } from "../src/recall-var.ts";
import {
  makeIncludeRoot,
  putIncludeFile,
} from "./fixtures/include-workspace.ts";

const criteria = [textContains];

test("对象位置同层允许合法业务键 format/trim，绝不静默丢变量或自定义判据", async (t) => {
  const root = await makeIncludeRoot(t);
  await putIncludeFile(root, "shared/vars.yaml", "format: old\nother: 1\n");
  await putIncludeFile(root, "shared/exp.yaml", "text-contains: [ok]\n");
  const entry = await putIncludeFile(
    root,
    ".recall.yaml",
    `version: 1
id: no-hijack
vars:
  $include: ./shared/vars.yaml
  format: yaml
  trim: false
cases:
  - id: c1
    vars:
      $include:
        - ./shared/vars.yaml
      format: markdown
    turns:
      - send: hi
        expect:
          $include: ./shared/exp.yaml
          format: yaml
`,
  );
  const scenarios = await compileRecallFile(entry, {
    rootDir: root,
    criteria: [...criteria, { name: "format", scope: "turn" }],
  });
  const spec = scenarios[0]!;
  // 自定义判据 format 必须保留在编译产物中，不得被吞掉
  assert.equal(spec.turns[0]!.expect?.format, "yaml");
  assert.deepEqual(spec.turns[0]!.expect?.["text-contains"], ["ok"]);

  const resolvedFormat = recallVariableResolver
    .prepareValue("{{ vars.format }}", {
      turnIndex: 0,
      expect: undefined,
      session: {
        driver: "t",
        turns: [],
        text: "",
        toolCalls: [],
        commands: [],
        exhausted: false,
        metadata: spec.metadata!,
      },
    })
    .resolve();
  assert.equal(resolvedFormat, "markdown");
  const resolvedTrim = recallVariableResolver
    .prepareValue("{{ vars.trim }}", {
      turnIndex: 0,
      expect: undefined,
      session: {
        driver: "t",
        turns: [],
        text: "",
        toolCalls: [],
        commands: [],
        exhausted: false,
        metadata: spec.metadata!,
      },
    })
    .resolve();
  assert.equal(resolvedTrim, false);
});

test("拒绝 YAML 1.1 merge（含 !!merge 键）、隐式布尔、键/值扩展 Tag 与非标量/字符串化/空键重复", async (t) => {
  const root = await makeIncludeRoot(t);
  await putIncludeFile(
    root,
    "shared/merge-root.yaml",
    `%YAML 1.1
---
_anchor: &tpl
  vars:
    ok: yes
<<: *tpl
`,
  );
  const mergeEntry = await putIncludeFile(
    root,
    "merge.recall.yaml",
    `version: 1
id: yaml11-merge
$include: ./shared/merge-root.yaml
cases: [{ id: c1, turns: [{ send: hi }] }]
`,
  );
  await assert.rejects(
    compileRecallFile(mergeEntry, { rootDir: root, criteria }),
    /未知字段/,
  );

  // %YAML 1.1 下 yes 必须按 YAML 1.2 core schema 保持字符串 "yes"
  await putIncludeFile(
    root,
    "shared/case-yes.yaml",
    `%YAML 1.1
---
id: yes
turns: [{ send: hi }]
`,
  );
  const yesEntry = await putIncludeFile(
    root,
    "yes.recall.yaml",
    `version: 1
id: yaml11-yes
cases:
  - $include: ./shared/case-yes.yaml
`,
  );
  const yesCompiled = await compileRecallFile(yesEntry, {
    rootDir: root,
    criteria,
  });
  assert.equal(yesCompiled[0]!.id, "yaml11-yes/yes");

  // 显式 YAML 1.1 扩展 Tag（无论在 value 还是 key 位置）及 !!merge 键均拒绝
  for (const [name, snippet] of [
    ["ts-val", "ts: !!timestamp 2020-01-01"],
    ["bin-val", "bin: !!binary R0lGODlh"],
    ["set-val", "s: !!set { ? x }"],
    ["ts-key", "!!timestamp 2020-01-01: val"],
    ["bin-key", "!!binary R0lGODlh: 1"],
    ["merge-key", "a: &t { k: 1 }\n      b: { !!merge <<: *t }"],
  ] as const) {
    const tagEntry = await putIncludeFile(
      root,
      `tag-${name}.recall.yaml`,
      `version: 1\nid: tag-${name}\ncases:\n  - id: c1\n    metadata:\n      ${snippet}\n    turns: [{ send: hi }]\n`,
    );
    await assert.rejects(
      compileRecallFile(tagEntry, { rootDir: root, criteria }),
      /标签|Tag/i,
      name,
    );
  }

  // 同层 1/"1" 及 ""/null（~/空键在 toJS() 均映射为 ""）重复键拒绝；合法 null + "null" 不误杀
  for (const [name, pairYaml] of [
    ["num-str", '1: a\n      "1": b'],
    ["empty-null", '"": first\n      null: second'],
    ["empty-tilde", '"": first\n      ~: second'],
  ] as const) {
    const dupKeyEntry = await putIncludeFile(
      root,
      `dup-${name}.recall.yaml`,
      `version: 1\nid: dup-${name}\ncases:\n  - id: c1\n    metadata:\n      ${pairYaml}\n    turns: [{ send: hi }]\n`,
    );
    await assert.rejects(
      compileRecallFile(dupKeyEntry, { rootDir: root, criteria }),
      /重复 YAML key/,
      name,
    );
  }
  const okNullAndStrEntry = await putIncludeFile(
    root,
    "ok-null-and-str.recall.yaml",
    `version: 1\nid: ok-null\ncases:\n  - id: c1\n    metadata:\n      null: 1\n      "null": 2\n    turns: [{ send: hi }]\n`,
  );
  const okNullCompiled = await compileRecallFile(okNullAndStrEntry, {
    rootDir: root,
    criteria,
  });
  assert.equal(okNullCompiled[0]!.metadata?.[""], 1);
  assert.equal(okNullCompiled[0]!.metadata?.["null"], 2);

  const complexKeyEntry = await putIncludeFile(
    root,
    "complex-key.recall.yaml",
    `version: 1
id: complex-key
cases:
  - id: c1
    metadata:
      ? [1, 2]
      : val
    turns: [{ send: hi }]
`,
  );
  await assert.rejects(
    compileRecallFile(complexKeyEntry, { rootDir: root, criteria }),
    /非标量|YAML/,
  );
});

test("YAML 1 MiB 上限、入口严格 UTF-8/NUL（中性主语）、.. 文件名脱敏、跨平台路径与数组转发 .md", async (t) => {
  const root = await makeIncludeRoot(t);
  // 超 1 MiB YAML 子文件拒绝
  await putIncludeFile(root, "big.yaml", `x: "${"a".repeat(1_048_600)}"\n`);
  const bigYamlEntry = await putIncludeFile(
    root,
    "big-yaml.recall.yaml",
    `version: 1\nid: big-yaml\nvars:\n  $include: ./big.yaml\ncases: [{ id: c1, turns: [{ send: hi }] }]\n`,
  );
  await assert.rejects(
    compileRecallFile(bigYamlEntry, { rootDir: root, criteria }),
    /1 MiB|上限/,
  );

  // 入口考卷含非法 UTF-8 字节与 NUL 字节拒绝，且错误主语不误标为 $include 文件
  const badUtf8Entry = await putIncludeFile(
    root,
    "bad-utf8.recall.yaml",
    new Uint8Array([0xff, 0xfe, 0x0a]),
  );
  await assert.rejects(
    compileRecallFile(badUtf8Entry, { rootDir: root, criteria }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /UTF-8/);
      assert.doesNotMatch(err.message, /\$include 文件/);
      return true;
    },
  );
  const nulEntry = await putIncludeFile(
    root,
    "nul.recall.yaml",
    "version: 1\nid: x\0y\ncases: [{ id: c1, turns: [{ send: hi }] }]\n",
  );
  await assert.rejects(
    compileRecallFile(nulEntry, { rootDir: root, criteria }),
    /NUL/,
  );

  // 合法文件名 ..recall.yaml 自环链正文必须脱敏，不泄露宿主机绝对路径
  const dotDotEntry = await putIncludeFile(
    root,
    "..recall.yaml",
    `version: 1\nid: dotdot\n$include: ./..recall.yaml\ncases: [{ id: c1, turns: [{ send: hi }] }]\n`,
  );
  await assert.rejects(
    compileRecallFile(dotDotEntry, { rootDir: root, criteria }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(
        err.message,
        /检测到循环 \$include：\.\.recall\.yaml -> \.\.recall\.yaml（/,
      );
      return true;
    },
  );

  // [H2] 读取异常必须经过脱敏包装，绝不泄露物理绝对路径
  const missingPhys = join(root, "secret-host-dir", "gone.txt");
  await assert.rejects(
    readStrictUtf8File(missingPhys, "rel/gone.txt", { file: ".recall.yaml" }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /rel\/gone\.txt/);
      assert.ok(!err.message.includes(root), err.message);
      return true;
    },
  );

  // Windows 盘符、前导空格绝对路径与转义 NUL 路径均拦截
  for (const badPath of [
    "C:\\Windows\\win.ini",
    " /etc/passwd",
    "./a\0.yaml",
  ]) {
    const pEntry = await putIncludeFile(
      root,
      "bad-path.recall.yaml",
      `version: 1\nid: bp\n$include: ${JSON.stringify(badPath)}\ncases: [{ id: c1, turns: [{ send: hi }] }]\n`,
    );
    await assert.rejects(
      compileRecallFile(pEntry, { rootDir: root, criteria }),
      /相对|盘符|NUL|空白|路径/,
      badPath,
    );
  }

  // 数组位置通过 YAML 转发 .md 文本作为单元素插入
  await putIncludeFile(root, "text.md", "  forwarded text  \n");
  await putIncludeFile(root, "fwd.yaml", "$include: ./text.md\n");
  const fwdEntry = await putIncludeFile(
    root,
    "fwd.recall.yaml",
    `version: 1
id: fwd-text
cases:
  - id: c1
    turns:
      - send: hi
        expect:
          text-contains:
            - $include: ./fwd.yaml
`,
  );
  const fwdCompiled = await compileRecallFile(fwdEntry, {
    rootDir: root,
    criteria,
  });
  assert.deepEqual(fwdCompiled[0]!.turns[0]!.expect?.["text-contains"], [
    "forwarded text",
  ]);
});

test("多文件浅覆盖、值级标量、嵌套数组与组合分支拼接、含 NUL 键及 rootDir/ELOOP 跨文件溯源", async (t) => {
  // 含 NUL 的键名编码不得与多层路径碰撞
  assert.notEqual(encodePath(["a\0k:b"]), encodePath(["a", "b"]));
  assert.notEqual(encodePath([0]), encodePath(["0"]));
  const root = await makeIncludeRoot(t);
  // JSON 覆盖 YAML 同名对象不残留 YAML 子树 provenance
  await putIncludeFile(root, "shared/a.yaml", "context:\n  plan: p1\n");
  await putIncludeFile(
    root,
    "shared/b.json",
    JSON.stringify({ context: { plan: "" } }),
  );
  const jsonOverride = await putIncludeFile(
    root,
    "json-override.recall.yaml",
    `version: 1\nid: override-json\n$include:\n  - ./shared/a.yaml\n  - ./shared/b.json\ncases: [{ id: c1, turns: [{ send: hi }] }]\n`,
  );
  await assert.rejects(
    compileRecallFile(jsonOverride, { rootDir: root, criteria }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /shared\/b\.json/);
      assert.doesNotMatch(err.message, /shared\/a\.yaml/);
      return true;
    },
  );

  // 值级 YAML 标量出错指向子文件而非父文件
  await putIncludeFile(root, "prompts/empty-scalar.yaml", '# comment\n""\n');
  const scalarEntry = await putIncludeFile(
    root,
    "scalar.recall.yaml",
    `version: 1\nid: scalar\ncases:\n  - id: c1\n    turns:\n      - send:\n          $include: ./prompts/empty-scalar.yaml\n`,
  );
  await assert.rejects(
    compileRecallFile(scalarEntry, { rootDir: root, criteria }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /prompts\/empty-scalar\.yaml/);
      assert.match(err.message, /line 2/);
      return true;
    },
  );

  // 数组嵌套 $include 展开为多元素数组时保持精确行号
  await putIncludeFile(
    root,
    "cases/inner.yaml",
    `- id: first-ok\n  turns: [{ send: ok }]\n- id: second-bad\n  turns:\n    - send: ""\n`,
  );
  await putIncludeFile(root, "cases/outer.yaml", "$include: ./inner.yaml\n");
  const nestedArr = await putIncludeFile(
    root,
    "nested-arr.recall.yaml",
    `version: 1\nid: nested\ncases:\n  - id: head\n    turns: [{ send: head }]\n  - $include: ./cases/outer.yaml\n`,
  );
  await assert.rejects(
    compileRecallFile(nestedArr, { rootDir: root, criteria }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /cases\/inner\.yaml/);
      assert.match(err.message, /line 5/);
      return true;
    },
  );

  // 子文件内组合断言与 vars 报错携带子文件与块位置
  await putIncludeFile(
    root,
    "shared/bad-comp.yaml",
    `allOf:\n  checks:\n    - name: dup\n      expect: { text-contains: ok }\n    - name: dup\n      expect: { text-contains: ok }\n`,
  );
  const compEntry = await putIncludeFile(
    root,
    "comp.recall.yaml",
    `version: 1\nid: comp\ncases:\n  - id: c1\n    turns:\n      - send: hi\n        expect:\n          $include: ./shared/bad-comp.yaml\n`,
  );
  await assert.rejects(
    compileRecallFile(compEntry, { rootDir: root, criteria }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /分支名重复/);
      assert.match(err.message, /shared\/bad-comp\.yaml/);
      return true;
    },
  );

  // 组合分支数组经 - $include 引入子文件时，分支内 expect 报错精确定位到子文件
  await putIncludeFile(
    root,
    "branches/bad-branch.yaml",
    `name: b2\nexpect:\n  decision: invalid\n`,
  );
  const compBranchEntry = await putIncludeFile(
    root,
    "comp-branch.recall.yaml",
    `version: 1\nid: comp-br\ncases:\n  - id: c1\n    turns:\n      - send: hi\n        expect:\n          allOf:\n            checks:\n              - name: b1\n                expect: { text-contains: ok }\n              - $include: ./branches/bad-branch.yaml\n`,
  );
  await assert.rejects(
    compileRecallFile(compBranchEntry, { rootDir: root, criteria }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /branches\/bad-branch\.yaml/);
      assert.match(err.message, /line 3/);
      return true;
    },
  );

  await putIncludeFile(
    root,
    "shared/vars.yaml",
    "goodVar: ok\nBad_Var: nope\n",
  );
  const varsEntry = await putIncludeFile(
    root,
    "vars.recall.yaml",
    `version: 1\nid: vars\nvars:\n  $include: ./shared/vars.yaml\ncases: [{ id: c1, turns: [{ send: hi }] }]\n`,
  );
  await assert.rejects(
    compileRecallFile(varsEntry, { rootDir: root, criteria }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /Bad_Var/);
      assert.match(err.message, /shared\/vars\.yaml/);
      return true;
    },
  );

  // rootDir realpath 失败与符号链接循环 ELOOP 显式区分
  await putIncludeFile(root, "shared/x.yaml", "a: 1\n");
  const missingRootEntry = await putIncludeFile(
    root,
    "missing-root.recall.yaml",
    `version: 1\nid: mr\nvars:\n  $include: ./shared/x.yaml\ncases: [{ id: c1, turns: [{ send: hi }] }]\n`,
  );
  await assert.rejects(
    compileRecallFile(missingRootEntry, {
      rootDir: join(root, "no-such-root"),
      criteria,
    }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /rootDir.*不存在/);
      assert.doesNotMatch(err.message, /逃逸/);
      return true;
    },
  );

  const loopA = join(root, "shared/loop-a.yaml");
  const loopB = join(root, "shared/loop-b.yaml");
  await symlink(loopB, loopA);
  await symlink(loopA, loopB);
  const loopEntry = await putIncludeFile(
    root,
    "loop.recall.yaml",
    `version: 1\nid: eloop\nvars:\n  $include: ./shared/loop-a.yaml\ncases: [{ id: c1, turns: [{ send: hi }] }]\n`,
  );
  await assert.rejects(
    compileRecallFile(loopEntry, { rootDir: root, criteria }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /符号链接循环/);
      assert.doesNotMatch(err.message, /不存在/);
      return true;
    },
  );
});
