# 服务端依赖安全更新与推荐事件批次上限

Owner 于 2026-12-02 通过本任务交接批准本地规划、实施、隔离验证和本地提交。任务从 `origin/develop@4c9a177591758eb898253b9af2c5b90bc6a03ce4` 开始，在分配的工作树内使用 `chore/deps-server-security-quick` 分支。

## 目标与范围

- `server/package.json` 与 `server/package-lock.json` 中把 Ajv 精确固定到 `8.20.0`，把 Vitest 更新到 `4.1.12` 并锁定 `@vitest/mocker@4.1.12`，纳入这些版本要求的传递依赖变更。服务端 Vite 保持 `8.4.0`。
- 在 `server/src/modules/recommendationEvents/` 为 `POST /api/recommendations/events` 增加批次长度前置校验，复用 schema 里的 12 条上限。回归测试可放在模块内或 `server/src/__tests__/`。
- 任务契约及交接仅写入本文件与 `chore-deps-server-security-quick.md`。
- 范围外包括 Zod、Prisma、Vite 大版本、根目录依赖、CI、Docker 和部署配置。创建或修改 PR、推送、操作 `master`、读取凭据及操作生产均超出本轮授权。

## 验收

- 两端 `npm ci --no-audit --no-fund` 成功，`npm --prefix server ls ajv vite vitest @vitest/mocker` 解析到目标版本并且无依赖树错误。
- 官方 npm tarball 的实际 SHA-512 与服务端锁文件匹配，目标包无意外安装脚本。前后对照服务端审计，确认 Ajv、Vitest 和 `@vitest/mocker` 的目标告警消失。
- 12 条有效事件继续通过。超出上限的批次在 Zod 解析与服务调用前返回现有的 `400 VALIDATION_ERROR` 和 `body.events` 上限详情。参见 [推荐事件契约 §3.3–3.4](../specs/recommendation-events.plan.md)。
- 在独立 PostgreSQL 16 容器 `monexus-deps-server-quick-tests` 的随机回环端口使用 `monexus_test_deps_server_quick`。生成 Prisma 客户端，应用现有迁移，串行验证推荐事件、Ajv 模板校验、contentCopilot、draftAssistant、商家 Agent 与业务时间边界。验证后移除容器。
- 服务端构建、架构测试、架构检查、迁移安全检查及 `git diff --check` 通过。记录命令、退出码、测试数量、审计差异和验证所对应的提交，交付干净的本地工作树。
