# Proposal

## Why

当前客服 AI 运行时与商业化开关要求所选模型在 [`server/src/lib/ai/modelWindows.ts`](../../../server/src/lib/ai/modelWindows.ts) 硬编码白名单中具有受信任的上下文窗口。当平台通过中转站或聚合渠道（例如 `api.oai-o.com` 上的 `deepseek-v4.1-flash`）接入新模型时，不仅会因未登记被 `409` 拦截，而且每次接入新渠道/新模型都必须改代码与发版；更严重的是，原静态白名单仅按模型名字符串匹配，导致自定义中转站使用官方同名模型（如 `gpt-4o-mini`）时会静默继承官方直连窗口规格，存在跨渠道误授信隐患。

本提案（PR 1，一期）基于 Owner 批准的 v2 设计与 Astra 两轮架构评审修订（`R01–R30`），建立**按渠道精确隔离的动态模型能力登记表、受控元数据自动识别、两阶段极小结构化生成探针与全链路运行时版本一致性保护**，实现“接入新渠道/中转模型免改代码、免发版、自动识别预填、人工确认+探针生效、未知模型仍严格安全拒绝”。五厂商官方全量目录刷新及外部公开目录/全来源 CSV 候选同步留待独立的二期 PR。

## What Changes

- **渠道级动态可信登记表（`AiModelChannelRegistry`）**：
  - 按 `(protocol, baseUrlNormalized, modelId)` 精确三元组（`modelId` 保留大小写与完整命名空间、零前缀/模糊/别名归一化）隔离不同协议、路径、端口与中转渠道，使用 64 字符 `channelKeyHash` 唯一索引规避 PostgreSQL 2,704 字节 B-tree 限制并保留原文列强校验。
  - 引入四态状态机 **`pending | enabled | disabled | 无记录`**：显式 `disabled` 严禁回落官方内置表；新建/修订先存 `pending`（或已有 `enabled` 记录上的 `pendingRevision`，旧快照继续安全服务），仅在极小结构化生成探针通过且版本一致后才原子晋升 `enabled`；独立追踪 `contextWindowTokens`、`maxInputTokens`、`maxOutputTokens`（`NULL` 绝不视作无限）。
- **三层运行时解析与官方内置表渠道隔离（`server/src/lib/ai/modelWindows.ts`、`modelRegistry.ts`、`runtimeConfig.ts`）**：
  - 运行时按序解析：① 显式 `disabled` 阻断 → ② 已生效 `enabled` 渠道登记快照 → ③ 官方直连 endpoint + 协议 + 精确 `modelId` 三元组内置表 → ④ `unknown` 安全拒绝（保留 `AI-R13` / `P1-R4-01`，彻底废除 32k 假定兜底）。
  - 返回判别联合 `ModelResolution` 与分功能资格：`replyEligible` / `previewEligible`（总窗 ≥ `9,728`、输入 ≥ `8,192`、输出 ≥ `1,024`）及 `draftEligible`（输出 ≥ `2,048`）；`productCopilot` 与 `merchantAgent` 既有行为不受影响。
- **受限元数据自动识别与两段事务探针（`server/src/lib/ai/modelDiscovery.ts`、`server/src/modules/admin/aiModelRegistry.ts`）**：
  - 仅允许对**当前已保存 `AiRuntimeConfig` 的渠道与密钥**执行识别与探针（禁止客户端提交任意 `baseUrl` 诱导服务端带密钥外发）；遵循 `createAiFetch` SSRF 守卫、`AI_OUTBOUND_HARD_DISABLED` 入口+出口双拒、10s 超时、解压后 2 MiB 流式上限、最多 5,000 条、0 重试、禁重定向与禁写原始响应/原始上游错误正文。
  - 字段解析采用严格白名单非递归提取，同渠道多值取最小后向下取整到保守整数档位；跨渠道内置表规格仅作参考展示，绝不自动预填授信。
  - 探针采用 **`事务 A（Slot 2 EX 认领 probeRevision） → 事务外极小结构化生成（固定合成输入、封闭 JSON、≤ 1,024 输出、maxRetries=0、不占商家额度） → 事务 B（Slot 2 EX 复核版本/未停用/未换配/硬熔断后晋升并按需递增 AiRuntimeConfig.version 与原子降级商业开关）`**，防止迟到结果复活与多副本并发重复生成。
- **闭合运行时与预览/起草全链路缺口（`P1-R2-02` ~ `P1-R2-05`）**：
  - 扩展 `ExpectedWireFingerprint`（纳入 `channelKey`、`capabilityRevision`、`contextWindowTokens`、`maxInputTokens`、`maxOutputTokens`、`catalogVersion`），并在 `publish.ts` 检查点 ③ 完整传入；能力变更递增 `AiRuntimeConfig.version` 防 `A→B→A` 复活。
  - `csQuota.ts`、`preview.ts`、`previewAiContext.ts`、`draftAssist.ts`、`configService.ts` 同步接入可信能力与按功能输出校验；未发布预览凭证通过派生 `previewSuiteVersion` 绑定模型能力版本，确认/发布遵守 `Slot 2 SH → Slot 4 → Slot 6` 全局锁序（已发布知识版本保持有效）。
- **管理端 UI（`src/api/adminAi.ts`、`src/components/admin/AdminAiSettingsPanel.tsx`）**：
  - 展示当前生效模型能力诊断与阻断原因、提供「一键登记当前模型」（自动识别预填、展示来源分歧、表单 `dirty` 保护、确认保存并触发探针）、以及模型渠道登记列表（新增、修订、显式停用前展示受影响订阅数、显式恢复官方内置规则）。

## Out of Scope

- 五厂商 2026-12-22 全量官方 Active 模型目录刷新（留待独立二期 PR）。
- 25,896 条全来源 CSV 候选索引导入、`models.dev` / OpenRouter 公开目录定期同步与渠道专属字段适配器（留待二期 PR）。
- 上游上下文超限错误的结构化提取回填（一期严禁记录原始上游错误正文）。
- 多凭据独立 `channelId` 路由与租户级自定义模型渠道。

## Capabilities

### New Capabilities

- `ai-model-channel-registry`: 渠道级模型上下文窗口与输出能力的动态可信登记、受限元数据自动识别、两段事务极小结构化生成探针、官方直连三元组内置隔离、四态解析与商业/预览/发布全链路一致性保护。

### Modified Capabilities

<!-- 仅对现有 `customer-service-ai-runtime`、`merchant-customer-service-config` 与 `customer-service-billing` 的模型能力解析与检查点指纹做增量收紧，均在本变更规格中显式约束。 -->

## Impact

- **数据库**：新增 1 张表 `AiModelChannelRegistry`（1 份安全增量迁移，含表内索引与 DB CHECK 约束）；`setup.ts` 测试截断清单与 `portable-backups/service.ts` 兼容表清单同步补充。
- **后端基础设施层（`server/src/lib/ai/`，零反向导入 `modules/*`）**：`modelWindows.ts`、`modelRegistry.ts`、`modelDiscovery.ts`、`runtimeConfig.ts`、`systemTask.ts`、`csQuota.ts`、`README.md`。
- **后端业务模块**：`server/src/modules/admin/aiModelRegistry.ts`、`aiSettings.ts`、`README.md`；`server/src/modules/customerServiceAi/linearCsPipeline.ts`、`projectionAiContext.ts`、`publish.ts`；`server/src/modules/merchantCustomerService/preview.ts`、`previewAiContext.ts`、`draftAssist.ts`、`configService.ts`；`server/src/modules/customerServiceBilling/rollout.ts`；`server/src/scripts/ai-eval-customer-service.ts`。
- **契约与前端**：`docs/superpowers/specs/monexus-api-openapi.json`、`src/api/adminAi.ts`、`src/components/admin/AdminAiSettingsPanel.tsx` 及独立模型登记子组件与组件单测。
- **AGENTS.md 硬约束对照**：严格遵守 `Slot 2 EX`（`20261008`）全局锁序（绝不在锁内发 HTTP；`Slot 2 SH → Slot 4 → Slot 6`）、`ai.manage` + MFA + `no-store` + `AdminLog`、零密钥/零原始错误正文泄露、纯基础设施零反向导入业务模块与前端 Tailwind `var()` 规则。
