---
title: "Recall YAML 模块化、分块与跨文件引用调研"
type: research
status: active
tags: [research, recall, yaml, modularization]
---

# Recall YAML 模块化、分块与跨文件引用调研

> 本文基于一手规范与官方文档，从 **YAML 语法/配置模块化标准** 与 **Agent 评测框架实践** 两个维度调研千行级声明式考卷的拆分与跨文件引用机制，并为每种业界机制附带具体配置示例（`e.g.`）。本文仅作设计决策依据，不构成现行契约；现行行为仍以 [原生 Recall 规格](../spec/recall/recall.md) 为准。

## 一、核心结论

1. **YAML 1.2.2 本身没有跨文件引用规范。** 锚点（`&`）与别名（`*`）严格限于单文档（连 `---` 多文档边界都无法跨越）；合并键 `<<` 已被 YAML 1.2 Core Schema 正式移除（本仓所用 `yaml@^2.9.0` 默认 `merge: false`）；`!include` / `!reference` 等自定义本地标签会破坏 JSON Schema、`vscode-yaml`、`yamllint` 与严格解析器。因此不能指望靠原生 YAML 语法跨文件复用，也**不应发明自定义 YAML Tag**。
2. **业界配置与评测标准已收敛出成熟范式，应直接借用而非另造概念。**
   - **目录结构零强制**：Promptfoo、AgentBench、Pydantic Evals 均不写死目录树；Recall 既有 `.recall/` 第一层非递归发现天然不会误扫子目录里的共享片段，因此无需强迫 `*/cases/*` 目录名，也无需为此新造顶层 `kind` 类型体系（Kustomize `Component` 模式留作未来必要时参考）。
   - **组合式 `include` 优于隐式深合并 `extends`**：Docker Compose 在已有 `extends` 的前提下于 2023 年专门新增顶层 `include`（独立子模型 + 相对路径跟声明文件 + 同名冲突显式报错），且 Compose 与 GitLab CI 均因 `extends` 隐式深合并与数组整段替换的矛盾，先后被迫引入 `!reset` / `!override` / `!reference` 自定义 Tag。
   - **结构化具名槽位与 op-value 优于任意节点 `$ref` 或裸 `file://` 前缀**：RFC 6901 JSON Pointer 与 `$ref` 在 JSON Reference（已过期草案）、JSON Schema 2020-12（并行 applicator）与 OpenAPI 3.1（白名单覆盖）之间语义分裂，Promptfoo（`#5901`）也证实通用 `$ref` 易与 JSON Schema 脱节；而 Promptfoo `file://` 字符串前缀虽能外置长 prompt/vars，但与字面字符串存在歧义。采用纯 YAML 1.2 的**唯一值级操作符（op-value：`{ $include: <path> }`）**按白名单扩展名映射即可同时覆盖分块、复用与长文本外置，免自定义 Tag、免占普通业务键名并保留严格 Schema。
   - **安全边界隔离与展开可见性**：借鉴 Azure Pipelines `extends` vs `include`（被引入的考卷数据片段绝不能越权声明或改写特权执行 `effects`）、Kustomize `LoadRestrictionsRootOnly`（禁止 `../` 与符号链接逃逸根目录）以及 Harbor `--print-config` / `--dry-run`（花真实 token 前检视展开结果）。
3. **现行 Recall 限制需要随规模演进松绑。** [recall.md](../spec/recall/recall.md) 早期为收口 MVP 明确禁止 `plans` 跨 YAML 引用与组合；当单份考卷突破 1,000+ 行时，该限制已不再适应真实维护成本。建议基于本文调研，以最小单原语方案落地 [Recall 考卷模块化：$include 值级操作符](../spec/recall/recall-modularization.md)。

---

## 二、维度一：YAML 1.2.2 规范与业界配置模块化标准

### 2.1 横向对比矩阵

| 机制                                               | 标准 / 来源                                  | 跨文件能力                                 | 列表 / 数组组合                                                                        | 冲突 / 合并模型                                                                            | IDE / Schema 友好度                                          | 安全 / 环 / 路径规则                                            |
| -------------------------------------------------- | -------------------------------------------- | ------------------------------------------ | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------ | --------------------------------------------------------------- |
| **YAML Anchors (`&`/`*`) + `<<`**                  | YAML 1.2.2 + YAML 1.1 Merge Key              | 无（严格单文档，不跨 `---`）               | 仅单文件内 `*alias` 引用；`<<` 不合并数组                                              | `<<` 浅合并；YAML 1.2 已移除                                                               | 原生语法高；`<<` 需开 1.1 兼容                               | `eemeli/yaml` 默认 `maxAliasCount: 100`                         |
| **JSON Pointer + `$ref` + `components`**           | RFC 6901 / JSON Schema 2020-12 / OpenAPI 3.1 | 支持（URI + `#/pointer`）                  | 无原生列表拼接（整节点引用）                                                           | 语义随规范分裂：JSON Ref 忽略同级键；OAS 3.1 Ref Object 禁任意覆盖；JSON Schema 为并行约束 | 中（校验数据实例时不自动解引用 `$ref`，需大量 `oneOf` 包装） | 规范无路径沙箱，需自实现环检测、深度上限与根目录防逃逸          |
| **Docker Compose `include`**                       | `compose-spec` `14-include.md`（2023）       | 支持（可递归）                             | 独立子项目，不跨文件拼列表                                                             | 独立加载后导入主模型；**同名资源冲突显式报错，绝不静默合并**                               | 高（纯标准顶层键）                                           | `project_directory` 默认指向被引入文件目录，避免相对路径漂移    |
| **Docker Compose `extends` + `x-*`**               | `compose-spec` `05/11/13`                    | `extends` 单服务跨文件；`x-*` 单文件惰性区 | 规则复杂，被迫新增 `!reset` / `!override` 标签                                         | 字段级合并；不继承 `depends_on` 等关联资源                                                 | 含自定义标签后退化                                           | 禁止循环 `extends`；路径相对**主文件**解析易错位                |
| **GitLab CI `include` + `extends` + `!reference`** | GitLab CI YAML 文档                          | 支持（`local` 等）                         | `include`/`extends` **不合并数组（整段替换）**，被迫发明 `!reference` 标签跨文件抽片段 | 反向深度合并 Hash；后加载覆盖前者；同名 Job 静默合并                                       | `include`/`extends` 高；`!reference` 低                      | 强制 150 层嵌套 include、11 层 extends、10 层 `!reference` 上限 |
| **Kustomize `resources` + `components`**           | Kustomize 官方规范                           | 支持                                       | 通过显式声明组合                                                                       | `Kustomization`（可执行入口）与 `Component`（**显式禁止独立运行**的复用片段）分离          | 高（`apiVersion`/`kind` 清晰区分）                           | 默认 `LoadRestrictionsRootOnly` 禁止 `../` 越出根目录           |
| **Azure Pipelines `extends` vs `include`**         | Azure Pipelines Templates 文档               | 支持（同仓/跨仓 `@ref`）                   | `include` 按位插入；`extends` 经强类型参数注入                                         | `include` 仅代码复用；`extends` 为控制反转安全边界                                         | 中~高                                                        | `extends` + 强类型参数防不可信业务 YAML 越权改写特权执行外框    |

### 2.2 各项标准细节与示例（`e.g.`）

#### A. YAML 1.2.2 Anchors / Multi-document 与 `eemeli/yaml`（`yaml@^2.9.0`）

- **规范事实**：YAML 1.2.2（§6.9.2、§7.1、§9.2）规定锚点严格限于单个文档且只能后向引用前文，不能跨 `---` 或跨文件；Alias 不能附带额外覆盖字段；YAML 1.2 Core Schema（§10.3）已移除 `<<` 合并键。
- **`eemeli/yaml` 行为**：默认 `strict: true`、`uniqueKeys: true`、`merge: false`（YAML 1.2 下把 `<<` 当普通字符串键）、`maxAliasCount: 100`（防 Billion Laughs 指数展开攻击）；`parseDocument()` 保留源码 `range` 供跨文件精准报错。

```yaml
# e.g. YAML 1.2.2 锚点作用域与 << 退化演示
defaults: &base_judge
  timeoutMs: 30000
  maxRetries: 0

case_a:
  judge: *base_judge # ✅ 同文档内整节点复用合法；但无法写 "*base_judge { maxRetries: 1 }"

case_b:
  <<: *base_judge # ⚠️ YAML 1.2 默认 merge: false：会被解析成字面键 "<<"，不会合并进 case_b！
  maxRetries: 1
---
# 第二个文档（即使在同一个物理文件里）
case_c:
  judge: *base_judge # ❌ YAML 1.2.2 规范错误：锚点不可跨越 --- 文档边界
```

#### B. 自定义本地 Tag（`!include` / `!reference` / `!reset`）

- **规范事实**：YAML 1.2.2 §6.8.2.1 允许 `!tag` 作为应用私有本地标签，但 JSON Schema 无 Tag 模型，`vscode-yaml` / `yaml-language-server` 默认报 _Unknown tag_，`pre-commit` 的 `check-yaml`（PyYAML `SafeLoader`）直接失败，`eemeli/yaml` 默认报 `TAG_RESOLVE_FAILED` 警告。

```yaml
# e.g. 自定义本地 Tag 的工具链摩擦
cases:
  - id: sample
    turns:
      - send: !include ./prompts/task.md # ❌ vscode-yaml / yamllint / check-yaml 均默认报错
```

#### C. JSON Pointer（RFC 6901）+ OpenAPI 3.1 `components` + `$ref`

- **规范事实**：RFC 6901 定义 `#/a/b` 指针（`~1` 解码为 `/`、`~0` 解码为 `~`）。OpenAPI 3.1 的 `components` 是声明即惰性、仅在被引用时生效的复用库；其 `Reference Object`（§4.8.23）明确规定**除白名单字段 `summary`/`description` 外，其他同级属性必须忽略**（刻意与 JSON Schema 2020-12 并行 applicator 语义区分）。

```yaml
# e.g. OpenAPI 3.1 components（惰性库）+ Reference Object 白名单覆盖
components:
  schemas:
    ErrorBody:
      type: object
      properties:
        code: { type: string }

paths:
  /items:
    get:
      responses:
        "400":
          $ref: "./shared.yaml#/components/responses/BadRequest"
          description: "仅允许白名单同级字段覆盖，拒绝任意隐式深合并"
```

#### D. Docker Compose：`include`（2023 新增）vs `extends` + `x-*`

- **规范事实**：Compose 早期只有服务级 `extends` 与 `-f` 合并，但因 `extends` 不继承 `depends_on`/关联资源、相对路径跟**父文件**走，且深合并无法表达“清空/整段替换”被迫引入 `!reset` / `!override` 标签，2023 年 Compose v2.20 正式新增顶层 `include`——被引入文件作为独立子模型加载，相对路径默认跟**被引入文件目录**走，**同名资源冲突直接报错，绝不静默合并**。

```yaml
# e.g. Docker Compose 顶层 include（推荐的模块边界：路径自治 + 冲突报错）
include:
  - path: ./shared/db-compose.yaml
    project_directory: ./shared # 默认即为被引入文件所在目录

services:
  app:
    image: my-app:latest
    depends_on: [db] # 若此处也声明同名 db 服务，Compose 直接冲突报错，不静默合并
```

```yaml
# e.g. Docker Compose 旧式 extends + x-* + !reset（深合并复杂度外溢的反面教材）
x-common-env: &common_env # 仅用于单文件挂锚点的惰性扩展区
  LOG_LEVEL: info

services:
  worker:
    extends:
      file: ./common-services.yaml
      service: base-worker # 相对路径按当前父文件解析，且不继承 depends_on
    environment: *common_env
    ports: !reset [] # 为对抗隐式列表合并，被迫发明自定义 Tag
```

#### E. GitLab CI/CD：`include` + `extends` + `.hidden` + `!reference`

- **规范事实**：`include` 最先求值并对 Hash 做反向深度合并，但**数组整段替换**；`.template` 隐藏键是惰性模板；`extends` 支持多继承（靠后者优先、上限 11 层）但同样无法拼接数组，迫使 GitLab 发明 `!reference [job, section]` 自定义 Tag。

```yaml
# e.g. GitLab CI：数组整段替换痛点与被迫引入的 !reference Tag
include:
  - local: "/ci/templates/base.yml" # 相对仓根；重名 Job 会被静默深度合并

.base-test: # 点号开头：隐藏模板，不作为独立 Job 执行
  script:
    - echo "setup"
    - pnpm test

unit-job:
  extends: .base-test
  script: # ⚠️ 如果直接写新列表，会整段抹掉 .base-test.script；
    - !reference [.base-test, script] # 被迫用自定义 Tag 跨文件抽取并拼接数组（上限 10 层）
    - echo "post-check"
```

#### F. Kustomize：`Kustomization` vs `Component` + `LoadRestrictionsRootOnly`

- **规范事实**：`kind: Kustomization` 是可执行根，`kind: Component`（v3.7+）是**显式禁止独立运行**的可插拔复用片段；默认启用 `LoadRestrictionsRootOnly`，严格禁止 `../` 越出根目录。

```yaml
# e.g. Kustomize Component（纯复用片段，直接 kustomize build 会显式失败）
apiVersion: kustomize.config.k8s.io/v1alpha1
kind: Component
patches:
  - path: add-readonly-mount.yaml
```

```yaml
# e.g. Kustomize 入口根（按需挂载 resources 与 components，不靠目录名猜角色）
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
  - ./base # 禁止 ../outside（LoadRestrictionsRootOnly）
components:
  - ./components/readonly-mount
```

#### G. Azure Pipelines：`extends`（安全边界）vs `- template:`（`include` 复用）

- **规范事实**：`- template:` 是普通代码拼接，调用方仍掌控外层结构；`extends:` 是控制反转安全边界——受信任外层模板锁定执行环境，业务 YAML 只能向强类型 `parameters` 槽位填内容，无法越权注入特权命令。

```yaml
# e.g. Azure Pipelines：业务 YAML 只能向受信任外框的白名单参数槽位供数
extends:
  template: security/hardened-runner.yml@templates
  parameters:
    # 外层模板锁定容器与权限；业务侧无法改写宿主执行策略
    testSuites:
      - ./suites/query.yaml
      - ./suites/mutation.yaml
```

---

## 三、维度二：Agent 与 LLM 评测框架大型套件实践

### 3.1 主流框架对比矩阵

| 框架 / 生态                                            | 声明式定位                                                    | 拆分与聚合方式                                                           | 跨文件引用语法                                                                                                                        | 复用与合并语义                                                                                                  | 路径基准                                                               | 单块运行 vs 全量运行                                                                                       | 目录约束                       |
| ------------------------------------------------------ | ------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------ |
| **Promptfoo**                                          | YAML 为主，TS/JS 出口                                         | 根配置拆分 `prompts`/`tests`/`scenarios`/`defaultTest`；支持多 `-c` 叠加 | `file://path`、glob（`file://tests/**/*.yaml`）、函数 `:fn`、表 `#Sheet`、本地 `$ref: '#/assertionTemplates/x'`；**无原生 `extends`** | `defaultTest.assert` 追加（可单用例 `disableDefaultAsserts`）；`vars`/`metadata` 同名覆盖；多 `-c` 后者覆盖前者 | 默认相对配置文件目录；可设 `basePath`；CLI `--tests`/`--vars` 相对 CWD | `-c sub.yaml`、`--filter-pattern`、`--filter-metadata`、`--filter-failing`、`-n`                           | 无强制目录                     |
| **OpenAI Evals**                                       | 注册表 YAML + JSONL + Python                                  | `evals/*.yaml` 与 `eval_sets/*.yaml` 分离，样本下沉 `data/*.jsonl`       | 按全局注册名隐式引用（`modelgraded_spec`、`eval_sets` + `fnmatch` 通配）                                                              | 多 `--registry_path` 叠加时后加载覆盖前者；`seen` 去重                                                          | `samples_jsonl` 固定相对 `registry/data/`                              | 单任务 `oaieval`；套件 `oaievalset`（带进度续跑）                                                          | 强约定目录                     |
| **Inspect AI / Evals / Cyber**                         | Python `@task` + 元数据/变体 `eval.yaml`                      | 核心 Python 拆分；Inspect Cyber 每场景 `eval.yaml` + `compose.yaml`      | `sandbox.config`、`files: {dst: src}`、`setup`；`compose.yaml` 经 `${SAMPLE_METADATA_*}` 复用                                         | Inspect Cyber 变体继承顶层属性、同名覆盖；外部资产用 `sha256` 锁定                                              | Inspect Cyber 相对 `eval.yaml` 所在目录                                | `inspect eval --sample-id/--limit -T`；`inspect eval-set --log-dir`（自动重试续跑）                        | 核心自由；Evals/Cyber 规范目录 |
| **Harbor / Terminal-Bench**                            | 目录即用例（`task.toml` + `instruction.md`）+ 独立 `job.yaml` | 强制一任务一目录；批量调度抽离到 `job.yaml` 与 `registry.json`           | `job.yaml` 引用数据集名/版本或本地路径 + `task_names`/`exclude_task_names` glob                                                       | CLI 覆盖 `job.yaml`；用例定义与运行配置彻底解耦                                                                 | 任务内资源相对任务目录根                                               | `--config job.yaml`、`--task-name`、`--exclude-task-name`；配套 `--print-config`/`--dry-run`/`job upgrade` | 强任务目录                     |
| **AgentBench**                                         | 轻量扩展 YAML DSL                                             | `configs/{tasks,agents,assignments}/*.yaml` + `definition.yaml`          | 三个正交原语：`import`（递归）、`default`、`overwrite`                                                                                | dict 递归合并，明确优先级：`overwrite > 同级键 > default`；多 `import` 后者覆盖前者                             | `import` 相对当前文件目录                                              | 通过不同 `assignments/<subset>.yaml` 组织子集矩阵                                                          | 推荐分层，非硬锁               |
| **Pydantic Evals**                                     | 单文件强类型 YAML + Python 编排                               | 单 Dataset 存单文件，自动生成 `*_schema.json`；多文件组合留 Python       | 无跨文件 YAML 引用；用 `# yaml-language-server: $schema=...` 对齐 IDE                                                                 | 顶层 `evaluators` 与用例级叠加                                                                                  | Python `Dataset.from_file(path)`                                       | Python 代码切片或加载不同文件                                                                              | 无强制目录                     |
| **GitHub Models** (`.prompt.yml`，_2026-07-30 已退役_) | 单文件自包含                                                  | 单 prompt 单文件，无 suite 聚合                                          | 无跨文件引用                                                                                                                          | 无跨文件合并                                                                                                    | 单文件自包含                                                           | 仅单文件 `gh models eval`                                                                                  | 无强制目录                     |
| **DeepEval / Braintrust / LangSmith**                  | 有意代码优先                                                  | 测试代码文件（`pytest`/Vitest）+ 云端/JSON/CSV 数据集                    | 宿主语言 `import` + 数据集名/版本                                                                                                     | 遵循宿主语言与测试框架原生语义                                                                                  | 宿主模块路径与 CWD                                                     | `pytest -k` / Vitest 过滤 / `bt eval file`                                                                 | 常规工程约定                   |

### 3.2 各框架实操示例（`e.g.`）与痛点剖析

#### A. Promptfoo：`file://` 外置、`defaultTest`、`scenarios` 与 `$ref`

Promptfoo 展示了**长正文/数据外置**与**模板复用**的强大实用性，但也同时暴露了裸 `file://` 前缀、三套路径基准和 `$ref` 与 JSON Schema 脱节（`promptfoo#5901`）的坑：

```yaml
# e.g. Promptfoo：file:// 外置 + glob 拆块 + defaultTest + assertionTemplates $ref
# yaml-language-server: $schema=https://promptfoo.dev/config-schema.json
basePath: ./eval-assets # ⚠️ 同时还有配置文件目录与 CLI CWD 两套基准，多层嵌套易 ENOENT

prompts:
  - file://prompts/main.md # 外置长 prompt（但若字面值恰以 file:// 开头则有歧义）
  - file://prompts/builder.py:create_prompt

defaultTest: file://shared/default-test.yaml # assert 默认追加，vars/metadata 同名覆盖

assertionTemplates: # ⚠️ 官方 JSON Schema 未同步覆盖，IDE 触发 promptfoo#5901 报错
  honesty:
    type: llm-rubric
    value: 不确定的事实必须明确声明，不得编造

tests:
  - file://tests/core/*.yaml # glob 批量拆块
  - vars:
      expectedDoc: file://fixtures/expected.md # 外置长变量值
    assert:
      - $ref: "#/assertionTemplates/honesty"
    options:
      disableDefaultAsserts: true # 追加型默认断言必须提供逃生舱
```

> **对 Recall 的直接启发**：Promptfoo 用 `file://` 外置长 prompt 与 vars 解决了千行 YAML 最直接的体积痛点，但裸字符串前缀存在“字面值冲突”；改成纯 YAML 1.2 的**单键值级操作符对象（op-value）**（例如 `send: { $include: ./prompts/main.md }`）按白名单扩展名自动映射，可彻底消除字面值歧义且不劫持同层业务键名。

#### B. OpenAI Evals：`evals/*.yaml` 定义层 vs `eval_sets/*.yaml` 编排层

```yaml
# e.g. OpenAI Evals：evals/registry/evals/sql_check.yaml（别名 + 版本 spec + 共享评判名）
sql_check:
  id: sql_check.dev.v0
  metrics: [accuracy]

sql_check.dev.v0:
  class: evals.elsuite.modelgraded.classify:ModelBasedClassify
  args:
    samples_jsonl: sql/samples.jsonl # 固定相对 registry/data/
    modelgraded_spec: sql # 隐式引用 registry/modelgraded/sql.yaml（无显式 import 图）
```

```yaml
# e.g. OpenAI Evals：evals/registry/eval_sets/regression.yaml（独立聚合清单）
evals:
  - sql_check
  - basic_match* # fnmatch 通配聚合，oaievalset 支持进度持久化与续跑
```

#### C. Inspect AI & Inspect Cyber：顶层共享 + `variants` 覆盖 + 环境参数注入

```yaml
# e.g. Inspect Cyber：eval.yaml 顶层定义共享上下文，variants 派生多用例
name: audit-check
sandbox:
  type: docker
  config: compose.yaml # 相对 eval.yaml 所在目录
files:
  /workspace/rules.md: assets/rules.md
metadata:
  memory_limit: "1gb" # 自动以 ${SAMPLE_METADATA_memory_limit} 注入 compose.yaml
variants:
  baseline:
    prompt: 请按规则检查仓库状态
  strict:
    prompt: 请按规则严格审计并列出所有缺口
    metadata:
      memory_limit: "2gb" # 变体同名字段覆盖顶层
```

#### D. Harbor（Terminal-Bench 演进）：长文本剥离 + 独立 `job.yaml` + `--print-config`

```toml
# e.g. Harbor：结构化元数据放 task.toml，长提示词独立存为同目录 instruction.md
version = "1.0"
[metadata]
category = "ops"
[verifier]
timeout_sec = 120.0
```

```yaml
# e.g. Harbor：job.yaml 独立编排运行集合与过滤，配套 --print-config / --dry-run
job_name: nightly-regression
n_attempts: 3
datasets:
  - name: benchmark-core
    version: "2.0"
    task_names: ["query-*", "audit-*"]
    exclude_task_names: ["flaky-*"]
```

#### E. AgentBench：`import` / `default` / `overwrite` 最小三原语

```yaml
# e.g. AgentBench：configs/assignments/smoke.yaml（最小三原语示例）
import:
  - ../tasks/definition.yaml # 相对当前文件目录，递归先解析；冲突时后者覆盖前者

tasks:
  default: # 最低优先级：自动填充同级兄弟键缺省值
    timeout: 60
  task_a:
    limit: 10
  task_b:
    limit: 20
    timeout: 120 # 显式同级键覆盖 default
  overwrite: # 最高优先级：强制覆盖所有同级兄弟键
    retry: 1
```

#### F. Pydantic Evals：自动生成同级 JSON Schema，组合留在宿主语言

```yaml
# e.g. Pydantic Evals：单文件强类型 YAML，自动绑定本地生成的 JSON Schema
# yaml-language-server: $schema=my_dataset_schema.json
evaluators:
  - ContainsExpected:
      case_sensitive: false
cases:
  - name: basic_check
    inputs: "summarize status"
    expected_output: "OK"
```

#### G. 代码优先生态（DeepEval / Braintrust / LangSmith）的边界提醒

DeepEval、Braintrust、LangSmith 刻意不造 YAML 套件拆分 DSL，把参数化循环、条件控制流与动态生成全部留给 `pytest` / Vitest / TypeScript。这与本仓 [Scenario DSL 设计原则](../spec/scenario-dsl.md#参数化不需要模板语法) 的裁决完全一致：**Recall YAML 只负责静态声明、模块化组织与值级载入，绝不演变为带循环/分支的模板编程语言。**

---

## 四、调研结论到 Recall 设计的映射总览

| 调研发现（一手来源）                                            | Recall 极简收束方案（详见 [模块化规格](../spec/recall/recall-modularization.md)）                                   | 刻意避开的坑与过度设计                                                 |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| YAML 1.2.2 无跨文件语法、`!tag` 破坏工具链                      | 纯 YAML 1.2 标准键 **`$include`**；保留 `eemeli/yaml` `strict/uniqueKeys/maxAliasCount`                             | 拒绝 `!include` / `!reference` / `!reset` 与 YAML 1.1 `<<`             |
| Docker Compose `include` 与浅覆盖取舍；GitLab `!reference` 教训 | 对象位置按 `{ ...inc1, ...inc2, ...self }` 浅覆盖；数组位置 `- $include` 原位拼接；展开后照常由严格 Schema 拦截冲突 | 不做隐式深合并 `extends`，不新造 `plans.include` / `$use` / `$literal` |
| Promptfoo `file://` 长文本外置 + Harbor `instruction.md`        | 值位置单键 `{ $include: <path> }` 按白名单扩展名自动单跳载入纯文本/JSON 数据                                        | 避开裸 `file://` 字符串歧义、业务键冲突与任意节点 `$ref` Schema 失真   |
| 非强制目录组织 + 既有 `.recall/` 第一层非递归发现               | 推荐根 `.recall.yaml` + 兄弟子目录 `.recall/shared/`（天然避开第一层发现误扫），目录名不强制                        | 不新造顶层 `kind`、`suites`、`imports`、`useVars` 与强制目录树         |
| Azure Pipelines 安全边界 + Kustomize `LoadRestrictionsRootOnly` | `$include` 禁止声明 `effects`；路径相对声明文件目录且锁在 `--root-dir` 沙箱内                                       | 防数据片段越权改写执行权限，防 `../` 与符号链接逃逸                    |
| `eemeli/yaml` AST `range` + Harbor `--dry-run` / `pytest -k`    | 子文件报错精确指向 `file:line:column`（不回显源行）；`--filter` / `--dry-run` 作为解耦 CLI 配套                     | 避免展开对象丢失行号，不把可选 CLI 工具与核心语法强绑定                |

---

## 五、一手证据来源

### YAML 规范与配置模块化标准

1. **YAML 1.2.2 官方规范**（§6.8.2.1 Tag Handles、§6.9.1/§6.9.2 Tags & Anchors、§7.1 Alias Nodes、§9.2 Streams、§10.3 Core Schema）：https://yaml.org/spec/1.2.2/
2. **YAML 1.1 Merge Key 类型规范**（`!!merge` / `<<`）：https://yaml.org/type/merge.html
3. **`eemeli/yaml`（v2）官方文档与仓库**：https://eemeli.org/yaml/ · https://github.com/eemeli/yaml
4. **VS Code YAML / `yaml-language-server` 与 `yamllint` / `pre-commit-hooks`**：https://github.com/redhat-developer/yaml-language-server · https://github.com/redhat-developer/vscode-yaml · https://yamllint.readthedocs.io/en/stable/ · https://github.com/pre-commit/pre-commit-hooks
5. **RFC 6901（JSON Pointer）与 JSON Reference（已过期草案）**：https://datatracker.ietf.org/doc/html/rfc6901 · https://datatracker.ietf.org/doc/html/draft-pbryan-zyp-json-ref-03
6. **JSON Schema Draft 2020-12 与 OpenAPI 3.1.0**：https://json-schema.org/draft/2020-12/json-schema-core · https://json-schema.org/understanding-json-schema/structuring · https://spec.openapis.org/oas/v3.1.0.html
7. **Docker Compose Specification（`include` / `extends` / `x-*` / `merge`）**：https://github.com/compose-spec/compose-spec/blob/main/14-include.md · https://github.com/compose-spec/compose-spec/blob/main/05-services.md · https://github.com/compose-spec/compose-spec/blob/main/11-extension.md · https://github.com/compose-spec/compose-spec/blob/main/13-merge.md · https://docs.docker.com/reference/compose-file/include/
8. **GitLab CI/CD YAML（`include` / `extends` / `!reference`）**：https://docs.gitlab.com/ee/ci/yaml/includes.html · https://docs.gitlab.com/ee/ci/yaml/yaml_optimization.html · https://docs.gitlab.com/ee/ci/yaml/index.html
9. **Kustomize（`resources` / `components` / `LoadRestrictionsRootOnly`）**：https://kubectl.docs.kubernetes.io/references/kustomize/kustomization/resources/ · https://kubectl.docs.kubernetes.io/references/kustomize/kustomization/components/ · https://github.com/kubernetes-sigs/kustomize/blob/master/examples/components.md
10. **Azure Pipelines Templates（`extends` 安全边界 vs `include`）**：https://learn.microsoft.com/en-us/azure/devops/pipelines/security/templates · https://learn.microsoft.com/en-us/azure/devops/pipelines/process/templates

### Agent 与 LLM 评测框架

11. **Promptfoo 官方文档与 Schema `$ref` 缺陷记录**：https://promptfoo.dev/docs/configuration/reference/ · https://promptfoo.dev/docs/configuration/test-cases/ · https://promptfoo.dev/docs/configuration/scenarios/ · https://promptfoo.dev/docs/configuration/expected-outputs/ · https://www.promptfoo.dev/docs/usage/command-line · https://github.com/promptfoo/promptfoo/issues/5901
12. **OpenAI Evals 官方仓库与文档**：https://github.com/openai/evals · https://github.com/openai/evals/blob/main/docs/build-eval.md · https://github.com/openai/evals/blob/main/docs/run-evals.md · https://github.com/openai/evals/blob/main/evals/registry.py
13. **Inspect AI / Inspect Evals / Inspect Cyber 官方文档**：https://inspect.aisi.org.uk/tasks.html · https://inspect.aisi.org.uk/eval-sets.html · https://inspect.aisi.org.uk/sandboxing.html · https://github.com/UKGovernmentBEIS/inspect_evals · https://inspect.cyber.aisi.org.uk/
14. **Harbor 与 Terminal-Bench 官方文档**：https://docs.harborframework.com/tasks/overview · https://docs.harborframework.com/datasets/datasets · https://docs.harborframework.com/jobs/run-a-job · https://github.com/laude-institute/harbor · https://github.com/laude-institute/terminal-bench
15. **AgentBench 配置文档**：https://github.com/THUDM/AgentBench/blob/main/docs/Config_en.md
16. **Pydantic Evals 官方文档**：https://ai.pydantic.dev/evals/getting-started/core-concepts/ · https://ai.pydantic.dev/evals/how-to/dataset-management/ · https://ai.pydantic.dev/evals/evaluators/overview/
17. **DeepEval / Braintrust / LangSmith 官方文档**：https://deepeval.com/docs/getting-started · https://www.braintrust.dev/docs/guides/experiments · https://www.braintrust.dev/docs/cli/eval · https://docs.smith.langchain.com/evaluation/how_to_guides/pytest

---

## 六、未验证范围

1. 本文档仅记录一手标准调研与设计映射，不构成已实施的公开 API 或现行契约。
2. 尚未对外部消费者仓库的具体千行考卷做膨胀构成定量统计（遵守本仓领域中立边界，不读写消费者仓库）。
3. `$include` 展开器、零 token 编译与 AST 溯源回归、合成考卷及授权下的真实 token 严格验收（`repeat=2`）均已完成闭环，实测台账维护于 `integrations/itrepos/recall-include/README.md`。
