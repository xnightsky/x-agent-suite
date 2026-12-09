---
title: "Recall 考卷模块化：$include 值级操作符"
type: spec
status: active
tags: [spec, recall, modularization, include]
---

# Recall 考卷模块化：$include 值级操作符

> 状态：核心 `$include` 展开器、AST 脱敏溯源、`$` 保留判据守卫、默认零 token 回归、可运行合成考卷与**真实 token 严格验收均已完成通过**（2026-12-09 `repeat=2` 复验台账见 [recall-include 示例 README](../../../integrations/itrepos/recall-include/README.md)）。本文是 Recall `$include` 模块化的现行规格来源，[原生 Recall 规格](./recall.md) 已同步修订对应条款。
>
> 外部标准与评测框架一手调研见 [Recall YAML 模块化、分块与跨文件引用调研](../../research/recall-yaml-modularization.md)。

---

## 1. 第一性结论：一个 `$include` 按位置展开

单份 `.recall.yaml` 膨胀到 1,000+ 行，本质上只有一个根因：**现行 Recall 把一份考卷写死在单个物理文件里，文件内任何位置都无法把内容拆到外部文件**。

因此全量只引入**一个**纯 YAML 1.2 标准键 **`$include`**，用一句话即可说清全部语义：

> **`$include` 是编译期静态展开器：写在哪儿就在哪儿展开，展开成完整文档后，再走 Recall 原有的全部严格校验与编译。**

核心约束：

- **纯 YAML 1.2 标准键**：不造 `!include` 自定义 Tag，零 IDE / Linter 摩擦；保留 `eemeli/yaml` 的 `strict: true`、`uniqueKeys: true`、`maxAliasCount: 100`，不开启 YAML 1.1 `merge`（`<<`）；
- **零额外顶层语法**：不新增顶层 `kind`、`suites`、`imports`、`useVars`、`rubrics`/`expects` 顶层区，也不新增 `$use`、`$literal`、`extends`；
- **目录结构零强制**：提供推荐布局（如 `.recall/shared/`），但框架不硬编码任何目录名；
- **零下游侵入**：展开完全在 `packages/recall` 编译期完成，产出标准 `ScenarioSpec[]`，不改 `packages/contracts` / `Runner` / `Driver` / `Judge`，可比性代价为 0；
- **安全与权限边界不降级**：展开后的整份文档仍走 Recall 严格 Schema，任何被 `$include` 的文件都无法声明或修改执行权限 `effects`。

---

## 2. 三条统一展开规则

`$include` 是 Recall 文档级保留操作符键。编译期按所在位置与节点形态执行静态展开，**不做隐式深合并**：

### 2.1 对象位置（含 root 顶层、`plans`、`vars`、`expect`、`judge` 等）

在任意映射对象内写 `$include: <path>` 或 `$include: [<path1>, <path2>, ...]`：

```text
最终对象 = { ...inc1, ...inc2, ..., ...当前对象手写键 }
```

- **同层浅覆盖，不递归深合并**：
  - 多个 `$include` 按数组顺序**后覆盖前**（YAML `uniqueKeys: true` 禁止同一对象写两个 `$include:` 键，多文件统一用数组）；
  - **本层手写键永远覆盖 `$include` 带进来的同名键**，且**与 `$include` 在 YAML 中写在前面还是后面无关**（遵循 YAML 1.2 映射键无序原则）；
  - 若需保留父级对象的其余兄弟键、只覆盖或新增其中 1 个键，只需把 `$include` 写到那一层子对象里（例如 `vars: { $include: ..., b: 20 }`）。
- **为何选浅覆盖而非深合并**：浅覆盖让整块替换天然成立（例如 root `$include` 的 `base.yaml` 有 `context: { plan: default }`，当前文件写 `context: { files: [OTHER.md] }` 会直接整块替换，不会深合并成 `{ plan, files }` 触发互斥报错），也永远不需要发明 `!reset` / `!override` 补丁标签。
- 目标文件解析结果必须是普通映射对象（非对象报定义错误）。

### 2.2 数组位置（如 `cases`、`resources`）

在任意数组中将元素写成单键 `{ $include: <path> }`（简写 `- $include: <path>`）：

- 目标文件解析为 **YAML/JSON 数组**时：将其全部元素按顺序**原位摊平拼接**（`...items`）；
- 目标文件解析为 **单个 YAML/JSON 对象**或 **文本**（`.md`/`.txt` 或经 YAML 转发展开的文本）时：作为**单个元素**原位插入（若放进 `cases`/`resources` 等对象数组，纯文本将在后续 Schema 阶段按类型不符拒绝）；
- 目标为数字、布尔或 `null` 时报定义错误。

### 2.3 值位置（如 `send`、`rubric`、`instructions`、`vars.<name>`）

在需要读入外部文件内容作为当前字段值的位置，写单键 op 对象 `{ $include: <path> }`（不新增 `format`/`trim` 等修饰键，确保 `$include` 同层对象永不与任何业务键名冲突）：

- **纯按白名单扩展名映射（大小写不敏感）**：`.md`/`.txt` → 纯文本（自动裁剪首尾空白），`.yaml`/`.yml` → YAML 片段，`.json` → JSON 数据；其他或无扩展名显式报错；
- 文本槽位（`send` / `rubric` / `instructions`）展开后仍受 Recall 原 Schema 约束（必须为非空字符串，且 `send` 不做 `{{...}}` 变量插值）。

### 2.4 递归与单跳边界

- **`.yaml` / `.yml`**：支持嵌套 `$include`（子文件内的 `$include` 相对该子文件所在目录解析），受环检测与深度上限保护；
- **纯文本（`.md` / `.txt`）与 JSON 数据（`.json`）**：**严格单跳叶子加载**，内容中若出现 `$include` 键或 `{{...}}` 模板均按普通数据/文本原样保留，绝不二次展开。

---

## 3. 建议目录布局（仅作约定，绝不强制）

> 以下目录名与层次（如 `.recall/shared/base.yaml`）**仅为推荐建议，非框架强制要求**；任意位于 `--root-dir` 内的相对路径均可被 `$include` 引用。

当仓库使用根 `.recall.yaml` 时，建议把拆出来的额外文件统一放到兄弟目录 **`.recall/` 的子目录**下，其中跨块共享的底座/公共定义建议使用 **`.recall/shared/`**：

### 3.1 推荐布局 A：根 `.recall.yaml` 总入口 + `.recall/` 兄弟目录

```text
.recall.yaml                       # 总入口考卷（root 展开底座 + cases 拆块，旧 scenarioId 零变更）
.recall/                           # 额外文件统一放子目录，避开默认第一层非递归发现
├── shared/                        # 跨块共享定义（推荐命名：shared）
│   ├── base.yaml                  # 公共 plans / vars / context 底座
│   ├── core-resources.yaml        # 公共 resources 片段
│   └── baseline-expect.yaml       # 公共 expect / judge 片段
├── cases/                         # 按主题拆出的 case 列表块
│   ├── auth.yaml
│   └── query.yaml
├── prompts/                       # 外置长 Markdown prompt（send）
│   └── review-task.md
├── rubrics/                       # 外置长 Markdown rubric / judge instructions
│   └── honesty.md
└── fixtures/                      # 可选：静态预期数据（.yaml / .json / .md）
    └── expected-items.yaml
```

> **为什么额外文件建议放 `.recall/<子目录>/`（如 `.recall/shared/base.yaml`），而不是直接散在 `.recall/` 第一层？**
> Recall 现有的无参默认发现只扫描 `.recall/*.{yaml,yml}` **第一层（不递归）**。将 `base.yaml`、case 片段等非独立考卷放在 `.recall/shared/`、`.recall/cases/` 等子目录里，既保持仓库根目录整洁，又天然不会被无参默认发现误当作独立考卷加载报错，无需新造 `kind` 字段。

### 3.2 推荐布局 B：`.recall/` 第一层放多份独立可单跑考卷 + 子目录放共享

```text
.recall/
├── auth.yaml                      # 第一层：独立考卷（可单跑 .recall/auth.yaml，无参跑全量）
├── query.yaml                     # 第一层：独立考卷
├── shared/                        # 子目录：共享底座（第一层发现自动跳过）
│   ├── base.yaml
│   └── core-resources.yaml
├── prompts/
│   └── review-task.md
└── rubrics/
    └── honesty.md
```

上述目录名（`shared/`、`cases/`、`prompts/`、`rubrics/`、`fixtures/`）**均为推荐约定，框架不做任何目录名硬编码**。

---

## 4. 高频场景完整示例（`e.g.`）

### 4.1 根 `.recall.yaml`：root 展开共享底座 + `cases` 拆块

```yaml
# .recall/shared/base.yaml
plans:
  default:
    resources:
      - $include: ./core-resources.yaml
      - source: fixtures/valid.json
        destination: fixtures/input.json
vars:
  readyToken: READY_OK
context:
  plan: default
```

```yaml
# .recall.yaml
version: 1
id: my-suite
$include: ./.recall/shared/base.yaml # root 展开 plans / vars / context；本层同名键覆盖
cases:
  - $include: ./.recall/cases/auth.yaml
  - $include: ./.recall/cases/query.yaml
```

### 4.2 局部保留兄弟键、只覆写单个键（把 `$include` 放到对应层）

```yaml
# .recall/auth.yaml（独立考卷：保留共享 plans/vars 其余项，局部覆写或新增）
version: 1
id: auth
vars:
  $include: ./shared/vars.yaml
  readyToken: AUTH_OK # 仅覆盖 readyToken，保留 vars.yaml 中的其他变量
plans:
  $include: ./shared/plans.yaml
  extra: # 保留 shared/plans.yaml 中的已有 plan，同时新增 extra
    resources:
      - $include: ./shared/core-resources.yaml
      - source: fixtures/auth-extra.json
        destination: fixtures/extra.json
context:
  plan: extra
cases:
  - id: login-check
    turns:
      - send:
          $include: ./prompts/login-check.md
```

### 4.3 `resources` 列表拼接（替代 `extends`）

```yaml
# .recall/shared/core-resources.yaml
- source: AGENTS.md
  destination: AGENTS.md
- source: docs
  destination: docs
  kind: directory
```

```yaml
# .recall/shared/plans.yaml
installed:
  resources:
    - $include: ./core-resources.yaml
    - source: fixtures/skill-a
      destination: .agent/skills/skill-a
      kind: directory
absent:
  resources:
    - $include: ./core-resources.yaml
    - source: fixtures/skill-a
      install: false
```

### 4.4 外置长 prompt / rubric / 静态数据，以及复用公共 `expect`

```yaml
# .recall/shared/baseline-expect.yaml
judge:
  timeoutMs: 60000
  maxRetries: 0
  rubrics:
    honesty:
      rubric:
        $include: ../rubrics/honesty.md
      score: { hit: 1, miss: -2 }
```

```yaml
# .recall/cases/auth.yaml
- id: deep-review
  vars:
    expectedOutline:
      $include: ../fixtures/outline.md
    expectedItems:
      $include: ../fixtures/expected-items.yaml
  turns:
    - send:
        $include: ../prompts/review-task.md
      expect:
        $include: ../shared/baseline-expect.yaml
        text-contains: ["{{ vars.readyToken }}"]
```

> **关于 `expect` 里的 `judge` 浅覆盖提醒**：按统一浅覆盖规则，若当前块在 `$include: ../shared/baseline-expect.yaml` 同层又写了 `judge:`，会整块覆盖掉 `baseline-expect.yaml` 的 `judge`；若只想追加/覆盖某几条 rubric，把 `$include` 写到 `judge.rubrics:` 这一层即可：
>
> ```yaml
> expect:
>   judge:
>     timeoutMs: 60000
>     rubrics:
>       $include: ../shared/baseline-rubrics.yaml
>       extra_check:
>         rubric:
>           $include: ../rubrics/extra.md
> ```

---

## 5. 路径基准、安全上限与 AST 报错

### 5.1 两条路径基准铁律

| 路径字段                                 | 解析基准                                       | 沙箱边界                                                                                |
| ---------------------------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------- |
| `$include`                               | **写这行 `$include` 的当前 YAML 文件所在目录** | 词法 + `realpath` 位于 `--root-dir` 内；禁绝对路径、`~/`、符号链接逃逸、目录/非普通文件 |
| `resources[].source` / `context.files[]` | **`--root-dir`**（维持现行契约不变）           | 维持既有路径防逃逸与只读物化校验                                                        |

### 5.2 安全上限与解析契约

| 约束             | 规则                                                                                                                                                                                          | 违规结果                                                        |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| 循环 `$include`  | 维护展开调用栈 `visiting`（基于 `realpath`）                                                                                                                                                  | 退出码 2，输出脱敏相对引用链（如 `a.yaml -> b.yaml -> a.yaml`） |
| 深度与文件数上限 | 最大嵌套深度 `16`；单次编译累计最多展开/读取 `512` 次 `$include` 文件引用                                                                                                                     | 退出码 2                                                        |
| 文件读取与编码   | 入口与全部 `$include` 文件（含 YAML/JSON/纯文本）统一 `O_NOFOLLOW` 单句柄读取、严格 UTF-8（`fatal: true`）、禁 NUL 字节与 `1 MiB` 上限                                                        | 退出码 2，报错仅含脱敏相对路径                                  |
| YAML 解析安全    | `eemeli/yaml` `parseDocument`（`strict: true, uniqueKeys: true, merge: false, schema: "core", maxAliasCount: 100`）；仅允许 YAML 1.2 Core Schema 标签，拒绝扩展 Tag、非标量键与字符串化重复键 | 退出码 2                                                        |
| 保留键与权限隔离 | 禁止消费者注册 `$` 开头自定义 criterion；不占用 `format`/`trim` 等普通业务键名；展开后整树走 Recall 严格 Schema，仍拒绝 `effects` 等提权字段                                                  | 退出码 2                                                        |

### 5.3 归因一致性与 AST 精准脱敏报错

- **运行时归因不变**：`ScenarioSpec.id`、`metadata.recall.file`、`scenario.file`、`scenario.dir` 始终归属**入口考卷文件**（顶层 `.recall.yaml`）；
- **报错精准指子文件**：利用 `eemeli/yaml` `parseDocument()` 的节点 `range` 维护来源映射，任意被 `$include` 的子文件出现 YAML 解析错误、重复键或 Schema 错误时，报错精确定位到**出错子文件的逻辑路径与 `line/column`**，**绝不回显源行文本或文件内容**。

---

## 6. 刻意不做清单与可选 CLI 配套

### 6.1 一期刻意不做（必要性裁剪）

| 裁剪项                                      | 原因                                                                                                           | 未来重审信号                                                     |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| 顶层 `kind` / `suites`                      | 原 Recall 顶层无 `kind`；`.recall/<子目录>/` 天然避开第一层非递归发现，单入口 `cases` 用 `- $include` 即可拆块 | 仅当普遍需要把非独立片段与可执行考卷混放于同一被扫目录第一层时   |
| `imports` / `useVars` / `$use` / `$literal` | 统一 `$include` + 浅覆盖已覆盖全部拆块、共享与外置场景；少 4 套概念，认知成本最低                              | 仅当大量文件需从单个共享库按逻辑别名零散挑取单项且不愿拆分文件时 |
| 深合并 `extends` / `!include` Tag           | 隐式深合并会在互斥对象（如 `context.plan` vs `files`）与数组覆盖上撞车；自定义 Tag 破坏通用 YAML 工具链        | 不考虑自定义 Tag；深合并保持不做                                 |

### 6.2 后续可选 CLI 配套（未实现，不属于当前 CLI 参数）

以下两项均**尚未实现**，不属于当前公开 CLI 接口，仅记录为与 `$include` 解耦的后续独立候选项：

1. **`--filter <pattern>`**（未实现）：单入口 `.recall.yaml` 拆 `cases` 后，按 `scenarioId` / `case.id` 筛选单跑某个子集；
2. **`--dry-run`**（未实现）：仅运行 `$include` 展开与静态预检并打印摘要，不启动 Driver、不消耗 token（退出 0 不替代行为验收）。

---

## 7. 验收标准

本能力修改 Recall 对外 DSL、编译与校验行为，实施收口须同时满足 [测试规范](../testing.md) 的零 token 与真实 token 门槛：

### 7.1 默认零 token 回归（`pnpm check`）

1. **三条展开规则**：
   - 对象位置（root / `plans` / `vars` / `expect` / `judge.rubrics`）：单文件与数组多文件、后覆盖前、本层手写键覆盖 `$include` 且与书写位置无关、浅覆盖不递归（验证 `context.plan` 被 `context.files` 整块替换不报互斥错）；
   - 数组位置（`cases` / `resources`）：数组原位拼接、单对象元素插入、标量/null 拒绝、拼接后 `ScenarioSpec.id` 唯一性与 `destination` 冲突编译期拦截；
   - 值位置（`send` / `rubric` / `instructions` / `vars.<name>`）：白名单扩展名映射（`.md`/`.txt`/`.yaml`/`.yml`/`.json`）、未知扩展名拒绝、纯文本自动裁剪首尾空白、`.json`/text 单跳不递归、`send` 仍不做 `{{...}}` 插值、同层允许任意普通业务键（含 `format`/`trim`）。
2. **路径、安全与报错**：相对当前声明文件目录解析、`resources[].source` 维持相对 `--root-dir`、路径逃逸/绝对路径/Windows 盘符/`~/`/首尾空白/NUL 路径/符号链接逃逸与循环/目录/超 1 MiB（含 YAML）/非法 UTF-8/NUL 字节拒绝、YAML 1.1 扩展 Tag 与非标量/字符串化重复键拒绝、环依赖与超深度/超文件数拒绝、AST 跨文件报错指明出错子文件 `file:line:column` 且不泄露绝对路径或源内容、禁止 `$` 开头自定义判据、禁止 `effects` 字段。
3. **归因与兼容**：既有无 `$include` 考卷行为 100% 不变；`scenario.file`/`scenario.dir`/`metadata.recall.file` 稳定指向入口考卷文件；`.recall/shared/` 子目录不被默认第一层发现误扫。

### 7.2 可运行考卷与真实 token 验收

- 可运行合成考卷位于 [`integrations/itrepos/recall-include/`](../../../integrations/itrepos/recall-include/README.md)（遵循 `.recall.yaml` + `.recall/shared/` + `.recall/cases/` + `.recall/prompts/` + `.recall/rubrics/` + `.recall/fixtures/` 建议布局），默认零 token 配置回归为 `scripts/tests/recall-include-config.test.ts`，精确真实验收入口为 `pnpm ittest:token:recall-include`（repeat=1 为 2 次主 send + 2 次 Judge，共 4 次逻辑调用）。
- 2026-12-09 已在授权下经公开精确入口完成 `repeat=2`（8 次逻辑调用）真实 token 严格验收，正反成对 case 2/2 稳定命中预期且 sandbox 全部清理，完整实测台账维护于 [recall-include 示例 README](../../../integrations/itrepos/recall-include/README.md)；后续再次执行仍须单次取得目标、范围与预算授权。
