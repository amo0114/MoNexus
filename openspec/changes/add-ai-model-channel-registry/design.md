# Design — MoNexus AI 模型渠道登记与受限自动识别（PR 1）

## 1. 核心不变量

1. **识别 ≠ 信任**：渠道元数据识别与官方参考值仅用于预填与辅助判断；除官方直连三元组内置表外，任何渠道模型必须经管理员确认并完成受控极小结构化生成探针通过后，方可进入 `enabled` 可信态。
2. **未知不凑合（AI-R13 / P1-R4-01）**：废除 32k 假定兜底；未登记（`unknown`）、待验证（`pending`）、显式禁用（`blocked`）或能力不足模型，严禁开启 `csPaidPurchaseMode`/`csTrialMode`、严禁下单/领取试用、严禁免费预览/起草及客服正式外呼。
3. **严格渠道隔离**：以 `(protocol, baseUrlNormalized, modelId)` 三元组唯一标识渠道模型（`baseUrlNormalized` 由 `normalizeAiBaseUrl()` 规范化，保留路径大小写与非默认端口；`modelId` 仅去首尾空白并**区分大小写**）。中转站使用官方同名 ID 绝不继承官方内置表规格。
4. **停用不回落**：显式 `disabled` 记录在解析链最高优先级直接阻断，绝不回落至官方内置表；恢复官方规则须走独立确认接口。
5. **锁外外呼、锁内线性化**：元数据识别与生成探针全程在数据库事务外执行；所有影响当前生效模型能力的写操作统一走 **`Slot 2 EX`（`pg_advisory_xact_lock(20261008, 1)`）**，同步按需递增 `AiRuntimeConfig.version`（若该行存在）并原子降级 `csPaidPurchaseMode`/`csTrialMode` 至 `off`（保留 `csPreSalesMode` 且绝不自动重启收费）。

## 2. 数据模型与索引边界

新增表 `AiModelChannelRegistry`：
- **唯一键**：`channelKeyHash VARCHAR(64) UNIQUE` = `SHA-256(JSON.stringify([protocol, baseUrlNormalized, modelId]))`，彻底规避 2,048 字符 URL 触碰 PostgreSQL 2,704 字节 B-tree 索引上限；查询命中后仍强校验 `protocol`、`baseUrlNormalized`、`modelId` 原文三元组全等。
- **状态与能力列**：
  - `status`: `'pending' | 'enabled' | 'disabled'`
  - 生效快照：`contextWindowTokens`（4,096..2,000,000）、`maxInputTokens`（1,024..2,000,000，可空）、`maxOutputTokens`（256..1,000,000，可空；`NULL` 不视作满足输出要求）、`sourceKind`、`evidenceNote`、`verifiedAt`
  - 待验证修订：`pendingRevision`、`pendingCapabilities`（白名单 JSON）、`pendingEvidence`（白名单 JSON）
  - 探针状态：`probeStatus`（`'idle' | 'running' | 'passed' | 'failed'`）、`probeRevision`、`probeRuntimeVersion`、`probeLeaseUntil`、`probeStartedAt`、`probeFinishedAt`、`probeErrorCode`（封闭枚举）、`probeInputTokens`、`probeOutputTokens`
  - 并发与审计：`version`（乐观锁）、`capabilityRevision`（仅生效能力变化递增）、`createdBy`、`updatedBy`、`createdAt`、`updatedAt`
- **数据库 CHECK 约束**：`status`、`protocol`、`probeStatus` 枚举检查；数值边界检查；`status <> 'enabled' OR contextWindowTokens IS NOT NULL`。

## 3. 四态三层运行时解析

`resolveChannelModelCapabilities({ protocol, baseUrl, model, registryRow })` 严格按序执行：
1. 规范化 `(protocol, baseUrlNormalized, modelId)`，不合法返回 `unknown`。
2. 校验 `registryRow` 严格匹配当前三元组：
   - 若 `registryRow.status === 'disabled'` → 返回 `status: 'blocked', source: 'disabled'`（禁止回落）。
   - 若 `registryRow.status === 'enabled'` 且 `contextWindowTokens != null` → 返回 `status: 'trusted', source: 'registry'`（即便同时存在 `pendingRevision`，旧生效快照继续服务）。
3. 查官方直连三元组内置表 `lookupBuiltinOfficialModel(protocol, baseUrlNormalized, modelId)`：
   - 命中 → 返回 `status: 'trusted', source: 'builtin'`（若存在 `pending` 修订行则标记 `hasPendingRevision: true`，不撤销已有官方能力）。
4. 若存在 `registryRow.status === 'pending'` → 返回 `status: 'pending', source: 'pending_registration'`。
5. 否则返回 `status: 'unknown', source: 'unregistered'`。

分功能能力判定（`status === 'trusted'` 时计算）：
- `replyEligible` / `previewEligible`: `contextWindowTokens >= 9728` 且 `(maxInputTokens == null || maxInputTokens >= 8192)` 且 `maxOutputTokens != null && maxOutputTokens >= 1024`。
- `draftEligible`: 满足上述前提且 `maxOutputTokens >= 2048`。
- 实际输入硬顶统一公式：`Math.max(0, Math.min(featureMaxInputTokens, maxInputTokens ?? Infinity, contextWindowTokens - reservedOutputTokens - safetyMarginTokens))`。

## 4. 受限元数据识别与保守档位

- 仅对**当前已保存 `AiRuntimeConfig` 的 `(protocol, baseUrl, model, apiKey)`** 发起，客户端仅传 `expectedRuntimeVersion`。
- 请求目标：`openai_responses` / `openai_chat` → `${baseUrlNormalized}/models`；`anthropic_messages` → `${baseUrlNormalized}/models/${encodeURIComponent(modelId)}`（禁无条件拼 `/v1`）。
- 安全硬限：`createAiFetch` SSRF 守卫、`AI_OUTBOUND_HARD_DISABLED` 入口+出口双拒、10s 超时、解压后 2 MiB 流式字节累计上限（超限立即取消流）、最多扫描 5,000 条、0 重试、禁重定向、禁跟 `next` URL、禁落盘或透传原始正文。
- 字段白名单（仅顶层非递归安全正整数）：
  - 总窗候选：`context_length`、`context_window`、`max_context_tokens`
  - 独立输入：`max_input_tokens`（绝不直接当总窗）
  - 独立输出：`max_output_tokens`、`max_completion_tokens`
  - 歧义字段：`max_tokens`（仅展示，不参与授信计算）
- 同渠道同语义多值取最小值，总窗向下取整至整数档位：`4,096 / 8,192 / 9,728 / 12,288 / 16,384 / 24,576 / 32,768 / 49,152 / 65,536 / 98,304 / 131,072 / 196,608 / 262,144 / 524,288 / 1,000,000 / 2,000,000`；官方内置跨渠道值仅作非本渠道参考展示。

## 5. 两段事务探针与运行时全链路一致性

- **事务 A（Slot 2 EX）**：校验硬熔断关、运行时版本、登记版本、三元组完全等于当前已保存配置、无未过期 `running` 探针 → 递增 `probeRevision` 与 `version`，写入 `probeStatus='running'` + `probeLeaseUntil = dbNow + 30s` → COMMIT。
- **事务外**：复核硬熔断 → 用真实 `createOpenAiProvider`/`createCompatibleProvider` 发单次固定合成输入（零业务数据）、封闭 JSON `{"ok":true}`、`maxOutputTokens = Math.min(1024, targetMaxOutputTokens ?? 1024)`、`maxRetries=0`、15s 独立超时 → 仅提取封闭错误码与 usage。
- **事务 B（Slot 2 EX）**：复核操作员仍为在职管理员、硬熔断关、`probeRevision` / `row.version` / `runtime.version` / `(protocol, baseUrl, model, apiKeyCiphertext)` 全一致 → 成功则原子启用 `pendingCapabilities`、清空待验字段、递增 `capabilityRevision` 与 `version`、若存在 `AiRuntimeConfig` 行且生效能力改变则递增 `AiRuntimeConfig.version`、按需降级商业开关、写 `AdminLog`；失败则保持原 `status`（`pending` 不转 `enabled`）、写封闭错误码与 `AdminLog`。
- **检查点与预览一致性**：
  - `ExpectedWireFingerprint` 扩展 `channelKey / capabilityRevision / contextWindowTokens / maxInputTokens / maxOutputTokens / catalogVersion`，并在 `linearCsPipeline.ts` 与 `publish.ts` 检查点 ②、③ 全部校验。
  - `csQuota.ts` 接入 `aiCustomerServicePreviewReady` / `aiCustomerServiceDraftReady`；`previewAiContext.ts` 通过 `computeEffectivePreviewSuiteVersion(runtime)` 派生模型能力指纹，使未发布旧预览凭证在模型/协议/能力实质变更后自动失效，而既有已发布知识版本保持有效；确认与发布事务按 `Slot 2 SH → Slot 4 → Slot 6` 顺序取锁。
