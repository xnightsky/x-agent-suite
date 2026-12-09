/**
 * @module scripts/tests/recall-include-config
 * 模块化 $include 场景仓的零 token 校验：入口脚本、目录发现不误扫、编译展开、官方 CLI 与 sandbox 清理。
 */
import assert from "node:assert/strict";
import { access, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import test from "node:test";
import { compileRecallFile } from "../../packages/recall/src/compile.ts";
import { findRecallFiles } from "../../packages/recall/src/discovery.ts";
import { runOfficialCli } from "../../packages/recall/tests/fixtures/official-cli.ts";
import {
  args,
  readReports,
  workspace,
} from "../../packages/recall/tests/fixtures/recall-workspace.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const DIRECTORY = "integrations/itrepos/recall-include";
const FILE = DIRECTORY + "/.recall.yaml";
const EXPECTED = {
  "modular-pass": { hardPass: true, rawScore: 3, provision: "plan:with-note" },
  "expected-fail": { hardPass: false, rawScore: -2, provision: "none" },
} as const;

test("$include token 入口精确隔离，.recall 子目录不被默认发现误扫，且编译展开完整", async () => {
  const pkg = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8"));
  assert.equal(
    pkg.scripts["ittest:token:recall-include"],
    `tsx packaging/cli.ts recall ${FILE} --root-dir ${DIRECTORY}`,
  );
  const rootDir = join(ROOT, DIRECTORY);
  // .recall/ 下只有子目录（shared/cases/prompts/rubrics/fixtures），默认第一层发现不应误扫
  await assert.rejects(findRecallFiles({ cwd: rootDir }), /未发现.*考卷/);

  const entry = join(ROOT, FILE);
  const scenarios = await compileRecallFile(entry, {
    rootDir,
    criteria: [{ name: "text-contains", scope: "turn" }],
  });
  assert.deepEqual(
    scenarios.map((item) => item.id),
    Object.keys(EXPECTED).map((id) => "recall-include/" + id),
  );
  const passSpec = scenarios[0]!;
  assert.match(passSpec.turns[0]!.send, /INCLUDE_OK/);
  assert.deepEqual(passSpec.turns[0]!.expect?.["text-contains"], [
    "INCLUDE_OK",
  ]);
  const recallMeta = passSpec.metadata!.recall as {
    file: string;
    provision: string;
  };
  assert.equal(recallMeta.file, entry);
  assert.equal(recallMeta.provision, "plan:with-note");
});

test("官方 CLI 零 token 核对 $include 考卷物化、报告结论、调用预算与 sandbox 清理", async (t) => {
  const ws = await workspace(t, { cliCarrier: true });
  const registryUrl = new URL(
    "../../integrations/itrepos/recall-include/fake.registry.ts",
    import.meta.url,
  ).href;
  await writeFile(
    ws.registryPath,
    "export { default } from " + JSON.stringify(registryUrl) + ";\n",
  );
  const log = join(ws.cwd, "requests.jsonl");
  await writeFile(log, "");
  const outDir = join(ws.cwd, "reports");
  const command = args(ws, outDir, ["--root-dir", join(ROOT, DIRECTORY), "-v"]);
  command[command.length - 1] = join(ROOT, FILE);
  const cli = await runOfficialCli(command, {
    homeDir: ws.cwd,
    env: { XAS_INCLUDE_FIXTURE_LOG: log },
  });
  assert.equal(cli.code, 0, cli.stdout + cli.stderr);

  const reports = await readReports(outDir);
  assert.equal(reports.length, 2);
  for (const [id, expected] of Object.entries(EXPECTED)) {
    const report = reports.find(
      (item) => item.scenario === "recall-include/" + id,
    );
    assert.ok(report, id);
    const result = report.rows[0]!.result;
    assert.equal(result.hardPass, expected.hardPass, id);
    assert.equal(result.artifact.rawScore, expected.rawScore, id);
    assert.equal(result.artifact.assertions.length, 2, id);
  }

  const events = (await readFile(log, "utf8"))
    .trim()
    .split("\n")
    .map(
      (line) =>
        JSON.parse(line) as { phase: string; judge?: boolean; cwd?: string },
    );
  const sends = events.filter((e) => e.phase === "send");
  assert.equal(sends.length, 4);
  assert.equal(sends.filter((e) => !e.judge).length, 2);
  assert.equal(sends.filter((e) => e.judge).length, 2);
  assert.equal(events.filter((e) => e.phase === "materialized").length, 1);
  const closed = events.filter((e) => e.phase === "closed");
  assert.equal(closed.length, 4);
  for (const item of closed) {
    await assert.rejects(access(item.cwd!));
  }
});
