---
title: AgentFlow Studio：从零设计一个可审计、可回放的 AI 工作流编排平台
published: 2026-12-24
description: 基于 Vue 3、TypeScript、NestJS、独立 Node Worker 与 PostgreSQL（pgvector）构建的 AI 工作流编排与执行平台，聚焦确定性 DAG 执行、受控 Agent、人机审批（HITL）、真实文档 RAG 与不可变版本发布。
tags: [AI, 工作流, Vue3, NestJS, TypeScript, RAG]
category: 项目
licenseName: "CC BY-NC-SA 4.0"
author: Aloha
image: "https://img.aloha4537.top/article_cover/agentflow_studio.webp"
draft: false
date: 2026-12-24 
pubDate: 2026-12-24
---

> [!NOTE]
> 本文记录了个人全栈 Monorepo 项目 **AgentFlow Studio** 的架构设计、关键工程取舍、核心能力实现与安全测试实践。项目当前已完成 M1–M7（7A/7B/7C）阶段研发与自动化验证，正准备进入 7C 人工验收与 7D 干净环境交付演示。

## 一、为什么做 AgentFlow Studio？

在过去一两年做 AI 应用尝试时，很容易遇到一个尴尬的断层：要么是几行脚本直接调模型 API，一旦加上条件分支、检索、工具调用和人工复核，代码就迅速膨胀成难以排查的胶水逻辑；要么是直接套用庞大的开源编排工具，黑盒程度高、调试路径长，很难把“确定性执行”“权限隔离”和“工程可测试性”真正握在自己手里。

**AgentFlow Studio** 就是为了填平这个断层而设计的——它是一个基于 **Vue 3 + TypeScript + NestJS + 独立 Node Worker** 构建的 AI 工作流编排与执行平台（pnpm Monorepo 工程）。

在立项之初，我先给自己划清了明确的能力边界：

- **聚焦核心闭环**：可视化编排、确定性 DAG 执行、受控 Agent、人机审批（HITL）、真实文档 RAG 与版本发布。
- **明确不做什么**：不包含任意代码/终端执行、不做多租户计费系统、不做早期多人实时协作，也不试图完整复刻 n8n 或 Dify。

克制边界的好处非常直接：每一层架构都能保持清晰、可验证、可演进，而不是陷入无限蔓延的功能泥潭。

## 二、整体架构设计与关键取舍

项目采用 pnpm Monorepo 组织代码，按职责拆分为前端、API 服务、异步 Worker 和一组共享工作区包：

```mermaid
flowchart TB
    Web["apps/web\nVue 3.5 + TypeScript + Vue Flow + ECharts"]
    API["apps/api\nNestJS 12 + Express + Throttler + Argon2/JOSE"]
    Worker["apps/worker\n独立 Node.js Worker (pdfjs-dist / zod / ipaddr.js)"]

    subgraph Pkgs["packages/* 共享工作区包"]
        Core["workflow-core\n纯 TS 无 IO DAG 执行核心"]
        Schema["workflow-schema / node-contracts / shared-types"]
        Event["event-protocol / stream-client\n版本化 RunEvent & SSE 客户端"]
        Queue["run-queue\nBullMQ 调度封装"]
        Indexing["document-indexing\n文档解析、分块与索引"]
        DBPkg["database\nPrisma ORM & pgvector 访问"]
    end

    PG[("PostgreSQL + pgvector")]
    Redis[("Redis + BullMQ")]

    Web -->|"HTTP / SSE"| API
    API -->|"投递/控制任务"| Redis
    Redis -->|"消费任务"| Worker
    API --> PG
    Worker --> PG

    Web --> Schema
    Web --> Event
    API --> Schema
    API --> Event
    API --> Queue
    API --> DBPkg
    Worker --> Core
    Worker --> Schema
    Worker --> Event
    Worker --> Queue
    Worker --> Indexing
    Worker --> DBPkg
```

### 技术栈一览

- **前端（`apps/web`）**：Vue 3.5、TypeScript、Vite、Pinia、Vue Router、Element Plus、Vue Flow（`@xyflow/vue` 可视化画布）、ECharts。
- **后端 API（`apps/api`）**：NestJS 12、Express、Redis（`ioredis`）、Argon2、JOSE、class-validator、Throttler 限流。
- **异步执行 Worker（`apps/worker`）**：独立 Node.js Worker 进程、`pdfjs-dist` 文档解析、`zod` 校验、`ipaddr.js` 安全网络检查。
- **数据与基础设施**：PostgreSQL（含 `pgvector` 向量扩展）、Prisma ORM（`packages/database`）、Redis + BullMQ 任务调度、Docker Compose 本地编排。

### 四条硬性架构原则

在写下第一行核心代码前，我定下了四条贯穿整个仓库的约束：

1. **`apps` 之间禁止互相 import**：前端、API、Worker 统一通过 `packages/*` 共享契约、协议与逻辑，避免运行时耦合和循环依赖。
2. **画布状态与执行定义分离**：Vue Flow 的画布对象只负责渲染与交互，真正用于保存、校验和执行的永远是结构化的 `WorkflowDefinition`；任何配置提交到服务端后都必须重新校验结构与权限。
3. **`workflow-core` 无 IO，与 BullMQ 彻底解耦**：这是整个平台最核心的设计取舍——`packages/workflow-core` 是纯 TypeScript 编写的 DAG 执行核心，不依赖 Vue、Nest、数据库、Redis、网络或任何模型 SDK。BullMQ 只负责**任务调度、重试和进程解耦**，而 DAG 的分支语义、依赖推进和节点状态流转全部归属于 `workflow-core`。这样做的收益极其明显：执行语义可以在没有任何外部基础设施的情况下做毫秒级单元测试，也可以在不同宿主环境中复用。
4. **密钥绝不越界**：所有模型与外部服务密钥只在服务端处理，严禁进入浏览器包、日志、队列 payload 或 `RunEvent` 事件流。

## 三、核心能力亮点

围绕 M1–M6 的演进路线，平台目前跑通了从权限隔离、画布编排、异步执行到 RAG 与发布监控的完整链路：

### 1. 平台基础、权限与可视化编排（M1–M2）

- **多 Workspace 隔离**：完整实现注册/登录/会话刷新、多工作空间隔离以及 `owner / editor / viewer` 三级权限模型，覆盖 Application / Workflow 的 CRUD、分页、搜索、复制与归档。
- **Schema 驱动的可视化编辑器**：基于 Vue Flow 构建画布，由 `NodeDefinition / Registry` 驱动八类节点与右侧参数面板；支持变量作用域与类型推导、DAG 拓扑排序/环检测/可达性/条件分支的静态校验，以及 Undo/Redo 与带 `revision` 乐观锁控制的自动保存。

### 2. 确定性执行引擎与 SSE 断线续读（M3）

- **异步执行与 Provider 抽象**：API 接收运行请求后通过 `run-queue`（BullMQ）投递至独立 `apps/worker` 执行，内置 `MockProvider`（便于离线测试与 CI）和 `OpenAI-compatible Provider`。
- **持久化 `RunEvent` + SSE 流式客户端**：执行过程中的每个事件都按版本化的 `event-protocol` 持久化存储。前端通过 `stream-client` 消费 SSE 实时流，即使刷新页面或网络闪断，也能基于事件游标完成断线续读，不丢状态。
- **Inspector 调试体验**：支持按节点查看输入/输出快照、执行回放、取消与恢复。

### 3. 受控 Agent 与人机审批 HITL（M4）

AI Agent 最怕“失控循环”和“越权调用”。平台在这部分做了比较克制的工程约束：

- **受限循环 Agent 与 ToolRegistry**：Agent 节点只能在显式注册的 `ToolRegistry` 和步数上限内运行，并在 UI 中完整记录会话、消息与工具调用轨迹。
- **HITL Checkpoint 人工审批**：高风险或需要人工判断的节点会持久化 Checkpoint 并挂起执行，支持人工**审批通过 / 拒绝 / 过期恢复**，整个流程可审计、可追溯。
- **带 SSRF 防护的 HTTP Request 节点**：基于 `SafeHttpClient`（含 `ipaddr.js` 地址校验与 DNS pinning）拦截内网地址、回环地址与 DNS 重绑定攻击。

### 4. 真实文档 RAG 与 Citation 引用溯源（M5）

- 完整打通 `Dataset / Document / FileRecord` 文件上传与管理链路。
- 由独立解析 Worker 调用 `pdfjs-dist` 等解析工具完成文本提取、分块（`chunk / overlap`）、`MockEmbedding` 向量化，并写入 PostgreSQL `pgvector` 索引。
- `Knowledge Retrieval` 节点检索出的结果携带可追溯的 **Citation 引用元数据**，前端支持分块高亮预览，让“模型为什么这么回答”有据可查。

### 5. 不可变版本发布、可观测性与可选 MCP（M6）

- **不可变 `WorkflowVersion` 快照**：发布即生成不可变快照，支持结构化 Diff 对比与一键回滚，确保线上版本不被画布草稿意外污染。
- **独立 WebApp 与 API Token**：发布后的工作流可直接作为独立表单应用（`/apps/:slug`）访问，并提供一次性明文 API Token 与 Redis 限流保护。
- **可观测性分析面板**：基于 ECharts 展示运行指标、耗时分布与 cost/usage 统计，并在 UI 语义上严格区分“暂无数据 / 加载延迟 / 真实零值”，避免误导判断。
- **可选 MCP 集成**：支持 MCP 目录与 JSON-RPC 2.0 协议接入，配合工具白名单、SSRF 防护、AES-256-GCM 凭据加密以及高风险操作审批。

## 四、安全与工程质量（M7）

到了 M7 阶段，我没有继续堆新功能，而是集中精力补齐性能基准、自动化测试与安全加固：

### 1. 性能基准（7A）

在真实 Chrome 环境下完成了重负载基准测试与针对性优化：

- **100 节点 / 150 边**大型工作流画布渲染与交互
- **1000 条 SSE 事件**连续推送与消费
- **5000 行长日志（846 KB）**渲染与滚动排查

### 2. 分层自动化测试与 CI（7B）

目前仓库已接入 GitHub Actions CI，形成三层测试防线：

| 测试层级 | 覆盖规模 | 主要关注点 |
| --- | --- | --- |
| **单元测试** | **454 项** | `workflow-core` 执行语义、Schema 校验、权限守卫矩阵等 |
| **集成测试** | **60 项** | 隔离的 PostgreSQL / Redis 环境下验证 API、Worker 与向量链路 |
| **全栈 E2E** | **8 步真实流程** | Chrome 下跑通完整核心生命周期 |

### 3. 安全审计与负向测试（7C）

- 完成 **10 项高风险安全审计**，补齐 API 安全头与日志脱敏机制。
- 完成依赖漏洞治理（**8/9 清零**）。
- 针对 **跨空间 IDOR、越权提权、CSRF、SSRF** 编写并验证了负向安全测试。

## 五、本地运行与体验方式

在安装好 Node.js（`24.18.x`）、`pnpm`（`10.30.3`）以及 Docker 之后，可以按以下步骤在本地拉起完整环境：

```bash
# 1. 安装工作区依赖
pnpm install

# 2. 启动本地基础设施（PostgreSQL + pgvector、Redis）
pnpm infra:up

# 3. 生成 Prisma 客户端、执行迁移并写入种子数据
pnpm db:generate
pnpm db:migrate
pnpm db:seed

# 4. 分别启动前端、API 与异步 Worker
pnpm dev:web
pnpm dev:api
pnpm dev:worker
```

如果需要复跑校验与测试套件，仓库也提供了对应脚本：

```bash
pnpm ci:verify         # 格式检查 + ESLint + 类型检查 + 单元测试
pnpm test:integration  # 隔离 DB/Redis 集成测试
pnpm test:e2e          # 核心生命周期 Chrome E2E
pnpm test:perf         # 浏览器性能基准测试
```

## 六、相关链接与后续计划

<!-- TODO: 请在此补充 AgentFlow Studio 的真实仓库与在线演示地址 -->
- **GitHub 仓库**：*（待补充）*
- **在线演示地址**：*（待补充）*

> [!TIP]
> 以下为项目界面截图占位，后续可将截图上传至图床（`https://img.aloha4537.top/...`）或放入 `src/content/posts/images/` 后替换。

- **可视化工作流画布与参数面板**：*（待补充截图）*
- **实时运行事件流与 Inspector 调试面板**：*（待补充截图）*
- **RAG 知识库与 Citation 引用溯源预览**：*（待补充截图）*
- **不可变版本 Diff 与 ECharts 运行指标看板**：*（待补充截图）*

### 后续计划

- 完成 **7C 安全项的人工验收**，复核剩余 1 项依赖漏洞的处置策略。
- 推进 **7D 干净环境交付演示**，验证新机器从克隆仓库到跑通完整业务流的冷启动体验与文档清晰度。
