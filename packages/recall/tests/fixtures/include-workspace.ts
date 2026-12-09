/**
 * @module @x-agent-suite/recall/tests/fixtures/include-workspace
 * $include 单元测试共享临时目录与夹具写入工具。
 * 不变量：所有夹具均写入系统 tmpdir 独立目录并经 t.after 自动回收，绝不污染仓库工作区。
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";

/** 创建带自动清理钩子的临时测试根目录。 */
export async function makeIncludeRoot(
  t: TestContext,
  prefix = "xas-recall-include-",
): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** 在临时目录下按相对路径创建父目录并写入文本或二进制夹具。 */
export async function putIncludeFile(
  root: string,
  rel: string,
  content: string | Uint8Array,
): Promise<string> {
  const full = join(root, rel);
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, content);
  return full;
}
