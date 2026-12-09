---
title: "测试分层规范"
type: spec
status: active
tags: [spec, testing]
---

# 测试分层规范

本规范统一全仓所有 `*test*` 文件的命名、位置和默认回归范围。核心判断只有两个：**验证对象是否为真实宿主 CLI**，以及**是否会访问真实 provider 并消耗 token**；不是按是否起子进程分类。

规则按 x-agent-suite 的包结构、执行代价和领域中立边界制定。

## 两个验证层 + 一个风险修饰

| 层级           | 判定标准                                                                   | 文件名              | 默认命令         | 进入 `pnpm check` |
| -------------- | -------------------------------------------------------------------------- | ------------------- | ---------------- | ----------------- |
| 单元测试       | 纯 fake、进程内组件、loopback 假端点、通用测试子进程；不拉真实宿主 CLI     | `*.test.ts`         | `pnpm test`      | 是                |
| 集成测试       | 拉起真实宿主 CLI，以 sandbox + 假端点验证 harness/真实宿主路径，零 token   | `*.ittest.ts`       | `pnpm ittest`    | 是                |
| token 风险车道 | live 模式访问真实 provider，产生真实 token、费用或账号风险；是 ittest 子集 | `*.token.ittest.ts` | `ittest:token:*` | 否                |

“起子进程”不是升级集成测试的条件。例如 `JsonlProcess`、通用 Node 测试 CLI、loopback HTTP server 和合成 TUI/PTY 都可以是 `*.test.ts`；只有替换为消费者注册的真实宿主 CLI 后，才成为 `*.ittest.ts`。

## 位置

- 包单元测试：`packages/<package>/tests/*.test.ts`。
- 仓库脚本契约测试：`scripts/tests/*.test.ts`。
- 真实宿主集成测试：`packages/<package>/tests/*.ittest.ts` 或 `examples/tutorial/*.ittest.ts`；默认 runner 打平发现各包 tests 与教程目录顶层文件。
- token 测试默认可以与普通 ittest 平铺为 `packages/<package>/tests/<name>.token.ittest.ts`，便于按包和文件名全局观察。用例较多或需要权限/责任分组时，可选用 `tests/token/` 子目录；目录不是安全边界。
- 教程可执行验证：仍按同一判定表命名；token 例可平铺在 `examples/tutorial/`，辅助模块可以使用普通 `*.ts`。
- 声明式场景仓：`integrations/itrepos/<name>/.recall.yaml`，由 Recall 自身执行与判定，不新增 `*.ittest.ts` 包装；真实 token 入口精确指向考卷，仍不进入默认回归。

## 命令与默认回归

```bash
pnpm test   # 单元测试：纯 fake / loopback / 通用测试进程
pnpm ittest  # 集成测试：真实宿主 + 假端点，仍为零 token
pnpm check  # boundary + typecheck + test + ittest
```

`*.token.ittest.ts` 不进 `pnpm test`、`pnpm ittest`、`pnpm check` 任何默认回归。`pnpm ittest` 通过 `scripts/run-ittests.ts` 按完整后缀排除 token 文件，安全性不依赖目录形状。每个 token 集合必须增加精确指向单文件或明确 allowlist 的 `ittest:token:*` 脚本；当前教程入口为 `pnpm ittest:token:tutorial` 与 `pnpm ittest:token:pi-pty`，Judge 入口为 `pnpm ittest:token:judge`（均精确指向单个 token 文件）。

PTY、headless、sandbox 是机制，smoke 是抽样范围，contract 是验证目的：这些词可以出现在文件 stem、测试标题和 catalog，但不形成新的终止后缀。为何不继续细分，见[测试文件命名调研](../research/test-file-naming-taxonomy.md)。

## 临时 Client 真实 Live 验证

术语定义以根目录 [`CONTEXT.md`](../../CONTEXT.md#live-与执行风险) 的**临时 Client 真实 Live 验证（`ephemeral-client live`）**为锚。

判定测试车道时，live 配置、Client 生命周期和 live 审批都不是独立依据；实际访问真实 provider 才进入 token 风险车道。`ephemeral-client live` 使用 `*.token.ittest.ts` 和显式 `ittest:token:*` 入口，不新增 live 测试后缀。

该验证只证明这份配置能驱动新建 Client 完成该 Client 的真实执行路径，不自动证明其他 Client、direct/borrowed 模式或长期运行实例已通过。

## Recall 显式执行验证

`packages/recall/tests/effects.test.ts`、`compile.test.ts`、`discovery.test.ts` 与 `recall.test.ts` 都属于单元测试：临时 live YAML、合成 TargetTags、fake transport 和 MockDriver 不访问真实 provider，也不读取真实 home 配置。它们覆盖无参数拒绝、carrier 多 default、provider/model 过滤、默认无 effects、文件内 plans/context 继承覆盖、inline 权限、direct/borrowed、ephemeral-client Adapter、live 审批、资源清理和报告归因，进入 `pnpm test` 与 `pnpm check`。`packages/llm-fixture/tests/live-config-carriers.test.ts` 另行覆盖 kind 缺省 cli、clientRef、channelsFrom、非法引用与 target 归因。

`packages/recall/tests/registry.test.ts`、`criterion-assembly.test.ts` 与 `recall-assembly.test.ts` 同属零 token 单元测试：registry 校验覆盖静态判据与通用工厂混合注册的加载期形状把关；装配测试用合成 registry/scenarios/execution 验证引用键存在性、每 target 一次、形状校验与安全错误包装；CLI 装配路径用合成 registry + fake profile driver 验证装配早于主 Driver、repeat/case 复用闭包与批准同源到达。

AI 断言完整场景以 [`docs/spec/recall/recall-judge-dsl.md`](./recall/recall-judge-dsl.md) 与 [`docs/spec/recall/recall-turn-assertion.md`](./recall/recall-turn-assertion.md) 为准：使用 turn/case 级 expect、内置 Judge 与注册机械判据，验证各评价点文本、当前轮先于下一次 send、完整归因、独立得分和跨轮求和。覆盖可选 score 的默认 hit=1／miss=-1、命中加 3、miss 默认扣 1、显式 miss=0、五项机械检查失败一项扣 1／两项扣 2、混合求和及正总分仍不掩盖失败；全部断言通过测试才通过。裁定缺项、机械结果畸形与整体不可评测仍报评测错误，错误后不再发送后续轮次。`packages/recall/tests/recall-turn-assertion.test.ts` 经官方 CLI 覆盖线性逐轮调用顺序、turn/case 同时评价与错误收口，`packages/runner/tests/run-scenario.test.ts` 覆盖即时调度和部分 session；均为零 token 单元测试。decision、评分维度、阈值、否决、归一分、缺席映射及树状执行不在本轮默认验收范围。

机械可选分值以 [Recall 断言计分](./recall/recall-scoring.md) 为准。`packages/recall/tests/recall-mechanical-scoring.test.ts` 使用真实文本检查的合成插件，经官方 CLI 覆盖六种 score 配置及负/正小数、turn/case 计分、repeat 独立、resolver 预检缓存与未 opt-in 的默认贡献；不调用 Judge 或真实 provider。`packages/assertions/tests/score.test.ts` 与 `packages/recall/tests/recall-judge-schema.test.ts` 另行验证非法 rejected Promise 立即按定义错误拒绝、CLI=2、零主执行与异步异常不泄漏；不将异步 resolver 扶正为合法协议。

`packages/recall/tests/execution-resolution.test.ts` 与 `execution-params.test.ts` 用合成 catalog/registry 覆盖执行实现唯一选择、live 审批语义与执行参数归一，不创建 Driver、零 provider 请求。

`packages/recall/tests/resource-install-schema.test.ts` 与 `resource-install-materialize.test.ts` 使用临时文件和隔离工作区，验证 install 的默认兼容、显式启停、destination 条件必填与禁用互斥、禁用项不读取来源、目标路径约束及安装现场无残留。它们属于零 token 单元测试，不运行原生安装器、不启动真实宿主。

`scripts/tests/itrepos-resources.test.ts` 读取场景仓实际考卷，在临时安装布局与沙箱中验证已安装、显式禁用、替代项目位置、考卷不泄漏和脚本 JSON 效果；执行通用 Node 脚本仍归单元测试，不证明真实宿主的发现与触发。

`packages/llm-fixture/tests/target-tags-home.test.ts` 使用临时 home 覆盖公共实例、home 私有全局实例与 live overlay 的合并顺序，并验证后续 `live.allowed` 不会放松此前的 `review-required`；生产默认 home 与测试注入 home 分离。

`scripts/tests/target-tags-artifact.test.ts` 同样为源码态和模拟安装态的每次加载注入临时空 home，验证公共资源定位、显式路径优先级、缺失资源错误及 Judge 准入。自定义词典不应受开发者 home 私有实例影响，也不应为通过测试而跳过生产加载器的私有实例校验。

真实 Recall live 调用会消耗 token，只能在显式选择渠道、已有 live 配置和 `--approve-live`（策略为 review-required 时）下执行。`pnpm ittest:token:cedar --carrier pi --approve-live` 精确运行场景仓的 `.recall.yaml`，复用 CLI 而非包装另一层驱动；脚本未提供渠道时失败，不发出请求。计费分类在 borrowed 测试阶段暂不设为条件，live 策略检查继续执行。不得以 fake transport 或 MockDriver 的成功推断真实 direct/borrowed/ephemeral-client 已获 live 验证。

`pnpm ittest:token:recall-scoring` 精确运行 [评分合成考卷](../../integrations/itrepos/recall-scoring/README.md)，须显式提供 registry、唯一已批准 target 与本次 live 批准；不内置渠道，不展开多个默认模型。它用两个 case 验证真实机械/AI 混合评分和正总分仍 FAIL，成功路径五次逻辑模型调用，Judge 零重试、repeat=1；`scripts/tests/recall-scoring-token-config.test.ts` 只校验入口、调用预算与配置编译，不访问真实 provider。

机械作者示例独立保存在 `integrations/itrepos/recall-scoring/mechanical/.recall.yaml`，覆盖六种配置各自的命中/未命中，共 12 个 case。`scripts/tests/itrepos-scoring-config.test.ts` 读取真实考卷和消费者判据，经官方 CLI + fake transport 核对全部标准分、贡献、总分与 hardPass，属于零 token 单元测试；另检验精确入口与集成索引。`pnpm ittest:token:recall-scoring-mechanical` 仅在另行显式批准后调用真实模型，repeat=1 的成功路径为 12 次主执行、无 Judge；不扩展上述两 case 考卷或混同其已取得的真实 token 证据。

`pnpm ittest:token:cedar-skill --carrier pi --approve-live` 精确运行 Skill 自带考卷，显式引用 `use:skill-readonly` 权限。

`pnpm ittest:token:evidence --carrier pi --approve-live` 精确运行 `integrations/itrepos/evidence/.recall.yaml`，显式引用 `use:evidence-readonly`；正向 case 验证检索、实读与引用，反向 case 验证无目标访问痕迹。零 token 配置回归为 `scripts/tests/itrepos-evidence-config.test.ts`。
安装由操作者按该仓 README 在测试前完成，默认回归不执行安装或真实模型调用。
源仓的安装入口是软链，隔离现场按现有资源契约读取其内容并生成实体快照；该验证不证明宿主在原仓中的软链遍历行为。

`pnpm ittest:token:cedar-script --carrier pi --approve-live` 运行带脚本的 Skill 考卷；原生命令事件证明调用，清理前采集的真实文件内容证明效果。
默认工具策略仍关闭写入；只有本次显式 `use:skill-script` 配置才放行受限 Node 命令，不进入默认回归。

### Recall 新增行为的收口标准

修改 Recall 对外行为时，设计与实施计划须同时定义默认零 token 回归和经授权的真实 token 验收。`pnpm check` 是默认回归门槛，不包含 token 级验证，不能单独作为功能完整验收结论。

| 项目       | 完整验收要求                                                                                                                                                                                                                                                 |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 入口与场景 | 从实际落盘 YAML 经公开 Recall CLI 执行，使用真实 provider，不绕过装配直调内部函数。作者可声明的新能力优先扩展 `integrations/itrepos/` 现有考卷，无法清晰承载时新增场景；同步 README、必要素材、预期结果、精确 `ittest:token:*` 入口及默认零 token 配置回归。 |
| 改动对应性 | 本次运行必须实际经过受改动影响的执行路径；fake、单独 YAML 解析成功、没有覆盖新行为的历史 token 记录均不能替代本次证据。                                                                                                                                      |
| 结果判定   | 逐项核对预期 PASS/FAIL、`hardPass`、有效贡献、`rawScore` 与报告；若涉及顺序、短路或调用成本，还须核对实际调用记录和未执行路径。CLI 退出 0 不等于行为通过。                                                                                                   |
| 正反样本   | 用例同时包含应通过和应失败的内容。预期 FAIL 的样本正确失败也属于验收通过，不要求全部 case PASS；错误、skip 或缺少证据不等于预期内容失败。                                                                                                                    |
| 风险与边界 | 错误注入、取消、清理等确定性矩阵继续由零 token 回归完整覆盖；不为增加 token 覆盖实施真实越权、访问禁止资源或其他危险操作。                                                                                                                                   |
| 证据留存   | 场景 README 记录脱敏命令、代码/考卷版本、限定目标与模式、预期和实测、实际调用量、可得的 token/费用用量及脱敏证据位置；不可得的用量明确标注，不编造。私密原始日志、凭据与未脱敏报告不入库。                                                                   |

执行前须取得本次目标、数据/权限范围、主执行及 Judge 最大调用数、repeat/重试与费用上限授权，并遵守下方 token 级安全门；本验收要求本身不构成真实调用授权。未获授权、缺少条件或 skip 时保持“真实验收待完成”，即使实现和默认回归已通过也不得宣称功能完整验收。token 调用继续只走精确的显式入口，不加入 `pnpm test`、`pnpm ittest` 或 `pnpm check`。

组合计分的默认配置回归为 `pnpm exec tsx --test scripts/tests/recall-composition-config.test.ts`，公开考卷位于 `integrations/itrepos/recall-scoring/composition/`；精确真实验收入口为 `pnpm ittest:token:recall-composition-scoring`。repeat=2 的合成预期路径最多 4 次主 send + 32 次 Judge、零重试，执行前须单独批准该 36 次逻辑调用预算及费用；当前真实验收待完成。

`$include` 模块化考卷的默认零 token 回归为 `packages/recall/tests/recall-include.test.ts`、`packages/recall/tests/recall-include-errors.test.ts`、`packages/recall/tests/recall-include-provenance.test.ts` 与 `scripts/tests/recall-include-config.test.ts`，公开合成考卷位于 `integrations/itrepos/recall-include/`；精确真实验收入口为 `pnpm ittest:token:recall-include`（2026-12-09 已在授权下完成 `repeat=2` 真实 token 严格验收，实测台账见 [recall-include 示例 README](../../integrations/itrepos/recall-include/README.md)；后续再跑仍须单次授权）。

真实 token 接线验证只证明已覆盖的目标、模式和路径工作，不自动证明 Judge 语义准确率或模型稳定性；质量校准与重复采样须另列目标、验收指标和成本。仅文档、注释、不改变行为的修改及仅设计阶段不强制真实调用；设计交付须列清后续实现所需的 token 验收与场景产物。

## token 级安全门

token 测试必须同时满足：

1. live 配置经 `.env.e2e.yaml` 发现链读取（repo 根 > `~/` > `~/.config/x-agent-suite/`，见 [llm-fixture 规范](./llm-fixture.md)）；repo 内文件由 `.env*` 规则忽略，禁止提交。
2. 命令必须显式运行，测试本身还要检查单次授权开关；缺配置、缺凭据或缺宿主时显式 skip。
3. 使用专用 API key、企业凭据或专用测试账号，限制费用、token、并发、速率和总超时。
4. 创建最小权限、可丢弃的 sandbox，并在成功、失败和 skip 路径清理现场。
5. 所有错误、skip 原因和报告在输出前经过 `redactLiveSecrets`。
6. 若借用本机真实宿主登录态，必须在测试头和运行命令旁明确标出账号与条款风险，不得作为默认 fallback。

## 教程文件如何分类

| 教程机制                                  | 分类依据                      | 后缀                |
| ----------------------------------------- | ----------------------------- | ------------------- |
| Mock、checks、report、matrix              | 纯内存/文件输出               | `*.test.ts`         |
| Sandbox + 通用 JSONL 子进程               | 通用测试进程，不是真实宿主    | `*.test.ts`         |
| FakeProviderBackend loopback              | 假端点、零 token              | `*.test.ts`         |
| 合成 headless profile / 合成 TUI PTY      | 通用测试宿主、零 token        | `*.test.ts`         |
| 消费者注册的真实 headless/TUI 宿主 + fake | 验证真实宿主 CLI 路径         | `*.ittest.ts`       |
| 真实 provider 对照                        | 真实请求、token/费用/账号风险 | `*.token.ittest.ts` |

这意味着教程示例不能用无语义的可执行文件名绕开测试分层；详细教程、recipe catalog、支持矩阵和命令必须链接到同一个分层后的测试文件。
