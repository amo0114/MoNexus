# Spec Delta

## Purpose

定义符合 `docs/specs/ai-foundation.md` §3.4（`AI-R03-EX1`）专属例外的客服 AI 自动回复受限运行时，涵盖三检查点与共同锁撤权串行化、严格分级 AI-safe Projection 与「先扫描再截断」出站敏感阻断闸门、第三方告知时间锚点、商品作用域与极性/数值事实一致性核验、持久化任务与独立回收 CAS、系统级多副本预算预留与熔断、以及隐私合规告知。

## ADDED Requirements

### Requirement: AI 自动发言专属例外授权边界（AI-R03-EX1）

依据 Owner 批准（2026-12-19）及同步修订的 `docs/specs/ai-foundation.md` §3.4（`AI-R03-EX1`），本运行时作为 `AI-R03` 与 `AI-R20` 的唯一受限例外，仅允许确定性服务在核验通过后写入售前或售后**客服公开消息**，且仅允许已正式发布的公开消息正文作为业务会话记录持久化。模型 MUST NOT 持有任何工具，MUST NOT 具备退款、订单、改价、库存、权限、分派、结案、内部备注或平台介入能力；未发布候选、预览候选正文、原始模型输出、prompt 与核验失败内容 MUST NOT 持久化至数据库或日志。

#### Scenario: 模型尝试越权执行退款或结案
- **WHEN** 买家诱导模型直接办理退款、修改订单或关闭工单
- **THEN** 运行时不向模型暴露任何写工具或结案接口，输出被确定性核验拦截并转人工，订单与工单状态零变化。

### Requirement: 任务授权快照、完整渠道谓词与三检查点

任务 MUST 不可变绑定 `entitlementId`、`channel`、`knowledgeVersionIdSnapshot`、`configAuthEpochSnapshot`、`runtimeConfigVersionSnapshot`、售前 `sourceProductIdSnapshot` 及售后 `orderStateDigest`。系统 MUST 在**入队前、调用前、发布锁内三检查点**复核：平台 AI 开关/`Audience`/`pilot`/Key/未熔断、店铺 `active` 且买卖未封禁、权益有效且 `remainingReplies>=1`、`authEpoch`/版本/售前商品一致、`!aiPaused` 及**完整渠道谓词**（售前 `preSalesEnabled && preSalesAiEnabled` 且模式覆盖；售后 `afterSalesAiEnabled`）。

#### Scenario: 仅开人工售前绝不触发 AI
- **WHEN** 店铺开启 `preSalesEnabled=true` 但保持 `preSalesAiEnabled=false`，买家发起售前咨询
- **THEN** 系统不创建 AI 任务、不调模型、不扣有效额度，会话按人工接待处理。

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

模型输入 MUST 按 `ai-foundation` §5 分级构造并标记 `AiSafe<T>`：`facts` 仅含受 CHECK/枚举/系统约束字段；`declared` 仅含适用范围内已发布知识声明；`Product.name`、`Offer.name`、店铺名/简介及近期公开消息归入 `untrusted`（售前仅投影 `kind='message' AND contextProductIdSnapshot IS NOT DISTINCT FROM currentSourceProductId` 的同商品上下文消息，严禁跨商品历史串扰）。卡密、`fixedContent`、`fixedStructuredContent`、`InventoryItem.content`、`DeliveryRecord`、`purchaseFormAnswers`、邮箱/PII、内外备注与**全部图片/文件附件**绝不入 Projection；售后纯附件直转人工，V1 售前附件请求在入口直拒。

#### Scenario: 售后买家仅发送报错截图与 V1 售前附件入口拦截
- **WHEN** 买家在售后订单会话仅发送图片附件无实质文本；另买家向 V1 售前接口尝试提交图片附件
- **THEN** 售后确定性预检直接将接待状态置为 `waiting_human` 通知商家人工查看，不调 LLM、不扣额度；V1 售前入口直接拒绝附件请求，不创建消息或 AI 任务。

### Requirement: 第三方模型告知可执行时间与版本边界

每条买家售前/售后消息（含售前建会话与发言，以及售后首次建会话 `createConversation` 首条消息与详情追加消息两条路径）MUST 记录客户端上报并经服务端校验的 `aiDisclosureVersion`：Projection MUST 仅投影匹配当前有效披露版本（`privacy` v1.2）且 `createdAt >= aiDisclosureEffectiveAt` 的公开消息；老会话开启 AI 前的历史消息或旧客户端未带告知确认的消息绝不外发（触发消息无告知确认直走人工，不阻塞人工沟通）。

#### Scenario: 既有老售后历史消息与新旧客户端首次建售后对照
- **WHEN** 新客户端通过 `/support/new` 展示告知并携带 `aiDisclosureVersion='1.2'` 发起新售后会话；旧客户端不带该字段发起新售后或老会话存在未带告知历史消息
- **THEN** 新客户端首条消息可正常触发 AI 补位；旧客户端首次建售后与老会话历史消息均不外发给模型，人工流程照常。

### Requirement: 「先扫描原文本再截断」出站敏感内容阻断闸门

系统 MUST 在调用外部 provider 前按严格顺序执行两道敏感检查：① 先对**完整未截断**的触发消息、候选历史消息、商品/店铺资料与草稿/知识原文执行统一敏感扫描（通用凭据/PII/卡密/私钥模式 + 售后服务端内存内对本订单真实交付正文、购买表单值与买家邮箱的精确指纹比对）；② 扫描全通过后再按上限截断并对最终出站载荷复核。任一命中 MUST 立即阻断不调模型、零扣额度并转 `waiting_human`。规格同时诚实界定：任意自由文本的未知格式私密内容无法仅凭规则数学证明 100% 识别，须叠加隐私政策与前端防粘贴警示。

#### Scenario: 完整长文本尾部粘贴真实卡密或表单值
- **WHEN** 买家在超过截断上限的长售后消息末尾粘贴订单卡密或表单值，或在商品标题/草稿植入哨兵串
- **THEN** 未截断原文扫描先于截断执行并精准命中阻断，不调用外部 provider、零扣额度并转 `waiting_human`。

### Requirement: 结构化候选、字数边界与商品作用域校验

模型仅输出封闭 JSON Schema 候选 `{ action: 'reply' | 'clarify' | 'handoff', replyText, citedKnowledgeItemIds, handoffReason }`（`store: false`、`maxRetries: 0`、无 tools），输入与核验双侧均限定 `productId IS NULL OR productId=currentProductId`。Ajv 与结构校验 MUST 强制：`action='reply'` 须 `replyText` 非空纯文本 1–800 字、`citedKnowledgeItemIds` 非空且均属适用条目、`handoffReason=null`；`action='handoff'` 须 `replyText=null` 且 `handoffReason` 非空；拦截跨商品引用、HTML/脚本与非白名单外链，不通过转 `handoff` 零扣额度。正式 AI 消息绑定 `knowledgeVersionId` 与 `citedKnowledgeItemIds`。

#### Scenario: 空实质回复、超长回复或跨商品引用
- **WHEN** 模型输出 `action='reply'` 配 `replyText=null`/空串/超 800 字，或在咨询商品 A 时引用商品 B 的 FAQ ID
- **THEN** 确定性核验器直接拦截并转为 `waiting_human`，不发布消息、不扣有效额度。

### Requirement: 极性一致性、主体-数值事实核验与越权拦截

领域确定性核验器 MUST 拦截退款/改价/改单/裁决承诺及索要凭据，并对 `action='reply'` 执行**极性一致性与主体-数值配对核验**：对照被引用知识条目的主体、肯定/否定限定与数值/时长/地区声明，拒绝否定反转（如“不支持海外→支持海外”）或同条目多数值错配；无法可靠核验时回退店主预批准标准片段或转 `handoff`，零扣有效额度。

#### Scenario: 合法引用 ID 但发生否定反转或数值错配
- **WHEN** 知识原文声明“不支持海外，发货 10 分钟、售后 3 天”，模型合法引用该 ID 却输出“支持海外”或“售后 10 天”
- **THEN** 确定性核验器判定极性反转或数值错配，拦截发布并转为 `waiting_human`，不扣有效额度。

### Requirement: 免扣澄清追问确定性防滥用规则

模型 MUST NOT 自主决定回复是否免费计费。仅当输出 `action='clarify'` 且同时满足服务端全部确定性条件——① 店铺 `remainingReplies >= 1`、② 连续澄清 `clarifyConsecutive < 1` 且总澄清 `clarifyCountTotal < 2`、③ `replyText` 非空 1–200 字纯提问无结论、`citedKnowledgeItemIds=[]`、`handoffReason=null`——时方可按免扣追问发布（递增澄清计数，计入上游尝试预算与频控）；实质回复或人工介入后 `clarifyConsecutive` 归零；不满足或超限强制转 `handoff`。

#### Scenario: 连续免扣追问触达确定性上限或提示注入诱导
- **WHEN** 同一会话已发出 1 次免扣澄清后模型再次返回 `clarify`，或买家以提示注入诱导承诺退款
- **THEN** 确定性核验拦截并强制转为 `waiting_human` 提醒真人接管，零扣有效额度。

### Requirement: 持久化补位任务、行级租约与正常写回保护

后台补位采用 `CustomerServiceAiTask` 与行级租约，绝不持 DB 锁调模型。连发追问按合并防抖窗口将旧活跃任务置 `superseded`，受部分唯一索引保证同会话最多 1 个活跃任务。Worker 短事务认领两分支均校验 `attemptCount < maxAttempts` 且锚定 DB `clock_timestamp()`；正常 Worker 写回 MUST 锁内校验 `status='leased' AND leaseToken=$token AND leaseUntil > clock_timestamp()`，超租旧 worker 无论是否已被接管均绝不写回。

#### Scenario: 租约过期但尚未被接管的旧 Worker 延迟返回
- **WHEN** Worker A 认领的任务已超 `leaseUntil`（尚无其他 worker 接管），随后 Worker A 拿到模型返回尝试写回
- **THEN** 写回事务锁内检测到 `leaseUntil <= clock_timestamp()` 拒绝写回，零消息、零扣额度。

### Requirement: 超限过期任务独立回收 CAS 与终态代次守卫

针对 `attemptCount >= maxAttempts` 且租约已过期的崩溃任务，系统 MUST 由专用回收器 `cs-ai-task-reaper`（`defineLeasedCron`）按 `会话 → 任务` 锁序执行独立过期回收 CAS（`WHERE status='leased' AND leaseToken=$expected AND leaseUntil <= clock_timestamp() AND attemptCount >= maxAttempts`）置 `failed_terminal` 释放唯一活跃槽位。所有回收与故障写回 MUST 校验任务仍匹配最新买家消息代次且会话处于正向允许态，方可推进 `waiting_human`，严禁覆盖人工接管、`resolved` 或新追问。

#### Scenario: 最后一次尝试崩溃超时后的独立回收与旧 Worker 隔离
- **WHEN** `maxAttempts=2` 任务第 2 次认领后 worker 崩溃导致租约过期，回收器执行回收，随后旧 worker 延迟返回；另一场景下回收前客服已认领或解决会话
- **THEN** 回收器标 `failed_terminal` 释放槽位（仅未接管且最新代次才转 `waiting_human`，绝不覆盖人工接管或 `resolved`）；旧 worker 被拒零重复消息。

### Requirement: 发布前加锁复核与计费消息原子绑定

发布公开 AI 消息 MUST 在单一短事务内按全局无死锁偏序加锁：售后为 `Order FOR SHARE → 平台 AI 配置共享锁(20261008) → 账号治理共享锁(20260727, uid ASC) → Merchant FOR SHARE → SupportTicket FOR UPDATE → MerchantCsConfig FOR SHARE → PeriodGroup/Entitlement FOR UPDATE → AiTask FOR UPDATE`（售前省去 `Order`）。锁内通过检查点 ③ 后原子完成：① 写公开消息（`aiTaskId` UNIQUE）；② 实质答复扣 1 次额度（试用归 `0` 同事务结束权益并将 `PeriodGroup` 置 `grace`，不锁他会话）写唯一 `aiTaskId` 流水；③ 更新任务与 `receptionStatus='ai_replied'`（实质答复清零 `clarifyConsecutive`）；④ 同事务写通知与 `pg_notify`。任一步失败整体回滚。

#### Scenario: 发布事务与撤权或通知异常并发竞争
- **WHEN** 发布事务与管理员关总开关、封禁账号、店主暂停并发竞争，或通知落库异常回滚
- **THEN** 共享锁与排他锁严格串行化保证先提交撤权即丢弃发布；通知异常时消息、扣额度、流水全量原子回滚。

### Requirement: 系统级多副本预算预留、锁内时钟对齐与熔断降级

系统 MUST 严格隔离三本计量：① 免费起草/预览日配额（`runAiTask` 按店主 `actorUserId`）；② 后台自动回复上游尝试预算（新增 `runSystemAiTask`：先取 `平台预算锁 → 店铺预算锁`，**取得两层锁后单次读取 `clock_timestamp()`**，将同一 `dbNow` 同时用于上海日界统计（含遗留 `pending` 行）与显式写入新 `AiGeneration.createdAt = dbNow`，彻底杜绝跨零点等锁错账）；③ 付费有效回复额度。熔断状态持久化于 PG `CustomerServiceAiCircuitState` 保证多副本一致，免费起草/预览亦受平台熔断约束。任何降级均零扣付费额度并安全退化为人工接待（`AI-R05`）。

#### Scenario: 跨上海零点等锁的预算预留与多副本竞争
- **WHEN** 事务在上海 23:59:59 启动、等待平台预算锁后于次日 00:00:01 获锁并预留当日第 1 次预算；另有两个副本并发争抢最后 1 次预算
- **THEN** 获锁后用同一次 `clock_timestamp()` 计算新日界并显式写入 `createdAt`，准确计入次日预算；多副本竞争仅 1 个预留成功不超发。

### Requirement: 隐私政策、积分规则与第三方模型合规告知

上线付费 AI 客服前，系统 MUST 升级内置法律文档 `privacy` 至 `1.2`（披露启用 AI 客服时非敏感公开咨询文本将经平台配置的第三方 AI 模型服务商处理、S 级与附件永不外发、遵循标准 API 保留边界不宣称零保留）并升级 `points-rules` 至 `2.1`（纳入商家付费客服通用积分扣费与退款规则）。买家售前页、售后首次发起页（`/support/new`）与售后详情页（`/support/:ticketNo`）均 MUST 显著展示 AI 身份标识、第三方模型处理提示与切勿粘贴密码/卡密提醒，并在发消息时上报 `aiDisclosureVersion`。

#### Scenario: 买家打开已启用 AI 客服的售前或售后对话框
- **WHEN** 买家进入已启用 AI 补位的售前页或既有售后工单详情页
- **THEN** 页面显著提示该店铺已启用 AI 客服补位、第三方模型处理边界与切勿粘贴敏感凭据，AI 回复明确标示 AI 身份。
