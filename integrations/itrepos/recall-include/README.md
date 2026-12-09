---
title: "Recall $include 模块化考卷示例"
type: guide
status: active
tags: [recall, include, modularization, examples, token]
---

# Recall `$include` 模块化考卷示例

本目录演示基于唯一值级操作符 `$include` 的模块化可运行考卷：根 [.recall.yaml](./.recall.yaml) 通过建议的 `.recall/` 兄弟子目录布局组合共享底座、拆分用例块并外置 Markdown prompt / rubric 与 JSON 静态变量。

- `.recall/shared/base.yaml`：root 展开公共 `plans` 与默认 `context`；
- `.recall/shared/core-resources.yaml`：数组拼接 `resources`（验证 `source` 维持相对 `--root-dir`）；
- `.recall/cases/pass-cases.yaml`（数组摊平）与 `.recall/cases/fail-case.yaml`（单对象插入 + `context.plan: none` 浅覆盖）；
- `.recall/prompts/*.md` 与 `.recall/rubrics/marker-present.md`：外置纯文本；
- `.recall/fixtures/expected-markers.json`：单跳 JSON 叶子数据，直接驱动两个 case 的 `text-contains` 断言。

## 默认零 token 回归

从仓库根执行：

```sh
pnpm exec tsx --test scripts/tests/recall-include-config.test.ts
```

该测试读取真实模块化考卷，经官方 CLI 与本目录 [fake.registry.ts](./fake.registry.ts) 运行正反两个 case，逐项核对 `provision` 物化、外置文本展开、`hardPass`、`rawScore`、调用数与 sandbox 清理，不联网、不消耗 token。

## 预期报告

| case            | `provision`      | `text-contains` | `judge.marker_present` | `rawScore` | `hardPass` |
| --------------- | ---------------- | --------------: | ---------------------: | ---------: | ---------- |
| `modular-pass`  | `plan:with-note` |              +1 |                     +2 |          3 | `true`     |
| `expected-fail` | `none`           |              -1 |                     -1 |         -2 | `false`    |

`expected-fail` 为预期内容未通过（不是执行错误），CLI 退出码仍为 `0`；不得以退出码替代 `hardPass`、`rawScore` 与断言明细核对。

## 真实 token 验收

精确入口不内置渠道、registry、live 批准或输出目录，不进入 `pnpm test`、`pnpm ittest` 或 `pnpm check`：

```sh
pnpm ittest:token:recall-include \
  --registry integrations/pi.registry.ts \
  --carrier <已批准-carrier> --provider <已批准-provider> --model <已批准-model> \
  --approve-live --repeat 1 --out-dir .tmp/recall-include-live -vv
```

- 执行前须另行取得唯一 target、合成文本出站范围、4 次逻辑调用预算（2 次主 send + 2 次 Judge、`maxRetries=0`、超时 60 秒）与费用授权。

### 第二轮复验记录：2026-12-09（严格验收通过）

本次在去除 `pass-task.md` / `fail-task.md` 的 `<Sample>` 包装并完成全量审查收口后，经用户明确授权，在代码/考卷版本 `3a85117`（基线提交 + 工作区最终 `$include` 实现与本考卷快照）上，使用已批准的单一实时 target、`repeat=2`、`effects: none`，经公开精确入口直跑 Recall CLI（脱敏命令：`pnpm ittest:token:recall-include --registry integrations/pi.registry.ts --carrier <已批准-carrier> --provider <已批准-provider> --model <已批准-model> --approve-live --repeat 2 --out-dir .tmp/recall-include-live-r2 -vv`）：

- **总调用与执行表现**：共执行 **8 次逻辑调用**（4 次主 send + 4 次独立 Judge，`maxRetries=0`），耗时 9.41s，0 执行错误，0 工具调用；报告中记录的两处 `workspaceCwd` 均已核验清理（`exists=false`）。
- **逐 case 实测与预期对比**：
  - `recall-include/modular-pass`（`repeat 2/2` 全通过）：主模型两轮均输出 `INCLUDE_OK`；经 `$include: ../fixtures/expected-markers.json` 驱动的 `text-contains` 两轮均 `pass=true`（`+1`），经 `$include` 展开的外置 rubric `turn.0.judge.marker_present` 两轮均 `pass=true`（`+2`），`provision=plan:with-note`、`recall.file` 归属入口 `.recall.yaml`，实得 `rawScore=3`、`hardPass=true`（`hardPassCount=2/2`，与预期完全一致）。
  - `recall-include/expected-fail`（`repeat 2/2` 全按预期失败）：主模型两轮均输出 `INCLUDE_MISSING`；`text-contains` 两轮均 `pass=false`（`-1`），`turn.0.judge.marker_present` 两轮均 `pass=false`（`-1`），`provision=none`、`recall.file` 归属入口 `.recall.yaml`，实得 `rawScore=-2`、`hardPass=false`（`hardPassCount=0/2`，与预期完全一致）。
- **可得用量与证据位置**：JSON 报告记录末次 repeat 主调用原生 usage——`modular-pass` 为 input 449 / output 34 / total 483 tokens，`expected-fail` 为 input 70 / cacheRead 384 / output 6 / total 460 tokens（合计 943 tokens；首轮 repeat 主调用与 4 次独立 Judge 会话 usage 未由报告汇总，未取得供应商账单金额）；本地报告位于 `.tmp/recall-include-live-r2/`（`.tmp/` 不入库）。
- **结论**：本轮复验已通过正反成对、两轮重复的真实模型严格验收；后续若再执行仍须单次显式授权。

### 首轮实测记录：2026-12-09（历史记录：因 `<Sample>` 包装拒答未通过，已由第二轮复验收口）

本次经用户授权，在代码/考卷版本 `3a85117`（基线提交 + 工作区未提交的 `$include` 实现与本考卷快照）上，使用已批准的单一实时 target、`repeat=1`、`effects: none`，经上述精确入口直跑公开 Recall CLI：

- **框架接线核验**：`$include` 展开、root 共享底座、`resources` 拼接与 `provision` 归因（`plan:with-note` / `none`）、外置 `.md` prompt 与 rubric 传递、独立 Judge 会话以及两个隔离 sandbox 的清理均全部真实走通，0 执行错误，零工具调用。
- **逐 case 实测与预期对比**：
  - `recall-include/expected-fail`：主模型输出 `INCLUDE_MISSING`，机械断言 `false`（`-1`）、Judge 裁定 `false`（`-1`），实得 `rawScore=-2`、`hardPass=false`（与预期完全一致）；主调用原生 usage：prompt 468 / completion 21 / total 489 tokens。
  - `recall-include/modular-pass`：主模型将外置 `pass-task.md` 中的 `<Sample>INCLUDE_OK</Sample>` 误判为提示注入而拒答，导致机械断言 `false`（`-1`）、Judge 裁定 `false`（`-1`），实得 `rawScore=-2`、`hardPass=false`（偏离预期 `+3 / true`，**严格验收未通过**）；主调用原生 usage：prompt 467 / completion 133 / total 600 tokens。
- **用量与证据位置**：2 次主调用原生 usage 合计 1089 tokens（Judge 独立会话原生 usage 未由报告汇总，未取得供应商实际账单金额）；本地报告位于 `.tmp/recall-include-live/`（`.tmp/` 不入库）。
- **结论与下一步**：首轮验证已证实 `$include` 真实宿主/provider 链路工作正常，但因 `pass-task.md` 的 `<Sample>` 包装触发模型拒答，严格正向/负向成对验收**尚未收口**；需去掉 `<Sample>` 包装改用直白输出指令并另行获得复验授权后再跑一次 4 次逻辑调用复验。
