# Spec Delta

## Purpose

定义符合 `docs/specs/ai-foundation.md` §3.4（`AI-R03-EX1`）专属例外的客服 AI 自动回复受限运行时，涵盖三检查点与共同锁撤权串行化、8 元组多态完整性、`Slot -1 → [1]..8` 外呼许可线性化、五分支互斥回收与终态保护、进程级硬熔断 `AI_OUTBOUND_HARD_DISABLED`、统一单调防抖防饥饿（`M-02` 方案 A）、职责拆分的 AI-safe Projection（`projection.ts`）与「先扫描再截断」独立敏感比对器（`outboundGate.ts`）、`Tool-L0`/`Prompt-L0~L4`/`Test-L1~L3` 分层边界、第三方告知时间锚点、商品作用域与极性/数值事实一致性核验、共享基础设施层配额与熔断（`lib/ai/csQuota.ts`、`lib/ai/csCircuitBreaker.ts`）、以及隐私合规告知。

## ADDED Requirements

### Requirement: AI 自动发言专属例外授权边界（AI-R03-EX1）

依据 Owner 批准（2026-12-19）及同步修订的 `docs/specs/ai-foundation.md` §3.4（`AI-R03-EX1`），本运行时作为 `AI-R03` 与 `AI-R20` 的唯一受限例外，仅允许确定性服务在核验通过后写入售前或售后**客服公开消息**，且仅允许已正式发布的公开消息正文入对话表。V1 客服运行时严格限定为 `Tool-L0`（`linearCsPipeline.ts` 启动断言空工具目录，永禁注册 `Tool-L3`），且 **V1 全程零向量库、零嵌入模型外呼**（任何未来向量检索与查询嵌入外呼须另立 V2 专项变更与独立隐私披露）。未发布候选、预览正文、原始模型输出与 prompt MUST NOT 持久化。

#### Scenario: 模型尝试越权执行退款或结案，或违规向 V1 客服注册工具
- **WHEN** 买家诱导模型直接办理退款、修改订单或关闭工单；或在测试/启动期尝试向 `LinearCsPipelineOrchestrator` 注册任意工具或向 `AgentToolRegistry` 注册 `Tool-L3`
- **THEN** 运行时不向模型暴露任何写工具或结案接口，输出被确定性核验拦截并转人工，订单与工单状态零变化；`LinearCsPipelineOrchestrator` 与 `AgentToolRegistry` 在启动/注册期直接抛错阻断违规工具暴露。

### Requirement: 任务授权快照、完整渠道谓词与三检查点

任务 MUST 不可变绑定 `entitlementId`、`channel`、`knowledgeVersionIdSnapshot`、`configAuthEpochSnapshot`、`runtimeConfigVersionSnapshot`、售前 `sourceProductIdSnapshot` 及售后 `orderId`/`orderStateDigest`/`orderLatestEventIdSnapshot`。系统 MUST 在入队前（检查点 ①，闭合 `S4` 补齐 Key 与共享 `lib/ai/csCircuitBreaker.ts` 熔断，售后禁持 Slot 5 后逆序拿 Slot 2/3）、外呼许可前（检查点 ②）与发布锁内（检查点 ③）复核平台 AI 开关/`Audience`/`pilot`/Key/未熔断/`!AI_OUTBOUND_HARD_DISABLED`、店铺 `active` 未封禁、有效权益 `remainingReplies>=1`、`authEpoch`/版本/目标一致、`!aiPaused` 与完整渠道谓词。

#### Scenario: 仅开人工售前绝不触发 AI
- **WHEN** 店铺开启 `preSalesEnabled=true` 但保持 `preSalesAiEnabled=false`，买家发起售前咨询
- **THEN** 系统不创建 AI 任务、不调模型、不扣有效额度，会话按人工接待处理。

### Requirement: 任务 8 元组多态完整性校验（S3）

系统 MUST 在检查点 ②（外呼许可短事务内）与检查点 ③（发布短事务内）强制校验任务 8 元组多态完整性：`channel`、`merchantId`、`conversationId`、`triggerMessageId`、`buyerMessageEpoch`、`entitlementId`、`knowledgeVersionIdSnapshot` 以及渠道绑定的目标快照（售前 `sourceProductIdSnapshot` 或售后 `orderId`）全部一致且归属同一店铺与有效关联对象；8 元组校验通过 MUST NOT 替代 `orderStateDigest`、`orderLatestEventIdSnapshot`、`authEpoch` 与运行时版本复核。

#### Scenario: 外呼许可前与发布前两个时点的 8 元组故障注入
- **WHEN** ① 外呼许可提交前（检查点 ② 前）向任务表注入跨店 `knowledgeVersionIdSnapshot`、跨渠道 `conversationId` 或与工单不匹配的 `orderId`；② 外呼许可已提交且已发模型请求后，在检查点 ③ 发布前发生目标关联或权益漂移失配（另测并发已被人工接管置 `superseded`）
- **THEN** ① 外呼许可短事务整事务回滚（零外呼、零 `AiGeneration` 预算占用、零发布、零扣额度），随后仅当租约仍有效时由当前合法持有者另起短事务按分支 2 CAS 置 `discarded_stale`（已超租、换主或进入并发终态则旧 Worker 零写入）；② 检查点 ③ 仅合法租约持有者可执行终态 CAS（绝不覆盖并发 `superseded`），保留原 `AiGeneration` 上游尝试预算、零公开消息发布、零商家有效回复额度扣减，且绝不重复调用模型。

### Requirement: 平台配置与账号治理共同锁撤权串行化

检查点 ③ 发布事务 MUST 获取平台配置共享锁 `pg_advisory_xact_lock_shared(20261008, 1)`（与 `updateAiSettings` 及三态开放模式专用管理写接口共用）、账号治理共享锁 `pg_advisory_xact_lock_shared(20260727, uid)`（对买卖/店主去重按 `uid ASC`）、`Merchant FOR SHARE` 与 `MerchantCsConfig FOR SHARE`，与管理员关总开关、改三态开放模式、封禁账号、停用店铺及店主暂停/回滚排他锁严格线性串行；已发在途网络调用若遇撤权必在检查点 ③ 零写回、零扣额度。

#### Scenario: 发布并发遭遇全局关开关或账号封禁
- **WHEN** AI 发布事务与管理员关闭 `customerServiceAiEnabled` 或封禁店主/买家并发提交
- **THEN** 共享锁与排他锁串行化保证撤权先提交则发布必丢弃，零公开消息、零有效额度扣减。

### Requirement: 正向允许集合与订单变更拦截

AI 仅允许在正向会话集合内入队、调用与发布：售前为逻辑有效 `status='open'`（排除逻辑或显式 `grace`/`closed`），售后为 `status='open' AND escalatedAt IS NULL`（排除 `waiting_requester`/`resolved`/`closed`/已升级），且均须 `receptionStatus IN ('unclaimed','ai_replied')` 并匹配最新买家消息代次。售后在检查点 ② 与检查点 ③（`Order FOR SHARE` 后）MUST 复核 `orderStateDigest` 与最新 `OrderStatusEvent.id` 未变，否则放弃发布、零扣额度并转 `waiting_human`。

#### Scenario: 生成期间订单补救恢复或状态往返触发发布拦截
- **WHEN** 售后 AI 任务入队时订单为 `delivered`，生成期间经历 `delivered → disputed → delivered` 往返，或在 `disputed` 下商家提出新补救更新了 `remedyRespondBy`
- **THEN** 检查点 ③ 在 `Order FOR SHARE` 后检测到 `orderStateDigest` 或最新 `OrderStatusEvent.id` 变化，放弃发布、零消息、零扣额度并转 `waiting_human`。

### Requirement: 严格分级 AI-safe Projection 与附件隔离

模型输入投影器（`projection.ts`）MUST 与出站敏感比对器物理拆分：物理不查询/不接收任何 S 级列，且 V1 客服默认 MUST NOT 投影钱包余额或积分明细。输入按 `ai-foundation` §5 与五层 Prompt 优先级（`Prompt-L0` 安全 > `Prompt-L1` 业务规则 > `Prompt-L2` 商家 `declared` > `Prompt-L3` 服务端 `facts` > `Prompt-L4` 买家 `untrusted`）构造 `AiSafe<T>`：售前仅投影 `kind='message' AND contextProductIdSnapshot IS NOT DISTINCT FROM currentSourceProductId` 的同商品消息。卡密、`fixedContent`、`InventoryItem.content`、`DeliveryRecord`、`purchaseFormAnswers`、邮箱/PII、内外备注与全部附件绝不入 Projection；售后纯附件直转人工，V1 售前附件入口直拒。

#### Scenario: 售后买家仅发送报错截图与 V1 售前附件入口拦截
- **WHEN** 买家在售后订单会话仅发送图片附件无实质文本；另买家向 V1 售前接口尝试提交图片附件
- **THEN** 售后确定性预检直接将接待状态置为 `waiting_human` 通知商家人工查看，不调 LLM、不扣额度；V1 售前入口直接拒绝附件请求，不创建消息或 AI 任务。

### Requirement: 第三方模型告知可执行时间与版本边界

每条买家售前/售后消息（含售前建会话与发言，以及售后首次建会话 `createConversation` 首条消息与详情追加消息两条路径）MUST 记录客户端上报并经服务端校验的 `aiDisclosureVersion`：Projection MUST 仅投影匹配当前有效披露版本（`privacy` v1.2）且 `createdAt >= aiDisclosureEffectiveAt` 的公开消息；老会话开启 AI 前的历史消息或旧客户端未带告知确认的消息绝不外发（触发消息无告知确认直走人工，不阻塞人工沟通）。

#### Scenario: 既有老售后历史消息与新旧客户端首次建售后对照
- **WHEN** 新客户端通过 `/support/new` 展示告知并携带 `aiDisclosureVersion='1.2'` 发起新售后会话；旧客户端不带该字段发起新售后或老会话存在未带告知历史消息
- **THEN** 新客户端首条消息可正常触发 AI 补位；旧客户端首次建售后与老会话历史消息均不外发给模型，人工流程照常。

### Requirement: 「先扫描原文本再截断」独立出站敏感内容阻断闸门

系统 MUST 通过独立于 `projection.ts` 的服务端敏感指纹比对器（`outboundGate.ts`）在调用外部 provider 前按严格顺序执行两道敏感检查：① 先对**完整未截断**的触发消息、候选历史消息、商品/店铺资料与草稿/知识原文执行统一敏感扫描（通用凭据/PII/卡密/私钥模式 + 售后服务端内存内对本订单真实交付正文、购买表单值与买家邮箱的精确指纹比对），`outboundGate.ts` **仅返回布尔安全判定 `{ allowed, rejectionKind? }`**，绝不把原始秘密传递给 `projection.ts`、模型、日志或 Sentry；② 扫描全通过后再按上限截断并对最终出站载荷复核。任一命中 MUST 立即阻断不调模型、零预算占用、零扣额度并转 `waiting_human`。规格同时诚实界定：任意自由文本的未知格式私密内容无法仅凭规则数学证明 100% 识别，须叠加隐私政策与前端防粘贴警示。

#### Scenario: 完整长文本尾部粘贴真实卡密或表单值
- **WHEN** 买家在超过截断上限的长售后消息末尾粘贴订单卡密或表单值，或在商品标题/草稿植入哨兵串
- **THEN** 未截断原文扫描先于截断执行并精准命中阻断，不调用外部 provider、零扣额度并转 `waiting_human`。

### Requirement: 结构化候选、字数边界与商品作用域校验

模型仅输出封闭 JSON Schema 候选 `{ action: 'reply' | 'clarify' | 'handoff', replyText, citedKnowledgeItemIds, handoffReason }`（Responses 固定 `store:false`、`compatibleProvider` `openai_chat` 可控 `store:false`、`maxRetries:0`、无 tools），双侧限定 `productId IS NULL OR productId=currentProductId`。买家侧 MUST 完整生成并核验通过后再原子发布，严禁流式输出未核验 token。校验强制：`reply` 1–800 字、引用非空有效、`handoffReason=null`；`handoff` `replyText=null` 且原因非空；拦跨品引用与 HTML/外链，不通过转 `handoff` 零扣额。正式消息绑定 `knowledgeVersionId` 与 `citedKnowledgeItemIds`。

#### Scenario: 空实质回复、超长回复或跨商品引用
- **WHEN** 模型输出 `action='reply'` 配 `replyText=null`/空串/超 800 字，或在咨询商品 A 时引用商品 B 的 FAQ ID
- **THEN** 确定性核验器直接拦截并转为 `waiting_human`，不发布消息、不扣有效额度，且买家端未收到任何未核验流式片段。

### Requirement: 极性一致性、主体-数值事实核验与越权拦截

领域确定性核验器与 `Prompt-L0`/`Prompt-L1` 冻结规则 MUST 拦截退款/改价/改单/裁决承诺、索要凭据，以及**以「已查看卡密即永不退款」一刀切拒答合理售后**的违规表述（遇卡密失效、质量缺陷、交付异常或重复扣款须引导正式售后或平台审核）；并对 `action='reply'` 执行**极性一致性与主体-数值配对核验**：对照被引用知识条目的主体、肯定/否定限定与数值/时长/地区声明，拒绝否定反转（如“不支持海外→支持海外”）或同条目多数值错配；无法可靠核验时回退店主预批准标准片段或转 `handoff`，零扣有效额度。

#### Scenario: 合法引用 ID 但发生否定反转、数值错配或卡密一刀切拒退
- **WHEN** 知识原文声明“不支持海外，发货 10 分钟、售后 3 天”，模型合法引用该 ID 却输出“支持海外”或“售后 10 天”；或买家反馈卡密失效时模型宣称“查看过卡密永不退款”
- **THEN** 确定性核验器判定极性反转、数值错配或违规拒退，拦截发布并转为 `waiting_human`，不扣有效额度。

### Requirement: 免扣澄清追问确定性防滥用规则

模型 MUST NOT 自主决定回复是否免费计费。仅当输出 `action='clarify'` 且同时满足服务端全部确定性条件——① 店铺 `remainingReplies >= 1`、② 连续澄清 `clarifyConsecutive < 1` 且总澄清 `clarifyCountTotal < 2`、③ `replyText` 非空 1–200 字纯提问无结论、`citedKnowledgeItemIds=[]`、`handoffReason=null`——时方可按免扣追问发布（递增澄清计数，计入上游尝试预算与频控）；实质回复或人工介入后 `clarifyConsecutive` 归零；不满足或超限强制转 `handoff`。

#### Scenario: 连续免扣追问触达确定性上限或提示注入诱导
- **WHEN** 同一会话已发出 1 次免扣澄清后模型再次返回 `clarify`，或买家以提示注入诱导承诺退款
- **THEN** 确定性核验拦截并强制转为 `waiting_human` 提醒真人接管，零扣有效额度。

### Requirement: 持久化补位任务、行级租约与正常写回保护

后台补位保留 `CustomerServiceAiTask` 并经 `lib/pgRowLeaseWorker.ts` 认领（`TIMESTAMPTZ` 直比 `clock_timestamp()`、`M-01a/M-01b` 非空 CHECK、20s 优雅停机、`PG LISTEN` 仅优化，禁持锁调模型）。`claimNext()`（`SKIP LOCKED`）MUST 区分首次 `pending` 认领（`scheduledRunAt<=now AND aiGenerationId IS NULL AND attemptCount<maxAttempts`，禁匹配旧 token）与超租重认领（分支 3：`status='leased' AND leaseUntil<=now AND aiGenerationId IS NULL AND attemptCount<maxAttempts`）。写回（分支 2）校验 `status='leased' AND leaseToken=$token AND leaseUntil>now`；过期旧 Worker（分支 1）MUST 停零写。

#### Scenario: 租约过期但尚未被接管的旧 Worker 延迟返回
- **WHEN** Worker A 认领的任务已超 `leaseUntil`（尚无其他 worker 接管），随后 Worker A 拿到模型返回尝试写回
- **THEN** 写回事务锁内检测到 `leaseUntil <= clock_timestamp()` 后按分支 1 无条件停止零写入、零消息、零扣额度。

### Requirement: 首条与追问统一防抖防饥饿调度（M-02 方案 A）

连发追问置旧活跃任务 `superseded`，首条与追问 MUST 统一采用防饥饿公式：新增 `csAiMaxDebounceWaitSec`（默认 `20s`，`5..120s`，须 `>= csAiDebounceSec`），`effectiveMaxWait=max(csAiMaxDebounceWaitSec,debounceSec)`、`humanGraceFloor=unclaimed?burstStartedAt+aiGraceDelaySec:burstStartedAt`、`debounceUpperBound=max(humanGraceFloor,burstStartedAt+effectiveMaxWait)`、`scheduledRunAt=max(humanGraceFloor,min(dbNow+debounceSec,debounceUpperBound))`；按 `M-02` 方案 A 取本轮最早未回应买家文本作 `burstStartedAt`（排除系统事件/备注/商品卡），AI 发布、人工接管/回复、转人工或关会话后重置。

#### Scenario: 连发追问防饥饿且不截断人工下界，配置变更与非买家文本边界正确
- **WHEN** `unclaimed` 会话在同配置 `aiGraceDelaySec=30s, csAiDebounceSec=5s, csAiMaxDebounceWaitSec=20s` 下买家每 2 秒连发追问超 35 秒（期间夹杂商品卡/系统事件）；另测追问中途修改防抖配置及 `grace=0, debounce=60s, maxWait=20s`；另测售后首条及追加消息写库时使用锁后统一 `dbNow`
- **THEN** 同配置下 `scheduledRunAt` 单调不减、绝不早于 `humanGraceFloor` 且越过 `debounceUpperBound` 后具备可认领资格；中途修改配置按新参数重算并仍满足 `humanGraceFloor <= scheduledRunAt <= debounceUpperBound`（`effectiveMaxWait=60s` 不倒挂）；商品卡与系统事件不扰动 `burstStartedAt`，售后首条与追问共享一致数据库时钟锚点。

### Requirement: 超限过期任务独立回收 CAS 与终态代次守卫

针对超租（`leaseUntil <= clock_timestamp()`）的 `status='leased'` 任务，系统 MUST 执行五分支互斥且绝不命中留有历史租约的已终态行：① 已持久化外呼许可（`aiGenerationId IS NOT NULL`）任务**无论 `attemptCount` 大小**禁重认领（分支 4），由 `cs-ai-task-reaper` 按 `5→8` 锁序带 `status='leased' AND leaseToken=$expected` CAS 置 `failed_terminal(outbound_outcome_unknown)` 释放槽位、保预算、零扣额；② `aiGenerationId IS NULL AND attemptCount>=maxAttempts`（分支 5）同锁序同 CAS 置 `max_attempts_exhausted`。仅最新代次且正向态可推进 `waiting_human`，严禁覆盖人工接管或 `resolved`。

#### Scenario: 四类超租/终态回收分支精确分流与旧 Worker 隔离
- **WHEN** `maxAttempts=2` 任务出现四类回收态：① `status='leased'`、外呼许可未提交（`aiGenerationId IS NULL`）且 `attemptCount=2` 超租；② `status='leased'`、外呼许可已提交（`aiGenerationId IS NOT NULL`）且 `attemptCount=1 < 2` 在发 HTTPS 前/外呼期崩溃超租；③ `status='leased'`、外呼许可已提交（`aiGenerationId IS NOT NULL`）且 `attemptCount=2` 崩溃超租；④ 回收前已被人工认领或解决而进入 `superseded`/`discarded_stale`/`published` 且保留过期 `leaseToken`/`leaseUntil` 的终态行遇 `claimNext()` 与回收器扫描
- **THEN** ① 回收器按 `status='leased' AND leaseToken=$expected` CAS 置 `failed_terminal(max_attempts_exhausted)` 释放槽位（仅最新代次且正向态转 `waiting_human`），迟到旧 Worker 零写入；② 与 ③ 无论尝试次数是否耗尽均禁重认领、禁二次外呼，统一走分支 4 CAS 置 `failed_terminal(outbound_outcome_unknown)`（绝不误标 `max_attempts_exhausted`），保留 `AiGeneration.pending` 预算且零扣商家额度；④ 已终态行被 `claimNext()` 与回收器零命中、零重领、零覆写为 `failed_terminal`（所有分支均保留租约 CAS 与代次守卫）。

### Requirement: 发布前加锁复核与计费消息原子绑定

发布公开 AI 消息 MUST 在单一短事务内按全局无死锁偏序加锁：售后为 `Order FOR SHARE → 平台 AI 配置共享锁(20261008) → 账号治理共享锁(20260727, uid ASC) → Merchant FOR SHARE → SupportTicket FOR UPDATE → MerchantCsConfig FOR SHARE → PeriodGroup/Entitlement FOR UPDATE → AiTask FOR UPDATE`（售前省去 `Order`）。锁内通过检查点 ③ 后原子完成：① 写公开消息（`aiTaskId` UNIQUE）；② 实质答复扣 1 次额度（试用归 `0` 同事务结束权益并将 `PeriodGroup` 置 `grace`，不锁他会话）写唯一 `aiTaskId` 流水；③ 更新任务与 `receptionStatus='ai_replied'`（实质答复清零 `clarifyConsecutive`）；④ 同事务写通知与 `pg_notify`。任一步失败整体回滚。

#### Scenario: 发布事务与撤权或通知异常并发竞争
- **WHEN** 发布事务与管理员关总开关、封禁账号、店主暂停并发竞争，或通知落库异常回滚
- **THEN** 共享锁与排他锁严格串行化保证先提交撤权即丢弃发布；通知异常时消息、扣额度、流水全量原子回滚。

### Requirement: 系统级多副本预算预留、外呼许可线性化与锁内时钟对齐（S1a）

后台自动回复 MUST 经 `runSystemAiTask` 外呼许可短事务按 **`Slot -1 (平台预算锁 → 店铺预算锁) → [1 SHARE] → 2..7 SHARE → 8 (AiTask EX)`** 获锁，**获锁后单次读取 `dbNow = clock_timestamp()`**，锁内重验 `status='leased' AND leaseToken=$token AND leaseUntil>dbNow AND aiGenerationId IS NULL`、8 元组（`S3`）、全量授权/版本/熔断/`!AI_OUTBOUND_HARD_DISABLED` 与同 `dbNow` 上海日界预算（含遗留 `pending`）；任一失败整回滚零 `AiGeneration` 禁外呼，全通过则原子写 `AiGeneration(pending, createdAt=dbNow)` 与 `task.aiGenerationId` 并提交释锁后再发 HTTPS。

#### Scenario: 等待预算锁期间撤权/超租及跨上海零点预算对齐
- **WHEN** ① Worker A 等待预算锁期间任务超租/被接管/转人工或账号封禁；② 事务在上海 23:59:59 启动、等锁后于次日 00:00:01 获锁预留当日第 1 次预算；另两个副本并发争抢最后 1 次预算
- **THEN** ① 外呼许可短事务 CAS 检出失效整事务回滚、零 `AiGeneration`、零外呼；② 以获锁后单次 `clock_timestamp()` 计算次日日界并显式写入 `createdAt`；多副本并发仅 1 个预留成功不超发。

### Requirement: 三本计量隔离、共享熔断与进程级硬熔断降级（S2）

系统 MUST 隔离三本客服计量（Copilot/经营 Agent 保持按 `actorUserId`）：① 免费起草与预览各自独立，经 `lib/ai/csQuota.ts` 按平台→单店（`merchantId`）双层咨询锁预留上海日配额（含 `pending`）；② 自动回复上游尝试预算（`runSystemAiTask`）；③ 付费有效回复权益额度。熔断由下沉基础设施层 `lib/ai/csCircuitBreaker.ts` 读写 `CustomerServiceAiCircuitState`（零反向导入）。系统 MUST 提供高于 DB 的进程级硬开关 `AI_OUTBOUND_HARD_DISABLED`（默认 `false`），覆盖 `getLlmProvider`、`runAiTask`、`runSystemAiTask`、客服 Worker 与购买/试用交付校验 5 入口（生产 Compose 双角色映射为上线前置项），降级零扣额并退化纯人工（`AI-R05`）。

#### Scenario: 多副本免费配额竞争与启用态备份恢复进程级硬熔断
- **WHEN** ① 多副本跨店并发争抢最后 1 次平台级免费起草/预览配额；② 从「AI 已启用 + `csPaidPurchaseMode=all` + 含有效凭据与 `pending/leased` 行」备份恢复并设置双角色 `AI_OUTBOUND_HARD_DISABLED=true`
- **THEN** ① 严格仅 1 个预留成功不超发（遗留 `pending` 计入）；② 自动回复、免费起草与预览均零外呼，且新建付费购买/试用被短路拒绝零扣款，人工接待完全可用。

### Requirement: 隐私政策、积分规则与第三方模型合规告知

上线付费 AI 客服前，系统 MUST 升级内置法律文档 `privacy` 至 `1.2`（披露启用 AI 客服时非敏感公开咨询文本将经平台配置的第三方 AI 模型服务商处理、S 级与附件永不外发、遵循标准 API 保留边界不宣称零保留）并升级 `points-rules` 至 `2.1`（纳入商家付费客服通用积分扣费与退款规则）。买家售前页、售后首次发起页（`/support/new`）与售后详情页（`/support/:ticketNo`）均 MUST 显著展示 AI 身份标识、第三方模型处理提示与切勿粘贴密码/卡密提醒，并在发消息时上报 `aiDisclosureVersion`。

#### Scenario: 买家打开已启用 AI 客服的售前或售后对话框
- **WHEN** 买家进入已启用 AI 补位的售前页或既有售后工单详情页
- **THEN** 页面显著提示该店铺已启用 AI 客服补位、第三方模型处理边界与切勿粘贴敏感凭据，AI 回复明确标示 AI 身份。
