# Spec Delta

## Purpose

定义符合 `docs/specs/ai-foundation.md` §3.4（`AI-R03-EX1`）专属例外的客服 AI 自动回复受限运行时，涵盖三检查点与共同锁撤权串行化、8 元组多态完整性、`Slot -1 → [1]..9` 外呼许可线性化、五分支互斥回收与终态保护、进程级硬熔断 `AI_OUTBOUND_HARD_DISABLED`、统一单调防抖防饥饿（`M-02` 方案 A 与抑制水位）、应用层零扩展 `unigram+bigram` 词法基线（`lib/ai/csLexicalRetrieval.ts`，不用 `pg_trgm`）、职责拆分的 AI-safe Projection（`projection.ts`）与独立敏感比对器（`outboundGate.ts`）、确定性上下文硬顶与 V1 零摘要/零长期记忆守卫、分渠道买家日限额与重复消息模板降级、商家低水位告警与 `merchant_burn` 异常消耗熔断、`Tool-L0`/`Prompt-L0~L4`/`Test-L1~L3` 分层边界、第三方告知时间锚点、商品作用域与极性/数值核验、共享基础设施配额与熔断及隐私合规告知。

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

### Requirement: 确定性上下文预算分配与硬顶超限拒绝（AI-R13）

单会话不硬切总/小时 AI 回复轮次，改为由上下文硬顶控界：Projection（`projection.ts`）MUST 固定保留 `facts`、`declared`、`untrusted` 三分区，按待校准安全初值（`12,000` 字符、`8,192` 输入 tokens、`1,024` 输出与 `512` 余量预留、单触发 `2,000` 字符、近期 `12` 条不含触发消息）与模型窗口取严执行裁切（绝不泄露未授权/关闭记忆存在性）。V1 裁切（及未来启用摘要压缩）后若必要分区或单触发消息仍超硬顶，MUST 按 `AI-R13` 拒调（零 `AiGeneration`/预算/扣额）并转 `waiting_human`，绝不自动结案。

#### Scenario: 必要分区或估算超上下文硬顶拒绝外呼与未授权记忆零泄露
- **WHEN** 构造超过特征字符/Token 硬上限（或模型上下文窗口不足/未知）的必要分区上下文，或存在未启用/未授权记忆配置
- **THEN** 超限时 fail-closed 拒绝外呼（零 `AiGeneration`、零上游尝试预算占用、零商家有效额度扣减）并转 `waiting_human`（不自动结案、不影响 24h 介入计时）；未授权或已关闭记忆按无数据处理，不向模型透露存在性或原因。

### Requirement: 触发消息语义完整、整条 FAQ 裁切与按 action 判别引用

系统 MUST 先对完整未截断原文完成 `outboundGate.ts` 敏感扫描（触发消息超单条预算亦先扫敏）再执行裁切。触发消息 MUST 保持语义完整且仅出现一次，超单条预算直转 `waiting_human`；FAQ MUST 整条进出并由投影器留存内存态 `retainedKnowledgeItemIds`：仅 **`action='reply'`** MUST 要求 `citedKnowledgeItemIds` 非空且 `⊆ retainedKnowledgeItemIds`，`clarify` 与 `handoff` 强制为空数组；词法零命中或预算全裁致空集时均禁止 `reply`，仍允许合规 `clarify` 或 `handoff`。近期滑窗最多 `12` 条且不含触发消息，未披露历史绝不外发。

#### Scenario: 超长触发消息语义保护、整条 FAQ 入模集合引用、空集澄清与混合披露滑窗
- **WHEN** ① 当前触发消息超 `2,000` 字安全预算（如末尾含否定反转语义或敏感指纹）；② FAQ 预算裁切移除已发布同商品条目 B 仅留 A（模型仍引用 B），或因词法零命中/预算全裁致 `retainedKnowledgeItemIds=[]` 时模型分别返回 `reply` 与合规 `clarify`；③ 会话含未披露老消息与已披露新消息且超出滑窗长度
- **THEN** ① 先扫未截断敏感再直转 `waiting_human` 零外呼；② 引用未入模条目 B 被拦，空集下 `reply` 全禁而合规 `clarify` 放行且零扣有效额度；③ 滑窗剔除较早历史时置 `truncated: true`、触发消息仅出现一次且未披露历史零出站。

### Requirement: V1 应用层词法基线检索与向量化对照门禁

V1 知识检索 MUST 放弃 `pg_trgm` 并写死应用层零扩展共享纯函数 `lib/ai/csLexicalRetrieval.ts`（M2b 预览按绑定当前 `draftHash` 草稿与 `itemKey`、M3b 正式运行按当前已发布知识版本与 `itemId`，均由调用方先硬过滤店铺与商品作用域）：对当前触发消息抽取 CJK `unigram+bigram` 与连续 ASCII 词元，按整数基点计算对 `question`、`questionVariants`、`keywords` 的去重最佳字段查询覆盖率（重复词元不加权、禁跨字段拼虚假 bigram）；`keywords` 与 `questionVariants` MUST 仅用于服务端检索、绝不注入 Prompt。V2 向量化仅当独立离线 `Test-L3` 证实该基线不达标且嵌入有实质净增益、跨店/跨品误引=0 时立项，禁拿 `pg_trgm` 当稻草人。

#### Scenario: 词法非叠加防作弊、双输入来源隔离、变体不入模与预览运行同算法
- **WHEN** ① 商家首次发布前（`activeKnowledgeVersionId=null`）预览草稿，或已有 v1 时预览内容不同的 v2 草稿；② 单条 FAQ 重复堆砌关键词或在相邻字段边界拼接碎片；③ 校验发往 LLM 的 Prompt 载荷
- **THEN** ① 首次草稿预览可正常召回草稿 FAQ，v2 预览仅匹配当前 `draftHash` 草稿绝不命中旧 v1；② 重复关键词不增分且跨字段不产生虚假 bigram，预览与正式运行同算法；③ `keywords` 与 `questionVariants` 均不入 Prompt，仅投喂必要引用标识（`itemId`/`itemKey`）与 `question`/`approvedAnswer`/`assertions`。

### Requirement: 三维优先级分离、事实权威序与短期权威状态边界

运行时 MUST 严格区分指令优先级（`Prompt-L0..L4`）、事实权威序（实时 PG `facts` > 当前 `activeKnowledgeVersionId` `declared` > 近期原文 > 未来摘要 > 未来偏好）与预算保留序：商家 FAQ 不得覆盖订单真实状态，买家原文不得改 DB 事实，未知保持 `null`（`AI-R15`），历史 AI 回复无事实权威性且禁作知识引用。V1 短期状态仅实时投影既有权威列，切商品后 `initialProductId` 与 `orderStateDigest` 不暴露给模型。

#### Scenario: 历史 AI 回复与最新事实冲突及内部校验字段隔离
- **WHEN** 会话中存在旧知识版本下已发布的历史 AI 回复与最新订单/知识事实冲突，或售前已完成 `A→B` 商品切换
- **THEN** 历史 AI 回复不得升级为 `facts` 亦不得作为 `citedKnowledgeItemIds` 依据，实时 PG 事实与当前生效知识版本无条件优先；切商品后 `initialProductId` 与售后 `orderStateDigest` 均不作为模型可见字段外发。

### Requirement: V1 零滚动摘要与零长期记忆持久化守卫

V1 客服运行时 MUST 通过启动与功能守卫严禁调用任何滚动摘要模型（含无落库即时摘要再喂给客服模型），严禁读取或持久化任何长期记忆，严禁在 DB、日志、指标、Sentry 或 Checkpoint 落盘摘要或记忆正文；售前 `A→B→A` 切回不得复活旧商品任务或过期派生上下文。未来滚动摘要、短期工作记忆持久化与四作用域长期记忆均须另立独立专项变更并同步完成 `AI-R20` 与 `ai-foundation.md` §8 双重授权、隐私升级与用户查看/删除控制面。

#### Scenario: V1 误启摘要或长期记忆拦截、A→B→A 不复活与全通道零正文哨兵
- **WHEN** 在配置或测试中尝试开启滚动摘要（含无落库即时摘要）或长期记忆读写，或售前执行 `A→B→A` 商品切回并注入记忆/摘要哨兵串
- **THEN** V1 启动或功能守卫直接拒绝启用；`A→B→A` 不复活旧商品任务或过期派生上下文；数据库、应用日志、指标、Sentry 与 Checkpoint 中摘要和记忆正文哨兵为零。

### Requirement: 结构化候选、字数边界与商品作用域校验

模型仅输出封闭 JSON 候选 `{ action: 'reply' | 'clarify' | 'handoff', replyText, citedKnowledgeItemIds, handoffReason }`（Responses `store:false`、`openai_chat` 可控 `store:false`、`maxRetries:0`、无 tools），双侧限定 `productId IS NULL OR productId=currentProductId`。买家侧 MUST 完整生成核验后原子发布，严禁流式未验输出。按 `action` 判别：`reply` 1–800 字、`citedKnowledgeItemIds` 非空且 `⊆ retainedKnowledgeItemIds`、`handoffReason=null`；`clarify` 1–200 字、`[]`；`handoff` `replyText=null`、`[]`、原因非空；禁凭未入模变体承诺放行，拦跨品与 HTML/外链。

#### Scenario: 空实质回复、超长回复、跨商品引用或变体越权承诺
- **WHEN** 模型输出 `action='reply'` 配 `replyText=null`/空串/超 800 字，或引用跨商品/被预算裁切的 FAQ ID，或仅依据未入模问法变体中的附加条件作出原答案未覆盖的承诺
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

连发追问置旧任务 `superseded`，首条与追问 MUST 统一防饥饿公式：`csAiMaxDebounceWaitSec`（默认 `20s`，`5..120s`，`>= csAiDebounceSec`），`effectiveMaxWait=max(maxWait,debounce)`、`humanGraceFloor=unclaimed?burst+grace:burst`、`upper=max(humanGraceFloor,burst+effectiveMaxWait)`、`scheduledRunAt=max(humanGraceFloor,min(dbNow+debounce,upper))`；按 `M-02` 方案 A 统一 `contextSegmentStartId`（售前最近 `product_card.id` 划界但不作锚点）与 `lastProcessedBuyerBoundary`，仅查同商品上下文且 `id > boundary` 的最早买家文本作 `burstStartedAt`。

#### Scenario: 连发追问防饥饿、商品切换上下文隔离与配置变更边界正确
- **WHEN** ① `unclaimed` 会话在同配置 `grace=30s, debounce=5s, maxWait=20s` 下连发追问超 35 秒，另测改配置与 `grace=0,debounce=60s,maxWait=20s` 及售后锁后 `dbNow`；② 商品 A 寒暄完成抑制后切换商品 B 发首条真实咨询，或执行 `A→B→A` 切回后再发咨询
- **THEN** ① 同配置下 `scheduledRunAt` 单调不减且严守上下界，商品卡不作 `burstStartedAt`，售后与售前时钟一致；② A 抑制后切 B 与 `A→B→A` 均以 `contextSegmentStartId` 隔离旧段消息，新段完整保留 `humanGraceFloor` 不提前到期。

### Requirement: 分渠道买家日限额与售后 AI 补位分钟频控

系统不设单买家占商家权益百分比上限，也不硬切单会话轮次；单买家日限额 MUST 仅作异常频次防护并按渠道独立计量（售后放宽：`csAiBuyerDailyLimitPreSales` 默认 `20`、`csAiBuyerDailyLimitAfterSales` 默认 `50`，写校验强制售后 `>=` 售前，非法存量组合整组回退安全默认）：基于上海日 `AiGeneration`（`actorRole='system', actorUserId=NULL`）经检查点 ② `Slot -1` 权威校验，超限整回滚并另起租约 CAS 转人工（检查点 ③ 禁以 `used>=limit` 误丢合法第 20/50 次）。另设售后 AI 补位分钟频控 `csAfterSalesBuyerRateLimitPerMin=30`，仅停 AI 补位、绝不向售后发言接口返 `429` 或阻塞投诉/介入。

#### Scenario: 售前第 20/21 次、售后第 50/51 次并发竞争与售后分钟频控隔离
- **WHEN** ① 同买家多店并发争抢售前第 20 次与售后第 50 次外呼许可，并继续触发第 21/51 次；② 买家 1 分钟内向售后工单提交 31 条补充证据消息
- **THEN** ① 第 20 次售前与第 50 次售后各仅 1 笔取得许可并成功发布（不被检查点 ③ 误丢），第 21/51 次许可整回滚并由合法租约持有者转 `waiting_human`（不自动结案、不改 24h）；② 售后第 31 条消息正常落库且人工/证据/介入零受阻，仅停止 AI 自动补位。

### Requirement: 重复与无意义消息确定性模板降级

防抖窗到期后，Worker 确定性预检 MUST 保守识别纯寒暄/无意义或内存短窗重复刷屏消息（严格排除「不行/没用/退款/卡住了」、澄清后「是/否」、报错码/规格/短商品名及刚收 AI 回复后复问，复问优先转人工；不建绕过 `AI-R21` 的持久化指纹库），按 `Slot 5 EX → 8 EX` 校验最新代次/租约/正向态后置任务 `discarded_stale(suppressed_meaningless|suppressed_duplicate)` 推进 `lastProcessedBuyerBoundary`，并在超冷却（`60s`）时写服务型透明 `kind='event'` 系统事件（售后 `visibility='public'`，零外呼、零扣额、不改首响与 24h SLA）；连续抑制满 `3` 轮转 `waiting_human`。

#### Scenario: 寒暄补问合并、冷却推进水位、连续抑制转人工与真人接管竞态
- **WHEN** ① 买家发「在吗」`1.5s` 后补充具体问题；② 买家连续发送无意义消息命中冷却期；③ 抑制 Worker 写回瞬间客服完成真人接管；④ 买家在刚收到 AI 回复后再次复问同一问题
- **THEN** ① 防抖窗合并后正常进入实质处理不误抑制；② 冷却期内省略重复系统事件但推进任务终态与处理水位，满 `3` 轮转 `waiting_human`；③ `5→8` 锁内核验检出真人接管后旧抑制任务零覆写；④ 刚收 AI 回复后复问直接转人工不以模板敷衍。

### Requirement: 商家额度低水位与耗尽店主专属告警

检查点 ③ 实质扣减有效回复额度（遵循计费规格守恒契约）首次穿越低水位（默认 `20%`，`1..99%`）或归 `0` 时，同事务 MUST 经专用 `emitCsEntitlementAlert`（`category='support'`、收件人仅当前 `Merchant.userId`、按 `Notification` 唯一键每权益每档去重，严禁进入 Slot 7 后反向拿低槽位锁）通知店主；REST 列表/详情/未读与 SSE 广播前 MUST 实时复核当前店主身份且未封禁（防换主或降级 `staff` 泄露），SSE 不暴露确切剩余额度；`notificationEnabled=false` 跳过写通知但前端仍展示实时低水位状态。

#### Scenario: 双会话并发低水位去重、通知开关关闭与换主或降级零泄露
- **WHEN** ① 双会话并发扣减穿越低水位/最后 1 次额度；② 店铺 `notificationEnabled=false` 触发低水位；③ 店主变更或原店主降级为普通 `staff` 后访问通知 REST 与 SSE
- **THEN** ① 仅生成 1 条去重通知且不阻塞正常提交；② 不强制创建通知，商家权益界面仍显示实时低水位；③ REST 与 SSE 实时鉴权拒绝非当前店主读取，零泄露。

### Requirement: 商家异常消耗熔断与成本归因观测

系统 MUST 复用 `CustomerServiceAiCircuitState` 设三域隔离 `merchant_burn:<id>`（`[max(dbNow-window,windowStartedAt),dbNow]` 有效消费+在途仅作异常信号，不预占额度）：检查点 ② 触顶先回滚再另起 `4→6→7→9 EX` 治理事务开熔断与告警；检查点 ③ 持 `7 EX → 8 EX → 9`（固定三域序 `merchant_burn EX`）拦先开熔断且不自我误杀，并在第 N 次消费触顶的同一 ACID 事务内原子开熔断与落一次店主告警（零崩溃与滑窗边沿漏报）；仅管理 MFA 提前复位（更新 `windowStartedAt=dbNow` 防旧流水误复触），`half_open` 经 `9 EX` 至多 1 笔真实探测。`NULL` usage 禁算零成本并报低基数指标。

#### Scenario: 滑窗边沿第 N 次发布原子开熔断、复位不误复触与二段提交防回滚丢告警
- **WHEN** ① 权益总量 50（滑窗 600s、阈值 15），消费发生于 `0,120,…,480,599` 秒，第 15 次发布提交后立即终止 Worker 且无后续新请求；② 管理员 MFA 复位 `merchant_burn` 后紧接着成功发布 1 笔新回复；③ 检查点 ② 触顶触发许可回滚并与检查点 ③ 并发竞争；④ 冷却到期进入 `half_open`
- **THEN** ① 第 15 次发布同一事务内已原子打开 `merchant_burn` 并恰发 1 条店主告警，Worker 终止且无新请求零丢失；② 复位推进 `windowStartedAt=dbNow`，新发布绝不被复位前 15 笔旧流水误二次触发；③ `Slot 7` 串行保证不因许可回滚丢告警亦不重复告警；④ `half_open` 至多放行 1 笔真实合格探测，成功发布后同事务收敛为 `closed`。

### Requirement: 超限过期任务独立回收 CAS 与终态代次守卫

针对超租（`leaseUntil <= clock_timestamp()`）的 `status='leased'` 任务，系统 MUST 执行五分支互斥且绝不命中留有历史租约的已终态行：① 已持久化外呼许可（`aiGenerationId IS NOT NULL`）任务**无论 `attemptCount` 大小**禁重认领（分支 4），由 `cs-ai-task-reaper` 按 `5→8` 锁序带 `status='leased' AND leaseToken=$expected` CAS 置 `failed_terminal(outbound_outcome_unknown)` 释放槽位、保预算、零扣额；② `aiGenerationId IS NULL AND attemptCount>=maxAttempts`（分支 5）同锁序同 CAS 置 `max_attempts_exhausted`。仅最新代次且正向态可推进 `waiting_human`，严禁覆盖人工接管或 `resolved`。

#### Scenario: 四类超租/终态回收分支精确分流与旧 Worker 隔离
- **WHEN** `maxAttempts=2` 任务出现四类回收态：① `status='leased'`、外呼许可未提交（`aiGenerationId IS NULL`）且 `attemptCount=2` 超租；② `status='leased'`、外呼许可已提交（`aiGenerationId IS NOT NULL`）且 `attemptCount=1 < 2` 在发 HTTPS 前/外呼期崩溃超租；③ `status='leased'`、外呼许可已提交（`aiGenerationId IS NOT NULL`）且 `attemptCount=2` 崩溃超租；④ 回收前已被人工认领或解决而进入 `superseded`/`discarded_stale`/`published` 且保留过期 `leaseToken`/`leaseUntil` 的终态行遇 `claimNext()` 与回收器扫描
- **THEN** ① 回收器按 `status='leased' AND leaseToken=$expected` CAS 置 `failed_terminal(max_attempts_exhausted)` 释放槽位（仅最新代次且正向态转 `waiting_human`），迟到旧 Worker 零写入；② 与 ③ 无论尝试次数是否耗尽均禁重认领、禁二次外呼，统一走分支 4 CAS 置 `failed_terminal(outbound_outcome_unknown)`（绝不误标 `max_attempts_exhausted`），保留 `AiGeneration.pending` 预算且零扣商家额度；④ 已终态行被 `claimNext()` 与回收器零命中、零重领、零覆写为 `failed_terminal`（所有分支均保留租约 CAS 与代次守卫）。

### Requirement: 发布前加锁复核与计费消息原子绑定

发布公开 AI 消息 MUST 在单短事务按偏序加锁：售后 `Order SHARE → 平台配置 SHARE(20261008) → 账号治理 SHARE(20260727,uid ASC) → Merchant SHARE → Ticket EX → Config SHARE → PeriodGroup/Entitlement EX → AiTask EX → CircuitState(固定三域序 merchant:<id> SHARE → merchant_burn:<id> EX → platform SHARE)`（售前省 `Order`）。锁内过检查点 ③ 后原子完成：① 写公开消息（`aiTaskId` UNIQUE）；② 实质答复扣 1 额（试用归 0 置 `grace`，不锁他会话）写流水；③ 更新任务与状态；④ 写通知（含低水位/耗尽与触顶原子开熔断去重）与 `pg_notify`。任步失败整回滚。

#### Scenario: 发布事务与撤权或通知异常并发竞争
- **WHEN** 发布事务与管理员关总开关、封禁账号、店主暂停并发竞争，或通知落库异常回滚
- **THEN** 共享锁与排他锁严格串行化保证先提交撤权即丢弃发布；通知异常时消息、扣额度、流水全量原子回滚。

### Requirement: 系统级多副本预算预留、外呼许可线性化与锁内时钟对齐（S1a）

后台自动回复 MUST 经 `runSystemAiTask` 外呼许可短事务按 **`Slot -1 (平台→店铺预算锁 EX) → [1 SHARE] → 2..7 SHARE → 8 (AiTask EX) → 9 (固定三域序；half_open 探测 CAS 为 9 EX)`** 获锁，**锁后单次 `dbNow = clock_timestamp()`** 重验租约/8 元组/全量授权/三域熔断/`!AI_OUTBOUND_HARD_DISABLED` 与同 `dbNow` 上海日预算（含 `pending`）及异常滑窗；任一失败整回滚零 `AiGeneration` 禁外呼，通过则原子写 `AiGeneration(pending, createdAt=dbNow)` 与 `task.aiGenerationId` 释锁后再发 HTTPS。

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
