# Handoff: add-paid-customer-service-v1

- Spec / 契约: `openspec/changes/add-paid-customer-service-v1/`（同步修订 `docs/specs/ai-foundation.md` §3.4）
- 审查记录:
  - Round 1（`19b3e529..53d2bbb8`，固定 Astra review 线）：`REQUEST_CHANGES`（3 P0 + 9 P1 + 4 P2 + 1 P3 = 17 findings）。
  - Round 2（`53d2bbb8..da5f13c8`，固定 Astra review 线）：`REQUEST_CHANGES`（关闭 9 项，剩余/新归并 3 P0 + 6 P1 + 2 P2 = 11 findings）。
  - Round 3（`da5f13c8..fe7fcea1`，固定 Astra review 线）：`REQUEST_CHANGES`（关闭 7 项，剩余/新增 1 P0 + 3 P1 + 2 P2 = 6 findings）。
  - Round 4（`fe7fcea1..e121738b`，Owner 授权快速复核，固定 Astra review 线）：`REQUEST_CHANGES`（**0 P0**、1 P1 + 1 P2 = 2 findings；Round 3 的 6 项中 5 项完全关闭，`P1-R3-01` 部分关闭）。
  - Round 5（`e121738b..e006d01d`，PR #491 最终定向复核，固定 Astra review 线）：**`APPROVE`**（0 P0 / 0 P1 / 0 P2 / 0 P3）；PR #491 已于 2026-12-19 合入 `develop`（merge `3f90c272`）。
  - **V1 在线体验增补（2026-12-19，PR #492 已合入 `develop` `b9aa3edf`）**：
    - Round 1–4 经固定 Astra review 线复核至 **`APPROVE`**（0 P0 / 0 P1 / 0 P2 / 0 P3），已合入 `origin/develop@b9aa3edf453df4a10b7c619f5930edac4911715c`。
  - **M1 实施阶段（2026-12-19，本分支 `feat/paid-customer-service-m1`，PR #493，tasks.md §§1–3，对外开关全关）**：
    - Round 1（`b9aa3edf..83feddb8`，固定 Astra review 线）：`REQUEST_CHANGES`（1 P0 + 10 P1 + 4 P2 = 15 findings）。
    - Round 1 后修复（本轮增量提交，覆盖全部 15 项）：
      - `P0-01`：新增槽位 `3.5`（`merchant-staff:${merchantId}` 共享锁，位于槽位 3 `20260727` 与槽位 4 `Merchant` 之间）与事务内成员/封禁/经营能力复核 + 提交后详情重鉴权，彻底串行化 `revokeStaff` 与售前/售后商家写路径；
      - `P1-01`：保留 `SupportTicketMessage_sync_sender_type_trg` 兼容滚动部署与回滚窗口（删除触发器移至全量升级及回滚窗口结束后的独立发布）；
      - `P1-02`：修正 `CustomerServicePurchaseOrder_adjustment_check` 的 SQL `NULL` 漏判（`IS NOT DISTINCT FROM 'outage_refund'` 与 `IS TRUE`）；
      - `P1-03`：在 `portable-backups/service.ts` 补齐 M1 前备份单事务恢复前缀（先拆旧表 5 条反向外键与触发器，再按子→父顺序删除 15 张 CS 表）；
      - `P1-04`：`support/tickets.ts` `replyAsRequester` 在锁 `SupportTicket` 前先锁 `Order FOR SHARE`，彻底消除 `SupportTicket → Order` 隐式死锁环；
      - `P1-05`：为既有 `MerchantSupportPage`、`SupportTicketPage`、`SupportPage`、`AdminSupportPanel` 接入 `cs.merchant`/`cs.buyer`/`cs.admin` 订阅与代际保护，403/404 即刻清空列表/详情内存，`suspended` 保留存量人工能力；
      - `P1-06`：`merchantCustomerService/readConfig.ts` 公开读模型仅返回已发布 `serviceHoursTextSnapshot`，永不回退草稿；
      - `P1-07`：统一售前买家写资格锁内复核（创建/追问/切商品/转人工均拒管理员与本店成员，保留历史只读）；
      - `P1-08`：售前追问在槽位 2 获共享锁校验 `csPreSalesMode` 覆盖并同步详情 `aiEnabled`；
      - `P1-09`：抽取纯叶子 `lib/supportCsSync.ts` 供 `support` 与 `orderConversations/events.ts` 共用，三端同步且禁止商家工单非管理员 `assigneeUserId` 收到 `scope='admin'`；
      - `P1-10`：售前建单在全局 `off` 时先行返回 `409 CS_FEATURE_DISABLED`，商品先验存在与公开可见性统一返回 `404` 防枚举；
      - `P2-01`..`P2-04`：售后 `human_active` 追问优先通知有效认领人；售前全部非阅读写入口统一在槽位 7 获锁后按权威 DB 时钟拦截逻辑收尾关闭；槽位 0 跨会话串行化买家每分钟频控并覆盖首次建单；售前建单先重放后验当前商品可见性，支持下架/归档后原键重试。
    - Round 2（`83feddb8..3b407e4c`，固定 Astra review 线 run 26）：`REQUEST_CHANGES`（Round 1 15 项关闭 12 项，剩余/新增 2 P0 + 2 P1 + 2 P2 = 6 findings）。
    - Round 2 后修复（增量提交 `5411f188`、`caac5fde`，覆盖全部 6 项）：
      - `P0-R2-01`（`5411f188`）：`support/merchantTickets.ts` `replyAsMember` 快速重放分支改为按 `Slot 3 -> 3.5 -> 4` 串行化并调用 `assertActiveMerchantMemberWriteInTx` + `requireFreshMerchantMemberRead`（同时校验 `prior.ticketId === ticketId`），并在 `merchantMembers.ts` `requireFreshMerchantMemberRead` 补齐成员自身封禁检查；
      - `P0-R2-02`（`5411f188`）：拆离 `runMemberWriteTx` 数据库提交、未引用上传清理与提交后重鉴权/读详情（置于清理 `try/catch` 之外），`catch` 仅对确定提交前拒绝（`HttpError` / 明确语句拒绝 Prisma 错误码）调用 `discardUnrecorded`，未知提交结果保守保留文件，并将 `tickets.ts` `discardUnrecorded` 扩展为同时核查 `SupportTicketAttachment` 与 `StoredObject`；实测覆盖提交后撤权、提交后读失败、带图幂等竞争、未知提交结果四分支并验附件字节可读；
      - `P1-R2-01`（`caac5fde`）：统一 `AdminSupportPanel`（含 `TicketSheet` `command`/`reply`/`loadTicket`）、`SupportTicketPage`（403/404 同步推进 `visitGenRef` 与 `loadRequestRef`，且 `reply`/`act` 403/404 同步清空）、`MerchantSupportPage`（`evictRevokedView` 同步推进 `accessGenRef`/`selfRequestRef`/`listFilterGenRef`/`listRequestRef`，列表 403/404 先验代际与 `committedListSeqRef`/`listRequestRef` 再逐出，`ConversationSheet` 接入共享 `accessGenRef`）；`SupportCsSyncRevocation.test.tsx` 用可控 Promise 覆盖撤权后旧响应、A→B 切换、旧 403 晚于新 200 三类乱序；
      - `P1-R2-02`（`5411f188`）：`preSales/service.ts` `closePreSalesByBuyer` 锁内补齐店主封禁拒绝（返 `409`，保留 `closeReason=null`），`getBuyerConversation` 的 `aiEnabled` 同步校验 `isOperatingMerchant` 与 `!ownerBanned`；
      - `P2-R2-01`（`5411f188`）：`lib/supportCsSync.ts` 优先核验并纳入平台工单 `assigneeUserId`，再以剩余名额补齐其余管理员至 50 上限，实测 55 名管理员且分派人居末位仍稳定收到 `cs.sync`；
      - `P2-R2-02`（`5411f188`）：`cs-m1-review-fixes.test.ts` 以 `pg_backend_pid()` + `pg_blocking_pids()` + `pg_locks` 目标锁匹配（`hashtextextended` 顾问锁高低 32 位 / 表 `RowShareLock`）重构并发测试：单事务持 `Order FOR UPDATE` 阻塞买家回复后再同事务调 `appendOrderEventToConversations` 验零死锁；撤权先提交等待 3 条请求（售后认领 + 售前认领 + 售后快速重放）全部阻塞在 `merchant-staff` 共享锁；认领先提交以 `SupportTicket` 锁阻塞构造 `removeStaff` 真实阻塞在 `claim` 的 `merchant-staff` 共享锁后再释放。
    - Round 3（`3b407e4c..4500e28b`，固定 Astra review 线 run 27；PR #493 CI 21/21 全绿）：`REQUEST_CHANGES`（Round 2 全部 6 项关闭；新增 1 P0 + 1 P2）。
    - Round 3 后修复（`0f1ea963`，Owner 明确指示循环至 `APPROVE`）：
      - `P0-R3-01`（`0f1ea963`）：将 `isDefinitePreCommitRejection`、永不抛错且记录结构化告警的保守 `discardUnrecorded`（引用查询失败保守保文件）以及 `discardUploadsOnPreCommitError` 统一收口至 `support/attachments.ts`；将全部 6 处附件写入入口（`merchantTickets.replyAsMember`、`tickets.createTicket`、`tickets.replyAsRequester`、`conversations.createConversation`、`banAppeal.createAppeal`、`adminTickets.reply` 拆出 `runAdminCommandTx`）统一拆离为「事务提交 → 保守未引用清理 → 详情读取/重鉴权/邮件」，彻底消除外层 `catch` 调裸 `discardUploads` 误删已提交附件的风险；实测 5 路 `storedObject.findMany` 故障注入均返回 201/200 且附件原字节可下载；
      - `P2-R3-01`（`0f1ea963`）：`SupportTicketPage.tsx` 在 `reply()`/`act()` 的 403 分支排除 `EMAIL_VERIFICATION_REQUIRED`（保留工单详情与回复草稿并提示验证，其他 403/404 仍立即逐出并推进代际），补前端回归测试。
- 写入负责人: Neon 主线程（antigravity_qiuqiuren 接续，更新时间 2026-12-19）
- 分支 / worktree: `feat/paid-customer-service-m1` / `/root/projects/worktrees/paid-customer-service-m1`
- Base: `origin/develop@b9aa3edf453df4a10b7c619f5930edac4911715c`；已验证 revision: `0f1ea963`（工作区无未提交业务修改）
- 隔离资源: 独立可丢弃 PostgreSQL 测试库 `monexus_test_cs_m1`（单进程串行执行，未启动 dev server，未修改主工作区 `/root/projects/MoNexus-new`）

## 已完成（附证据）

- 全套 OpenSpec 提案产物（`proposal.md`、5 份 `specs/*/spec.md`、`design.md`、`tasks.md`、`handoff.md`）与 `docs/specs/ai-foundation.md` §3.4（v1.4.0）同步修订。
- 完成与固定 Astra 方案线的架构对齐，以及与固定 Astra review 线的三轮独立只读审查和全量修订：
  - Round 3 全部 6 项精准增量修订（最小 diff，未改写已通过章节）：
    1. **P0-R3-01（保留预续期 B 自身天数补偿）**：提前激活 `scheduled` 购买单 B 时先取 `bonusDuration = B.endsAt - B.originalEndsAt`，再置 `B.startsAt = dbNow`、`B.originalEndsAt = dbNow + B.durationDaysSnapshot * 86400s`、`B.endsAt = B.originalEndsAt + bonusDuration`；直接向 `scheduled` 补天数时保持 `originalEndsAt` 不变、仅延 `endsAt`；阻断用例 #5 补充守恒回归。
    2. **P1-R3-01 & P2-R3-01（三态模式整数存储 + 共用平台配置锁 `20261008`）**：`csPreSalesMode` / `csTrialMode` / `csPaidPurchaseMode` 于 `SystemConfig.value` 按 `0=off, 1=pilot, 2=all` 整数存储（缺/非法按 `off`），通用配置写接口拒写（见 R4 `P2-R4-01` 精确到 `PUT /api/admin/config/:key`），专用管理写接口与 `updateAiSettings` 共用排他锁 `pg_advisory_xact_lock(20261008, 1)`（紧急关 AI 同锁降级受影响 `csPaidPurchaseMode`）；购买、试用、新建售前及 AI 发布检查点 ③ 均先取共享锁 `pg_advisory_xact_lock_shared(20261008, 1)` 后重读配置。
    3. **P1-R3-02（恢复完整零退款分支与 `reasonCategory` 金额约束）**：试用单 `chargedPoints=0` 拒入返 `409`；负/非整/超额返 `400` 不耗机会；`refundPoints=0`（限 `no_refund`, `revokeEntitlement=false`）绝不调用 `wallet.refundInTx` 仅落不可变决定；正退款显式传 `amount` 调 `wallet.refundInTx`。
    4. **P1-R3-03（售后首条消息告知端到端路径）**：在 `tasks.md`（3.3、7.1）、`design.md` 与 `customer-service-ai-runtime/spec.md` 明确改造 `SupportNewPage.tsx → src/api/support.ts(createConversation multipart DTO) → support/schema.ts & conversations.ts:98-101` 首条消息告知与 `aiDisclosureVersion` 落库，与 `SupportTicketPage.tsx` 详情追加路径并列，阻断用例 #7 补齐新旧客户端首次建售后对照测试。
    5. **P2-R3-02（恢复 3 项被精简的具体约束定义）**：在 `design.md` 精确恢复 `PreSalesConversation @@unique([buyerUserId, requestKey])`、`PreSalesMessage_author_request_key` 部分唯一索引，以及 `orderStateDigest` 逐一列出的 9 个 `Order` 真实列名 + `latestOrderStatusEventId`。

  - Round 4 剩余 2 项精准增量修订（最小 diff，其余已关闭项保持原样）：
    1. **P1-R4-01（购买与新建售前补齐账号治理共享锁 `20260727`）**：在 `design.md`（§3.3 锁序第 184、186 行与阻断用例 #8）、`tasks.md`（3.2、4.1）及 `billing`/`pre-sales` 规格中补入槽位 3：`购买/试用/续费` 为 `2 → 3(店主 uid 共享锁，获锁重读封禁态) → 4 → 6 → 7 → 7.5`，`买家新建售前` 为 `0 → 2 → 3(买家与店主 uid 去重升序共享锁，获锁重读双方封禁态) → 4 → 6 → 7`，与 `accountGovernance/service.ts:28-55` 排他锁严格线性串行且保持全局单调无死锁。
    2. **P2-R4-01（通用配置拒写实际路由 `PUT /api/admin/config/:key`）**：将 `design.md`、`tasks.md` 与 `billing/spec.md` 中对通用写路由的引用统一纠正为真实路由 `PUT /api/admin/config/:key`（`admin/routes.ts:109`），明确通用更新服务 `admin/service.ts` `updateSystemConfig` 显式拒绝 `csPreSalesMode`/`csTrialMode`/`csPaidPurchaseMode`，并新增分别请求三条实际 URL 的拒写回归测试。

  - **V1 在线体验最小增补（2026-12-19，Owner 拍板 A1–C7 全按推荐）**：
    1. **实时上屏与会话级未读（A1）**：复用既有 SSE 新增零正文控制帧 `cs.sync`（保留 `notificationEnabled!=1` 返回 `404` 既有契约，降级/关闭时前台可见页轮询兜底）、增量拉取 `afterMessageId`、新增参与者级阅读游标表 `ConversationReadState`（服务端钳位 + `GREATEST` 单调前进 + 跨成员/内部备注隔离 + `AG-01` 合规未读统计 + `support.read` 管理员自读权限）与撤权 SSE 零泄露（E1/E2/E5）。
    2. **买家一键转人工（A2/B7）**：售前与售后新增 `/handoff` 接口，不踢已认领真人 `human_active`、立使在途 AI `superseded`（零扣额度）、不改售后工单状态与 24h 平台介入计时、后续追问禁自动恢复 AI（E3）。
    3. **同店多商品售前切换卡（B2）**：保留单开放售前唯一索引，新增 `POST /api/pre-sales/:conversationNo/context-product`（按 `2→3→4→5→6→7→8` 锁序写入 `product_card` 消息、校验商品归属与非归档、立使旧商品在途 AI 失效并新增 `CustomerServiceAiTask.sourceProductIdSnapshot` 防跨品泄露，E4）。
    4. **全站常驻入口 / 桌面抽屉手机全屏 / 售前纯文本 / 营业时间展示（A3/B1/B3/B4）**：冻结 V1 售前纯文本（关闭原 Open Question #5）、新增选填 `serviceHoursText`（不做实时在线心跳）、桌面抽屉/移动全屏与全站快捷入口+未读角标；工时更新为 48–73 人日。
    5. **V1.5 / V2 路线图边界记录**：仅记于 `proposal.md` 与 `design.md` 路线图（不纳入本变更实施，不改动 `docs/specs/ai-foundation.md`）。

- **M1 实施（`feat/paid-customer-service-m1`，tasks.md §§1–3，所有生产开关默认 `0` / `false`）**：
  1. `805347a8`（Tasks 1.1–1.2）：新增 15 张表、扩展 5 张表，编写 12 份安全迁移（迁移 A + 10 份独立单语句 `CREATE [UNIQUE] INDEX CONCURRENTLY` + 迁移 B 回填/`VALIDATE` CHECK），验证零漂移与 `check:migrations` 通过。
  2. `4551ec7e`（Task 1.3）：新增 `MNCS`/`MNPS` 业务编号、CS 错误码、13 项 `SystemConfig`（3 项三态开关默认 `0` 且通用 `PUT /api/admin/config/:key` 与 `updateSystemConfig` 显式拒写）、6 项有界标签指标、`suspended` 只读账单放行、3 项管理权限及 `POST /api/admin/support-tickets/:ticketNo/read → support.read` 精确策略映射与 OpenAPI/permissions 同步。
  3. `8b28a822`（Tasks 2.1–2.3）：新增 `requireVerifiedEmailStrict`（封禁优先、无视 `emailVerificationRequiredForValue=0`）；补齐 `'support'` SSE 通道与零正文 `cs.sync`、广播前实时复核+脱敏、通知列表/归档 SQL 撤权过滤、全撤权路径主动推 `cs.sync` 及前端 `NotificationsPage`/`notificationStream` 联动；升级 `privacy` 至 `1.2`（含可校验 `CUSTOMER_SERVICE_AI_DISCLOSURE_EFFECTIVE_AT`）与 `points-rules` 至 `2.1`。
  4. `a02746b3`（Task 3.1 + 只读基座）：新增纯叶子 `customerServiceTasks`、全局单调锁工具 `csLocks.ts`、AG-01 阅读游标与未读统计 `conversationReadState.ts`，以及 `customerServiceBilling` / `merchantCustomerService` M1 只读查询辅助。
  5. `0e012c75` & `f0eb24dd`（Task 3.2）：新建独立 `preSales` 模块（`/api/pre-sales` 与 `/api/merchant-support/pre-sales`），覆盖三态模式、严格验邮、V1 纯文本拒附件、Slot 0.5 跨表幂等互斥、同店商品切换卡、一键转人工、阅读游标与未读、逻辑实时收尾与防饥饿 `cs-presales-grace-close` 租约 cron。
  6. `f29dbf23`（Task 3.3）：扩展 `support` 售后与 `orderConversations/events.ts`（全入口 `senderType='system'`、接待态与分派解耦、AI 窄写入零 SLA 污染、双路径 `aiDisclosureVersion`、`resolved` 重开禁 AI、一键转人工、增量拉取 `afterMessageId`、三端 `/read` 与 `/unread-summary`、`revokeStaff` 双通道释放与统一 `cs-reception-claim-timeout` 租约 cron）。

## 待完成

- 提交 M1 PR 到 `develop`（附 `run-e2e` 标签），经固定 Astra review 线独立审查→修复→复核至 `APPROVE`，等待 Owner 决定合入（不自行合并、不部署）。
- M1 合入后再按 `tasks.md` 顺序推进 M2（计费账本 + 商家配置与 3 条预览）、M3（AI 运行时 + 试点验证）与 M4（前端工作台/买家入口/管理端 + 跨端 E2E）。

## 已批准的设计决策

- Owner 拍板（2026-12-19，原始 V1 五项硬约束 + 增补决策 A1–A6 / B1–B7 / C1–C7 全按默认推荐）。
- Astra 方案线两轮对齐（2026-12-19）及 Astra review 线 PR #491 Round 1–5 最终 `APPROVE`（合入 `3f90c272`）。

## 风险与阻断（及核查到的存量基线差异）

- **核查到的存量代码/文档差异（遵循 AGENTS.md §1，未顺手改写无关章节，特此上报 Owner）**：
  1. `docs/specs/ai-foundation.md` §15.1 要求 `AI_ENABLED=true` 缺 Key 时启动 `process.exit(1)`，而实际 `server/src/config/index.ts:958-960` 故意不做启动中止、改由 `runtimeConfig.ts:10` 运行时置 `credentialError=true`。
  2. `AiRuntimeConfig.merchantAgentAudience` 与 `Merchant.agentPilot` 已合入代码但未写入 `ai-foundation.md` §15.2；`server/package.json` 固定 `undici@7.30.2` 而文档 §6.2 写 `7.29.0`；`ai-foundation.md` §6.1 代码片段与 §14 指标表略落后于实现；`server/src/lib/ai/README.md` 过时。
  3. 既有通知链路中 `notifications/realtime/protocol.ts:26` 等 4 处白名单缺失 `'support'` 导致工单通知目前未走 SSE，已纳入本提案任务 2.2 联动修复。
- **试点留白参数（待 Owner/运营试点前定稿）**：套餐档位定价/天数/有效额度、免费试用时长与额度、默认防抖/优先认领等待与失联超时、免费起草/预览日配额与上游熔断阈值（原 V1 售前图片附件已拍板关闭：V1 纯文本、V1.5 开放私有图片）。

- **滚动部署后清理待办（`P1-01`）**：M1 故意保留 `SupportTicketMessage_sync_sender_type_trg` 触发器以兼容新旧混合部署与回滚窗口；待全部 API/worker 实例完成 M1 升级且回滚窗口关闭后，由后续独立发布迁移 `DROP TRIGGER` / `DROP FUNCTION`。
- **本地 8 GB 宿主 `tsc` 内存观察（遵循 AGENTS.md §5，未自行修改 CI/Docker 配置，特此报知 Owner）**：新增 15 个 Prisma model 后 `server` 的 `tsc` 峰值堆内存约 `2.6 GB`，在本 8 GB 宿主上需 `NODE_OPTIONS="--max-old-space-size=4096"` 才能避免 Node 默认 2 GB 上限 OOM（已在 PR #493 GitHub Actions `ubuntu-latest` 全部 6 个后端 shard 实测通过）。

## 验证记录

| 命令 | 结果（exit code） | revision |
|---|---|---|
| `DATABASE_URL="$TEST_DATABASE_URL" npm --prefix server run db:migrate:deploy` | PASS（exit 0，156 迁移全量应用） | `805347a8` |
| `npm run test:architecture && npm run check:architecture && npm run check:migrations` | PASS（exit 0，22/22 架构测试 + 边界 + 迁移安全全绿） | `f29dbf23` |
| `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build && npm run build` | PASS（exit 0） | `f29dbf23` |
| `npm test`（全量前端单元/组件测试） | PASS（exit 0，302 文件 / 2643 用例全绿） | `f29dbf23` |
| 后端 M1 14 套件回归（`system-config`、`routesPolicy`、`cs-realtime-and-auth`、`legal-pages`、`pre-sales-conversations`、`support-after-sales-ai`、`support-tickets`、`support-merchant-conversations` + `notifications` 6 套件） | PASS（exit 0，补齐 `system-config.test.ts` 13 键默认值快照后 14/14 文件全绿） | M1 最终 HEAD |
| `openspec validate add-paid-customer-service-v1 --strict && git diff --check b9aa3edf` | PASS（exit 0） | M1 最终 HEAD |
| `npm run test:architecture && npm run check:architecture && npm run check:migrations` | PASS（exit 0，22/22 架构测试 + 边界 + 迁移安全全绿） | `caac5fde` |
| `npm run build && NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build` | PASS（exit 0，含 `check:build`） | `caac5fde` |
| `npm test -- src/pages/SupportCsSyncRevocation.test.tsx src/pages/MerchantSupportPage.test.tsx src/pages/SupportTicketPage.test.tsx src/pages/MerchantSupportJoinPage.test.tsx src/components/catalog/MerchantSupportModal.test.tsx` | PASS（exit 0，5 文件 / 41 用例全绿） | `caac5fde` |
| `TEST_DATABASE_URL=.../monexus_test_cs_m1 REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- src/__tests__/cs-m1-review-fixes.test.ts src/__tests__/support-tickets.test.ts src/__tests__/support-merchant-conversations.test.ts src/__tests__/support-after-sales-ai.test.ts src/__tests__/pre-sales-conversations.test.ts src/__tests__/cs-realtime-and-auth.test.ts` | PASS（exit 0，6 文件 / 34 用例全绿） | `caac5fde` |
| `npm test -- src/pages/SupportCsSyncRevocation.test.tsx src/pages/SupportTicketPage.test.tsx src/pages/MerchantSupportPage.test.tsx && npm run test:architecture && npm run check:architecture && npm run check:migrations && npm run build && NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build` | PASS（exit 0，前端 3 文件 / 29 用例 + 22/22 架构/边界/迁移 + 两端构建全绿） | `0f1ea963` |
| `TEST_DATABASE_URL=.../monexus_test_cs_m1 REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- src/__tests__/cs-m1-review-fixes.test.ts src/__tests__/support-tickets.test.ts src/__tests__/support-ban-appeals.test.ts src/__tests__/support-merchant-conversations.test.ts` | PASS（exit 0，4 文件 / 31 用例全绿，含 P0-R3-01 五路故障注入） | `0f1ea963` |

## 未运行 / 无法验证

- 未在本地执行 Playwright E2E（`npm run e2e`、`verify-notification-realtime-e2e.sh`）及全仓非受影响后端测试：本阶段为 M1 后端人工闭环基础设施（生产开关默认全关），PR 创建时将附带 `run-e2e` 标签交由 GitHub Actions 完整执行 `CI OK` 门禁。
- M2/M3/M4 对应模块与测试（`customerServiceBilling` 写入、`merchantCustomerService` 配置发布、`customerServiceAi` 运行时、前端买家/商家/管理端页面、真实模型 L3 评测）不在 M1 范围内，待后续分阶段 PR 实施。

## 下一步

- 推送 `feat/paid-customer-service-m1` 更新 PR #493，交固定 Astra review 线执行 Round 3 复核并等待 GitHub Actions `CI OK`；循环至 `APPROVE` 后向 Owner 汇总汇报（不自行合并、不部署）。
