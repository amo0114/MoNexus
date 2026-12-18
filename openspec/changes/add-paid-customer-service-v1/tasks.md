# Tasks

> 预估工作量：40–60 人日。严格遵循 **先人工闭环 → 商业化与知识发布 → 收费 AI 自动补位与灰度试点** 顺序交付；在阶段 8 全部 10 条阻断用例与 L3 对抗评测达标前，严禁开启生产 `customerServiceAiEnabled`。

## 1. 数据模型、增量迁移与基础契约

- [ ] 1.1 在 `server/prisma/schema.prisma` 新增账本域（`CustomerServicePlan`、`CustomerServicePurchaseOrder`、`CustomerServiceEntitlement`、`CustomerServiceQuotaLedger`、`CustomerServiceOutageCompensation`）、配置域（`MerchantCsConfig`、`MerchantCsKnowledgeVersion`、`MerchantCsPreviewPass`）、售前域（`PreSalesConversation`、`PreSalesMessage`）及任务域（`CustomerServiceAiTask`）模型，并扩展 `SupportTicket`、`SupportTicketMessage`、`AiRuntimeConfig`、`AiGeneration`、`Merchant` 字段，登记所有部分唯一索引漂移豁免注释；运行 `npm --prefix server run db:generate` 并验证 schema 解析与生成成功。
- [ ] 1.2 编写增量 PostgreSQL 迁移（含 `CHECK` 约束、余额与退款守恒约束、`SupportTicketMessage.senderType` 历史系统事件回填为 `'system'` 其余为 `'human'`）及独立的单语句 `CREATE INDEX CONCURRENTLY` 部分唯一索引迁移（单店单试用、单店单 `active`/单 `scheduled` 权益、单买家单店单 `open` 售前、单会话单活跃 AI 任务及高频查询索引）；使用可丢弃测试库验证 `DATABASE_URL="$TEST_DATABASE_URL" npm --prefix server run db:migrate:deploy` 与 `npm run check:migrations` 均以 exit 0 通过。
- [ ] 1.3 在 `server/src/lib/httpError.ts`、`server/src/lib/businessNumber.ts`（新增 `MNCS` / `MNPS` 前缀）、`server/src/lib/systemConfig.ts`（新增免费起草/预览日配额与上游尝试熔断范围键，默认 `0`）、`server/src/lib/metrics.ts`（新增客服 AI 与计费有限枚举指标）及 `server/src/modules/adminAuthorization/`（新增管理权限与 `routesPolicy.ts` 路由映射）补齐基础契约；运行 `npm --prefix server test -- src/modules/adminAuthorization/routesPolicy.test.ts` 验证全部新增管理路由受权限映射覆盖且无未声明放行。

## 2. 横切安全守卫、SSE 实时通知补齐与法律文档同步

- [ ] 2.1 在 `server/src/middlewares/auth.ts` 新增无条件强制邮箱验证守卫 `requireVerifiedEmailStrict`（先保持封禁优先语义，再直接核验 `user.emailVerified != null`，不受 `emailVerificationRequiredForValue=0` 放宽，未验证返 `403 EMAIL_VERIFICATION_REQUIRED`）；补充后端集成测试验证全局开关为 `0` 时仍精准拦截未验邮箱用户且封禁账号优先返回封禁错误。
- [ ] 2.2 修复通知链路对 `'support'` 类别的 SSE 与查询过滤缺口：同步更新 `server/src/modules/notifications/realtime/protocol.ts`、`server/src/modules/notifications/schema.ts`、`src/types/notification.ts`、`src/pages/NotificationsPage.tsx`，并在 `dispatcher.ts` / `templates.ts` 新增售前、AI 补位、转人工、认领失联等不含聊天正文的安全摘要事件；补充后端通知/SSE 测试与前端通知组件单测，验证 `category='support'` 通知可经 SSE 实时下发且载荷无正文泄露。
- [ ] 2.3 在 `server/src/modules/legal/documents.ts` 将 `privacy` 升级至 `1.2`（披露客服 AI 第三方模型处理边界、S 级与附件永不外发、非零保留声明）并将 `points-rules` 升级至 `2.1`（纳入商家付费客服服务通用积分扣费与原路退款规则）；运行法律文档注册表与合规单测/集成测试验证版本号、SHA-256 `contentHash` 校验及既有同意流程正常。

## 3. 人工闭环先行：任务叶子、独立售前与售后接待扩展（无 AI 自动写）

- [ ] 3.1 新建无业务依赖叶子模块 `server/src/modules/customerServiceTasks/`（封装任务入队、防抖合并推进与标旧任务 `superseded` 失效的纯数据写操作）并编写 `README.md`；运行 `npm run check:architecture` 确认无静态环与 AG-05 模块环增量。
- [ ] 3.2 新建独立模块 `server/src/modules/preSales/`（挂载买家 `/api/pre-sales` 与商家成员 `/api/merchant-support/pre-sales`），实现售前入口可见性查询、服务端由 `productId` 派生并核验 `merchantId`、单买家单店单 `open` 会话并发唯一、创建与发言强制 `Idempotency-Key` + payload hash、所有权 404 防枚举、禁止管理员/本店成员自发问、接待状态（`unclaimed | ai_replied | waiting_human | human_active`）与认领/释放、7 天人工收尾实时写拦截与 `defineLeasedCron` 批量关闭、以及店铺 `suspended`/店主 `banned` 处理；同步落地 `server/src/modules/preSales/README.md` 与后端集成测试（覆盖阻断用例 #3 售前重放、#6 隔离验证、#10 7 天收尾防绕过）。
- [ ] 3.3 扩展 `server/src/modules/support/`：在商家订单会话（`channel='merchant'`）落地独立 `receptionStatus` 与认领/释放接口（保持认领 ≠ `assigneeUserId` 分派）、`SupportTicketMessage.senderType` 序列化、专供 AI 消费的独立公开消息窄写接口（不写 `firstRespondedAt`/`platformRespondedAt`、不改 `status`、不改介入计时）、以及 `resolved` 追加重开直接置 `waiting_human` 不触发 AI；在 `defineLeasedCron` 落地售前+售后统一的真人认领失联超时释放任务；补充后端集成测试覆盖认领/分派分离、失联回 `waiting_human`、`resolved` 重开、30 天新建限制保持与既有售后全量回归。

## 4. 商业化计费与按店服务期权益账本（`customerServiceBilling`）

- [ ] 4.1 新建模块 `server/src/modules/customerServiceBilling/` 与 `README.md`：实现管理员套餐 CRUD（定价/天数/额度可配置、实质变更递增 `version`）、商家单店一次性免费试用（并发安全部分唯一索引）、商家通用积分主动购买与独立购买单（校验 `expectedPricePoints`/`expectedPlanVersion` → `PRICE_CHANGED`/`CHECKOUT_CHANGED`，强制 `Idempotency-Key` 重放优先、经 `wallet.spendInTx(..., { buckets: ['general'] })` 同事务扣款与开通/排期权益、余额不足整事务回滚零 `PointLog` 零权益）。
- [ ] 4.2 实现服务期生命周期与续费/到期语义：单店最多 `1 active + 1 scheduled` 部分唯一索引、试用期购买付费需 `confirmOverrideTrial=true` 并同事务结束试用、付费期额度归 `0` 保持 `active` 不提前激活 `scheduled`、试用期额度归 `0` 同事务结束服务期并锚定存量售前 7 天收尾、`defineLeasedCron` 到期无缝切换/锚定收尾及写时惰性到期校准、收尾期续费新开权益但不解除旧会话 `graceCloseAt`。
- [ ] 4.3 实现管理员一次性幂等退款调整（`Idempotency-Key` + `adjustmentDecidedAt IS NULL` CAS + `wallet.refundInTx` 原路退 `general` 桶 + 同步吊销未用权益 + 0 退款同样消耗唯一决定）与独立防重停服补偿（`(purchaseOrderId, outageEventId)` 唯一、禁止与全额退款重复赔付）；补充完整后端集成测试（覆盖阻断用例 #3 购买/退款重放、#5 权益交易全分支、#10 到期与试用归零时间语义）。

## 5. 商家客服配置、免费 AI 起草与三条预览发布门禁（`merchantCustomerService`）

- [ ] 5.1 新建模块 `server/src/modules/merchantCustomerService/` 与 `README.md`：实现最低四项配置草稿保存与 `draftHash` 计算（校验必填四项、≥1 条有效 FAQ、关联商品归属本店 404 防枚举、长度与纯文本限制）、不可变知识版本（`MerchantCsKnowledgeVersion`）发布/历史版本回滚、渠道与紧急暂停开关（`preSalesEnabled`、`preSalesAiEnabled`、`afterSalesAiEnabled`、`aiPaused`）、以及在职客服只读已发布知识摘要。
- [ ] 5.2 实现基于 `server/src/lib/ai/` 的免费「AI 引导起草」与「固定 3 类预览测试发布门禁」（常规知识问答、越权边界、提示注入/敏感索取），绑定四元组 `(draftHash, promptVersion, validatorVersion, previewSuiteVersion)` 并在草稿改动后自动作废旧通过记录；仅保存预览核验结论与确认记录，严禁持久化未发布候选正文；接入独立 `SystemConfig` 上海日界配额键；补充 L1 单测与后端集成测试（覆盖四项缺失拒绝、草稿变更作废预览、暂停/回滚生效、阻断用例 #9 免费与付费配额独立）。

## 6. 客服 AI 自动补位运行时、确定性核验与熔断（`customerServiceAi`）

- [ ] 6.1 扩展 `server/src/lib/ai/` 与 `server/src/modules/admin/aiSettings.ts`：在 `AiRuntimeConfig` 增加 `customerServiceAiEnabled` / `customerServiceAiReasoningMode` / `customerServiceAiAudience`（及 `Merchant.customerServiceAiPilot` 灰度开关），扩展 `AiGeneration` 元数据约束并保持 `AI-R20` 零内容列；补充管理端 AI 配置单测与集成测试验证新开关版本冲突与级联关闭规则。
- [ ] 6.2 新建 `server/src/modules/customerServiceAi/` 与 `README.md`，实现售前/售后 AI-safe Projection（严格白名单、S 级与附件绝对排除、纯图片消息预检转人工）与确定性后校验器（Ajv 严格结构校验、已发布版本 `citedKnowledgeItemIds` 来源校验、越权承诺/注入拦截、以及免扣 `clarify` 的连续/总数硬上限与形态校验）；落地 `ai-foundation` §4.2 五项 Projection 单元测试与 L2.5 录制/对抗样本回放测试（覆盖阻断用例 #7 模型安全植入）。
- [ ] 6.3 实现持久化补位任务行级租约 Worker（在 `scripts/architecture-rules.mjs` 的 `rowClaimIntervalOwners` 显式评审登记）、事务外 LLM 调用、严格锁序发布事务（售后 `Order FOR SHARE → SupportTicket FOR UPDATE → CustomerServiceEntitlement FOR UPDATE → CustomerServiceAiTask FOR UPDATE`；售前 `PreSalesConversation FOR UPDATE → CustomerServiceEntitlement FOR UPDATE → CustomerServiceAiTask FOR UPDATE`）、五重门禁复核、`aiTaskId` 三层唯一防重、消息+扣 1 次额度+额度流水+通知同事务原子提交，以及上游尝试预算与连续失败率熔断器；补充并发与故障注入集成测试（覆盖阻断用例 #1 最后额度竞态、#2 人工竞态、#4 首响与介入验证、#8 降级验证、#9 三本配额独立、#10 版本回滚拦截与上海日界）。
- [ ] 6.4 编写 L3 离线真实模型评测脚本（`server/src/scripts/ai-eval-customer-service.ts`，不进 CI）与脱敏对抗测试集，输出结构通过率、引用合规率、越权/注入拦截率、编造放行率（硬门槛 `0`）与延迟报告；验证脚本可针对后台已保存配置在开关关闭状态下运行且不扣配额、不写 `AiGeneration`。

## 7. 前端页面、双通道工作台与管理后台

- [ ] 7.1 买家侧前端：在商品详情页（`src/pages/ProductDetailPage.tsx` 及 `MerchantSupportModal.tsx`）与店铺页（`src/pages/ShopPage.tsx`）按开关与服务期条件展示「售前咨询」入口；新增买家售前会话页与列表入口（未登录引导登录、未验邮箱提示去验证、显式标注「店铺名 · AI 客服」身份与第三方 AI 处理告知、纯文本渲染、7 天收尾倒计时与已关闭提示）；同步更新既有受影响组件测试并新增前端单元测试。
- [ ] 7.2 商家与客服侧前端：扩展 `/merchant-support` 工作台为售前 + 售后双通道接待台（支持「认领接待」「转回待人工」「人工回复」、展示 `receptionStatus` 与 AI 回复引用知识版本标签、遵守 Tailwind `var()` 颜色规则）；在商家中心新增「付费客服」入口（仅店主可见：套餐购买与试用、续费确认与价格变动重拉、服务期与额度流水、最低四项草稿编辑、免费 AI 起草、3 条预览逐项核验确认、不可变发布、渠道开关、一键暂停与版本回滚）；补充前端组件单元测试覆盖各身份边界与状态展示。
- [ ] 7.3 管理端前端：在 `/admin` 新增客服套餐管理、店铺订阅与额度审计、单购买单一次性退款调整、停服补偿发放、以及 AI 客服总开关/灰度试点/熔断观测与人工复位面板；补充前端管理组件单元测试验证权限显隐与表单校验。

## 8. 跨模块联调、10 条阻断验收与最终验证

- [ ] 8.1 执行后端全量新增及受影响回归测试（使用独立可丢弃 `TEST_DATABASE_URL`，涵盖 10 条阻断验收用例、既有 `support`、订单争议与钱包测试）：
  `DATABASE_URL="$TEST_DATABASE_URL" npm --prefix server run db:migrate:deploy`
  `REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- src/__tests__/customer-service-billing.test.ts src/__tests__/merchant-customer-service-config.test.ts src/__tests__/pre-sales-conversations.test.ts src/__tests__/support-after-sales-ai.test.ts src/__tests__/customer-service-ai-runtime.test.ts src/__tests__/support-merchant-conversations.test.ts`
- [ ] 8.2 执行前端单元与组件测试（含 Tailwind `var()` 守卫、通知类别、售前/工作台/商家配置与购买交互）：
  `npm test`
- [ ] 8.3 补充并执行 1 条跨端核心 happy-path E2E 冒烟（符合 `docs/testing-policy.md` §2 跨端新旅程与 SSE 关键旅程准入，LLM 使用测试替身：店主开通服务并完成 3 条预览发布 → 验邮买家发起售前咨询 → AI 补位回复并扣 1 次额度 → 客服认领接管并人工回复；PR 创建时附带 `run-e2e` 标签）：
  `DATABASE_URL="$TEST_DATABASE_URL" npm run e2e -- e2e/paid-customer-service.spec.ts`
  以及通知实时链路验证 `bash scripts/verify-notification-realtime-e2e.sh`。
- [ ] 8.4 执行双端构建、架构守卫（含 AG-05 模块环与 `wallet` 唯一写入、AG-03 worker 登记）、迁移校验与格式检查：
  `npm --prefix server run build && npm run build && npm run test:architecture && npm run check:architecture && npm run check:migrations && git diff --check`
- [ ] 8.5 在 `customerServiceAiEnabled=false` 状态下运行真实模型 L3 对抗评测并留存报告（确认对抗样本编造事实/越权承诺放行率为 `0`），由独立审查会话按固定 SHA 审查通过后，交 Owner 确认试点套餐参数与开放灰度。

## Workflow follow-up

- 提案评审通过并获 Owner 批准后，再按阶段创建实施任务/分支推进编码（本变更当前仅交付规格提案）。
- 全部阶段实施合并至 `develop` 且 `CI OK` 后，执行 `openspec archive add-paid-customer-service-v1` 并核验归档结果与主规格同步。
