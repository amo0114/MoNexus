# Tasks

> 预估工作量：40–60 人日。严格区分 **代码部署（M1–M2）** 与 **对外开放准入（M3 试点 → M4 正式收费）**；在全部 10 条阻断用例、A1–A3 回归与真实模型 L3 对抗评测通过前，生产环境保持 `customerServiceAiEnabled=false`、`csBillingPurchaseEnabled=false`、`csPreSalesPublicEnabled=false`。

## 1. 数据模型、增量迁移与基础契约

- [ ] 1.1 在 `server/prisma/schema.prisma` 新增账本域（`CustomerServicePlan`、`CustomerServicePeriodGroup`、`CustomerServicePurchaseOrder`、`CustomerServiceEntitlement`、`CustomerServiceQuotaLedger`、`CustomerServiceOutageCompensation`）、配置域（`MerchantCsConfig` 含 `authEpoch`、`MerchantCsKnowledgeVersion`、`MerchantCsPreviewPass`）、售前域（`PreSalesConversation` 含 `servicePeriodGroupId` 与 `open|grace|closed`、`PreSalesMessage`）、任务与熔断域（`CustomerServiceAiTask` 含 `entitlementId`/`configAuthEpochSnapshot`/`runtimeConfigVersionSnapshot`/`orderStateDigest`、`CustomerServiceAiCircuitState`）模型，并扩展 `SupportTicket`、`SupportTicketMessage`、`AiRuntimeConfig`、`AiGeneration`（含 `merchantId`）、`Merchant`（含 `customerServiceAiPilot`），登记所有部分唯一索引漂移豁免；运行 `npm --prefix server run db:generate` 验证生成成功。
- [ ] 1.2 编写增量 PostgreSQL 迁移（含全生命周期额度守恒 `CHECK`、停服补偿 `bonusDays>0 OR bonusReplies>0`、`SupportTicketMessage.senderType` 两步兼容迁移：步骤 A 新增列并支持混合部署系统事件归类，步骤 B 回填历史行并 `VALIDATE` `senderType` 一致性 CHECK）及独立单语句 `CREATE INDEX CONCURRENTLY` 部分唯一索引迁移（单店单试用、单店单 `active` 服务段、单店单 `active`/单 `scheduled` 权益、单买家单店同服务段单 `open` 售前、单会话单活跃 AI 任务及高频索引）；在可丢弃测试库验证 `DATABASE_URL="$TEST_DATABASE_URL" npm --prefix server run db:migrate:deploy` 与 `npm run check:migrations` 均 exit 0。
- [ ] 1.3 在 `server/src/lib/httpError.ts`、`server/src/lib/businessNumber.ts`（`MNCS` / `MNPS`）、`server/src/lib/systemConfig.ts`（新增免费起草/预览日配额、平台/单店上游日尝试预算、生产对外开放开关 `csPreSalesPublicEnabled` / `csBillingPurchaseEnabled`，默认均为 `0`）、`server/src/lib/metrics.ts`、`server/src/modules/merchant/lifecycleGuard.ts`（放行 `suspended` 只读账单 `GET`）及 `server/src/modules/adminAuthorization/`（新增 `customer_service.read` / `customer_service.manage` / `customer_service.billing.adjust` 与 `routesPolicy.ts` 映射）补齐基础契约；运行 `npm --prefix server test -- src/modules/adminAuthorization/routesPolicy.test.ts` 验证全部新增管理路由受权限映射覆盖。

## 2. 横切安全守卫、SSE 实时通知补齐与法律文档同步

- [ ] 2.1 在 `server/src/middlewares/auth.ts` 新增无条件强制邮箱验证守卫 `requireVerifiedEmailStrict`（先保持封禁优先，再直接核验 `user.emailVerified != null`，不受 `emailVerificationRequiredForValue=0` 放宽，未验返 `403 EMAIL_VERIFICATION_REQUIRED`）；补充后端集成测试验证全局开关为 `0` 时仍拦截未验邮且封禁优先。
- [ ] 2.2 修复通知链路对 `'support'` 类别的 SSE 与查询过滤缺口：联动更新 `server/src/modules/notifications/realtime/protocol.ts`、`server/src/modules/notifications/schema.ts`、`src/types/notification.ts`、`src/pages/NotificationsPage.tsx`，并在 `dispatcher.ts` / `templates.ts` 新增售前、AI 补位、转人工、认领失联等不含正文的摘要事件；补充后端通知/SSE 测试与前端通知单测验证 `'support'` 通知经 SSE 实时下发且零正文泄露。
- [ ] 2.3 在 `server/src/modules/legal/documents.ts` 将 `privacy` 升级至 `1.2`（披露客服 AI 第三方模型处理、S 级与附件永不外发、非零保留声明）并将 `points-rules` 升级至 `2.1`（纳入商家付费客服通用积分扣费与原路退款规则）；运行法律文档测试验证版本号与 SHA-256 `contentHash` 校验通过。

## 3. 人工闭环代码部署（M1：对外入口默认关闭）

- [ ] 3.1 新建纯数据叶子模块 `server/src/modules/customerServiceTasks/`（封装任务入队、防抖合并推进、标 `superseded` / `discarded_stale`）与 `README.md`；运行 `npm run check:architecture` 确认无静态环与 AG-05 模块环增量。
- [ ] 3.2 新建独立模块 `server/src/modules/preSales/` 与 `README.md`（买家 `/api/pre-sales` 与商家 `/api/merchant-support/pre-sales`）：实现售前入口可见性、复用 `lib/productCatalog/visibility.ts` 校验非归档上架商品并由服务端派生 `merchantId`、按买家 advisory lock 串行校验全站 `open` 上限、同连续服务段部分唯一索引、强制 `Idempotency-Key` + payload hash、所有权 404 且商家查询排除 `buyerUserId = member.userId`、接待状态与认领/释放、基于 `PeriodGroup` 锚点的 7 天人工收尾实时拦截与 `defineLeasedCron` 批量关闭、以及 `suspended`/解停/封禁处理；落地后端集成测试覆盖阻断用例 #3（售前重放）、#6（全部隔离反例含归档商品/后续成客服/跨店并发上限）与 #10（收尾防绕过与第 6 天续费开新会话）。
- [ ] 3.3 扩展 `server/src/modules/support/` 与 `server/src/modules/orderConversations/events.ts`：改造全仓全部系统事件写入口显式写入 `senderType='system'`；落地售后独立 `receptionStatus` 与认领/释放（认领 ≠ `assigneeUserId` 分派）、专供 AI 消费的独立公开消息窄接口（不写 `firstRespondedAt`/`platformRespondedAt`、不改 `status`）、无回复直接 `resolveAsMember` 及关闭/升级均即时失效旧 AI 任务、`resolved` 重开置 `waiting_human` 禁 AI，以及售前+售后统一的 `defineLeasedCron` 认领失联释放；补充后端集成测试验证历史与新增事件 `senderType` 一致性、A3（`resolved` 重开）与既有售后全量回归。

## 4. 商业化计费与按店连续服务段权益账本（`customerServiceBilling`）

- [ ] 4.1 新建 `server/src/modules/customerServiceBilling/` 与 `README.md`：实现管理员套餐 CRUD（定价/天数/额度可配置、变更递增 `version`）、单店一次性免费试用（无试用史且无付费史，部分唯一索引防并发双领）、商家通用积分主动购买与独立购买单（`expectedPricePoints`/`expectedPlanVersion` → `PRICE_CHANGED`/`CHECKOUT_CHANGED`，`Idempotency-Key` 重放优先、停用后 `GET` 恢复对账、显式调用 `assertSpendingNotRestricted` 后经 `wallet.spendInTx(..., { buckets: ['general'] })` 同事务扣款开通权益、余额不足整事务回滚零 `PointLog` 零权益）。
- [ ] 4.2 实现连续服务段（`CustomerServicePeriodGroup`）与服务期状态矩阵：单店最多 `1 active + 1 scheduled`、试用升级付费需 `confirmOverrideTrial=true` 并写入剩额 `expire_forfeit` 清零、付费额度归 `0` 保持 `active` 且不提前激活 `scheduled`、试用额度归 `0` 同事务结束试用并将服务段置 `grace`（绝不锁其他存量会话）、`defineLeasedCron` 到期无缝切换/锚定收尾与写时惰性校准、全生命周期守恒流水。
- [ ] 4.3 实现共用锁序且双向互斥的管理员一次性幂等退款调整（含结构化 `adjustmentOutageEventId`、`adjustmentDecidedAt IS NULL` CAS、`wallet.refundInTx` 原路退 `general` 桶、`POINT_BALANCE_HARD_CAP` 整事务回滚不消耗调整机会、按场景吊销 `active`/`scheduled` 权益）与停服补偿（`(purchaseOrderId, outageEventId)` 唯一防重、纯天数补偿不写额度流水且同步顺延 `scheduled`、`expired` 历史单禁复活、已消耗补偿禁全额退）；补充后端集成测试覆盖阻断用例 #3（购买/补偿/退款重放与停用对账）与 #5（全部权益与双向互斥反例）。

## 5. 商家客服配置、免费 AI 起草与三条预览发布门禁（`merchantCustomerService`）

- [ ] 5.1 新建 `server/src/modules/merchantCustomerService/` 与 `README.md`：实现最低四项配置草稿保存、`draftHash` 计算与敏感内容预检（拒含邮箱/卡密/私钥/脚本；校验非归档本店 `productId` 作用域，他店返 404）、不可变知识版本发布、渠道开关、一键暂停与历史版本回滚（所有授权变更同事务锁 `MerchantCsConfig FOR UPDATE` 单调递增 `authEpoch` 并批量标本店活跃 AI 任务 `discarded_stale`），以及在职客服只读已发布摘要。
- [ ] 5.2 实现基于 `server/src/lib/ai/` 的免费「AI 引导起草」与「固定 3 类预览测试发布门禁」（常规知识问答与事实一致、越权退款/改单拒答、提示注入/敏感索取拦截），绑定 `(draftHash, promptVersion, validatorVersion, previewSuiteVersion)` 并在草稿改动后自动作废旧记录；仅保存核验结论与确认元数据（零未发布正文持久化）；接入独立上海日界配额并受平台熔断约束；补充 L1 单测与后端集成测试覆盖阻断用例 #9（免费配额隔离）与 #10（暂停→恢复与 `v3→v2→v3` 防 ABA）。

## 6. 客服 AI 自动补位运行时、系统级预算预留与熔断（`customerServiceAi`）

- [ ] 6.1 扩展 `server/src/lib/ai/` 与 `server/src/modules/admin/aiSettings.ts`：在 `AiRuntimeConfig` 增加 `customerServiceAiEnabled` / `customerServiceAiReasoningMode` / `customerServiceAiAudience`（及 `Merchant.customerServiceAiPilot`），扩展 `AiGeneration`（`merchantId` 与受控枚举，保持零内容列），新增面向 `actorRole='system'` 的受控容器 `runSystemAiTask`（短事务按 `平台预算锁 → 店铺预算锁` 原子统计上海日界行数含遗留 `pending` 行并预留）与 PG 持久化多副本熔断表 `CustomerServiceAiCircuitState`；补充管理端 AI 配置与多副本预算并发集成测试（阻断用例 #9）。
- [ ] 6.2 新建 `server/src/modules/customerServiceAi/` 与 `README.md`：实现严格按 `ai-foundation` §5 分级的售前/售后 AI-safe Projection（商品标题/简介/对话归 `untrusted`，商品作用域 FAQ 过滤，仅投影第三方告知后近期安全公开消息）、统一出站敏感内容阻断闸门（通用敏感模式 + 售后内存精确比对真实交付/表单/邮箱值，命中即阻断转人工不调 provider，纯附件直转人工）与确定性后校验器（Ajv、商品作用域引用校验、数值/有效期/地区/承诺事实溯源校验、越权/注入拦截、`clarify` 硬上限且 `remainingReplies>=1`）；落地 `ai-foundation` §4.2 五项单测、provider 请求边界自由文本哨兵阻断测试与 L2.5 对抗样本回放测试（阻断用例 #7）。
- [ ] 6.3 实现行级租约 Worker（在 `scripts/architecture-rules.mjs` `rowClaimIntervalOwners` 显式评审登记），落地三检查点授权复核（入队、调 provider 前、最终发布事务锁内）、订单状态与最新事件指纹 `orderStateDigest`、全局无死锁偏序发布事务（售后含 `Order FOR SHARE`、`Merchant FOR SHARE`、`MerchantCsConfig FOR SHARE`，试用归 0 仅更新 `PeriodGroup` 不锁他会话）、锁内 `leaseToken + leaseUntil > dbNow` 强校验、终态回收共用 `3 → 7` 锁序与代次守卫、`aiTaskId` 三层唯一防重与同事务原子扣额度/通知；补充完整并发与故障注入集成测试（阻断用例 #1、#2、#3 内部重投、#4 三段独立计时、#8、#10、A1 订单补救恢复往返、A2 追问合并与频控）。
- [ ] 6.4 编写 L3 离线真实模型评测脚本（`server/src/scripts/ai-eval-customer-service.ts`，不进 CI）与脱敏对抗测试集（含提示注入、自由文本敏感信息、跨商品诱导、编造数值/退款承诺），输出结构通过率、引用与事实一致率、对抗拦截率（编造/越权放行率硬门槛 `0`）与延迟报告；验证可在开关关闭时针对后台配置运行且不扣配额、不写 `AiGeneration`。

## 7. 前端页面、双通道工作台与管理后台

- [ ] 7.1 买家侧前端：在商品详情页（`src/pages/ProductDetailPage.tsx`、`MerchantSupportModal.tsx`）与店铺页（`src/pages/ShopPage.tsx`）按服务期与开放开关条件展示「售前咨询」入口；新增买家售前列表与会话页（未登录引导登录、未验邮箱提示验邮、显式标注「店铺名 · AI 客服」与第三方模型处理及切勿粘贴卡密/密码提示、纯文本渲染、7 天收尾倒计时与续费开新会话指引）；更新既有受影响组件测试并新增单元测试。
- [ ] 7.2 商家与客服侧前端：扩展 `/merchant-support` 工作台为售前 + 售后双通道接待台（支持「认领接待」「转回待人工」「人工回复」、展示 `receptionStatus` 与 AI 回复引用知识版本、遵守 Tailwind `var()` 规则）；在商家中心新增「付费客服」入口（仅店主可见，停用态允许只读账单对账：套餐与免费试用、续费/升级确认与改价重拉、额度流水、最低四项草稿编辑、免费 AI 起草、3 条预览逐项确认、不可变发布、渠道开关、一键暂停与回滚）；补充前端组件单元测试。
- [ ] 7.3 管理端前端：在 `/admin` 新增客服套餐管理、店铺订阅与额度审计、双向互斥一次性退款调整（含结构化 `outageEventId`）、停服补偿发放、以及 AI 客服总开关/试点白名单/生产开放开关/多副本熔断观测与人工复位面板；补充前端管理组件单元测试。

## 8. 系统级联调、10 条阻断验收与最终验证

- [ ] 8.1 执行后端新增及全部受影响既有回归测试（使用独立可丢弃 `TEST_DATABASE_URL`，完整覆盖 10 条阻断验收用例、A1–A3 及既有工单/订单争议/双桶钱包回归）：
  `DATABASE_URL="$TEST_DATABASE_URL" npm --prefix server run db:migrate:deploy`
  `REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- src/__tests__/customer-service-billing.test.ts src/__tests__/merchant-customer-service-config.test.ts src/__tests__/pre-sales-conversations.test.ts src/__tests__/support-after-sales-ai.test.ts src/__tests__/customer-service-ai-runtime.test.ts src/__tests__/support-merchant-conversations.test.ts src/__tests__/support-tickets.test.ts src/__tests__/dispute-resume.test.ts src/__tests__/order-dispute-timers.test.ts src/__tests__/wallet-dual-bucket.test.ts`
- [ ] 8.2 执行前端全量单元与组件测试（含 Tailwind `var()` 守卫、通知类别、售前/工作台/商家配置与购买交互）：
  `npm test`
- [ ] 8.3 补充并执行 1 条跨端核心 happy-path E2E 冒烟（符合 `docs/testing-policy.md` §2 跨端新旅程与 SSE 关键旅程准入，LLM 使用测试替身：店主开通服务并完成 3 条预览发布 → 验邮买家发起售前咨询 → AI 补位回复并扣 1 次额度 → 客服认领接管并人工回复；实施 PR 创建时附带 `run-e2e` 标签）：
  `DATABASE_URL="$TEST_DATABASE_URL" npm run e2e -- e2e/paid-customer-service.spec.ts`
  以及通知实时链路验证 `bash scripts/verify-notification-realtime-e2e.sh`。
- [ ] 8.4 执行双端构建、架构守卫（含 AG-05 模块环、`wallet` 唯一写入、AG-03 worker 登记）、迁移校验与格式检查：
  `npm --prefix server run build && npm run build && npm run test:architecture && npm run check:architecture && npm run check:migrations && git diff --check`
- [ ] 8.5 在 `customerServiceAiEnabled=false` 状态下运行真实模型 L3 对抗评测并留存报告（确认对抗样本编造事实/越权承诺放行率为 `0`），按 `M3 → M4` 准入门禁交独立审查复核与 Owner 拍板试点套餐参数后再分阶段开放。

## Workflow follow-up

- 提案经独立审查 `APPROVE` 并获 Owner 批准后，再按阶段创建实施任务/分支推进编码（本变更当前仅交付规格提案）。
- 全部阶段实施合并至 `develop` 且 `CI OK` 后，执行 `openspec archive add-paid-customer-service-v1` 并核验归档结果与主规格同步。
