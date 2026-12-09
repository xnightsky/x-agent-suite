---
title: "调研笔记"
type: index
status: active
tags: [index, research]
---

# 调研笔记

本目录存放与框架设计相关的协议、机制与宿主能力调研。它们帮助消费者理解「为什么 x-agent-suite 这样设计」，但本身不构成框架契约。

未来内容按职责归档：尚待开展、比较或补证的调研，可按需放入本目录的 `future/`；已经提出字段、算法或执行契约的候选设计归 [`spec/future/`](../spec/future/README.md)。已完成的调研不会因相关功能暂缓而自动迁入 future，也不预建空目录。

## 目录

| 文档                                                                           | 内容                                                               |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| [mcp-push-vs-pull.md](./mcp-push-vs-pull.md)                                   | MCP 服务端能否主动推送：协议层、传输层、客户端层分析               |
| [agent-messaging-layers.md](./agent-messaging-layers.md)                       | Agent 消息通信：传输层与入站触达层的拆分                           |
| [test-file-naming-taxonomy.md](./test-file-naming-taxonomy.md)                 | 测试终止后缀、风险车道与横切标签的取舍                             |
| [harness-capability-surface.md](./harness-capability-surface.md)               | 业界测试框架能力面对标：点收编与面缺口                             |
| [on-demand-install-artifact-matrix.md](./on-demand-install-artifact-matrix.md) | 按需安装形态评估：为什么不现在扩展制品矩阵                         |
| [skill-mixed-execution.md](./skill-mixed-execution.md)                         | 混合执行场景承载力：skill+脚本+CLI / 依赖嵌套 / 安装布局的业界做法 |
| [pi-models-auth-resolution.md](./pi-models-auth-resolution.md)                 | Pi models/auth 同键关联、凭据优先级与 MCP 显式 auth.provider       |
| [model-graded-assertion-testing.md](./model-graded-assertion-testing.md)       | AI 断言的确定性接线、真实模型分层与 Judge 质量校准                 |
| [recall-assertion-dsl-design.md](./recall-assertion-dsl-design.md)             | Recall 断言 DSL 的 KV、直接计分、固定全通过与范围收缩              |
| [recall-effect-scoring-policy.md](./recall-effect-scoring-policy.md)           | 逐项可选 score、机械接入边界与独立分数放行需求的一手调研           |
| [test-runner-streaming-verbosity.md](./test-runner-streaming-verbosity.md)     | pytest、Vitest、Jest 的流式生命周期输出、verbosity 与内容捕获边界  |
| [recall-yaml-modularization.md](./recall-yaml-modularization.md)               | Recall YAML 分块与跨文件引用：YAML 标准与 Agent 评测框架两维调研   |
