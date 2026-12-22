## ADDED Requirements

### Requirement: 渠道精确三元组隔离与四态可信解析
系统 MUST 以 `(protocol, baseUrlNormalized, modelId)` 精确三元组标识并解析客服 AI 模型能力（`modelId` 保留大小写与完整命名空间，禁止前缀、后缀、正则或模糊别名匹配）。运行时解析 SHALL 严格按序执行：① 显式 `disabled` 记录直接阻断且 MUST NOT 回落官方内置表；② `enabled` 登记记录生效；③ 仅当三元组严格匹配官方直连 endpoint 与获准协议白名单时才允许命中内置表；④ 其他情况（含 `pending` 与未登记）一律判定非可信并拒绝客服商业资格与外呼，MUST NOT 启用任何假定上下文窗口兜底。

#### Scenario: 中转站同名模型不继承官方直连窗口
- **WHEN** 运行时配置为自定义中转地址（如 `https://api.oai-o.com/v1`）且模型为官方同名 ID（如 `gpt-4o-mini`）且未完成该渠道登记验证
- **THEN** 解析结果返回 `status = 'unknown'`，禁止开启付费/试用开关与客服外呼

#### Scenario: 显式停用覆盖官方内置记录
- **WHEN** 管理员对官方直连模型建立登记并显式执行停用（`status = 'disabled'`）
- **THEN** 解析结果返回 `status = 'blocked'`，禁止回落至官方内置表窗口，直至管理员显式确认「恢复内置规则」或重新验证启用

### Requirement: 受限元数据自动识别与保守预填
管理端自动识别接口 MUST 仅使用当前已保存的 `AiRuntimeConfig` 渠道地址、协议与加密密钥发起元数据探测，严禁接受客户端传入任意 `baseUrl` 诱导服务端外发凭据。识别外呼 SHALL 经 `createAiFetch` 执行、在 `AI_OUTBOUND_HARD_DISABLED=true` 时零外呼、强制 10 秒超时与解压后 2 MiB 流式字节上限、禁止重试与重定向、禁止持久化或返回原始上游正文；字段解析 MUST 按白名单非递归提取安全正整数，区分总窗、独立输入与独立输出（`max_tokens` 仅展示不参与授信），同渠道多值取最小值并向下取整至保守整数档位，跨渠道内置值仅作参考展示。

#### Scenario: 渠道元数据包含冲突窗口与歧义字段
- **WHEN** 渠道 `/models` 返回冲突的 `context_length`、`context_window` 与歧义 `max_tokens`
- **THEN** 系统展示来源分歧，按同渠道总窗最小值向下取整至保守整数档位预填，且 `max_tokens` 不参与可信窗口或输出上限计算

#### Scenario: 客户端篡改识别目标或硬熔断开启
- **WHEN** 客户端在识别请求中携带非法额外字段，或进程开启 `AI_OUTBOUND_HARD_DISABLED=true`
- **THEN** 服务端严格拒绝且不发起任何外部网络请求

### Requirement: 两段事务极小生成探针与状态推进
新建或修订渠道登记 MUST 先保存为 `pending` 候选（或已有 `enabled` 记录的待验证修订 `pendingRevision`，不中断旧生效快照），仅在两段事务探针验证通过后方可切换为 `enabled`。探针事务 A 与事务 B MUST 持有 `Slot 2 EX`（`pg_advisory_xact_lock(20261008, 1)`），实际单次结构化生成外呼（固定合成输入、零业务数据、封闭 JSON、`maxRetries=0`）MUST 在事务外执行；若探针失败、超时、或在探针期间登记被停用或运行时配置/密钥变更，MUST 丢弃迟到结果且禁止开放或恢复商业资格。

#### Scenario: 首次探针失败不提前开放商业资格
- **WHEN** 管理员保存中转模型候选并触发验证，上游返回失败或超时
- **THEN** 记录保持 `pending` 并记录封闭 `probeErrorCode`，商业开关与客服外呼继续拒绝

#### Scenario: 探针期间管理员停用或切换运行时模型
- **WHEN** 探针外呼尚在进行时，管理员显式停用该登记或修改 `AiRuntimeConfig` 模型/地址/密钥
- **THEN** 事务 B 检测到版本或状态漂移并丢弃迟到成功结果，不得将记录复活为 `enabled`

### Requirement: 能力边界、锁序与运行时全链路一致性
所有改变当前生效模型能力的写操作 MUST 在 `Slot 2 EX` 内递增 `AiRuntimeConfig.version`（若该行存在）以阻断 `A→B→A` 任务复活，并在能力不再满足客服最低交付要求（总窗 ≥ 9,728、输入 ≥ 8,192、回复/预览输出 ≥ 1,024；免费起草输出 ≥ 2,048）时同事务将 `csPaidPurchaseMode` 与 `csTrialMode` 降级为 `off`（保留 `csPreSalesMode` 且绝不自动恢复收费）。自动回复检查点 ② 与 ③ MUST 校验包含渠道键、能力版本与窗口/输出上限的完整 `ExpectedWireFingerprint`；免费预览与起草 MUST 接入可信能力校验，未发布预览凭证 MUST 绑定模型能力派生指纹并在 `Slot 2 SH → Slot 4 → Slot 6` 锁序下校验（已发布知识版本不受影响）。

#### Scenario: 外呼后管理员缩小窗口或停用登记
- **WHEN** 自动回复任务已外呼但尚未发布期间，管理员缩小当前模型窗口或停用登记（即使随后恢复原值形成 `A→B→A`）
- **THEN** 检查点 ③ 因 `ExpectedWireFingerprint` 或 `AiRuntimeConfig.version` 不一致拒绝发布，零消息入表、零额度扣减

#### Scenario: 输出能力仅满足回复与预览但不足以免费起草
- **WHEN** 当前已验证模型总窗 ≥ 9,728 且 `maxOutputTokens = 1024`
- **THEN** 自动回复与三类免费预览允许运行，免费 AI 引导起草被明确拒绝
