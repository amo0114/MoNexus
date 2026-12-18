# Proposal

## Why

MoNexus 目前仅提供买家与商家围绕**已下单订单**的纯人工售后会话（`add-support-merchant-conversations`），缺少下单前的**售前咨询**通道，也没有商家自助维护知识与 AI 无人值守补位能力：买家无法在商品页或店铺页就交付方式、适用条件、售前疑问向商家咨询；小微商家在非值守时段容易漏接售前与常规售后问题。本提案为 V1 引入**按店付费（含可试用）的售前与售后客服服务**，在“买家免费、真人优先认领、AI 仅在真人未接待时按预发布知识安全补位、绝不假装真人、绝不触碰资金/订单/结案”的原则下，形成完整的商业化与风控闭环。

## What Changes

- **商家付费客服套餐与权益账本（`customerServiceBilling`）**：
  - 按店铺（`merchantId`）提供固定服务期的客服服务（同时包含售前与售后两渠道使用权 + 本期整数有效 AI 回复额度），支持单店一次性免费试用与续费（单店最多 1 个 `active` + 1 个 `scheduled` 预续期）。
  - 商家通过**通用积分（`general` 桶）**主动购买，参考既有推广扣费模式经 `wallet` 扣款，独立服务购买单（`CustomerServicePurchaseOrder`）冻结套餐快照（价格、服务天数、有效回复额度、套餐版本），校验 `expectedPricePoints` / `expectedPlanVersion` 与 `Idempotency-Key`，**扣款与服务期权益/额度流水在同一数据库事务内原子完成**。
  - 区分付费期与试用期结束语义：付费期“额度耗尽 ≠ 到期”（到期前售前人工照常）；**试用期有效额度耗尽时服务期同步结束**。服务期结束后进入 **7 天人工收尾窗口**，到期实时拒写并自动关闭存量售前会话，续费后仅开新会话。
  - 提供管理员一次性幂等退款调整（原路退回 `general` 桶）与独立防重的平台停服补偿流水。
- **商家客服配置、免费 AI 起草与发布门禁（`merchantCustomerService`）**：
  - 每店自主维护客服配置与知识库，支持**最低四项配置**（服务说明与接待边界、至少 1 条有效 FAQ 知识条目、售后/履约与退换边界声明、转人工触发与兜底话术）。
  - 遵循 **草稿 → 免费 AI 引导起草（可选） → 固定 3 类预览测试全部核验通过并确认 → 发布不可变知识版本 → 开启售前/售后渠道开关** 流程；支持一键暂停与版本回滚。
- **售前咨询独立渠道（`preSales`）**：
  - 新增与 `SupportTicket` 完全隔离的售前咨询会话模型，不占用工单上限、不引入平台介入。
  - 买家**必须登录且强制完成邮箱验证**（不受全局 `emailVerificationRequiredForValue` 开关放宽）方可发起售前会话与发问；买家不付费；由服务端校验并绑定 `productId` → `merchantId`（防跨店伪造），非本人买家与非本店成员一律返回 404。
  - 未开通或非 `active` 店铺不开新售前；服务期结束后存量售前仅允许 7 天人工收尾且不可借续费/追问绕过。
- **售后订单会话扩展（`support` 扩展）**：
  - 复用既有订单会话（`channel = 'merchant'`），引入与工单状态解耦的**接待状态与认领机制**（先认领再补位、认领 ≠ 工单分派、真人接管失联自动回待人工 `waiting_human`）。
  - AI 公开回复显式标记 AI 身份，**绝不写入 `firstRespondedAt` / `platformRespondedAt`、不改变 24h 平台介入资格与 SLA 计时**；`resolved` 买家追加重开沿用既有规则且不触发 AI；保持订单终态 30 天限制仅作用于新建会话。
  - 同步补齐既有通知 SSE 协议及查询白名单缺失 `'support'` 类别的问题，并扩展售前/客服接待安全摘要通知。
- **客服 AI 受限运行时与 `ai-foundation` §3 专属例外（`customerServiceAi`）**：
  - 依据 Owner 批准（2026-12-19），同步修订 [`docs/specs/ai-foundation.md`](../../../docs/specs/ai-foundation.md) §3（新增 §3.4 `AI-R03-EX1`），确立付费客服自动发言的唯一受限例外：店主预发布知识授权 → 模型仅生成无工具结构化候选 → 确定性服务核验五重门禁后仅写入客服公开消息（仅正式发布正文可作为业务对话入表，未发布候选/原始输出/prompt 仍严禁持久化）；**模型绝不持有退款、订单、库存、价格、权限、结案能力**。
  - 后台补位采用**持久化任务表 + 行级租约（`leaseToken`）**，模型调用在事务外执行，支持连续追问合并、代次失效与防刷频控；发布前按固定锁序加锁复核（售后含 `Order FOR SHARE`），**公开消息写入 + 扣 1 次有效额度 + 额度流水 + 站内通知同事务原子提交**，仅实际通过核验发出的实质 AI 答复计 1 次（转人工/失败/真人抢先/重复/合规澄清追问不扣有效额度）。
  - 严格隔离敏感数据（卡密/账号/交付内容/购买表单/内部备注/买家 PII/附件永不进模型），三本独立计数（免费起草预览日配额、上游生成尝试预算与熔断、付费有效回复额度），并同步修订隐私政策与积分规则法律条款。

## Out of Scope

- 具体套餐定价、试用时长天数、套餐包含有效回复额度数值（本提案留白，由试点运营通过后台套餐与配置确定）。
- 买家向商家或平台支付咨询费用（买家端永久免费）。
- 平台自营商品/订单（`merchantId = null`）的售前 AI 客服或商家付费套餐购买。
- 模型直接执行任何交易或治理写动作（退款、补救、改价、调库存、分派、结案、写内部备注、发起平台介入）。
- 图片/附件的多模态理解、OCR、语音客服、第三方 IM（微信/Telegram）桥接、主动营销群发。
- 加油包/按量后付费账单、多级自动路由技能组、客服个人绩效考核报表、多模型自动 fallback 链路。
- 实施阶段的代码编写、数据库迁移执行、分支合并与生产部署（本变更当前处于 OpenSpec 规格提案阶段）。

## Capabilities

### New Capabilities

- `customer-service-billing`: 按店固定服务期付费客服套餐、免费试用、通用积分独立购买单、权益生命周期、有效回复额度账本与一次性退款/停服补偿。
- `merchant-customer-service-config`: 商家客服最低四项配置、知识库草稿、免费 AI 引导起草、三条预览发布门禁、不可变知识版本、渠道开关、暂停与回滚。
- `pre-sales-conversations`: 登录且强制验证邮箱的买家与商家售前独立会话、服务端定店铺、所有权 404 隔离、先认领再补位、到期 7 天人工收尾与防绕过、停用与封禁治理。
- `support-after-sales-ai`: 既有订单售后会话的接待状态与认领解耦、AI 补位接入约束（不污染首响与平台介入计时）、失联回待人工、`resolved` 重开禁 AI 及实时通知 SSE 通道补齐。
- `customer-service-ai-runtime`: 基于 `AI-R03-EX1` 的客服 AI 自动发言运行时、AI-safe Projection 与敏感数据/附件隔离、持久化补位任务与行级租约、追问合并与频控、原子扣额度发布、三本独立计数熔断及隐私合规告知。

### Modified Capabilities

<!-- `openspec/specs/` 目前仅含 `web-fallback-and-recovery` 与 `web-route-loading`，均不受本提案影响；`support-merchant-conversations` 尚在 `openspec/changes/` 未归档，其增量约束由本提案 `support-after-sales-ai` 承载，存量规格 `docs/specs/ai-foundation.md` §3 同步修订 §3.4 例外条款。 -->

## Impact

- **规格同步修订**：[`docs/specs/ai-foundation.md`](../../../docs/specs/ai-foundation.md) §3（新增 §3.4 `AI-R03-EX1` 与 1.4.0 修订记录；其余存量差异仅在交接中记录，不顺手改写无关章节）。
- **后端模块（单向 DAG，遵守 AG-05）**：
  - 底座与叶子：`server/src/modules/customerServiceBilling/`、`server/src/modules/merchantCustomerService/`、`server/src/modules/customerServiceTasks/`（无反向依赖的任务入队/失效叶子）
  - 会话层：`server/src/modules/preSales/`（新建）、`server/src/modules/support/`（扩展接待状态与 AI 公开消息窄接口）
  - 运行时：`server/src/modules/customerServiceAi/`（新建，单向消费上述模块与 `server/src/lib/ai/`）
  - 横切修改：`server/src/middlewares/auth.ts`（新增无条件强制验邮守卫）、`server/src/app.ts`（路由挂载顺序）、`server/src/modules/adminAuthorization/`（管理路由权限映射）、`server/src/modules/notifications/`（补齐 SSE `'support'` 与新增客服事件）、`server/src/modules/legal/documents.ts`（`privacy` v1.2 披露第三方 AI 处理边界，`points-rules` v2.1 纳入付费客服扣费规则）、`scripts/architecture-rules.mjs`（登记行级租约 worker owner）。
- **数据库（Prisma + PostgreSQL 增量迁移）**：新增套餐/购买单/权益/额度流水/停服补偿/配置草稿/不可变知识版本/预览记录/售前会话与消息/AI 补位任务表；扩展 `SupportTicket`、`SupportTicketMessage`、`AiRuntimeConfig`、`AiGeneration`；关键唯一性约束与部分唯一索引按独立迁移与 `CREATE INDEX CONCURRENTLY` 规则落地。
- **前端**：商品详情页（`/product/:id`）与店铺页（`/shops/:merchantId`）售前入口、买家售前会话页、商家中心「付费客服 / 知识配置 / 订阅账单」页面、`/merchant-support` 售前+售后双通道统一接待工作台与认领控制、通知中心类别补齐、管理端套餐/订阅/补偿/AI 客服开关与熔断配置。
- **交付体量与阶段**：预估 40–60 人日，明确按 **先人工闭环（Phase 1–2）→ 商业化与配置发布（Phase 3）→ 收费 AI 自动补位与风控验收（Phase 4–5）** 分阶段上线，未达 L3 验收与 10 条阻断用例全部通过前不开放自动发言开关。

**AGENTS.md 硬约束对照**

- **模块边界**：触及。5 个业务模块 + 任务叶子保持严格单向 DAG，绝不扩大 `AG-05` 模块环；所有 `PointAccount` / `PointLot` / `WalletOperation` / `PointLog` 写入严格经 `server/src/modules/wallet/`；新增管理端路由全部登记 `adminAuthorization/routesPolicy.ts`；前端经 `src/api/*` 模块调用 `src/api/client.ts`。
- **资金与交易**：触及。套餐价格、有效回复额度、退款/补偿金额均只用整数；主动购买仅限 `general` 通用积分桶；购买校验 `expectedPricePoints` / `expectedPlanVersion`（防静默扣款）；扣款与权益开通同事务；AI 有效回复消息发布与额度扣减同事务；覆盖重复、余额不足、结果未知、拒绝、退款与补偿全分支。
- **幂等**：触及。购买、免费试用领取、一次性退款调整、停服补偿、买家/商家建会话与发消息强制 `Idempotency-Key` + payload hash 校验；AI 补位任务与公开消息、额度流水通过独立 `aiTaskId` 唯一约束防重放。
- **授权（所有权 404）**：触及。非本人售前/售后会话、非本店成员访问本店会话/配置/购买单统一返回 404；售前发问强制登录且已验证邮箱；商家停用与店主封禁每次请求及 AI 发布前实时查库校验。
- **锁序**：触及。售后 AI 发布固定锁序 `Order FOR SHARE → SupportTicket FOR UPDATE → CustomerServiceEntitlement FOR UPDATE → CustomerServiceAiTask FOR UPDATE`（模型调用绝不持锁）；售前发布 `PreSalesConversation FOR UPDATE → CustomerServiceEntitlement FOR UPDATE → CustomerServiceAiTask FOR UPDATE`；购买/续费按 `pg_advisory_xact_lock('cs-billing:' || merchantId)` 串行化后再锁 `PointAccount`；与 `orders`（Order → Offer / SupportTicket）无反向加锁。
- **并发与后台任务**：触及。AI 补位使用持久化任务表 + 行级租约（`leaseToken` / `leaseUntil`）认领，结果写回校验 `leaseToken`；到期推进、7 天收尾关闭、失联接待释放等周期任务全部经 `defineLeasedCron`（`CronLease`），严禁裸 `setInterval`，并配套指标、告警与人工干预出口。
- **业务时间**：触及。免费起草/预览日配额与上游日预算熔断统一走 `server/src/lib/businessTime.ts`（Asia/Shanghai 日界）；服务期天数、7 天人工收尾、24h 介入窗口、合并防抖与认领失联均为基于数据库时钟的绝对时长。
- **数据库迁移**：触及。不修改已应用迁移；所有增量迁移兼容锁超时入口；大表新增索引与部分唯一索引使用独立单语句 `CREATE INDEX CONCURRENTLY` 迁移并在 `schema.prisma` 登记漂移豁免。
- **前端 Tailwind `var()` 规则**：触及。所有新增客服/状态徽章样式遵守 `tailwindVarOpacity.test.ts`，禁止 `bg-[var(--x)]/opacity` 写法。
