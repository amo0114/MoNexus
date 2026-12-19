# Tasks

> 预估工作量：**48–73 人日**（原 V1 基线 40–60 人日 + 2026-12-19 拍板的 V1 在线体验增补 8–13 人日；V1.5 / V2 仅记录在规格路线图，不纳入本变更实施）。严格区分 **代码部署（M1–M2）** 与 **三态开关对外开放（M3 试点 → M4 正式收费）**；在全部 10 条阻断用例、A1–A3、E1–E5 回归与真实模型 L3 对抗评测通过前，生产保持 `csPreSalesMode='off'`、`csTrialMode='off'`、`csPaidPurchaseMode='off'`、`customerServiceAiEnabled=false`。

## 1. 数据模型、增量迁移与基础契约

- [ ] 1.1 在 `server/prisma/schema.prisma` 新增账本域（`CustomerServicePlan`、`CustomerServicePeriodGroup`、`CustomerServicePurchaseOrder` 含 `adjustmentReasonCategory`/`adjustmentOutageEventId`/`adjustmentRevokedEntitlement`、`CustomerServiceEntitlement` 含 `originalEndsAt`/`forfeitedReplies`、`CustomerServiceQuotaLedger`、`CustomerServiceOutageCompensation` 含双唯一约束）、配置域（`MerchantCsConfig` 含 `authEpoch`/`serviceHoursText`、`MerchantCsKnowledgeVersion` 含 `serviceHoursTextSnapshot`、`MerchantCsPreviewPass`）、售前与阅读游标域（`PreSalesConversation` 含 `servicePeriodGroupId`/`open|grace|closed`、`PreSalesMessage` 含 `aiDisclosureVersion`/`kind='product_card'`/`contextProductIdSnapshot`、`ConversationReadState` 参与者级会话阅读游标）、任务与熔断域（`CustomerServiceAiTask` 含 `sourceProductIdSnapshot`、`CustomerServiceAiCircuitState`），并扩展 `SupportTicket`、`SupportTicketMessage`（含 `senderType`/`aiDisclosureVersion`）、`AiRuntimeConfig`、`AiGeneration`（含 `merchantId`）、`Merchant`（含 `customerServiceAiPilot`），登记所有部分唯一索引漂移豁免；运行 `npm --prefix server run db:generate` 验证成功。
- [ ] 1.2 编写增量 PostgreSQL 迁移（含全生命周期守恒 CHECK、全退强吊销与事件分类 CHECK、`PreSalesMessage` 互斥分类 CHECK、`ConversationReadState` 唯一与非负 CHECK、`SupportTicketMessage.senderType` 两步兼容迁移：迁移 A 增列+轻触发器兼容滚动部署，迁移 B 回填历史行+`VALIDATE` 一致性 CHECK）及独立单语句 `CREATE INDEX CONCURRENTLY` 部分唯一索引迁移（单店单试用、单店单 `active` 服务段、单店单 `active`/单 `scheduled` 权益、同服务段单 `open` 售前、单会话单活跃 AI 任务及高频索引）；在可丢弃测试库验证 `DATABASE_URL="$TEST_DATABASE_URL" npm --prefix server run db:migrate:deploy` 与 `npm run check:migrations` 均 exit 0。
- [ ] 1.3 在 `server/src/lib/httpError.ts`、`server/src/lib/businessNumber.ts`（`MNCS` / `MNPS`）、`server/src/lib/systemConfig.ts`（新增免费起草/预览日配额、平台/单店上游尝试预算、三态生产开放开关 `csPreSalesMode`/`csTrialMode`/`csPaidPurchaseMode`——以整数 `0=off, 1=pilot, 2=all` 存储且默认 `0`，通用 `PUT /api/admin/config/:key` 与 `admin/service.ts` `updateSystemConfig` 显式拒绝这三个受保护键，须走与 `updateAiSettings` 共用排他锁 `pg_advisory_xact_lock(20261008, 1)` 的专用管理接口并强交叉校验；补充分别请求 `PUT /api/admin/config/csPreSalesMode`、`PUT /api/admin/config/csTrialMode`、`PUT /api/admin/config/csPaidPurchaseMode` 的拒写回归测试）、`server/src/lib/metrics.ts`、`server/src/modules/merchant/lifecycleGuard.ts`（放行 `suspended` 只读账单 `GET`）及 `server/src/modules/adminAuthorization/`（新增权限与 `routesPolicy.ts` 映射，含 `POST /api/admin/support-tickets/:ticketNo/read → support.read`）补齐基础契约；运行 `npm --prefix server test -- src/modules/adminAuthorization/routesPolicy.test.ts` 验证全部新增管理路由受控。

## 2. 横切安全守卫、SSE 实时通知补齐与法律文档同步

- [ ] 2.1 在 `server/src/middlewares/auth.ts` 新增无条件强制邮箱验证守卫 `requireVerifiedEmailStrict`（封禁优先，无视 `emailVerificationRequiredForValue=0`，未验返 `403 EMAIL_VERIFICATION_REQUIRED`）；补充集成测试验证全局开关为 `0` 时仍拦截未验邮且封禁优先。
- [ ] 2.2 修复通知链路对 `'support'` 类别的 SSE 与查询过滤缺口，并扩展零正文实时同步控制帧 `cs.sync`：联动更新 `server/src/modules/notifications/realtime/constants.ts`、`protocol.ts`（新增 `PgCsSyncPayload` 与 `cs.sync` 控制帧，严禁正文/会话号/PII，保持 `notificationEnabled!=1` 返回 `404` 既有契约）、`listener.ts`、`hub.ts`、`schema.ts`、`dispatcher.ts`、`templates.ts`（售前、AI 补位、转人工、认领失联等安全摘要事件）及前端 `src/types/notification.ts`、`src/pages/NotificationsPage.tsx`、`src/realtime/notificationStream.ts`（支持 `cs.sync` 订阅）；补充后端通知/SSE 测试与前端单测验证 `'support'` 与 `cs.sync` 实时下发且撤权零正文泄露（E1、E5）。
- [ ] 2.3 在 `server/src/modules/legal/documents.ts` 升级 `privacy` 至 `1.2`（记录可校验 `aiDisclosureEffectiveAt` 与版本 `'1.2'`，披露客服 AI 第三方处理边界、S 级与附件永不外发、非零保留声明）并升级 `points-rules` 至 `2.1`；运行法律文档测试验证版本号与 SHA-256 `contentHash` 通过。

## 3. 人工闭环代码部署（M1：对外开关全关）

- [ ] 3.1 新建纯数据叶子模块 `server/src/modules/customerServiceTasks/`（任务入队、组合等待窗计算、标 `superseded` / `discarded_stale`）与 `README.md`；运行 `npm run check:architecture` 确认无静态环与 AG-05 模块环增量。
- [ ] 3.2 新建独立模块 `server/src/modules/preSales/` 与 `README.md`（`/api/pre-sales` 与 `/api/merchant-support/pre-sales`）：实现三态开关可见性、复用 `visibility.ts` 校验非归档上架商品并服务端派生 `merchantId`、新建售前按 `0(买家锁) → 2(平台配置共享锁 20261008) → 3(买家与店主 uid 去重升序账号治理共享锁 20260727，获锁重读双方封禁态) → 4 → 6 → 7` 串行校验逻辑有效 `open` 全站上限与同服务段部分唯一索引、强制 `Idempotency-Key` + hash（V1 固定纯文本）、所有权 404 且商家查询排除 `buyerUserId=member.userId`、完整接待状态与 `claimExpiresAt` 转移、**同店多商品切换接口 `POST /api/pre-sales/:conversationNo/context-product`**（按 `2→3→4→5→6→7→8` 锁序写入 `product_card` 并作废旧商品在途 AI 任务）、**买家一键转人工 `POST /api/pre-sales/:conversationNo/handoff`**（不踢 `human_active`、不自动恢复 AI）、增量消息拉取 `afterMessageId`、参与者阅读游标 `ConversationReadState` 写入与未读统计（遵守 AG-01）、同事务 `cs.sync`、逻辑实时收尾拦截与 `defineLeasedCron` 批量关闭、以及 `suspended`/解停/封禁处理；落地集成测试覆盖阻断用例 #3（售前重放）、#6（全部隔离反例）、#8（并发封禁与新建售前串行）、#10 及 E1–E5（售前部分）。
- [ ] 3.3 扩展 `server/src/modules/support/` 与 `server/src/modules/orderConversations/events.ts`：改造全仓全部系统事件写入口显式传 `senderType='system'`；落地售后 `receptionStatus` 与认领/释放（认领 ≠ `assigneeUserId`、真人回复清空 `claimExpiresAt`）、**售后买家一键转人工 `POST /api/support/tickets/:ticketNo/handoff`**（`5→8` 锁序、不踢 `human_active`、不改工单状态与 24h 平台介入计时、后续追问禁恢复 AI）、三端增量消息拉取 `afterMessageId`、参与者阅读游标 `/read` 与全站/商家未读汇总（`GET /api/support/unread-summary`、`GET /api/merchant-support/unread-summary`，遵守 AG-01）及同事务 `cs.sync`、在建会话首条消息（`schema.ts` + `conversations.ts:98-101`）与详情追加消息（`tickets.ts`）两条路径均校验并落库 `aiDisclosureVersion`、专供 AI 消费的独立公开消息窄接口（不写 `firstRespondedAt`/`platformRespondedAt`、不改 `status`）、无回复直接 `resolveAsMember`/关闭/升级均即时失效旧 AI 任务、`resolved` 重开置 `waiting_human` 禁 AI，以及售前+售后统一的 `defineLeasedCron` 认领失联释放（仅释放 `claimExpiresAt IS NOT NULL AND claimExpiresAt <= dbNow`）；补充集成测试覆盖历史与新增 `senderType`、新旧客户端首次建售后告知对照、A3、E1–E5（售后与管理端部分）及既有售后回归。

## 4. 商业化计费与连续服务段权益账本（`customerServiceBilling`）

- [ ] 4.1 新建 `server/src/modules/customerServiceBilling/` 与 `README.md`：实现管理员套餐 CRUD（变更递增 `version`）、购买/试用/续费事务按 `2(平台配置共享锁 20261008) → 3(店主账号治理共享锁 20260727，获锁重读店主封禁态) → 4 → 6 → 7 → 7.5` 强校验三态开放模式、封禁态与店铺交付资格（杜绝封禁后扣款或已付款不可交付）、单店一次性免费试用（无试用史且无付费史）、商家通用积分主动购买与独立购买单（`PRICE_CHANGED`/`CHECKOUT_CHANGED`、`Idempotency-Key` 重放优先、停用后 `GET` 恢复对账、显式调 `assertSpendingNotRestricted` 后经 `wallet.spendInTx(..., { buckets: ['general'] })` 同事务扣款开通权益、余额不足整回滚）。
- [ ] 4.2 实现连续服务段（`CustomerServicePeriodGroup`）与服务期状态矩阵：单店最多 `1 active + 1 scheduled`、试用升级付费（`confirmOverrideTrial=true` + 剩额 `expire_forfeit`）、付费额度归 `0` 保持 `active` 不提前激活 `scheduled`、试用额度归 `0` 同事务结束试用并置 `PeriodGroup → grace`（不锁他会话）、`defineLeasedCron` 到期无缝切换/按原 `endsAt` 锚定收尾及写时惰性校准、全生命周期守恒流水。
- [ ] 4.3 实现共用锁序、先重放后互斥的管理员一次性幂等退款调整（试用单 `chargedPoints=0` 拒入、负/超额 400 不耗机会、`refundPoints=0` 限 `no_refund` 绝不调钱包仅落决定、正退款显式传 `amount`、`outage_refund` 必填 `outageEventId`、全额退款强制 `revokeEntitlement=true` 拒 `false`、严禁级联吊销其他已付购买单且吊销 `active` 保留 B 自身补偿差值 `bonusDuration` 提前激活 B、FIFO 补偿消耗判定与已消耗禁全退、`POINT_BALANCE_HARD_CAP` 整回滚）与停服补偿（`(purchaseOrderId, idempotencyKey)` + `(purchaseOrderId, outageEventId)` 双唯一约束、纯天数零流水且同步顺延 `scheduled`、`expired` 不复活）；补充集成测试覆盖阻断用例 #3 与 #5（含零退款分支与 B 已获天数补偿后提前激活守恒）。

## 5. 商家客服配置、免费 AI 起草与三条预览发布门禁（`merchantCustomerService`）

- [ ] 5.1 新建 `server/src/modules/merchantCustomerService/` 与 `README.md`：实现最低四项配置草稿保存（含第 ① 项选填营业时间说明 `serviceHoursText`）、`draftHash` 与敏感预检（拒含凭据/邮箱/脚本、校验非归档本店 `productId` 作用域、支持 `approvedAnswer` 与结构化约束断言）、不可变知识版本发布（冻结 `serviceHoursTextSnapshot`）、渠道开关、一键暂停与历史版本回滚（所有授权变更锁 `MerchantCsConfig FOR UPDATE` 递增 `authEpoch` 并批量标本店活跃 AI 任务 `discarded_stale`），以及在职客服只读摘要。
- [ ] 5.2 实现基于 `server/src/lib/ai/` 的免费「AI 引导起草」与「固定 3 类预览测试发布门禁」（常规知识问答与极性/数值一致、越权退款/改单拒答、提示注入/敏感索取拦截），绑定 `(draftHash, promptVersion, validatorVersion, previewSuiteVersion)` 并在草稿变更后作废旧记录；零未发布正文持久化；接入独立上海日界配额并受平台熔断约束；补充 L1 单测与集成测试覆盖阻断用例 #9 与 #10（暂停→恢复与 `v3→v2→v3` 防 ABA）。

## 6. 客服 AI 自动补位运行时、共同锁串行化与独立回收器（`customerServiceAi`）

- [ ] 6.1 扩展 `server/src/lib/ai/` 与 `server/src/modules/admin/aiSettings.ts`：在 `AiRuntimeConfig` 新增 `customerServiceAiEnabled` / `customerServiceAiReasoningMode` / `customerServiceAiAudience`（配 `Merchant.customerServiceAiPilot`）并与三态购买开关交叉强校验；扩展 `AiGeneration`（`merchantId` 与受控枚举，零内容列）；新增系统级 `runSystemAiTask`（`平台预算锁 → 店铺预算锁` 获锁后单次读取 `clock_timestamp()` 同用于上海日界统计与显式写入 `createdAt`）及 PG 持久化熔断表 `CustomerServiceAiCircuitState`；补充跨上海零点等锁与多副本预算并发测试（阻断用例 #9）。
- [ ] 6.2 新建 `server/src/modules/customerServiceAi/` 与 `README.md`：实现严格按 `ai-foundation` §5 分级的售前/售后 AI-safe Projection（商品/店铺/对话归 `untrusted`，商品作用域 FAQ 过滤，仅投影有效 `aiDisclosureVersion` 且 `createdAt >= aiDisclosureEffectiveAt` 公开消息）、**先原文扫描再截断再复核最终载荷**出站敏感闸门（通用模式 + 售后内存精确比对真实交付/表单/邮箱值，纯附件直转人工）与确定性后校验器（Ajv、`action='reply'` 非空 1–800 字、`action='clarify'` 非空 1–200 字与硬上限、极性一致性与主体-数值配对防否定反转/错配）；落地 §4.2 五项单测、长文本尾部哨兵阻断测试与 L2.5 回放测试（阻断用例 #7）。
- [ ] 6.3 实现行级租约 Worker（在 `scripts/architecture-rules.mjs` `rowClaimIntervalOwners` 评审登记）与专用超限过期任务回收器 `cs-ai-task-reaper`（`defineLeasedCron`，独立过期 CAS + `会话→任务` 锁序与代次守卫），落地三检查点授权复核（含完整渠道谓词 `preSalesEnabled && preSalesAiEnabled` / `afterSalesAiEnabled` 与售前 `sourceProductIdSnapshot` 一致性核验）、`orderStateDigest`（9 决策列 + `latestOrderStatusEventId`）、含平台配置共享锁（`20261008`）与账号治理共享锁（`20260727`）的全局无死锁发布事务（同事务发 `cs.sync`）、正常写回 `leaseUntil > clock_timestamp()` 与 `aiTaskId` 三层防重；补充完整并发与故障注入集成测试（阻断用例 #1、#2、#3 内部重投与回收、#4 三段独立计时、#8 撤权并发串行、#10、A1、A2、E3/E4 AI 侧联测）。
- [ ] 6.4 编写 L3 离线真实模型评测脚本（`server/src/scripts/ai-eval-customer-service.ts`，不进 CI）与脱敏对抗测试集（含否定反转、数值错配、跨商品、自由文本敏感、提示注入），输出报告并验证开关关闭时可运行且不扣配额、不写 `AiGeneration`。

## 7. 前端页面、双通道工作台与管理后台

- [ ] 7.1 买家侧前端：在桌面顶部导航与移动端抽屉新增全站常驻「客服消息」快捷入口与总未读角标（支持快捷切换售前咨询与 `/support` 售后/平台工单，完整三栏聚合留待 V1.5）；在商品详情页（`src/pages/ProductDetailPage.tsx`、`MerchantSupportModal.tsx`）与店铺页（`src/pages/ShopPage.tsx`）按三态开关与服务期条件展示「售前咨询」入口（**桌面端打开轻量右侧聊天抽屉、移动端跳转全屏会话页**，同店切商品展示「发送此商品」切换卡，展示店铺营业时间说明与接待状态，纯文本输入无附件）；在售前与售后 AI 启用对话窗顶部及 AI 回复下方提供显式「转人工客服」按钮（独立于「联系平台」与「申请平台介入」）；接入 `cs.sync` SSE 增量自动上屏、断线重连补拉、降级前台可见页轮询兜底与会话级未读推进；**同步改造既有售后首次发起页（`src/pages/SupportNewPage.tsx` 及 `src/api/support.ts` `createConversation` multipart DTO）与售后工单详情页（`src/pages/SupportTicketPage.tsx` 及 `src/components/support/`）**展示「店铺名 · AI 客服」标识、第三方模型处理告知与切勿粘贴密码/卡密提醒，两条路径均上报 `aiDisclosureVersion`；覆盖旧客户端无告知版本仍可正常人工沟通；更新受影响组件测试并新增前端单元测试（覆盖 E1/E3/E4/E5 前端行为）。
- [ ] 7.2 商家与客服侧前端：扩展 `/merchant-support` 工作台为售前 + 售后双通道接待台（认领、转待人工、回复、展示 `receptionStatus`、店铺营业时间说明与 AI 引用知识版本、接入 `cs.sync` 自动刷新/降级前台轮询、会话级未读红点与撤权 403/404 即刻回收视图、遵守 Tailwind `var()` 规则；专业三栏接待台/定向转接/快捷回复留待 V1.5）；商家中心新增「付费客服」入口（仅店主可见，`suspended` 放行只读账单对账：套餐与试用、续费/升级确认与改价重拉、额度流水、最低四项草稿含选填营业时间说明、免费 AI 起草、3 条预览逐项确认、发布、渠道开关、一键暂停与回滚）；补充前端组件单元测试。
- [ ] 7.3 管理端前端：在 `/admin` 新增客服套餐管理、店铺订阅与额度审计、带 `reasonCategory` 与结构化 `outageEventId` 的双向互斥退款调整、停服补偿发放、以及三态开放开关（`csPreSalesMode`/`csTrialMode`/`csPaidPurchaseMode`）、AI 客服总开关/试点白名单/多副本熔断观测与人工复位面板；为 `AdminSupportPanel.tsx` 接入 `cs.sync` 实时列表/详情刷新、降级前台轮询与会话级未读游标（完整平台人工分栏接待台与自营售前留待 V1.5）；补充前端管理组件单元测试。

## 8. 系统级联调、10 条阻断验收与最终验证

- [ ] 8.1 执行后端新增及全部受影响既有回归测试（使用独立可丢弃 `TEST_DATABASE_URL`，完整覆盖 10 条阻断验收用例、A1–A3、E1–E5 及既有工单/订单争议/双桶钱包/通知实时回归）：
  `DATABASE_URL="$TEST_DATABASE_URL" npm --prefix server run db:migrate:deploy`
  `REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- src/__tests__/customer-service-billing.test.ts src/__tests__/merchant-customer-service-config.test.ts src/__tests__/pre-sales-conversations.test.ts src/__tests__/support-after-sales-ai.test.ts src/__tests__/customer-service-ai-runtime.test.ts src/__tests__/support-merchant-conversations.test.ts src/__tests__/support-tickets.test.ts src/__tests__/dispute-resume.test.ts src/__tests__/order-dispute-timers.test.ts src/__tests__/wallet-dual-bucket.test.ts`
- [ ] 8.2 执行前端全量单元与组件测试（含 Tailwind `var()` 守卫、通知类别与 `cs.sync`、售前抽屉/切换卡/转人工/既有售后告知/工作台/商家配置与购买交互）：
  `npm test`
- [ ] 8.3 补充并执行 1 条跨端核心 happy-path E2E 冒烟（符合 `docs/testing-policy.md` §2 跨端新旅程与 SSE 关键旅程准入，LLM 使用测试替身：店主开通服务并完成 3 条预览发布 → 验邮买家发起售前咨询 → AI 补位回复并扣 1 次额度 → 客服认领接管并人工回复；实施 PR 创建时附带 `run-e2e` 标签）：
  `DATABASE_URL="$TEST_DATABASE_URL" npm run e2e -- e2e/paid-customer-service.spec.ts`
  以及通知实时链路验证 `bash scripts/verify-notification-realtime-e2e.sh`。
- [ ] 8.4 执行双端构建、架构守卫（含 AG-05 模块环、`wallet` 唯一写入、AG-03 worker 登记）、迁移校验与格式检查：
  `npm --prefix server run build && npm run build && npm run test:architecture && npm run check:architecture && npm run check:migrations && git diff --check`
- [ ] 8.5 在 `customerServiceAiEnabled=false` 下运行真实模型 L3 对抗评测并留存报告（确认编造/越权放行率为 `0`），按 `M3（白名单试用+人工+AI 同步试点）→ M4（验证稳定且 Owner 拍板定价后正式开放收费）` 准入门禁推进。

## Workflow follow-up

- 提案经独立审查 `APPROVE` 并获 Owner 批准后，再按阶段创建实施任务/分支推进编码（本变更当前仅交付规格提案）。
- 全部阶段实施合并至 `develop` 且 `CI OK` 后，执行 `openspec archive add-paid-customer-service-v1` 并核验归档结果与主规格同步。
