/**
 * @module @x-agent-suite/recall/tests/recall-include-errors
 * Recall $include 安全边界、路径沙箱、编码/体积/环/深度限制、AST 脱敏报错与 $ 保留判据守卫。
 */
import assert from "node:assert/strict";
import { mkdir, symlink } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { textContains } from "@x-agent-suite/criteria";
import { compileRecallFile } from "../src/compile.ts";
import { expandRecallYamlFile } from "../src/include.ts";
import { MAX_INCLUDE_DEPTH, MAX_INCLUDE_FILES } from "../src/include-io.ts";
import { loadRecallRegistry } from "../src/registry.ts";
import {
  makeIncludeRoot as makeRoot,
  putIncludeFile as put,
} from "./fixtures/include-workspace.ts";

const criteria = [textContains];

test("路径沙箱：绝对路径、~/、../ 逃逸、符号链接逃逸、目录与缺失文件均拒绝", async (t) => {
  const parent = await makeRoot(t);
  const root = join(parent, "repo");
  await mkdir(root, { recursive: true });
  const outside = await put(parent, "secret.yaml", "vars: { s: 1 }\n");
  await symlink(outside, join(root, "link.yaml"));
  await mkdir(join(root, "subdir"), { recursive: true });

  const invalidPaths = [
    outside,
    "~/secret.yaml",
    "../secret.yaml",
    "./link.yaml",
    "./subdir",
    "./missing.yaml",
  ];
  for (const target of invalidPaths) {
    const entry = await put(
      root,
      "suite.yaml",
      `version: 1
id: sandbox-err
$include: ${JSON.stringify(target)}
cases: [{ id: c, turns: [{ send: x }] }]
`,
    );
    await assert.rejects(
      compileRecallFile(entry, { rootDir: root, criteria }),
      /逃逸|相对|符号链接|目录|不存在|缺失|普通文件/,
      target,
    );
  }
});

test("扩展名白名单、节点形态与自定义 YAML Tag 均严格校验", async (t) => {
  const root = await makeRoot(t);
  await put(root, "data.dat", "opaque");
  await put(root, "list.yaml", "- a\n- b\n");
  await put(root, "scalar.yaml", "42\n");
  await put(root, "empty.md", "   \n\t\n");
  await put(root, "bad.json", "{BROKEN_JSON_SECRET");
  await put(root, "tag.yaml", "send: !include ./other.md\n");

  const cases: [string, RegExp][] = [
    // 未知扩展名拒绝
    [
      `version: 1\nid: x\ncases:\n  - id: c\n    turns:\n      - send: { $include: ./data.dat }\n`,
      /扩展名/,
    ],
    // 对象位置引入非对象（数组）
    [
      `version: 1\nid: x\nvars:\n  $include: ./list.yaml\n  local: 1\ncases: [{ id: c, turns: [{ send: x }] }]\n`,
      /对象/,
    ],
    // 数组位置引入标量
    [`version: 1\nid: x\ncases:\n  - $include: ./scalar.yaml\n`, /数组|对象/],
    // 空文本文件做 send
    [
      `version: 1\nid: x\ncases:\n  - id: c\n    turns:\n      - send: { $include: ./empty.md }\n`,
      /为空|非空/,
    ],
    // 非法 JSON 且不回显内容
    [
      `version: 1\nid: x\nvars:\n  v: { $include: ./bad.json }\ncases: [{ id: c, turns: [{ send: x }] }]\n`,
      /JSON/i,
    ],
    // 自定义 YAML Tag 拒绝
    [
      `version: 1\nid: x\ncases:\n  - id: c\n    turns:\n      - $include: ./tag.yaml\n`,
      /tag|标签|YAML/i,
    ],
  ];

  for (const [yaml, expected] of cases) {
    const entry = await put(root, "suite.yaml", yaml);
    await assert.rejects(
      compileRecallFile(entry, { rootDir: root, criteria }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, expected);
        assert.doesNotMatch(error.message, /BROKEN_JSON_SECRET/);
        return true;
      },
    );
  }
});

test("编码与体积保护：非法 UTF-8、NUL 字节与超过 1 MiB 叶子文件均拒绝且不回显内容", async (t) => {
  const root = await makeRoot(t);
  await put(root, "bad-utf8.txt", new Uint8Array([0xff, 0xfe, 0x00, 0x80]));
  await put(root, "nul.txt", "SECRET_BEFORE_NUL\0after");
  await put(root, "huge.txt", "A".repeat(1_048_577));

  for (const [file, pattern] of [
    ["./bad-utf8.txt", /UTF-8|编码/i],
    ["./nul.txt", /NUL|空字节|编码/i],
    ["./huge.txt", /大小|1\s*MiB|上限/i],
  ] as const) {
    const entry = await put(
      root,
      "suite.yaml",
      `version: 1
id: leaf-guard
cases:
  - id: c
    turns:
      - send: { $include: ${file} }
`,
    );
    await assert.rejects(
      compileRecallFile(entry, { rootDir: root, criteria }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, pattern);
        assert.doesNotMatch(error.message, /SECRET_BEFORE_NUL/);
        return true;
      },
    );
  }
});

test("循环 $include、超出最大深度与超出累计展开文件数均拒绝", async (t) => {
  assert.equal(MAX_INCLUDE_DEPTH, 16);
  assert.equal(MAX_INCLUDE_FILES, 512);
  const root = await makeRoot(t);
  // 1. 直接/间接环
  await put(root, "a.yaml", "$include: ./b.yaml\n");
  await put(root, "b.yaml", "$include: ./a.yaml\n");
  const cycleEntry = await put(
    root,
    "cycle.yaml",
    `version: 1\nid: cyc\n$include: ./a.yaml\ncases: [{ id: c, turns: [{ send: x }] }]\n`,
  );
  await assert.rejects(
    compileRecallFile(cycleEntry, { rootDir: root, criteria }),
    /循环|环/,
  );

  // 2. 深度超限（注入小阈值验证边界，避免大深度无谓磁盘开销）
  for (let i = 0; i < 4; i++) {
    await put(
      root,
      `depth/d${i}.yaml`,
      `$include: ./d${i + 1}.yaml\nk${i}: ${i}\n`,
    );
  }
  await put(root, "depth/d4.yaml", "leaf: 4\n");
  const depthEntry = await put(
    root,
    "depth.yaml",
    `version: 1\nid: dep\nvars:\n  $include: ./depth/d0.yaml\ncases: [{ id: c, turns: [{ send: x }] }]\n`,
  );
  await assert.rejects(
    expandRecallYamlFile(depthEntry, root, { maxDepth: 3 }),
    /深度|上限/,
  );

  // 3. 累计展开/读取文件数超限（统一计数器覆盖 YAML 与叶子）
  await put(root, "many/leaf.txt", "ok");
  const manyEntry = await put(
    root,
    "many.yaml",
    `version: 1\nid: many\nvars:\n  v1: { $include: ./many/leaf.txt }\n  v2: { $include: ./many/leaf.txt }\n  v3: { $include: ./many/leaf.txt }\n  v4: { $include: ./many/leaf.txt }\ncases: [{ id: c, turns: [{ send: x }] }]\n`,
  );
  await assert.rejects(
    expandRecallYamlFile(manyEntry, root, { maxFiles: 3 }),
    /文件数|上限/,
  );
});

test("AST 跨文件报错：子文件 YAML 语法错、重复键、Schema 错与 effects 提权均指向子文件行列且不回显源文本", async (t) => {
  const root = await makeRoot(t);
  await put(root, "sub/syntax.yaml", "a: 1\nb: : DO_NOT_ECHO_SUB_SYNTAX\n");
  const syntaxEntry = await put(
    root,
    "s1.yaml",
    `version: 1\nid: s1\nvars:\n  $include: ./sub/syntax.yaml\ncases: [{ id: c, turns: [{ send: x }] }]\n`,
  );
  await assert.rejects(
    compileRecallFile(syntaxEntry, { rootDir: root, criteria }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /sub[/\\]syntax\.yaml/);
      assert.match(error.message, /line\s+2/i);
      assert.match(error.message, /column\s+\d+/i);
      assert.doesNotMatch(error.message, /DO_NOT_ECHO_SUB_SYNTAX/);
      return true;
    },
  );

  await put(root, "sub/dup.yaml", "a: 1\na: DO_NOT_ECHO_DUP_SECRET\n");
  const dupEntry = await put(
    root,
    "s2.yaml",
    `version: 1\nid: s2\nvars:\n  $include: ./sub/dup.yaml\ncases: [{ id: c, turns: [{ send: x }] }]\n`,
  );
  await assert.rejects(
    compileRecallFile(dupEntry, { rootDir: root, criteria }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /重复 YAML key/);
      assert.match(error.message, /sub[/\\]dup\.yaml/);
      assert.match(error.message, /line\s+2/i);
      assert.doesNotMatch(error.message, /DO_NOT_ECHO_DUP_SECRET/);
      return true;
    },
  );

  // 子文件内 Schema 错误（空 send）应指向子文件与行号
  await put(
    root,
    "sub/bad-case.yaml",
    `- id: broken
  turns:
    - send: ""
`,
  );
  const badCaseEntry = await put(
    root,
    "s3.yaml",
    `version: 1\nid: s3\ncases:\n  - $include: ./sub/bad-case.yaml\n`,
  );
  await assert.rejects(
    compileRecallFile(badCaseEntry, { rootDir: root, criteria }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /send/);
      assert.match(error.message, /sub[/\\]bad-case\.yaml/);
      assert.match(error.message, /line\s+3/i);
      return true;
    },
  );

  // 子文件企图注入 effects 特权字段被 Schema 拒绝且指向子文件
  await put(root, "sub/priv.yaml", "effects: none\n");
  const privEntry = await put(
    root,
    "s4.yaml",
    `version: 1\nid: s4\n$include: ./sub/priv.yaml\ncases: [{ id: c, turns: [{ send: x }] }]\n`,
  );
  await assert.rejects(
    compileRecallFile(privEntry, { rootDir: root, criteria }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /effects|未知字段/);
      assert.match(error.message, /sub[/\\]priv\.yaml/);
      return true;
    },
  );
});

test("拼接后的 destination 冲突、重复 case id 与 $ 前缀自定义判据均编译期拒绝", async (t) => {
  const root = await makeRoot(t);
  await put(root, "a.txt", "a");
  await put(
    root,
    "sub/res.yaml",
    `- source: a.txt
  destination: out/file.txt
`,
  );
  const dupDestEntry = await put(
    root,
    "dup-dest.yaml",
    `version: 1
id: dup-dest
plans:
  p:
    resources:
      - $include: ./sub/res.yaml
      - source: a.txt
        destination: out/FILE.txt
context: { plan: p }
cases: [{ id: c, turns: [{ send: x }] }]
`,
  );
  await assert.rejects(
    compileRecallFile(dupDestEntry, { rootDir: root, criteria }),
    /冲突/,
  );

  // 跨 $include 块出现重复 case id 编译期拒绝
  await put(root, "sub/c1.yaml", "- id: same\n  turns: [{ send: a }]\n");
  await put(root, "sub/c2.yaml", "- id: same\n  turns: [{ send: b }]\n");
  const dupCaseEntry = await put(
    root,
    "dup-case.yaml",
    `version: 1\nid: dup-case\ncases:\n  - $include: ./sub/c1.yaml\n  - $include: ./sub/c2.yaml\n`,
  );
  await assert.rejects(
    compileRecallFile(dupCaseEntry, { rootDir: root, criteria }),
    /重复/,
  );

  // 禁止注册 $ 开头自定义 criterion（registry 加载期 + compile 期双拦截）
  const badRegPath = await put(
    root,
    "bad.registry.ts",
    `export default {
  criteria: [{ name: "$include", scope: "turn", evaluate: () => ({ pass: true, score: 1, reason: "ok" }) }],
  profiles: {},
  effectsProfiles: {},
};
`,
  );
  await assert.rejects(loadRecallRegistry(badRegPath), /\$|保留/);

  const okEntry = await put(
    root,
    "ok.yaml",
    `version: 1\nid: ok\ncases: [{ id: c, turns: [{ send: x }] }]\n`,
  );
  await assert.rejects(
    compileRecallFile(okEntry, {
      rootDir: root,
      criteria: [{ name: "$custom", scope: "turn" }],
    }),
    /\$|保留/,
  );

  // Alias 爆炸防御（maxAliasCount = 100）
  await put(
    root,
    "sub/bomb.yaml",
    `a: &a [1, 2, 3, 4]
b: &b [*a, *a, *a, *a]
c: &c [*b, *b, *b, *b]
d: &d [*c, *c, *c, *c]
e: [*d, *d, *d, *d]
`,
  );
  const bombEntry = await put(
    root,
    "bomb.yaml",
    `version: 1\nid: bomb\nvars:\n  $include: ./sub/bomb.yaml\ncases: [{ id: c, turns: [{ send: x }] }]\n`,
  );
  await assert.rejects(
    compileRecallFile(bombEntry, { rootDir: root, criteria }),
    /alias|上限/i,
  );
});
