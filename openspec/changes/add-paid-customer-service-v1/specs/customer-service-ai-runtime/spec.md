# Spec Delta

## Purpose

定义符合 `docs/specs/ai-foundation.md` §3.4（`AI-R03-EX1`）专属例外的客服 AI 自动回复受限运行时，涵盖三检查点授权复核、严格分级 AI-safe Projection 与出站敏感内容阻断闸门、商品作用域与事实溯源核验、持久化补位任务与行级租约、系统级多副本预算预留与熔断、以及隐私与第三方模型合规告知。

## ADDED Requirements

### Requirement: AI 自动发言专属例外授权边界（AI-R03-EX1）

依据 Owner 批准（2026-12-19）及同步修订的 `docs/specs/ai-foundation.md` §3.4（`AI-R03-EX1`），本运行时作为 `AI-R03` 与 `AI-R20` 的唯一受限例外，仅允许确定性服务在核验通过后写入售前或售后**客服公开消息**，且仅允许已正式发布的公开消息正文作为业务会话记录持久化。模型 MUST NOT 持有任何工具，MUST NOT 具备退款、订单、改价、库存、权限、分派、结案、内部备注或平台介入能力；未发布候选、预览候选正文、原始模型输出、prompt 与核验失败内容 MUST NOT 持久化至数据库或日志。

#### Scenario: 模型尝试越权执行退款或结案
- **WHEN** 买家诱导模型直接办理退款、修改订单或关闭工单
- **THEN** 运行时不向模型暴露任何写工具或结案接口，输出被确定性核验拦截并转人工，订单与工单状态零变化。

### Requirement: 任务授权快照与三检查点复核

任务 MUST 不可变绑定 `entitlementId`、`channel`、`knowledgeVersionIdSnapshot`、`configAuthEpochSnapshot`、`runtimeConfigVersionSnapshot` 及售后订单指纹 `orderStateDigest`（覆盖 `Order` 9 个决策列与最新 `OrderStatusEvent.id`）。系统 MUST 在**① 入队前、② 调用外部 LLM 前、③ 最终发布锁内**复核平台开关、`customerServiceAiAudience`/`pilot`、Key、未熔断、店铺与买卖治理态、`entitlementId` 有效且 `remainingReplies >= 1`（归 `0` 同停 `reply` 与 `clarify`）、`authEpoch`/版本未变且 `!aiPaused`。任一不满足零外发、零写入、零扣额度。

#### Scenario: 调用模型前被移出试点或跨服务期任务被拦截
- **WHEN** 任务入队后但在 worker 调用 LLM 前，商家被关闭 `customerServiceAiPilot`、店主被封禁、或原服务期到期后店主重购了新服务期
- **THEN** 检查点 ② 在外发给第三方模型前即拦截并标记 `discarded_stale`，不向模型发送任何数据、不扣新旧权益额度。

### Requirement: 正向允许集合与订单变更拦截

AI 仅允许在正向会话集合内入队、调用与发布：售前为 `status='open'`（排除 `grace`/`closed`），售后为 `status='open' AND escalatedAt IS NULL`（排除 `waiting_requester`/`resolved`/`closed`/已升级），且两者均须 `receptionStatus IN ('unclaimed','ai_replied')` 并匹配最新买家消息代次。售后在检查点 ② 与检查点 ③（`Order FOR SHARE` 后）MUST 复核 `orderStateDigest` 与最新 `OrderStatusEvent.id` 未变，否则放弃发布、零扣额度并转 `waiting_human`。

#### Scenario: 生成期间订单补救恢复或状态往返触发发布拦截
- **WHEN** 售后 AI 任务入队时订单为 `delivered`，生成期间经历 `delivered → disputed → delivered` 往返，或在 `disputed` 下商家提出新补救更新了 `remedyRespondBy`
- **THEN** 检查点 ③ 在 `Order FOR SHARE` 后检测到 `orderStateDigest` 或最新 `OrderStatusEvent.id` 变化，放弃发布、零消息、零扣额度并转 `waiting_human`。

### Requirement: 严格分级 AI-safe Projection 与附件隔离

模型输入 MUST 按 `ai-foundation` §5 分级构造并标记 `AiSafe<T>`：`facts` 仅含受 CHECK/枚举/系统约束字段（`deliveryMode`、`validityDays`、`orderStatus`、`hasAttachments`）；`declared` 仅含适用范围内已发布知识声明；`Product.name`、`Offer.name`、店铺名/简介及第三方告知生效后的近期公开消息归入 `untrusted`。卡密、`fixedContent`、`fixedStructuredContent`、`InventoryItem.content`、`DeliveryRecord`、`purchaseFormAnswers`、邮箱/PII、内外备注与**全部图片/文件附件**绝不入 Projection；纯附件消息直转人工。

#### Scenario: 买家仅发送报错截图咨询
- **WHEN** 买家在售后或售前会话仅发送图片附件无实质文本
- **THEN** 确定性预检直接将接待状态置为 `waiting_human` 通知商家人工查看，不调 LLM、不扣额度。

### Requirement: 自由文本出站敏感内容阻断闸门

外发 LLM 前 MUST 对全部待发送自由文本（买家消息、历史公开消息、商品/店铺资料、草稿/知识）执行统一敏感扫描闸门：涵盖通用凭据/PII/卡密/私钥模式检测，以及售后服务端内存内对当前订单真实交付正文、购买表单值与买家邮箱的精确指纹比对（秘密原文绝不入 Projection 或日志）。任一命中 MUST 直接阻断调用外部 provider、零扣额度并转入 `waiting_human` 人工接待。

#### Scenario: 买家在公开消息中主动粘贴卡密、邮箱或表单值
- **WHEN** 买家在售后公开消息中粘贴自己订单的卡密片段、购买表单答案或邮箱，或在商品标题/历史消息/知识草稿植入哨兵串
- **THEN** 出站敏感扫描闸门在调用 provider 前即阻断请求，零外发、零扣额度并转 `waiting_human` 人工接待。

### Requirement: 商品作用域知识过滤与事实溯源核验

模型仅输出封闭 JSON Schema 候选 `{ action: 'reply' | 'clarify' | 'handoff', replyText, citedKnowledgeItemIds, handoffReason }`（`store: false`、`maxRetries: 0`、无 tools）。输入与核验双侧 MUST 仅加载并允许引用本店通用条目（`productId=null`）+ 本会话当前商品专属条目（`productId=currentProductId`）。两级核验（Ajv + 领域校验）MUST 拦截跨商品引用、未在 `facts` 或被引用知识原文中存在的编造数值/有效期/地区/承诺、退款/改价/改单承诺、HTML/脚本与非白名单外链，不通过转 `handoff` 零扣额度。正式 AI 消息绑定 `knowledgeVersionId` 与 `citedKnowledgeItemIds`。

#### Scenario: 合法引用 ID 但跨商品或夹带编造数值
- **WHEN** 会话咨询商品 A，模型引用了商品 B 的 FAQ ID，或引用商品 A 真实 FAQ 但编造了原文不存在的“30 天包换/全球地区”数值承诺
- **THEN** 确定性核验器判定跨商品引用或 `unsupported_fact`，拦截发布并转 `waiting_human`，不发消息、不扣有效额度。

### Requirement: 免扣澄清追问确定性防滥用规则

模型 MUST NOT 自主决定回复是否免费计费。仅当输出 `action='clarify'` 且同时满足服务端全部确定性条件——① 店铺 `remainingReplies >= 1`、② 连续澄清次数 `< 1` 且单会话总澄清次数 `< 2`、③ 正文简短（≤ 200 字）且仅含澄清提问、不含业务结论或承诺——时方可按免扣追问发布（计入上游尝试预算与频控）；否则强制转为 `handoff` 转人工。

#### Scenario: 连续免扣追问触达确定性上限或提示注入诱导
- **WHEN** 同一会话已发出 1 次免扣澄清后模型再次返回 `clarify`，或买家以提示注入诱导承诺退款
- **THEN** 确定性核验拦截并强制转为 `waiting_human` 提醒真人接管，零扣有效额度。

### Requirement: 持久化补位任务、行级租约、追问合并与终态保护

后台 AI 补位采用 `CustomerServiceAiTask` 持久化任务表与行级租约（`leaseToken`、`leaseUntil`），绝不持 DB 锁调模型。买家连发追问在防抖合并窗口内将旧 `pending/leased` 任务立即置 `superseded`，受部分唯一索引保证同会话最多 1 个活跃任务。Worker 短事务认领时 `pending` 与租约过期分支均须校验 `attemptCount < maxAttempts` 且锚定数据库时钟。任何终态写回（成功发布、转人工、超限回收 `failed_terminal`、手工重放）MUST 遵守会话在先、任务在后锁序，在锁内校验 `leaseToken` 与 `leaseUntil > dbNow`（超租未接管旧 worker 亦禁写回），且仅当任务仍匹配最新买家消息代次且会话处于正向允许态时才允许把 `receptionStatus` 推进至 `waiting_human`，严禁覆盖已生效的人工接管、`resolved` 或新追问。

#### Scenario: 租约已过但尚未被接管的旧 Worker 延迟返回
- **WHEN** Worker A 认领的任务已超过 `leaseUntil`（即便尚无 Worker B 接管），随后 Worker A 拿到模型返回尝试发布
- **THEN** 发布事务锁内检测到 `leaseUntil <= dbNow`，拒绝写回、不发消息、不扣额度。

#### Scenario: 失败任务回收时会话已被真人接管或解决
- **WHEN** 任务 T1 达到最大尝试次数触发回收，期间客服已认领会话（`human_active`）或店主已标记 `resolved`
- **THEN** 回收事务仅将 T1 标为 `failed_terminal`，绝不覆盖 `human_active`/`resolved` 状态，不发误导转人工通知。

### Requirement: 发布前加锁复核与计费消息原子绑定

发布公开 AI 消息 MUST 在单一短事务内按全局无死锁偏序加锁（售后：`Order FOR SHARE → Merchant FOR SHARE → SupportTicket FOR UPDATE → MerchantCsConfig FOR SHARE → PeriodGroup/Entitlement FOR UPDATE → AiTask FOR UPDATE`；售前省去 `Order`）。锁内通过检查点 ③ 与 `leaseUntil > dbNow` 后原子完成：① 写公开消息（`aiTaskId` UNIQUE）；② 实质答复扣 1 次额度（试用归 `0` 同事务结束权益并将 `PeriodGroup` 置 `grace`，不锁他会话）写唯一 `aiTaskId` 流水；③ 更新任务与 `receptionStatus='ai_replied'`；④ 同事务写通知与 `pg_notify`。任一步失败整体回滚。

#### Scenario: 发布事务与店主暂停或通知写入失败并发竞争
- **WHEN** AI 发布事务与店主一键暂停事务并发竞争，或发布事务在通知落库时异常回滚
- **THEN** `MerchantCsConfig` 共享锁与排他锁严格串行化保证暂停先提交则发布必丢弃；通知异常时消息、扣额度、流水全部原子回滚。

### Requirement: 系统级多副本预算预留、三本独立计数与熔断降级

系统 MUST 严格隔离三本计量：① 免费起草/预览日配额（走既有 `runAiTask` 按店主 `actorUserId` + 上海日界）；② 后台自动回复上游尝试预算（新增受控系统级运行容器 `runSystemAiTask`：在调用 LLM 前短事务内按 `平台预算锁 → 店铺预算锁` 原子统计上海日界 `AiGeneration(feature='customer_service_reply')` 行数（含崩溃遗留 `pending` 行）并预留 `pending` 行，防止多副本并发突破预算）；③ 付费有效回复额度。熔断状态持久化于 PostgreSQL（`CustomerServiceAiCircuitState`，不硬依赖 Redis）保证多副本一致。任何降级（开关关、Key 异常、超时/5xx、熔断打开）均零扣付费额度并安全退化为人工接待（`AI-R05`），暴露指标、告警与管理端一键开关/复位出口。

#### Scenario: 多副本 Worker 并发争抢最后 1 次平台或单店上游尝试预算
- **WHEN** 平台或单店当日上游尝试预算仅剩 1 次，两个 Worker 实例并发为不同会话发起调用预留
- **THEN** 经固定预算 advisory lock 串行化后仅 1 个实例写入 `AiGeneration(pending)` 并调用模型，另 1 个实例触发预算拦截降级转人工，不超额调用。

#### Scenario: 免费配额、付费额度与 Copilot 配额三方隔离
- **WHEN** 店主耗尽当日免费起草与预览配额以及 `product_content_copilot` 配额
- **THEN** 店铺付费有效回复额度不受影响；反之付费额度耗尽时免费起草与预览不受影响。

### Requirement: 隐私政策、积分规则与第三方模型合规告知

上线付费 AI 客服前，系统 MUST 升级内置法律文档 `privacy` 至 `1.2`（披露启用 AI 客服时非敏感公开咨询文本将经平台配置的第三方 AI 模型服务商处理、S 级与附件永不外发、遵循标准 API 保留边界不宣称零保留）并升级 `points-rules` 至 `2.1`（纳入商家付费客服通用积分扣费与退款规则）。买家售前与售后对话框 MUST 显著展示 AI 身份标识与第三方 AI 模型处理提示。

#### Scenario: 买家打开已启用 AI 客服的店铺对话框
- **WHEN** 买家进入已启用 AI 补位的售前或售后对话界面
- **THEN** 页面显著提示该店铺已启用 AI 客服补位及第三方模型处理边界，AI 回复消息明确标示 AI 身份而非真人客服。
