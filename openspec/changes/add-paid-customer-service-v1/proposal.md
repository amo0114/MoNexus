# Proposal

## Why

MoNexus 目前仅提供买家与商家围绕**已下单订单**的纯人工售后会话（`add-support-merchant-conversations`），缺少下单前的**售前咨询**通道，也没有商家自助维护知识与 AI 无人值守补位能力：买家无法在商品页或店铺页就交付方式、适用条件、售前疑问向商家咨询；小微商家在非值守时段容易漏接售前与常规售后问题。本提案为 V1 引入**按店付费（含可试用）的售前与售后客服服务**，在“买家免费、真人优先认领、AI 仅在真人未接待时按预发布知识安全补位、绝不假装真人、绝不触碰资金/订单/结案”的原则下，形成完整的商业化与风控闭环。

## What Changes

- **商家付费客服套餐与权益账本（`customerServiceBilling`）**：
  - 按店铺（`merchantId`）提供固定服务期与连续服务段（`CustomerServicePeriodGroup`）的客服服务（同时包含售前与售后两渠道使用权 + 本期整数有效 AI 回复额度），支持单店一次性免费试用与续费（单店最多 1 个 `active` + 1 个 `scheduled` 预续期）。
  - 商家通过**通用积分（`general` 桶）**主动购买，参考既有推广扣费模式先校验 `assertSpendingNotRestricted` 再经 `wallet` 扣款，独立服务购买单（`CustomerServicePurchaseOrder`）冻结套餐快照（价格、服务天数、有效回复额度、套餐版本），校验 `expectedPricePoints` / `expectedPlanVersion` 与 `Idempotency-Key`，**扣款与服务期权益/额度流水在同一数据库事务内原子完成**；余额不足整事务回滚。
  - 区分付费期与试用期结束语义：付费期“额度耗尽 ≠ 到期”（到期前售前人工照常，且 AI 的实质回复与免扣澄清一并暂停）；**试用期有效额度耗尽时同事务同步结束服务期**。无预续期衔接的服务期结束后，关联服务段立即逻辑进入 **7 天人工收尾窗口**，到期实时拒写并由后台任务关闭存量售前会话，续费开启全新服务段与新售前会话。
  - 提供管理员一次性幂等退款调整（原路退回 `general` 桶）与独立防重的平台停服补偿，二者共用购买单与权益锁并通过结构化 `outageEventId` 与已消耗补偿规则实现**双向互斥防重复赔付**。
- **商家客服配置、免费 AI 起草与发布门禁（`merchantCustomerService`）**：
  - 每店自主维护客服配置与知识库，支持**最低四项配置**（服务说明与接待边界、至少 1 条有效 FAQ 知识条目——含标题 `question`、选填 `keywords` 与发布时商家确认的 `questionVariants` 问法变体——售后/履约与退换边界声明、转人工触发与兜底话术），并对含关键词与变体在内的草稿执行敏感内容预检；发布不可变知识版本时在 `MerchantCsKnowledgeVersion.faqItemsSnapshot` 中为每条 FAQ 固化不可变 `itemId`、稳定 `itemKey`、上述字段与带版本的内容指纹 `contentHash`（零新迁移），供 V1 应用层词法检索及未来 V2 向量增量嵌入留位，V1 全程零向量库、零 PG 扩展与零嵌入外呼。
  - 遵循 **草稿 → 免费 AI 引导起草（可选） → 固定 3 类预览测试全部核验通过并确认 → 发布不可变知识版本 → 开启售前/售后渠道开关** 流程；支持一键暂停与版本回滚，每次授权变更单调递增 `authEpoch` 并即时失效在途任务。
- **售前咨询独立渠道（`preSales`）**：
  - 新增与 `SupportTicket` 完全隔离的售前咨询会话模型（显式区分 `open | grace | closed` 状态并绑定连续服务段 `servicePeriodGroupId`），不占用工单上限、不引入平台介入；V1 售前固定仅支持纯文本，不开放图片/文件附件上传。
  - 买家**必须登录且无条件强制完成邮箱验证**（不受全局 `emailVerificationRequiredForValue` 开关放宽）方可发起售前会话与发问；买家不付费；由服务端复用登录用户可见性（`status='active'` 且 `archivedAt=null`）校验并派生 `merchantId`，非本人买家与非本店成员一律返回 404，商家侧排除本人发起会话。
  - 保留同买家同店同服务段最多 1 个 `open` 售前会话，新增**同店多商品上下文切换卡**（从本店另一商品点进已有会话时经「发送此商品」切换 `sourceProductId`、写入 `product_card` 并立即作废旧商品在途 AI 任务）；商品页/店铺页桌面端以轻量侧边抽屉打开、移动端全屏进入，展示店铺营业时间说明与接待状态（不做实时在线绿点）。
  - 未开通或非 `active` 店铺不开新售前；服务期结束后存量售前仅允许 7 天人工收尾且永久禁 AI、不可借续费/追问绕过，续费后可在新服务段开启全新售前会话。
- **售后订单会话扩展（`support` 扩展）与 V1 在线实时体验增补（Owner 2026-12-19 拍板 A1–A3 / B1–B4 / B7）**：
  - 复用既有订单会话（`channel = 'merchant'`），引入与工单状态解耦的**接待状态与认领机制**（先认领再补位、认领 ≠ 工单分派、真人接管失联自动回待人工 `waiting_human`）。
  - **买家显式「一键转人工」**：售前与售后 AI 启用对话窗均提供「转人工客服」按钮，幂等切 `waiting_human`、立使在途 AI 失效（零扣额度）、保留已认领真人不踢人，与「联系平台」「申请平台介入」独立解耦，转人工后**禁止自动恢复 AI**。
  - **三端实时上屏与参与者级会话未读**：复用既有 SSE 通道新增零正文控制帧 `cs.sync`（不改变 `notificationEnabled!=1` 返回 `404` 的既有契约，降级/关闭时前台可见页轮询兜底），配合增量拉取（`afterMessageId`）与参与者级阅读游标表 `ConversationReadState`（多端单调前进、同店客服互不覆盖、内部备注不增买家未读、撤权后 REST 即刻回收防泄露）；全站导航提供常驻「客服消息」快捷入口与未读角标。
  - `SupportTicketMessage` 新增 `senderType`（全系统事件写入口显式写入 `'system'` 并加数据库一致性约束）；AI 公开回复显式标记 AI 身份，**绝不写入 `firstRespondedAt` / `platformRespondedAt`、不改变商家 24h 首响超时或平台介入后 24h 响应 SLA**；`resolved` 买家追加重开沿用既有规则且不触发 AI；保持订单终态 30 天限制仅作用于新建会话。
  - 同步补齐既有通知 SSE 协议及查询白名单缺失 `'support'` 类别的问题，并扩展售前/客服接待安全摘要通知。
- **客服 AI 受限运行时与 `ai-foundation` §3 专属例外（`customerServiceAi`）**：
  - 依据 Owner 批准（2026-12-19），同步修订 [`docs/specs/ai-foundation.md`](../../../docs/specs/ai-foundation.md) §3（新增 §3.4 `AI-R03-EX1`），确立付费客服自动发言的唯一受限例外：店主预发布知识授权 → 模型仅生成 `Tool-L0` 无工具结构化候选 → 确定性服务在入队、调用前、发布前**三检查点**核验授权与五重门禁后仅写入客服公开消息（仅正式发布正文可作为业务对话入表，未发布候选/原始输出/prompt 仍严禁持久化）；**模型绝不持有退款、订单、库存、价格、权限、结案能力**。
  - 后台补位采用**方案 A″ + S-0**：保留 `CustomerServiceAiTask` 为 V1 客服唯一任务真源，新增薄行级租约循环原语 `server/src/lib/pgRowLeaseWorker.ts`（`leaseToken` + 锁内 `leaseUntil > clock_timestamp()`）、外呼许可线性化短事务（`Slot -1 → [1]..9`）、五分支互斥回收、进程级硬熔断 `AI_OUTBOUND_HARD_DISABLED` 与共享基础设施层 `lib/ai/csQuota.ts` / `lib/ai/csCircuitBreaker.ts` / `lib/ai/csLexicalRetrieval.ts`（V1 写死零扩展应用层 `unigram + bigram` 查询覆盖率词法基线，放弃 `pg_trgm`，草稿预览与正式运行共用）；支持首条与追问统一的防饥饿调度（`M-02` 默认方案 A 零新迁移，结合确定性抑制任务推进处理水位）、代次失效与防滥用体系（**不设单买家占商家权益百分比上限，不硬切单会话轮次**，改为上下文字符/Token 硬顶超限转人工、分渠道单买家日频次限额且售后放宽、售后 AI 补位分钟频控不阻塞人工提交、重复/无意义消息透明 `kind='event'` 模板降级零模型调用、商家额度低水位/耗尽店主专属告警及 `merchant_burn` 三域隔离异常消耗熔断，且全部防滥用措施绝不自动结案）；在 Phase 0 / Phase 2 (M3) 预埋通用 Agent 四件套逻辑契约与纯基础设施 TS 端口（`server/src/lib/ai/agent/` + `customerServiceAi/linearCsPipeline.ts`，`S-0` 零额外迁移、零新增外部依赖），为 V2 成熟图编排演进留口且严禁自研图编排引擎。模型调用全程在事务外执行，发布前按无死锁全局偏序加锁复核（售后含 `Order FOR SHARE` 校验订单状态与事件指纹，绝不触碰其他存量会话行锁），**公开消息写入 + 扣 1 次有效额度 + 额度流水 + 站内通知同事务原子提交**。
  - 严格按 `ai-foundation` §5 分级隔离敏感数据，拆分 `projection.ts`（零 S 级、V1 默认不投影钱包余额、确定性上下文预算与完整性保护的近期原文滑窗及既有权威会话列实时投影，严禁调用滚动摘要或持久化长期记忆）与 `outboundGate.ts` 独立出站敏感指纹比对器（卡密/交付/购买表单/内部备注/PII/附件永不进模型，自由文本命中敏感指纹或模式即刻阻断转人工），限定商品适用知识范围与事实/数值溯源校验（禁「已查卡密即永不退款」一刀切与买家侧未验流式输出），实现系统级多副本预算预留与 PG 持久化熔断，并同步修订隐私政策与积分规则。

## Out of Scope

- 具体套餐定价、试用时长天数、套餐包含有效回复额度数值（本提案留白，由试点运营通过后台套餐与配置确定）。
- 买家向商家或平台支付咨询费用（买家端永久免费）。
- 平台自营商品/订单（`merchantId = null`）的售前 AI 客服或商家付费套餐购买。
- 模型直接执行任何交易或治理写动作（退款、补救、改价、调库存、分派、结案、写内部备注、发起平台介入）。
- 图片/附件的多模态理解、OCR、语音客服、第三方 IM（微信/Telegram）桥接、主动营销群发。
- 加油包/按量后付费账单、多级自动路由技能组、客服个人绩效考核报表、多模型自动 fallback 链路、客服实时在线心跳绿点（V1 仅展示营业时间说明与接待状态）。
- **已拍板但明确不纳入 V1 实施的后续路线图（仅作演进边界与预埋依据记录，须另立独立变更实施）**：
  - **V1.5（Phase 5a 免图增强 + 两层人工在线客服完整成型，不依赖 V2 图编排 PoC）**：买家统一消息中心全量三栏聚合（A4）、商家专业多会话接待台与上下文侧栏、邀请接收式定向转接同事（B5）、店铺常用语与已发布 FAQ 引用快捷回复（B6）、售前私有图片附件（永不进模型，B3）、平台人工在线接待台（复用 `SupportTicket` 模型，C1）与平台自营商品人工售前（独立活跃上限不占原有 5 个平台工单名额，A5/C3）；明确平台不代未付费商家回答商品问题（C2），平台介入继续沿用原商家售后会话两段 24h 机制（C4）；单轮/定时免图增强涵盖**场景 M2（商家夜间无人值守接待摘要，非 Phase 1 (M2) 计费阶段）**与**场景 A3（平台客服质量报表）**（默认按需展示或仅落结构化统计，任何摘要正文持久化须独立审批 `AI-R20` 例外）。
  - **V2（Phase 5b `3–5 人日` 隔离图编排 PoC → Phase 5c 三角色高级 Agent 与平台治理，须另立专项 OpenSpec）**：满足 4 项图编排硬触发条件任一时启动隔离 PoC（首选评估 `LangGraph.js`、备选 `Vercel WorkflowAgent`，严禁自研图编排引擎，全过 `AG-P01 ~ AG-P09` 门禁，`server/src/lib/ai/` 平滑退为模型/预算/熔断/安全底座且业务层零推翻），按角色分批演进 **场景 B1（买家代下单/代续费）、场景 B2（卡密激活排查）、场景 B3（退款申请流程）、场景 M1（AI 引导上架）、场景 M3（经营助手写提案升级）、场景 A1（纠纷调解证据包）、场景 A2（风控巡检标记）**，以及独立提案扩展 `docs/specs/ai-foundation.md`（`AI-R03-EX2`，C7）、平台公共知识库双人复核发布与高危分类直转人工（A6/C5/C6）；长会话滚动摘要持久化、V2 检查点结构化工作记忆及跨会话长期记忆（买家偏好/商家风格与经营习惯，含 `AI-R20` 与 §8 双重授权、`privacy v1.3+` 与用户可查看/删除控制面）仅在 Phase 0 冻结逻辑契约与预埋字段蓝图（V1 零建表、零启用）；所有未来写入能力、`AI-R20`/§8 例外、风控写入例外与经 PoC 定案的独立物理表均须另立专项 OpenSpec 批准。

## Capabilities

### New Capabilities

- `customer-service-billing`: 按店固定服务期与连续服务段、付费客服套餐、免费试用、通用积分独立购买单、权益生命周期、有效回复额度账本与双向互斥退款/停服补偿。
- `merchant-customer-service-config`: 商家客服最低四项配置、知识库草稿敏感预检、免费 AI 引导起草、三条预览发布门禁、不可变知识版本、授权代次（`authEpoch`）、渠道开关、暂停与回滚。
- `pre-sales-conversations`: 登录且无条件强制验证邮箱的买家与商家售前独立会话、服务端定店铺、按连续服务段隔离与所有权 404、先认领再补位、到期 7 天人工收尾与防绕过、停用与封禁治理。
- `support-after-sales-ai`: 既有订单售后会话的接待状态与认领解耦、全入口 `senderType` 一致性、AI 补位接入约束（不污染首响与平台介入独立计时）、失联回待人工、`resolved` 重开禁 AI 及实时通知 SSE 通道补齐。
- `customer-service-ai-runtime`: 基于 `AI-R03-EX1` 的客服 AI 自动发言运行时、三检查点授权复核、AI-safe Projection 与自由文本出站敏感阻断闸门、商品作用域与事实溯源核验、持久化补位任务与行级租约、系统级多副本预算预留与熔断、隐私合规告知。

### Modified Capabilities

<!-- `openspec/specs/` 目前仅含 `web-fallback-and-recovery` 与 `web-route-loading`，均不受本提案影响；`support-merchant-conversations` 尚在 `openspec/changes/` 未归档，其增量约束由本提案 `support-after-sales-ai` 承载，存量规格 `docs/specs/ai-foundation.md` §3 同步修订 §3.4 例外条款。 -->

## Impact

- **规格同步修订**：[`docs/specs/ai-foundation.md`](../../../docs/specs/ai-foundation.md)（v1.4.0 新增 §3.4 `AI-R03-EX1`；依据 Owner 2026-12-20 批准的 C3 升至 v1.4.1，按真实代码同步 D1–D4 存量偏差并更新 [`server/src/lib/ai/README.md`](../../../server/src/lib/ai/README.md)，`AI-R03`/`AI-R03-EX1`/`AI-R20` 红线零放宽）。
- **后端模块（单向 DAG，遵守 AG-05）**：
  - 基础设施层（严禁反向导入业务模块）：`server/src/lib/pgRowLeaseWorker.ts`（新建无状态薄行租约循环原语）、`server/src/lib/ai/csQuota.ts`（Phase 1 (M2b) 平台级→单店级免费起草/预览配额锁）、`server/src/lib/ai/csCircuitBreaker.ts`（Phase 1 (M2b) 下沉共享熔断原语，读写 M1 既有 `CustomerServiceAiCircuitState`，覆盖 `platform`/`merchant:<id>`/`merchant_burn:<id>` 三域）、`server/src/lib/ai/csLexicalRetrieval.ts`（Phase 1 (M2b) 共享零扩展应用层 `unigram + bigram` 查询覆盖率纯函数，M2b 预览与 M3b 正式运行共用）、`server/src/lib/ai/agent/`（Phase 2 (M3a) 预埋四件套纯 TS 契约与通用校验，零业务导入）、`server/src/lib/ai/task.ts`（Phase 2 (M3b) `runSystemAiTask` 外呼许可线性化 + `AI_OUTBOUND_HARD_DISABLED` 进程级硬开关）
  - 底座与叶子：`server/src/modules/customerServiceBilling/`、`server/src/modules/merchantCustomerService/`、`server/src/modules/customerServiceTasks/`（纯数据任务入队/失效叶子）
  - 会话层：`server/src/modules/preSales/`（M1 已建）、`server/src/modules/support/` 与 `server/src/modules/orderConversations/events.ts`（M1 已扩展接待状态、`senderType` 全入口与 AI 窄发布接口；Phase 2 (M3a) 收口检查点 ① `S4` 与基于 `owner | staff` 两角色的 `/claim`/`/messages`/`/release` 守卫）
  - 运行时：`server/src/modules/customerServiceAi/`（新建，顶层唯一消费者，含 `linearCsPipeline.ts` `Tool-L0` 零工具线性适配器、`projection.ts`、`outboundGate.ts`、`validator.ts`、`worker.ts`、`reaperCron.ts`，单向消费上述模块与 `server/src/lib/ai/`）
  - 横切修改：`server/src/config/index.ts` & `.env.example`（Phase 1 (M2a) 新增 `AI_OUTBOUND_HARD_DISABLED`；上线前需经 Owner 批准在生产 Compose 为 `server` 与 `server-worker` 双角色显式映射）、`server/src/middlewares/auth.ts`（无条件强制验邮守卫）、`server/src/modules/merchant/lifecycleGuard.ts`（`suspended` 只读账单查询白名单）、`server/src/app.ts`（路由挂载顺序）、`server/src/modules/adminAuthorization/`（管理路由权限映射）、`server/src/modules/notifications/`（补齐 SSE `'support'` 与新增客服事件）、`server/src/modules/legal/documents.ts`（`privacy` v1.2，`points-rules` v2.1）、`scripts/architecture-rules.mjs`（登记 `pgRowLeaseWorker` 与冻结既有豁免白名单，验证 `lib/ai/agent/` 零反向导入与 `AG-05` 无环）。
- **数据库（Prisma + PostgreSQL 增量迁移，策略 S-0）**：M1 已合入 15 张新表、5 张扩展表与 12 份安全迁移（PR #493，`95f2b404`）；Phase 1 (M2) 零新迁移（在既有 `MerchantCsKnowledgeVersion.faqItemsSnapshot` JSONB 固化逐条 `contentHash` 内容指纹，不建任何向量物理列或表）；Phase 2 (M3) 仅新增两份单语句安全迁移 `M-01a`/`M-01b`（`CustomerServiceAiTask` `leased` 非空 CHECK `NOT VALID → VALIDATE`），防饥饿锚点采用 `M-02` 默认方案 A（零新迁移），预埋四件套、未来知识库向量表与上下文摘要/短期工作记忆/长期记忆蓝图均采用 `S-0` 策略（V1 零额外建表迁移，物理 DDL 留待 V1.5/V2 独立 PoC 与专项 OpenSpec 定案）；全部大表索引与部分唯一索引使用独立 `CREATE INDEX CONCURRENTLY` 迁移并在 `schema.prisma` 登记漂移豁免。
- **前端**：全站导航常驻「客服消息」快捷入口与未读角标、商品详情页（`/product/:id`）与店铺页（`/shops/:merchantId`）售前入口（桌面轻量侧边抽屉 / 移动全屏会话页、同店商品切换卡、营业时间与接待状态展示）、买家售前与售后一键转人工及实时上屏、商家中心「付费客服 / 知识配置 / 订阅账单」页面、`/merchant-support` 售前+售后双通道接待台与实时刷新/未读/认领控制、通知中心类别补齐、管理端套餐/订阅/补偿/AI 客服开关与熔断配置及工单实时刷新。
- **交付体量与阶段**：原 V1 总体估算 `48–73 人日`（M1 已合入 `develop`）；**M1 已完成后的剩余估算（Phase 0–M4）为 `38.5–51.5 人日`**（Phase 0 文档同步与四件套契约冻结 `1–1.5 人日`、Phase 1 (M2) 计费/配置/共享治理 `11–15 人日`、Phase 2 (M3) 方案 A″ 薄原语/四件套端口/AI 运行时 `14.5–19 人日`、Phase 3 (M4) 全端前端与 E2E `12–16 人日`；未来触发 V2 图编排时另计独立 `3–5 人日` 隔离 PoC）。严格区分**代码合入/部署**与**对外开放准入开关**：M1 已合入 `develop`（对外开关全关，生产部署状态以发布记录为准）→ Phase 0 同步规格 → 合入 Phase 1 (M2)–Phase 3 (M4) 并完成全部 `P0-01~18`、`SPEC-01~10 / A1~A3 / E1~E5`、`S1~S4` 与离线 `Test-L3` 对抗评测（编造/越权放行率 = `0`）→ 开放白名单试点（免费试用 + 人工 + AI 灰度）→ 验证稳定后再开放正式收费。

**AGENTS.md 硬约束对照**

- **模块边界**：触及。5 个业务模块 + 任务叶子保持严格单向 DAG，绝不扩大 `AG-05` 模块环；所有 `PointAccount` / `PointLot` / `WalletOperation` / `PointLog` 写入严格经 `server/src/modules/wallet/`；新增管理端路由全部登记 `adminAuthorization/routesPolicy.ts`；前端经 `src/api/*` 模块调用 `src/api/client.ts`。
- **资金与交易**：触及。套餐价格、有效回复额度、退款/补偿金额均只用整数；主动购买先显式校验 `assertSpendingNotRestricted` 再仅扣 `general` 通用积分桶；购买校验 `expectedPricePoints` / `expectedPlanVersion`（防静默扣款）；扣款与权益开通同事务；退款与停服补偿共用锁且双向互斥；AI 实质消息发布与额度扣减同事务；覆盖重复、余额不足、消费受限、硬上限回滚、结果未知、退款与补偿全分支。
- **幂等**：触及。购买、免费试用领取、一次性退款调整、停服补偿、售前建单/发言与同店商品切换（`PreSalesContextSwitchReceipt` + 槽位 `0.5` 同键跨表互斥）强制 `Idempotency-Key` + payload hash 校验；AI 补位任务与公开消息、额度流水通过触发消息唯一键、`leaseToken + leaseUntil` 与独立 `aiTaskId` 唯一约束防重投。
- **授权（所有权 404）**：触及。非本人售前/售后会话、非本店成员访问本店会话/配置/购买单统一返回 404；商家侧售前排除成员本人作为买家发起的会话；售前发问无条件强制已验证邮箱；商家停用与店主封禁每次请求及 AI 三检查点实时核验。
- **锁序**：触及。严格单调偏序：`Slot -1 (AI_CS_PLATFORM_BUDGET_LOCK(1) → AI_CS_MERCHANT_BUDGET_LOCK(merchantId)，仅外呼许可短事务)` → `Buyer PreSales Advisory (0)` → `Buyer PreSales Write Idempotency Advisory (0.5)` → `Order (1)` → `平台 AI 配置锁 20261008 (2)` → `账号治理锁 20260727, uid ASC (3)` → `商家成员锁 merchant-staff (3.5)` → `Merchant (4)` → `SupportTicket/PreSalesConversation (5)` → `cs-billing advisory / PurchaseOrder / MerchantCsConfig (6)` → `PeriodGroup / Entitlement (id ASC, 7)` → `PointAccount (7.5)` → `CustomerServiceAiTask (8)` → `CustomerServiceAiCircuitState (scope ASC, 9)`；模型调用绝不持锁；试用最后 1 次额度耗尽仅更新 `PeriodGroup`，绝不反向锁其他存量会话行。
- **并发与后台任务**：触及。AI 补位使用持久化任务表 + 薄行级租约循环原语 `server/src/lib/pgRowLeaseWorker.ts`（`leaseToken` / 锁内 `leaseUntil > clock_timestamp()`、重认领与回收统一 `<=`、外呼许可线性化 `Slot -1 → [1]..9`、五分支互斥与终态保护、20s 优雅停机）认领，超租外呼结果未知（`aiGenerationId IS NOT NULL` 无论 `attemptCount`）与超限过期崩溃任务由专用回收器 `cs-ai-task-reaper` 经独立过期 CAS + `会话→任务` 锁序回收；周期任务全部经 `defineLeasedCron`（`CronLease`），严禁裸 `setInterval`，并配套指标、告警与人工干预出口。
- **业务时间**：触及。免费起草/预览日配额与平台/单店上游日尝试预算统一走 `server/src/lib/businessTime.ts`（Asia/Shanghai 日界）；服务期天数、7 天人工收尾、商家 24h 首响与平台介入后 24h 响应窗口、合并防抖与认领失联均为基于数据库时钟的绝对时长。
- **数据库迁移**：触及。不修改已应用迁移；所有增量迁移兼容锁超时入口；大表索引与部分唯一索引使用独立单语句 `CREATE INDEX CONCURRENTLY` 迁移并登记漂移豁免；`senderType` 遵循两步兼容迁移与 DB CHECK 约束。
- **前端 Tailwind `var()` 规则**：触及。所有新增客服/状态徽章样式遵守 `tailwindVarOpacity.test.ts`，禁止 `bg-[var(--x)]/opacity` 写法。
