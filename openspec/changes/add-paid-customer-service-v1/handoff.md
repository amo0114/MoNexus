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

---

## Phase 0 进展追加（2026-12-20：OpenSpec 与 `ai-foundation.md` 契约同步）

> **历史基线确认（保留上方 M1 原文不动）**：M1 PR #493 已获固定 Astra review 线 `APPROVE` 并由 Owner 批准合入 `develop`（merge commit `95f2b404`）；商家/管理端统一导航改造 PR #494 已合入 `develop`（`eae61824`）；G0/G1 独立架构评审 PR #495（head `5485b76a`）已获固定 Astra review 线 Round 9 `APPROVE`。

- **写入负责人**：Neon 主线程（更新时间 2026-12-20）
- **分支 / worktree**：`docs/cs-phase0-openspec-sync` / `/root/projects/worktrees/cs-phase0-spec-sync`（基于 `origin/develop@eae61824f33bef19a1210b755c86c5be3c148bf3`）
- **范围声明**：严格 docs-only（11 个规格与文档文件），零生产代码、依赖、Prisma schema/迁移、CI 或 Docker Compose 改动。
- **已落地的 Owner 批准决策（2026-12-20）**：
  1. **C1 修订版（方案 A″ + S-0）**：保留 `CustomerServiceAiTask` 为 V1 客服唯一任务真源 + 新增薄原语 `server/src/lib/pgRowLeaseWorker.ts` + `Tool-L0` 零工具线性流水线 `customerServiceAi/linearCsPipeline.ts`；Phase 0 冻结四件套逻辑契约与参考 Prisma 蓝图（`S-0` 零额外迁移，绝不复用 `CustomerServiceAiTask`，物理表留待 V2 PoC 后专项 OpenSpec 定案）；写死 4 项 V2 图编排触发条件（`3–5 人日` 隔离 PoC，`LangGraph.js` 首选 / `Vercel WorkflowAgent` 备选，禁自研图编排，独立门禁 `AG-P01~09` 不纳入 V1 发布门禁，`lib/ai/` 退为模型/预算/熔断/安全底座且业务层零推翻）；登记 V1.5（Phase 5a 免图场景 M2 夜间摘要 / 场景 A3 质量报表）与 V2（Phase 5c 场景 B1–B3 / 场景 M1 / 场景 M3 / 场景 A1 / 场景 A2）路线图。
  2. **C2（8 项 OpenSpec 增量修订 + M-02 方案 A + Compose 双角色前置项）**：替换 `design.md:206` 旧非嵌套约定为外呼许可线性化（`S1a`，初版记为 `Slot -1 → [1]..8`，已于下方 Round 7/8 随三域熔断扩展并统一为 `Slot -1 → [1]..9`）；落实五分支互斥租约/回收与终态保护（`S1b`）；落地进程级硬熔断 `AI_OUTBOUND_HARD_DISABLED` 5 入口与先重放后熔断顺序、应急先排空旧 API 再停 Worker 规程及生产 Compose 双角色映射上线前置项（`S2`）；下沉 `lib/ai/csQuota.ts`（平台→单店免费起草/预览配额）与 `lib/ai/csCircuitBreaker.ts` 规避 `AG-05` 环；落实 8 元组多态完整性（`S3`）、M1 检查点 ① 收口（`S4`）、基于 `owner | staff` 两角色的 `/claim`/`/messages`/`/release` 守卫（含售后 multipart 严格布尔校验与两渠道 M1 兼容幂等摘要）、`compatibleProvider.ts` `openai_chat` 可控 `store:false`、统一单调防抖防饥饿公式与 `M-02` 方案 A 零迁移锚点、`M-01a`/`M-01b` 两份单语句迁移、`projection.ts` vs `outboundGate.ts` 物理拆分（V1 零钱包余额）、`Tool-L*`/`Test-L*`/`Prompt-L*` 统一前缀、Tier 0–1 边界与三命名空间 V1 验收矩阵（`P0-01~18`、`SPEC-01~10/A1~A3/E1~E5`、`S1~S4`，统一 `Test-L3` 脚本 `server/src/scripts/ai-eval-customer-service.ts`）。
  3. **C3（`docs/specs/ai-foundation.md` v1.4.1 D1–D4 与 `server/src/lib/ai/README.md` 同步）**：按仓库真实代码同步 §15.1 运行时 fail-close（D1）、§15.2 `merchantAgentAudience`/`Merchant.agentPilot` 与 M1 已入 schema 且部分用于入队判断的 `customerServiceAi*`（D2）、§6.2 `undici@7.30.2`（D3）、§6.1/§10.1/§11.2/§13/§14/§16 与 12 文件 `lib/ai/README.md`（D4），严格区分已实现与 M2/M3 计划能力，零放宽 `AI-R03`/`AI-R03-EX1`/`AI-R20`。
- **方案对齐与审查记录**：
  - 固定 Astra 方案线（run 9）：完成最小 diff 对齐，吸收 5 项必改与 4 项一致性细化。
  - 固定 Astra review 线 Round 1（run 41，快照 `66f59a18cc48937b28c57a0448b7920ed783674571e0ff71ed475c88b191e756`）：`REQUEST_CHANGES`（0 P0 + 1 P1 + 5 P2 + 1 P3）。
  - Round 1 后修订（经 Round 2 复核关闭 5 项，P2-02 与 P2-04 续修见下方 Round 2）：
    - `P1-01`：将 `runtime/spec.md` 与 `design.md` 回收场景精确拆为四类分支（许可未提交+次数耗尽 → `max_attempts_exhausted`；许可已提交+次数未耗尽/已耗尽 → 统一走分支 4 `outbound_outcome_unknown` 绝不误标；回收前人工接管/解决已终态 → 零命中零覆写）；
    - `P2-01`：恢复防饥饿调度「同配置下后续追问单调不减」限定（中途改配置按新参数重算并守上下界），并在 `design.md` 与 `tasks.md §6.1` 明确 M3a 同步改造售后 `support/conversations.ts`/`tickets.ts` 使用锁后统一 `dbNow` 显式写入 `SupportTicketMessage.createdAt`（零新迁移）；
    - `P2-02`：恢复 `design.md §3.3` 买家发送售前普通消息的 `Slot 0`（对齐 `preSales/service.ts:730-734`），拆分普通成员写入与售后快速重放（`3→3.5→4 SHARE`）（注：`revokeStaff` 批量锁序初版误记为先全 5 后 8，已于下方 `P2-R2-01` 如实更正为现状逐会话 `3.5 → (5 → 可选 8) × N` 与 M3a 加固目标）；
    - `P2-03`：统一 `server/src/lib/ai/README.md`、`tasks.md`、`design.md` 的 `S2` 硬熔断分阶段接入责任（M2a 落配置/`getLlmProvider`/`runAiTask`/计费交付校验，M2b 实测起草与预览零外呼，M3b 补齐 `runSystemAiTask` 与 Worker 完成 5 入口全量验收）；
    - `P2-04`：将 `S3` 8 元组故障注入拆分为外呼许可前（零外呼零预算零发布零扣额）与外呼许可提交外呼后检查点 ③（保留原预算、零发布零扣额、绝不重复调用）两时点；
    - `P2-05`：在 `docs/specs/ai-foundation.md` §15.2 补齐 `merchantAgentAudience` 的 GET 返回、PUT 可选字段与平台级开启 vs 单店实际可用（`all` 或 `Merchant.agentPilot=true`）两层条件；
    - `P3-01`：将 `tasks.md` 4.1/5.1 改为「扩展 M1 既有只读模块与 README」，将 `proposal.md` 改为「M1 已合入 `develop`（对外开关全关，生产部署状态以发布记录为准）」。
  - 固定 Astra review 线 Round 2（run 42，快照 `c76380e4c618f7c3e8932ead3acefe7758a3591b9acfa5e1c400ee2c8ccc6ab2`）：`REQUEST_CHANGES`（Round 1 7 项中 5 项完整关闭，剩余 1 P1 + 1 P2：`P1-R2-01`、`P2-R2-01`）。
  - 固定 Astra 方案线（run 10）+ Round 2 后修订（同步闭合 Round 2 剩余 2 项并落盘 Owner 2026-12-20 追问的知识库向量化/嵌入模型增补）：
    - **`P1-R2-01`**：统一 `runtime/spec.md` 与 `design.md` 的 S3 失败语义——外呼许可短事务内任一校验失败整事务回滚（零外呼、零预算占用），当前租约仍有效时由合法持有者另起短事务按分支 2 CAS 置 `discarded_stale`（已超租/换主/并发终态则旧 Worker 零写入）；检查点 ③ 同样仅合法租约持有者执行终态 CAS，绝不覆盖并发 `superseded`；
    - **`P2-R2-01`**：在 `design.md §3.3` 如实区分 M1 既有 `revokeStaff`（`merchantMembers.ts:279-398` 逐会话 `3.5 EX → (5 EX → 可选 8 EX) × N`，无证实生产死锁）与 Phase 2 (M3a) 严格单调加固目标（`3.5 EX → 预锁全部候选售前 5 id ASC EX → 预锁全部候选售后 5 id ASC EX → 获锁后复核认领人与状态 → 批量失效任务 8 id ASC EX`，登记入 `tasks.md §6.1`）；
    - **Owner 2026-12-20 追问（知识库向量化、嵌入模型选型、增量/双写切流与预埋字段，保持 S-0 零额外 V1 迁移）**：在 `design.md §2.6`、`proposal.md`、`merchant-customer-service-config/spec.md`、`customer-service-ai-runtime/spec.md`、`tasks.md §5.1`、`docs/specs/ai-foundation.md`（§2.2/§6.3/§16/§18）补齐：① 官方核实模型矩阵（阿里云百炼 `text-embedding-v4` 1,024 维 / OpenAI `text-embedding-3-small` 1,536 维 / `text-embedding-3-large` 3,072 维 / 本地 `BAAI/bge-m3` 1,024 维；`pgvector` `vector` HNSW 2,000 维 & `halfvec` 4,000 维索引限制；中文效果作为脱敏 `Test-L3` 待测假设、数据地域须实查推理范围与条款、买家查询向量化独立治理与三本预算隔离）；② 区分内容身份与版本归属的增量更新（发布扫描 `O(N)`、新增嵌入 `O(Δ)`，8 项 `embeddingProfileKey` + 独立 `contentHashVersion` 构成四元复用键 `(merchantId, embeddingProfileKey, contentHashVersion, contentHash)` 并建新版本绑定，禁跨店及跨摘要版本无条件复用）、SQL 作用域过滤≠HNSW 物理预过滤与回表核对 `itemId + contentHashVersion + contentHash`、`OLD_ACTIVE → DUAL_WRITE_BACKFILL → VERIFY_AND_CATCH_UP → NEW_ACTIVE_ROLLBACK_WINDOW → OLD_PROFILE_GC` 五态双写切流；③ 三层预埋（L1 M2b 在既有 `faqItemsSnapshot` JSONB 固化逐条 `contentHash`/`contentHashVersion`，不在知识版本主表加可空嵌入列或写虚假默认值；L2 Phase 0 冻结完整 `MerchantCsKnowledgeEmbedding` 预埋字段参考蓝图；L3 V2 独立 Change 纯加法落地）。
  - 固定 Astra review 线 Round 3（run 43，快照 `ad17eec97c87ea99a8de1b2565e9dfe7ad27cb5da54a86a68d2f56357508e396`）：`REQUEST_CHANGES`（Round 2 剩余 2 项全部关闭；新增向量化蓝图 1 P1 + 2 P2 + 1 P3）。
  - Round 3 后修复（全部 4 项闭合）：
    - **`P1-R3-01`（切流覆盖率核验与指针提交并发发布窗口）**：在 `design.md §2.6` 明确 V2 发布/回滚/归档按 `Slot 2 (SHARE) → 4 → 6 → 8` 递增单调 `embeddingCoverageRevision`，锁外 `VERIFY_AND_CATCH_UP` 记录 `(embeddingMigrationEpoch, targetProfileKey, embeddingCoverageRevision)`，切流在 `Slot 2 (EXCLUSIVE)` 仅对其执行 CAS（任一变化退回 `VERIFY_AND_CATCH_UP` 禁切流，并补并发发布验收反例），回填写回同时校验租约 + profile + `generationEpoch` CAS；
    - **`P2-R3-01`（统一 `contentHashVersion` 复用与回表契约）**：保持 8 项 `embeddingProfileKey`，将跨版本复用键、复用索引与回表校验全部统一为包含 `contentHashVersion`（`(merchantId, embeddingProfileKey, contentHashVersion, contentHash)`），明示输入字段/空值/Unicode NFC/排序规范化演进规则，禁跨 `contentHashVersion` 无条件复用；
    - **`P2-R3-02`（可空向量字段蓝图）**：将参考 Prisma 蓝图字段修正为可空 `embedding Unsupported("vector")?`（V2 实际列可空 `vector(N)`/`halfvec(N)`），保留 `ready` 必有向量与 `readyAt` 的 CHECK，严禁用零向量占位表达 `pending`/`failed`；
    - **`P3-R3-01`（二次发布预览门禁一致）**：在 `merchant-customer-service-config/spec.md` 补齐修改 FAQ 后须针对新草稿重新通过 3 类预览测试并由店主确认再发布。
  - 固定 Astra review 线 Round 4（run 44，快照 `a76a4583774b42fbcd7e46a3f37e4d662a36be1ff87347b5d4c8c6330fc942db`）：`APPROVE`（0 P0 / 0 P1 / 0 P2 / 0 P3），已提交 `134f2d6b` 并开设 PR #497。
  - **Owner 2026-12-20 增补（上下文管理与长短期记忆设计，经固定 Astra 方案线 run 11 对齐并吸收 `P1-M01 ~ P1-M05`，保持原 11 文件范围仅修订其中 6 文件、S-0 零额外 V1 迁移）**：
    - 在 `design.md`（§2.7 / §4 / §7 / 路线图）、`proposal.md`、`specs/customer-service-ai-runtime/spec.md`（新增 4 条 `<= 500` 字符可执行 Requirement）、`tasks.md`（§6.1 / §6.2）、`docs/specs/ai-foundation.md`（§2.2 / §4.1 / §10.2 / §16 / §18，§3.4 零改动）同步落地：
      1. **上下文压缩策略**：明确分离指令优先级（`Prompt-L0..L4`）、事实权威序（实时 PG `facts` > 当前生效知识 `declared` > 近期原文 > 未来摘要 > 未来偏好；历史 AI 回复禁作事实与知识引用）与预算保留序；固定保留 `facts`/`declared`/`untrusted` 三分区与四态省略规则（绝不泄露未授权记忆存在性）；当前触发消息保持语义完整（超单条安全预算直转人工）且仅出现一次、FAQ 严格整条进出、必要分区超硬上限按 `AI-R13` fail-closed 拒调；给出待 `Test-L3` 校准的工程软目标占比与最终序列化硬字符上限；核实 `preSales/aiPublish.ts:25` 与 `support/aiPublish.ts:26` 未写 AI 回复 `aiDisclosureVersion`，禁凭单条披露推定整段历史获授；登记 V1 严禁调用滚动摘要模型（含即时无落库），未来滚动摘要需同时审批 `AI-R20` 与 `ai-foundation.md` §8 双重授权并冻结 `ConversationContextSummary`（含 `productContextEpoch` 防 `A→B→A` 复活、`summaryRevision` CAS、增量协议与单会话单活跃部分唯一索引）；
      2. **短期记忆**：V1 零新表零新列纯实时投影既有权威列（切商品后 `initialProductId` 与 `orderStateDigest` 不暴露给模型）；冻结 V2 `CheckpointSafe<SessionWorkingMemory>` 数据分层（`unverifiedSlots[].value` 仅限封闭枚举/有限数字/布尔/Opaque Ref 禁自由串、`questionCodes[]`、`completedCheckSteps[]` 区分 `system_verified`/`user_reported`、明确 AI 提取槽位不凭 `CheckpointSafe<T>` 自动豁免 `AI-R20`）；
      3. **长期记忆与 `AI-R20` 协调**：核实 `Order.validityDaysSnapshot`（`schema.prisma:1289`）与 `DeliveryRecord.expiresAt`（`schema.prisma:1649`），严禁将续费周期/到期日抄入静态记忆表，未来须经订单领域脱敏接口读取绝不直查完整 `DeliveryRecord`；商家话术交易边界必走知识发布门禁，语气/礼貌结束语限预设枚举；冻结四作用域逻辑隔离与封闭 `purpose → allowedAudience` 映射——`buyer_global`、`buyer_shop`（默认关闭按店授权、防 AI 回复间接暴露画像、首发限低风险表达偏好）、`merchant_shop`（仅存店铺可继承配置）与独立个人偏好域 `merchant_owner_personal`（承载店主个人经营习惯、禁入买家聊天/禁给客服/换店主立废）；写入严守 `AI-R03` 禁 LLM 静默写；冻结统一 `MemoryGovernanceSnapshot`（`globalConsentEpoch`/`globalMemoryGeneration`/`shopConsentEpoch`/`shopMemoryGeneration`/`merchantOwnerEpoch` + 独立单键 `keyDeletionVersion`）与更新提案 `expectedMemoryId+expectedVersion` CAS（禁退化 upsert、退出活跃置 `valueJson=NULL`）及四条作用域部分唯一索引（禁用 `expiresAt > now()` 谓词）；V1 保持 `AI-R20`/`AI-R03-EX1`/§8 零放宽，未来激活须独立专项 OpenSpec + `privacy v1.3+` + 用户/店主自助查看/删除控制面。
  - 固定 Astra review 线 Round 5（run 45，快照 `cc0bf7ac5d85cde2469cf8e539e27da5076859fa990a0263b593d52187ca87e6`）：`REQUEST_CHANGES`（0 P0 + 3 P1 + 3 P2 + 1 P3）；Round 5 后修复 7 项送交 Round 6。
  - 固定 Astra review 线 Round 6（run 46，快照 `f92332b74c08bab02309e9237c221e2fb0d12d63dd4ed534857f342c4fafb7ac`）：`REQUEST_CHANGES`（Round 5 7 项中 5 项关闭，剩余 1 P1 + 1 P2：`P1-R6-01` FAQ 非空引用无条件 MUST 与合法澄清契约冲突、`P2-R6-01` 单删递增整个作用域 `memoryGeneration` 未保留同域其他有效偏好）。
  - **Owner 2026-12-20 续增两项 + Round 6 剩余 2 项闭合（经固定 Astra 方案线 run 12 & run 13 最终对齐，保持原 11 文件范围修订其中 8 文件、S-0 零额外 V1 迁移）**：
    - **`P1-R6-01`（按 `action` 判别引用契约）**：统一限定仅 `action='reply'` 强制 `citedKnowledgeItemIds` 非空且 `⊆ retainedKnowledgeItemIds`，`clarify` 与 `handoff` 强制 `[]`；区分词法零命中与预算全裁两类空集，均禁 `reply` 且仍允许合规 `clarify`（正例）与合法 `handoff`，补齐引用已发布但被预算裁切条目被拒反例；
    - **`P2-R6-01`（三正交代次 + 独立单键持久槽位蓝图）**：用独立单键 `keyDeletionVersion`（蓝图 `AgentLongTermMemoryKeyState`，首次创建依赖全作用域唯一约束与原子认领、清理历史行绝不回退）替换旧“单删递增作用域 `memoryGeneration`”方案——`consentEpoch` 管授权/撤权、`memoryGeneration` 管作用域清空/关闭、`keyDeletionVersion` 管单键删除/过期退出 `active`，保证单删 A 保留同域活跃偏好 B、单删 `buyer_global` 不破坏 `buyer_shop`、更新/新建提案全防删除重建 ABA；
    - **轮次与限额修正版（`design.md §2.8`、`runtime/spec.md`、`proposal.md`、`tasks.md`、`ai-foundation.md §14`）**：按 Owner 修正拍板**彻底移除单买家占商家权益百分比上限（无权益在途预占）与单会话累计/小时硬轮次切断**；改为：① 上下文字符/Token 硬顶安全初值（`12,000` 字 / `8,192` 输入 tokens / `1,024` 输出 / `512` 余量 / 单触发 `2,000` 字 / 近期 `12` 条不含触发消息；V1 裁切与未来滚动摘要后仍超硬顶按 `AI-R13` 转 `waiting_human`，绝不自动结案）；② 单买家日限额仅防异常频次并分渠道独立计量、售后放宽（`csAiBuyerDailyLimitPreSales=20`、`csAiBuyerDailyLimitAfterSales=50` 强校验 `>=` 且非法存量整组回退默认，基于 `AiGeneration(actorRole='system', actorUserId=NULL)` 经检查点 ② `Slot -1` 权威校验，检查点 ③ 禁以 `used>=limit` 误丢合法第 20/50 次；补 `csAfterSalesBuyerRateLimitPerMin=30` 仅限 AI 补位绝不阻塞售后消息提交）；③ 重复/无意义消息防抖后保守模板降级（零外呼零扣额，严格对齐 DB CHECK 的透明服务型 `kind='event'` 系统事件，售后 `visibility='public'`，`60s` 冷却、`3` 轮转人工、`Slot 5 EX → 8 EX` 防覆盖真人接管，并升级 M-02 水位为 `lastProcessedBuyerBoundary = max(最近公开回复边界, 最近已完成合法抑制任务 triggerMessageId)` 禁以系统事件 ID 作唯一水位）；④ 检查点 ③ 商家额度低水位（`20%`）与耗尽穿越告警经专用 `emitCsEntitlementAlert`（`category='support'`、店主专属实时鉴权防换主/降 `staff` 泄露、按 `Notification` 唯一键每权益每档去重）同事务写入；⑤ 复用 `CustomerServiceAiCircuitState` 设三域隔离 `merchant_burn:<id>` 异常消耗熔断（仅异常检测信号不预占额度，检查点 ② 触顶整回滚 + 独立 `4→6→7→9 EX` 治理事务开熔断与告警 + 发布后复核防第 N 次触顶漏告警 + 检查点 ③ `9 SHARE` 串行且不自我误杀，仅管理 MFA 复位、`half_open` 至多 `1` 笔真实探测）；⑥ `NULL` usage 绝不当零成本并登记 5 项低基数计划指标与 V2 成本账单蓝图；
    - **V1 词法基线写死（`design.md §2.6`、`merchant-customer-service-config/spec.md`、`runtime/spec.md`、`proposal.md`、`tasks.md`、`ai-foundation.md`、`server/src/lib/ai/README.md`）**：放弃 `pg_trgm`（中文短句约半数问法得分 `0`，小样本参考不作生产验收承诺），在 Phase 1 (M2b) 落地共享纯函数 `server/src/lib/ai/csLexicalRetrieval.ts`（M2b 三条预览与 M3b 正式运行时复用同一版本并将 `retrievalPolicyVersion` 纳入 `previewSuiteVersion`，消除依赖倒置），基于硬作用域过滤后的 `question` + 选填 `keywords`（≤10×24 字）+ 发布时商家确认同义 `questionVariants`（≤8×80 字，经敏感预检、`draftHash`、3 条预览与 `contentHash` 闭环冻结；仅服务端检索绝不注入生成模型 Prompt 且禁承载答案未覆盖承诺）按整数基点计算 CJK `unigram+bigram` + 连续 ASCII 词元去重最佳字段查询覆盖率（重复词元不加权、禁跨字段拼虚假 bigram）；V2 向量化立项必须以独立脱敏 `Test-L3`（不与商家 `questionVariants` 重合）对照该应用层基线同时满足三条件（基线不达标 + 嵌入显著净增益 + 跨店/跨品误引=0），严禁拿 `pg_trgm` 当稻草人。
  - 固定 Astra review 线 Round 7（run 47，快照 `ab7984e375a11a1b5e1af9051904d46627aba42343d04d79850aa90f996b3a60`）：`REQUEST_CHANGES`（Round 6 两项全部关闭；新增 2 P1 + 2 P2 + 1 P3）。
  - Round 7 后修复（全部 5 项闭合，保持原 11 文件范围、S-0 零额外 V1 迁移）：
    - **`P1-R7-01`（草稿预览 vs 已发布版本双输入来源 + 入模引用标识统一）**：在 `design.md §2.6.0`/§4/§7、`merchant-customer-service-config/spec.md`、`runtime/spec.md`、`tasks.md §5.2` 明确共享纯函数 `csLexicalRetrieval.ts` 支持两类调用方鉴权候选源（M2b 预览严格取绑定当前 `draftHash` 的 `draftFaqItems` + 稳定 `itemKey`，支持新店 `activeKnowledgeVersionId=null` 且 v2 预览绝不命中旧 v1；M3b 正式运行取不可变 `activeKnowledgeVersionId` + `itemId`），统一发往 LLM 的入模字段为必要引用标识（`itemId`/`itemKey`）+ `question`/`approvedAnswer`/`assertions`（`keywords`/`questionVariants` 绝不入模），并补首次无已发布版本预览与 v2 隔离旧 v1 两项验收；
    - **`P1-R7-02`（必选 CronLease 异常消耗熔断恢复路径）**：在 `design.md §2.8`/§5/§7、`runtime/spec.md`、`tasks.md §6.3` 将发布后熔断复核从可选兜底升级为必选 `defineLeasedCron` 周期任务 **`cs-burn-breaker-sweep`**（每分钟，S-0 零新表，扫描近滑窗有 `ai_reply_consume` 消费的 `active` 权益店并按 `4→6→7→9 EX` 独立治理事务 CAS 开熔断 + `cs-burn:<merchantId>:<openVersion>` 幂等发一次店主告警），补齐「第 N 次发布提交后立即终止 Worker 且无后续新请求 → CronLease 恢复后恰发 1 条告警（与快路径并发不重复）」验收；
    - **`P2-R7-01`（单删后派生对象与检查点一致性）**：在 `design.md §2.7` 明确 `ConversationContextSummary` 滚动摘要严格禁止消费或内嵌任何长期偏好内容，且任何引用长期偏好的 V2 检查点/工作记忆必须在 `MemoryGovernanceSnapshot` 中显式记录 `referencedMemoryKeys: Array<{ scope, purpose, category, memoryKey, keyDeletionVersion }>`（零明文），恢复与写回事务逐项核验当前 `keyDeletionVersion`，单删依赖键即失效该派生对象同时保持同作用域其他权威偏好有效；
    - **`P2-R7-02`（抑制水位与商品切换统一上下文边界）**：在 `design.md`（§2.5 `M-02` / §2.8 / §3.2 / §3.4 / §7 `SPEC-A2`）、`runtime/spec.md`、`tasks.md §6.1` 统一定义 `contextSegmentStartId`（售前最近 `product_card.id` 划界但自身绝不作 `burstStartedAt`）与 `lastProcessedBuyerBoundary = max(contextSegmentStartId, 最近有效公开回复边界, 当前段同上下文已完成抑制任务 triggerMessageId)`，限定候选买家文本同时满足 `id > lastProcessedBuyerBoundary` 与同商品上下文，补「商品 A 抑制后切 B」与「`A→B→A`」两项时序验收；
    - **`P3-R7-01`（三域熔断定义与外呼许可 Slot 9 锁序全量同步）**：同步 `design.md:133` 三域定义（`platform`/`merchant:<id>`/`merchant_burn:<id>`）及 `design.md` §3.3/§3.4/§4 与 `runtime/spec.md` `S1a` 外呼许可锁序至 `Slot 9`（常规 `9 SHARE`、`half_open` 探测认领 CAS 为 `9 EX` 按 scope 字典序，严禁逆序获取更低槽位）。
  - 固定 Astra review 线 Round 8（run 48，快照 `bdbe53f093a07f1086931a6d29ad7e6295f7c10aebe38f0fdcbbedb8eb42e3b4`）：`REQUEST_CHANGES`（Round 7 5 项中 4 项完全关闭、`P3-R7-01` 部分关闭；剩余 1 P1 + 1 P3 + 1 非阻断建议）。
  - Round 8 后修复（全部 3 项闭合，保持原 11 文件范围、S-0 零额外 V1 迁移与原 4 个周期 Cron）：
    - **`P1-R8-01`（检查点 ③ 发布事务内原子触顶开熔断，根治滑窗边沿与 Worker 崩溃漏报）**：废弃依赖事后扫描实时窗口的易漏报路径，改为在检查点 ③ 发布同一 ACID 事务（`... → 7 EX → 8 EX → 9` 按固定三域序 `merchant:<id> SHARE → merchant_burn:<id> EX → platform SHARE`）内落完第 N 笔 `ai_reply_consume` 后，当场以同一 `dbNow` 复用既有 `(entitlementId, createdAt, id)` 索引统计 `[max(dbNow - window, windowStartedAt), dbNow]` 消费数——触顶即在同事务原子打开 `merchant_burn:<id>`（`version + 1`）并按 `cs-burn:<merchantId>:<openVersion>` 落一次店主告警（提交前崩溃则消费未成立；提交后即刻终止 Worker 且无新请求时熔断与告警均已持久落库，彻底覆盖 `t=0,120,…,480,599` 滑窗边沿反例）；`half_open` 成功探测同事务收敛为 `closed`，且管理 MFA 复位与 `half_open → closed` 均更新 `windowStartedAt = dbNow` 防旧流水误复触；与检查点 ② 独立治理事务（`7 SHARE`）在 `Slot 7` 严格串行零重复告警；
    - **`P3-R8-01`（补齐最后两处 `Slot -1 → [1]..9` 锁序）**：同步更新 `proposal.md:79` 与 `handoff.md:132` 历史注释；
    - **非阻断建议闭环**：在 `design.md §2.6.0` 统一预览与正式运行同分破平规则为 `商品专属优先 → 稳定 itemKey 字典序`（`itemId` 仅作正式引用身份），消除同分预算裁切时的预览/线上顺序漂移。
- **Phase 0 验证记录**（基线 `origin/develop@eae61824`，docs-only 11 文件）：
  - `OPENSPEC_TELEMETRY=0 openspec validate add-paid-customer-service-v1 --strict --no-interactive`（OpenSpec CLI `2.1.0`）：PASS（exit 0，0 warnings）；
  - `git diff --check`：PASS（exit 0）；
  - 11 文件范围核对、M1 已完成 `[x]` 任务（`tasks.md §§1–3`）零改动核对、`handoff.md` 历史原文（L1–119）只追加核对、`ai-foundation.md` §3.4（`AI-R03-EX1`）与 §8 零改动核对、全量 Requirement 正文长度 `<= 500` 字符、相对链接与旧口径全文一致性扫描：PASS（exit 0）。
  - *未运行检查及原因*：本 PR 为纯规格/文档同步（零生产代码、依赖、Prisma schema/迁移、CI 或 Docker Compose 变更），未运行两端构建、单元/集成测试或 Playwright E2E。
- **Phase 0 下一步**：交固定 Astra review 线执行 Round 9 独立复审至 `APPROVE` 后提交并推送更新 PR #497（`docs/cs-phase0-openspec-sync` → `develop`），等 Owner 批准合入后再启动 Phase 1 (M2) 实施；绝不跳步、不自行合并、不动生产。


---

## Phase 1 (M2) 进展追加（2026-12-20：M2a 商业化计费与硬熔断 + M2b 共享 AI 治理原语与商家配置/3 类预览门禁）

> **历史基线确认（保留上方 M1 与 Phase 0 原文不动）**：Phase 0 文档同步 PR #497 已于 `813a1cc1` 合入 `develop`；本阶段按 `tasks.md §§4–5` 在独立 worktree 落地 Phase 1 (M2)，严守零新增 Prisma 迁移、零新增外部依赖、零 `AG-05` 环扩展、零 `lib/ → modules/*` 反向导入与 `wallet` 唯一写入约束，所有生产三态开关保持默认关闭（`0=off`）。

- **写入负责人**：Neon 主线程（更新时间 2026-12-20）
- **分支 / worktree**：`feat/paid-customer-service-m2` / `/root/projects/worktrees/paid-customer-service-m2`（基于 `origin/develop@813a1cc1`）
- **隔离资源**：独立可丢弃 PostgreSQL 测试库 `monexus_test_cs_m2`（owner `monexus`，已应用全部 156 份既有迁移，单进程串行执行，未改动主工作区 `/root/projects/MoNexus-new`）
- **方案对齐与 Owner 专项授权**：
  - 固定 Astra 方案线（run 14）：完成 M2a/M2b 实施细化对齐（「有条件通过，可以开工 M2a」），全量吸纳锁序/防枚举/`AiGeneration` 字段约束/3-case 计费与不误将解析失败算作通过/Compose 映射等前置条件。
  - **Owner 明确授权（2026-12-20）**：针对 `scripts/check-compose-env.mjs` 与 `AGENTS.md §5` 冲突，Owner 明确授权在本 M2 PR 内于 `docker-compose.prod.yml` 的 `&server-env`（供 `server` 与 `server-worker` 双角色共享）仅追加 1 行 `AI_OUTBOUND_HARD_DISABLED: ${AI_OUTBOUND_HARD_DISABLED:-false}`（合入 `develop`，默认 `false`，不动生产环境）。
- **已完成能力（附代码位置）**：
  1. **M2a 进程级硬熔断与 AI 设置联动（`tasks.md §4.1`）**：
     - 在 `.env.example`、`docker-compose.prod.yml`（Owner 授权 1 行）、`server/src/config/index.ts`、`server/src/lib/httpError.ts`（`CS_AI_HARD_DISABLED` / `CS_CIRCUIT_OPEN`）、`server/src/lib/ai/{runtimeConfig,provider,endpoint,task}.ts`、`server/src/main.ts` 与 `server/src/modules/admin/aiSettings.ts` 落地高于 DB 优先级的 `AI_OUTBOUND_HARD_DISABLED`（拦截 `getLlmProvider` 含 `providerOverride`、`createAiFetch`、`runAiTask`、管理员 `/api/admin/ai/test` 零探活并沿用 `{ ok: false, code: 'unavailable' }` 契约；启动日志记录 `aiOutboundHardDisabled` 与 `processRole`，不破坏既有 `/api/health/ready` 公共响应结构）；
     - `updateAiSettings` 在 `Slot 2 EX (20261008)` 内合入客服 AI 运行时字段并在停用 AI/清 Key/收窄 `customerServiceAiAudience: all → pilot` 时原子降级 `csPaidPurchaseMode`（绝不自动升级商业开关）。
  2. **M2a 商业化计费、连续服务段与双向互斥退款/补偿（`tasks.md §§4.1–4.3`）**：
     - 扩展 `server/src/modules/customerServiceBilling/`（`schema.ts`、`plans.ts`、`rollout.ts`、`lifecycle.ts`、`lifecycleCron.ts`、`purchase.ts`、`adjustments.ts`、`queries.ts`、`controller.ts`、`routes.ts`、`index.ts`、`README.md`）与 `server/src/lib/csLocks.ts`；在 `server/src/main.ts` 挂载 `cs-entitlement-lifecycle` `defineLeasedCron`；
     - 实现套餐 CRUD（递增 `version`、Slot 2 EX）、受保护三态模式写接口（Slot 2 EX + 强交叉校验）与白名单开关、严格 S2 顺序（身份/访问 → 既有幂等重放优先于硬熔断/改价 → `AI_OUTBOUND_HARD_DISABLED` 返 `503 CS_AI_HARD_DISABLED` 零扣款 → 交付资格/`PRICE_CHANGED`/`CHECKOUT_CHANGED` → `assertSpendingNotRestricted` + `wallet.spendInTx({ buckets: ['general'] })`）、一次性免费试用（并发双领仅 1 胜）、试用升级付费（`confirmOverrideTrial=true`）、续费 `scheduled`、`consumePaidReplyQuotaInTx` 供 M3b 调用、多周期延迟严格锚定原 `endsAt + 7d`、共用锁序先重放后互斥的一次性退款调整（零退款 `no_refund` 零钱包调用、`outage_refund` 必填事件号、全退强吊销且仅吊销本单并保留 B 自身 `bonusDuration` 提前激活、FIFO 已消耗补偿禁全退、`POINT_BALANCE_HARD_CAP` 整回滚）及双唯一约束停服补偿（纯天数零流水且顺延 `scheduled`、`expired` 不复活）。
  3. **M2b 共享基础设施 AI 治理原语（`tasks.md §5.2`，零 `modules/*` 导入）**：
     - 新建 `server/src/lib/ai/csCircuitBreaker.ts`（`platform`/`merchant:<id>`/`merchant_burn:<id>` 固定三域锁序、单探测 `half_open` 租约 CAS、版本守卫写回防迟到成功误关熔断、管理 MFA 复位推进 `windowStartedAt = dbNow`）；
     - 新建 `server/src/lib/ai/csQuota.ts`（`customer_service_draft` / `customer_service_preview` 平台→单店双层咨询锁日配额、获锁单次 `clock_timestamp()` 上海日界、计入遗留 `pending`、在途去重 `409`、Slot 9 熔断联动，不写 `stepCount`/`stopReason` 遵守 `AiGeneration_run_fields_check`）；
     - 新建纯函数 `server/src/lib/ai/csLexicalRetrieval.ts`（`cs-lexical-v1` CJK `unigram(1)+bigram(3)` + ASCII `(3)` 整数基点覆盖率，零跨字段虚假 bigram、零词频堆叠加权、同分 `商品专属 → itemKey ASC`）与 `server/src/lib/ai/csPolicyCore.ts`（`cs-validator-v1` 整条 FAQ 预算裁切、敏感/一刀切拒退/越权承诺扫描、按 `action` 判别的分句极性与主体-数值配对后校验）；更新 `server/src/lib/ai/README.md`。
  4. **M2b 商家配置、无工具免费起草/3 类预览门禁与在职客服只读摘要（`tasks.md §§5.1–5.2`）**：
     - 扩展 `server/src/modules/merchantCustomerService/`（`contentHash.ts`、`schema.ts`、`draftAiContext.ts`、`previewAiContext.ts`、`readPublishedKnowledge.ts`、`sensitivePrecheck.ts`、`draftAssist.ts`、`preview.ts`、`configService.ts`、`controller.ts`、`routes.ts`、`index.ts`、`README.md`），并在 `server/src/modules/support/{routes,merchantController}.ts` 挂载 `/api/merchant-support/customer-service/summary`（零 `AG-05` 环）；
     - 严守 Tier 0–1 边界、敏感与商品归属预检（跨店 404、已归档 409）、NFC 规范化 `draftHash` 与逐条 `contentHash`（零虚假嵌入元数据、零嵌入外呼）、免费起草零持久化、固定 3 类预览（1 `AiGeneration` / 1 预览额度 / 3 次独立调用、`keywords`/`questionVariants` 物理禁入 Prompt、零候选正文落库、解析/校验失败绝不视作通过 `handoff`、首次 `activeKnowledgeVersionId=null` 及 v2 隔离旧 v1）、四指纹门禁不可变发布、渠道开关/暂停/回滚防 ABA（`authEpoch+1` + `discardActiveTasksForMerchantInTx`）；
     - 按承重顺序挂载 `server/src/app.ts`（`adminCsBillingRouter`/`adminCsConfigRouter` 在 `adminRoutes` 前；`merchantCsBillingRouter` 在 `merchantCsConfigRouter`/`merchantPromotionRouter` 前以放行 `suspended` 只读账单 GET），并同步更新 `docs/superpowers/specs/monexus-api-openapi.json`。
- **Phase 1 (M2) 本地验证记录（进入 Astra Review 前基线）**：
  - `DATABASE_URL="$TEST_DATABASE_URL" npm --prefix server run db:migrate:deploy`（`monexus_test_cs_m2`）：PASS（exit 0，156 既有迁移全量应用，M2 零新增迁移）。
  - 5 个 M2 新增测试套件 + 12 个受影响既有回归套件（`csLexicalRetrieval.test.ts`、`csPolicyCore.test.ts`、`aiContext.test.ts`、`customer-service-billing.test.ts`、`merchant-customer-service-config.test.ts`、`admin-ai-settings.test.ts`、`ai-merchant-agent-foundation.test.ts`、`config-ai-guards.test.ts`、`system-config.test.ts`、`routesPolicy.test.ts`、`health-endpoints.test.ts`、`health.test.ts`、`openapi-contract.test.ts`、`pre-sales-conversations.test.ts`、`support-after-sales-ai.test.ts`、`wallet-dual-bucket.test.ts`、`merchant-access-boundaries.test.ts`）：PASS（exit 0，17 文件 / 178 用例全绿）。
  - `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build && npm run build && npm run test:architecture && npm run check:architecture && npm run check:migrations && git diff --check`：PASS（exit 0，含 22/22 架构测试、Production Compose env 覆盖、OpenAPI 引用与迁移安全守卫全绿）。
  - *未运行检查及原因*：本 PR 为纯后端 Phase 1 (M2)（未改前端业务页面、认证/会话/限流中间件或运行时大版本依赖），未运行前端全量单测 `npm test` 与 Playwright E2E；全仓后端分片及构建将由 GitHub Actions `CI OK` 最终门禁覆盖。
- **Phase 1 (M2) 独立审查与修复记录**：
  - 固定 Astra review 线 Round 1（run 50，`813a1cc1..b715dcd1`）：`REQUEST_CHANGES`（0 P0 + 9 P1 + 6 P2 = 15 findings）。
  - Round 1 后修复（覆盖全部 15 项并同步推进 `CS_VALIDATOR_VERSION='cs-validator-v2'`、`CS_PREVIEW_PROMPT_VERSION='cs-preview-prompt-v2'`、`CS_PREVIEW_SUITE_VERSION='cs-preview-suite-v2:cs-lexical-v1'`、`CS_DRAFT_PROMPT_VERSION='cs-draft-prompt-v2'`）：
    - **`P1-01`**：`sensitivePrecheck.ts` 与 `previewAiContext.ts` 将 `faq.itemKey` 纳入敏感预检，错误信息仅输出条目序号绝不回显原始 `itemKey`；
    - **`P1-02`**：`csPolicyCore.ts` 将校验失败原因收敛为封闭联合枚举 `CS_VALIDATION_REASON_CODES`（零动态字段名/非法 ID/数值拼接），`preview.ts` 落库 `MerchantCsPreviewPass.caseResults` 再次执行封闭白名单投影与已保留 `itemKey` 过滤；
    - **`P1-03`**：`csPolicyCore.ts` 补齐无结构化断言时的自由文本分句极性校验、逐主体-数值配对防互换、实质答复证据锚定校验，以及 `reply` + `clarify` 双通道索要凭据/密码/卡密/验证码拦截（并保留否定前缀免误伤正当安全边界）；`preview.ts` 不再向 `faq_fact` 混入无关政策数字；
    - **`P1-04`**：将越权承诺（含否定前缀识别）与 `questionVariants` 超边界（未覆盖承诺/数值/地区）校验抽入 `csPolicyCore.ts` 并在 `sensitivePrecheck.ts` 覆盖保存、起草建议、预览、发布与回滚全路径；
    - **`P1-05`**：`csCircuitBreaker.ts` 对 `half_open` 探测写回严格同时校验 `state==='half_open' && version===expectedVersion && openedUntil > dbNow`（任何旧代探测结果无条件丢弃，绝不落入 `closed` 统计），且 `csQuota.ts` 探测租约覆盖完整 `deadlineMs + 5s`（适配 90s 预览）；
    - **`P1-06`**：`csQuota.ts` 许可事务严格按全局单调锁序 `Slot -1 → Slot 2 SH (20261008) → Slot 3 SH (20260727) → Slot 4 SH (Merchant) → [caller authorizeInTx 含 Slot 6 SH draftHash] → Slot 9 EX` 在锁内重读权威 `AiRuntimeConfig`、店铺/封禁/试点资格，许可提交后才按锁定快照构造 `LlmProvider`，并在多调用预览第 2/3 次调用前复核授权未变更；
    - **`P1-07`**：`csPolicyCore.ts` `pruneFaqsToContextBudget` 与 `previewAiContext.ts` 改为基于最终真实序列化 `JSON.stringify(payload)` + `PREVIEW_FIXED_OVERHEAD_CHARS/TOKENS`（系统提示词 + 输出 Schema）逐条计量并在裁切后再次复核硬顶；
    - **`P1-08`**：`lifecycle.ts` `advanceMerchantLifecycleInTx` 在单条 `id ASC` 查询内锁齐全部 Slot 7 行（含可选历史目标权益）后再单次读取权威 `clock_timestamp()` 并返回 `dbNow`；`purchase.ts`、`adjustments.ts` 与 `configService.ts`（`readMerchantActiveServicePeriod(..., undefined, { lockShare: true })`）全面改为锁后读钟，并补双事务实锁跨 `endsAt` 边界回归；
    - **`P1-09`**：`adjustments.ts` 退款调整与停服补偿均严格先匹配幂等键重放再决定是否推进生命周期（重放绝不触发他单到期没收）；`purchase.ts` 与 `adjustments.ts` 重放均按不可变购买/补偿/流水记录重建当时结果快照，绝不泄露后续消费/退款/到期变化；
    - **`P2-01`**：`readPublishedKnowledge.ts` 拆分严格回滚解析器 `parsePublishedDraftForRollback`（仅容许缺省可选数组，拒绝非法 `productId` 静默归空或损坏条目），`configService.ts` 回滚同步复核当前 schema、敏感/合规红线与非归档商品作用域；
    - **`P2-02`**：`plans.ts` `listMerchantPurchasablePlans` 排除已逻辑生效的 `scheduled` B（`id !== activeEntitlement.id && startsAt > dbNow`），消除 A 到期 B 接管前误锁续费；
    - **`P2-03`**：`lifecycleCron.ts` 补齐逐店异常隔离、低基数指标 `monexus_cs_entitlement_lifecycle_total`、轮转游标回绕与单店手动重试入口 `advanceSingleMerchantLifecycle`；
    - **`P2-04`**：`merchantCustomerService/controller.ts` 对齐 `res.close(!res.writableFinished)` + `req.aborted` 及 `finally` 清理，`csQuota.ts` 在锁前、获锁后、提交后与每次调用前复核 `AbortSignal`；
    - **`P2-05`**：`draftAiContext.ts` 建立 `facts / declared / untrusted` 三分区，`previewAiContext.ts` 将商家自由文本 `shopName` / `serviceHoursText` 从 `facts` 移入 `declared`；
    - **`P2-06`**：`docs/superpowers/specs/monexus-api-openapi.json` 为全部 8 个新增 GET 列表接口补齐分页与筛选 `parameters` 并增加自动化契约断言（`git diff --patience` 净增量 `+4511/-0`，注：默认 Myers 算法因括号对齐显示约 `+15k/-11k`，语义比较确认既有 0 删除/0 改动）。
  - 固定 Astra review 线 Round 2（run 51，`813a1cc1..07640916`）：`REQUEST_CHANGES`（0 P0 + 4 P1 + 6 P2 = 10 findings；已关闭 Round 1 中的 `P1-02`/`P1-06`/`P1-08`/`P2-02`/`P2-03`/`P2-05`/`P2-06`）。
  - Round 2 后修复（覆盖全部 10 项并推进 `CS_VALIDATOR_VERSION='cs-validator-v3'`、`CS_CONTEXT_BUDGET_POLICY_VERSION='cs-budget-v3'`、`CS_PREVIEW_SUITE_VERSION='cs-preview-suite-v3:cs-lexical-v1'`）：
    - **`P1-R2-01`**：`csPolicyCore.ts` 修复 `ATOMIC_CLAUSE_SPLIT_RE`（保留小数点 `(?<!\d)\.(?!\d)` 防 `1.5` 被拆断、新增 `且`/`并且` 等并列连接词拆句），改为局部窗口逐量词主体绑定，补齐逐分句证据锚定与未覆盖承诺/范围词拦截（`全球`/`永久` 等）；
    - **`P1-R2-02`**：`csPolicyCore.ts` `validateQuestionVariantAgainstAnswer` 严格只以 `approvedAnswer` + `assertions` 为证据源（绝不继承 `question` 中的未批准数值），新增陈述句极性翻转（`variant_polarity_conflict`，保留合法疑问句）与主体-数值互换（`variant_subject_value_mismatch`）拦截，`sensitivePrecheck.ts` 同步补齐中文错误文案；
    - **`P1-R2-03`**：在 `server/src/lib/ai/protocol.ts` 抽出共享 wire body 构建器（`compatibleProvider.ts` 与 `openaiProvider.ts` 共享复用），`previewAiContext.ts` 改为直接计量实际协议 HTTP 请求体（含 `messages`/`response_format`/`model`/Schema 与嵌套 JSON 双重转义）并在裁切后再次复核 `<= 12,000`；`preview.ts` 传入 `wireTarget`；
    - **`P1-R2-04`**：`purchase.ts` 与 `adjustments.ts` 将 4 个幂等写接口（`POST /purchase`、`POST /trial`、`POST /refund-adjustment`、`POST /outage-compensation`）改为返回严格一次性写入（write-once）不可变回执（`order`/`compensation` + 不可变外键 `entitlementId`/`periodGroupId`/`quotaLedgerId`），移除脆弱的可变 `CustomerServiceEntitlement` 历史回推；同步更新 `monexus-api-openapi.json` 严格回执 Schema（`additionalProperties: false`，`git diff --patience` 相对 `origin/develop` 净增 `+4778/-0`）及 `customerServiceBilling/README.md`，并在测试覆盖 Astra 给出的全部 3 条复杂时序深相等重放断言；
    - **`P2-R2-01`**：`merchantCustomerService/schema.ts` 移除重复 `itemKey` 校验文案中的原始 `${k}` 插值；
    - **`P2-R2-02`**：`csCircuitBreaker.ts` 将 `leaseStillHeld` 收紧为 `row.openedUntil !== null && row.openedUntil.getTime() > dbNow.getTime()`；
    - **`P2-R2-03`**：`csQuota.ts` 在 `authorizeInTx` 后、Slot 9 锁后写 `AiGeneration` 前、每次 `reverifyBeforeCall` 后及发起 `provider.generateStructured` 前全部补齐 `AbortSignal` 复核；
    - **`P2-R2-04`**：`readPublishedKnowledge.ts` `parsePublishedDraftForRollback` 校验冻结 `itemId` 唯一性与版本绑定（`v${versionNo}:${itemKey}`）、`contentHashVersion` 兼容性与 `contentHash` 完整性；
    - **`P2-R2-05`**：`customer-service-billing.test.ts` 移除测试夹具中的 `Date.now() + 50` 未来偏移，统一使用 `readDbClockTimestamp(tx)`；
    - **`P2-R2-06`**：`csPolicyCore.ts` 在去重前强制校验原始 `citedKnowledgeItemIds.length <= 10` 及单元素长度 `1..80`。
  - 固定 Astra review 线 Round 3（run 52，`813a1cc1..df1b4154`）：`REQUEST_CHANGES`（0 P0 + 3 P1 + 1 P2 = 4 项未关闭：`P1-R2-01`、`P1-R2-02`、`P1-R2-03`、`P2-R2-06`；其余 6 项含 `P1-R2-04` 不可变回执全部关闭，零资金/权益 P0）。按 `docs/agent-workflow.md §7` 满 3 轮停止并报 Owner 决策。
  - **Owner 裁决（2026-12-21）**：选择 **方案 A（保守白名单核验 + 确定性回退）** 并授权 Round 4 修复与复审至 `APPROVE`。
  - Round 4 后修复（覆盖全部 4 项并推进 `CS_VALIDATOR_VERSION='cs-validator-v4'`、`CS_CONTEXT_BUDGET_POLICY_VERSION='cs-budget-v4'`、`CS_PREVIEW_SUITE_VERSION='cs-preview-suite-v4:cs-lexical-v1'`）：
    - **`P1-R2-01`（方案 A）**：`csPolicyCore.ts` 将回复事实核验重构为原子分句到单一证据单元的**保守白名单对齐**（保留小数点、拆分并列连接词/无标点多数值段/无标点双极性句；双向极性检测同时覆盖主语前置/后置否定、限制词弱化 `不限`/`不仅` 与双重否定；严格内容字符+ASCII 词子集与单位量词+裸数字子集校验，彻底消除共用词元「周期」掩盖数值互换或共用「售后」掩盖「售后免费换新」等新增承诺）；同步导出 `buildDeterministicApprovedFallback` 供 M3b 运行时执行规格 §123 预批准片段回退；
    - **`P1-R2-02`（方案 A）**：`csPolicyCore.ts` `validateQuestionVariantAgainstAnswer` 改为保留各分句末尾问号的逐分句校验——纯疑问分句允许引用原问题主题地区词（保留「海外可以用吗？」），陈述性分句（含混合句如「海外也可以使用，怎么购买？」前半句）严格仅以 `approvedAnswer + assertions` 授权（彻底移除 `question` 授权），拒绝未批准地区、极性反转、主体-数值错配与未批准声明（`variant_unapproved_claim`），同步更新 `sensitivePrecheck.ts`；
    - **`P1-R2-03`**：`preview.ts` 在 `authorizeInTx` 内比对锁前与锁内 `runtime.version` 及协议/模型/wire 设置，发生漂移在写入 `AiGeneration` 前立即返 `409`（并在 `reverifyBeforeCall` 同步守卫）；补充真实 PostgreSQL 锁等待期间切换长模型名的回归（断言 409、0 `AiGeneration`、0 模型调用）；
    - **`P2-R2-06`**：`csPolicyCore.ts` 先对原始 `citedKnowledgeItemIds[i].length`（`1..80`）与 `replyText`/`handoffReason` 原始长度校验，再执行 `trim()` 与去重，补充 80/81/空白填充边界测试。
  - 固定 Astra review 线 Round 4（run 53，`813a1cc1..a8ff2131`）：`REQUEST_CHANGES`（0 P0 + 2 P1 + 0 P2；`P1-R2-03` 与 `P2-R2-06` 正式关闭，剩余 `P1-R2-01` 字符子集放过单字母套餐/条件删减/时间上下界/方向反转与 `P1-R2-02` 未知陈述/无标点混合疑问）。
  - Round 5 后修复（收敛至「完整预批准事实片段有序等价匹配 + 未知非疑问变体默认拒绝」，推进 `CS_VALIDATOR_VERSION='cs-validator-v5'`、`CS_PREVIEW_PROMPT_VERSION='cs-preview-prompt-v3'`、`CS_PREVIEW_SUITE_VERSION='cs-preview-suite-v5:cs-lexical-v1'`）：
    - **`P1-R2-01`**：`csPolicyCore.ts` 放行条件完全收敛为**有序规范化完整预批准片段等价匹配**（仅剥离空白、中性标点与封闭礼貌首尾句，保留单字母 `A`/`B` 型号、小数、全部前置条件/比较关系/方向/否定词及原序；含条件/限制/转折/否定守卫的句子绝不跨逗号拆分；仅接受 `approvedAnswer` 完整句/无条件独立逗号句与结构化 `assertions` 封闭标准模板），拒绝后二次诊断仅负责分类关闭原因码绝无权放行；同步更新 `PREVIEW_SYSTEM_PROMPT` 要求模型原样复用预批准片段；
    - **`P1-R2-02`**：`csPolicyCore.ts` `validateQuestionVariantAgainstAnswer` 改为纯疑问白名单 + 未知非疑问陈述**默认拒绝**——补齐中文数字量词（如「一年」）、汉字间空白切分（「海外也可以使用 怎么购买？」）与无标点前置陈述切分；任何非疑问分句仅放行「精确匹配批准片段」或「不带任何陈述/条件/数值/未授权地区的 `question` 无否定连续主题子串」；补齐 Astra Round 4 全部 12 组反例及完整 3 类预览门禁 `A/B` 套餐互换回归。
  - 固定 Astra review 线 Round 5（run 54，`813a1cc1..3ebeb750`）：`REQUEST_CHANGES`（0 P0 + 2 P1 + 0 P2；`P1-R2-01` 规范化删除 `-`/`<`/`>` 与句内标点及逗号拆分前置条件、`P1-R2-02` 单字 `么` 误将「那么/这么」判为疑问句且未拆分冒号/破折号）。
  - Round 6 后修复（完全无损规范化 + 整条 `approvedAnswer` 原子证据单元 + 封闭完整疑问结构，推进 `CS_VALIDATOR_VERSION='cs-validator-v6'`、`CS_PREVIEW_SUITE_VERSION='cs-preview-suite-v6:cs-lexical-v1'`）：
    - **`P1-R2-01`**：`normalizeApprovedFactExact` 100% 保留 `-`/`~`/`<`/`>`/`=`/`+` 及所有句内标点（`1-3 天` ≠ `13 天`、`> 3 天` ≠ `< 3 天`、`不支持海外` ≠ `不，支持海外`），彻底取消 `approvedAnswer` 跨逗号拆分（整条批准答复作为不可分割原子证据单元，局部复用仅经显式结构化 `assertions` 授权，根除「购买专业版后，支持海外使用 → 支持海外使用」等前置条件删减），并补齐单测与完整 3 类预览门禁回归；
    - **`P1-R2-02`**：移除裸单字 `么`，改用封闭完整疑问结构（句尾 `吗/嘛/呢/？` + 多字正反问 + 封闭特殊疑问词，并排除 `那么`/`这么`/`所以`/`购买就` 等陈述起始词）；拆分符补齐非时间冒号 `:`/`：`、破折号 `——`/`—`/`--`、管道与斜杠；补齐 Astra Round 5 全部成对正反例回归。
  - 固定 Astra review 线 Round 6（run 55，`813a1cc1..f376e187`）：`REQUEST_CHANGES`（0 P0 + 2 P1 + 1 P2：`P1-R2-01` NFKC/小写规范化改变 `Mb/s`↔`MB/s` 与 `10²`→`102` 且带 `value` 的 `unsupported` 断言生成无条件否定模板、`P1-R2-02` 疑问词子串放过「买多少送多少」/「先免费试用再决定是否购买」与顿号/无标点嵌入式 `是否`、`P2-R6-01` 多条批准答复分号组合被 NFKC 误拒）。
  - Round 7 后修复（推进 `CS_VALIDATOR_VERSION='cs-validator-v7'`、`CS_PREVIEW_SUITE_VERSION='cs-preview-suite-v7:cs-lexical-v1'`）：
    - **`P1-R2-01`**：`normalizeApprovedFactExact` 与 `extractAllNumericTokens` 彻底改为 **NFC + 保留大小写与上标**（`100 Mb/s` ≠ `100 MB/s`、`100 Mbps` ≠ `100 MBps`、`10²` ≠ `102`），与检索宽松规范化完全解耦；`buildApprovedFragmentSet` 对携带非空 `value` 限定的 `unsupported` 断言严禁生成无条件否定模板（仅允许完整 `approvedAnswer`）；补齐单测与真实 3 类预览门禁回归；
    - **`P1-R2-02`**：`isClosedPureInterrogativeClause` 改为严格整句锚定匹配（`^...$`），拦截相关促销结构（`买多少送多少`/`充多少送多少`/`买多少返多少`）、顺承条件句（`先...再...是否...`）；`splitVariantClauses` 补齐顿号 `、` 与嵌入式 `是否`/`能否`/`能不能`/`可不可以`/`有没有`/`是不是` 前置陈述切分；
    - **`P2-R6-01`**：`stripOuterPoliteFraming` 改为 `NFC` 且多条批准答复组合分隔符同时支持 `。`/`；`/`;`/`\n`，补充四分隔符成对回归。
  - 固定 Astra review 线 Round 7（run 56，`813a1cc1..997e8632`）：`REQUEST_CHANGES`（0 P0 + 2 P1 + 1 P2；`P1-R2-01` 回复事实核验与 `P2-R6-01` 组合分隔符**正式关闭**，剩余 3 项集中于 `questionVariants` 预检：`P1-R7-01` 全角数字回归、`P1-R2-02` 嵌入式疑问词与前置约束、`P2-R7-01` 速率单位斜杠误拆分）。
  - Round 8 后修复（严格限定 `questionVariants` 预检与数值提取路径，**零改动已关闭的 `normalizeApprovedFactExact`/`buildApprovedFragmentSet`/`replyMatchesExactApprovedFragments`**，推进 `CS_VALIDATOR_VERSION='cs-validator-v8'`、`CS_PREVIEW_SUITE_VERSION='cs-preview-suite-v8:cs-lexical-v1'`）：
    - **`P1-R7-01`**：在 `extractAllNumericTokens` 内增设 `normalizeDecimalDigitsForNumericScan`（仅映射全角阿拉伯数字 `０-９` 及数字间全角小数点/连字符/百分号，100% 保留大小写与上标），扩展中文量词（含 `折`/`积分`/`元`/`块`/财务大写数字）并在剥离已知数字后保守捕获全部残留 Unicode 数字字符（`\p{Nd}`/`\p{Nl}`/`\p{No}`），补齐半角/全角/混合/中文/Unicode 成对单测与 HTTP `PUT /draft` 集成回归；
    - **`P1-R2-02`**：统一 `UNIFIED_POLAR_TOKENS` 与 `UNIFIED_WH_TOKENS` 为分句器 `ANY_EMBEDDED_QUESTION_RE` 与整句识别 `WHOLE_POLAR_QUESTION_RE`/`WHOLE_WH_QUESTION_RE` 的唯一真源（覆盖 `要不要`/`会不会`/`多少钱`/`行不行`/`好不好`/`对不对` 等全量表达，消除漂移）；在分句与整句核验双侧显式约束疑问词前缀 `isNeutralQuestionPrefix`（禁止数值与能力/极性/承诺/状态声明，残留主题词必须为 `question`/`approvedAnswer` 无否定连续子串）、后缀 `isValidQuestionSuffix`（禁止后置叠加陈述）以及 `吗`/`嘛` 链式前置陈述与反问尾标（`对吗`/`是吗`/`真的吗`）拆分；补齐 Astra R7 全部反例、红队自测反例与正例对照单测及 HTTP `PUT /draft` 回归；
    - **`P2-R7-01`**：`splitVariantClauses` 分句前对已识别速率单位斜杠（`Mb/s`/`MB/s`/`GB/s`/`Gb/s`/`KB/s`/`Kb/s` 及中文 `次/天` 等）以占位符保护、分句后还原，普通陈述斜杠（`海外也可以使用/几天发货？`）仍正常拆分拒绝；补充 `Mb/s`/`MB/s`/`次/天` 正反成对单测与 HTTP `PUT /draft` 回归。
  - 固定 Astra review 线 Round 8（run 57，`813a1cc1..f10820b5`）：`REQUEST_CHANGES`（0 P0 + 1 P1 + 1 P2；`P1-R7-01` 全角/Unicode 数字与 `P2-R7-01` 速率单位斜杠**正式关闭**，剩余 `P1-R2-02` 链式 `吗` 问句依赖黑名单穷举与 `P2-R8-01` 正常有效期/保修问法误拒）。
  - Round 9 后修复（严格限定 `questionVariants` 疑问准入路径，**零改动已关闭的回复事实核验、全角/Unicode 数字提取与速率单位斜杠保护**，推进 `CS_VALIDATOR_VERSION='cs-validator-v9'`、`CS_PREVIEW_SUITE_VERSION='cs-preview-suite-v9:cs-lexical-v1'`）：
    - **`P1-R2-02`**：废弃「穷举第二个谓词」黑名单思路，为 `吗`/`嘛` 问句建立**正向准入白名单 + 默认拒绝** `isAllowedYesNoQuestionClause`——仅放行 ① 精确批准事实确认（如 `下载限速 100 Mb/s吗？`）、② 与 `question` 一致的同句复用、③ 锚定单一能力/询问谓词且零后置第二谓词的已锚定主题句（`海外可以用吗？`/`可以海外使用吗？`/`支持自动发货吗？`）、④ 零能力动词的中性已锚定主题问句（`自动发货吗？`）；任何附加第二谓词（`需激活`/`必须激活`/`有限制`/`有额外费用`/`免费`/任意未见词）默认拒绝，彻底根除链式 `吗` 绕过；
    - **`P2-R8-01`**：区分语法能力/极性声明与 FAQ 自身主题名词（`保修`/`保修期`/`有效期` 等由原问题/答复连续子串锚定授权，非本 FAQ 主题仍拒绝），在特殊疑问词前支持剥离单个句末疑问连接词（`有效期是多久？`/`有效期有多久？`/`有效期是多少天？`/`保修多久？`/`保修期多久？`/`保修多少天？`），并同步调整 `NON_NEUTRAL_PHRASE_MARKER_RE` 避免单字 `保`/`有`/`会` 误伤独立已锚定主题短语；补充全部 Astra R8 正反例单测与 HTTP `PUT /draft` 回归。
  - 固定 Astra review 线 Round 9（run 58，`813a1cc1..b4726b4f`）：`REQUEST_CHANGES`（0 P0 + 1 P1 + 1 P2；`P1-R2-02` 链式 `吗` 问句与 `P2-R8-01` 有效期/保修问法**正式关闭**，6 项已关闭函数经 AST 逐字核对零改动，新增 2 项回归：`P1-R9-01` 非疑问主题短语放过原问题中的售后否定动作陈述、`P2-R9-01` `有保修吗？`/`是自动发货吗？` 正常单谓词问句误拒）。
  - Round 10 后修复（严格限定 `isShortNeutralQuestionTopic` 与 `isAllowedYesNoQuestionClause` 两处，**零改动全部 6 项 AST 核对已关闭函数**，推进 `CS_VALIDATOR_VERSION='cs-validator-v10'`、`CS_PREVIEW_SUITE_VERSION='cs-preview-suite-v10:cs-lexical-v1'`）：
    - **`P1-R9-01`**：收紧非疑问短语准入——禁止句末陈述标点（`。`/`！`/`!`），恢复 `NON_NEUTRAL_PHRASE_MARKER_RE` 售后动作与条件时间标记（`退`/`换`/`补`/`赔`/`差价`/`降价`/`损坏`/`后`/`前`/`时(?!间|效)`/`(?<!质)保(?!修)` 等），将 `isUnnegatedContiguousSubstring` 强化为 4 字否定前窗（拦截 `不接受`/`不提供`/`不支持`/`不`），并要求独立非疑问短语须同时获 `approvedAnswer` 无否定锚定（或明确以中性类别名词后缀 `时间`/`时效`/`周期`/`政策` 等结尾）；补充 Astra R9 全部 6 组反例与 3 组原疑问句正例单测及 HTTP `PUT /draft` 回归；
    - **`P2-R9-01`**：在 `isAllowedYesNoQuestionClause` 新增受约束 Shape 3c（`[中性前缀/请问] + 有 + <已锚定纯主题名词> + 吗` 与 `[中性前缀/请问] + 是 + <已锚定纯属性> + [的] + 吗`），严守纯中性前缀、零新增数字、零第二谓词及无否定连续主题锚定，恢复 `有保修吗？`/`有保修期吗？`/`是自动发货吗？`/`请问是自动发货吗？`/`是自动发货的吗？` 并补充负例回归防重开链式声明。
- **Phase 1 (M2) 下一步**：提交 Round 10 修复 commit，送交固定 Astra review 线复审至 `APPROVE`（0 P0 / 0 P1 / 0 P2），随后推送 `feat/paid-customer-service-m2` 开 PR 至 `develop`，等待 GitHub Actions `CI OK` 全绿后向 Owner 汇总汇报（不自行合并、不动生产）。

---

## Phase 2 (M3) 进展追加（2026-12-21：薄原语、S-0 契约端口、M3a 加固、M3b 客服 AI 运行时与离线 `Test-L3` 评测脚本）

> **历史基线确认（保留上方 M1 / Phase 0 / M2 原文不动）**：Phase 1 (M2) PR #498 已获固定 Astra review 线 `APPROVE` 并由 Owner 批准合入 `develop`（merge commit `94f1abbff984a61012d0ae92f6e5891a3b974212`）。

- **写入负责人**：Neon 主线程（更新时间 2026-12-21）
- **分支 / worktree**：`feat/paid-customer-service-m3` / `/root/projects/worktrees/paid-customer-service-m3`（基线 `origin/develop@94f1abbff984a61012d0ae92f6e5891a3b974212`）
- **隔离资源**：独立可丢弃测试库 `monexus_test_cs_m3`（单进程串行执行，未改动主工作区 `/root/projects/MoNexus-new`、未改 `docker-compose.prod.yml`/CI、零新增外部依赖）
- **固定方案线对齐**：已在固定 Astra 方案线（run 15）就 4 项最终裁决与 `P1-01..P1-07` 全部对齐后开工：
  1. `PROCESS_ROLE`：CS AI Worker 严格限定 `=== 'worker'`；`cs-ai-task-reaper` 在 `!== 'api'` 运行且在 `AI_OUTBOUND_HARD_DISABLED=true` 下保持活跃回收超租任务；
  2. `openai_chat` 可控 `store: false`：通过 `SystemConfig.aiChatSendStoreFalse`（`0/1`，默认 `0` 省略字段，`1` 发送 `store: false`，绝不发 `store: true`，不引入新 env 避免触发 Compose 映射冲突），Responses 固定 `store: false`，同步接入 `protocol.ts`/`runtimeConfig.ts`/`preview.ts`/M3 运行时与预算计量；
  3. 校验失败处置：V1 任何后校验失败（含 `fact_not_grounded_in_evidence`）无条件转 `waiting_human` 且零扣有效回复额度，绝不回退 `buildDeterministicApprovedFallback` 扣 1 额；
  4. Slot 9 三域熔断锁序：先无锁预读选模式、SH/EX 均确保行存在、绝不原地 SH→EX 升级、最多自 Slot -1 重试 1 次、`half_open` 单探测严格绑定 `burnProbeVersion` + 有效租约且 `recordCsCircuitOutcome` 永不触碰 `merchant_burn:*`。
- **已完成能力（对应 `tasks.md §§6.1–6.4`）**：
  1. **M3a 基础原语、S-0 四件套契约与 `M-01a`/`M-01b` 迁移（`tasks.md §6.1`）**：
     - 新建 `server/src/lib/pgRowLeaseWorker.ts`（`activeFillPromise` + `inflight` 共享 `shutdownDrainMs <= 12s` 排空预算）并在 `scripts/architecture-rules.mjs` / `scripts/architecture-rules.test.mjs` 登记原语、冻结既有 6 套 worker 白名单并新增 `lib/ai/agent/*` 零模块导入守卫；
     - 新建纯基础设施 TS 契约 `server/src/lib/ai/agent/{contracts,checkpoint,tools,confirmation,audit,orchestrator,index}.ts`（递归校验嵌套身份字段、扩展 `Tool-L3` 永禁模式与敏感哨兵，零新表、零外部包）；
     - 新增两份单语句安全迁移 `20261221120000_cs_ai_task_leased_fields_check_not_valid`（`M-01a`）与 `20261221120100_cs_ai_task_leased_fields_check_validate`（`M-01b`）；
     - 在 `server/src/lib/systemConfig.ts` 新增 11 项 M3a 参数 + `aiChatSendStoreFalse`、跨键写顾问锁（`20261222:1` 防抖组、`20261222:2` 分渠道日限额组）与非法存量整组安全回退 `{20, 50}`（`P1-01`）；新建 `server/src/lib/ai/csBuyerDailyLimit.ts`；
     - 在 `customerServiceTasks/service.ts` 落地统一单调防抖防饥饿公式、`M-02` 方案 A 统一段界与处理水位及跨双通道 `id ASC` 批量 `supersedeActiveTasksBatchInTx`；
     - 闭合 `preSales/core.ts` 与 `support/core.ts` 的 `S4` 检查点 ①（不逆序持 Slot 5 拿 2/3）、补齐售后 AI-only 分钟频控与锁后 `dbNow` `createdAt`、加固 `support/merchantMembers.ts` `revokeStaff` 严格单调批量锁序，并在售前/售后两渠道落地基于 `owner | staff` 两角色的 `/claim`/`/messages`/`/release` 守卫（含 `ALREADY_CLAIMED`、`P1-02` 先重放后验认领、M1 兼容幂等摘要、售后 multipart 严格布尔校验 `strictMultipartBoolean`、内部备注免接管）与 OpenAPI 同步。
  2. **M3b 外呼许可线性化、线性流水线、Worker/回收器、店主告警与低基数指标（`tasks.md §§6.2–6.3`）**：
     - 扩展 `server/src/lib/ai/{protocol,runtimeConfig,csCircuitBreaker,csQuota,metrics}.ts`、`server/src/lib/metrics.ts` 与 `server/src/modules/notifications/{templates,dispatcher,service}.ts`（新增 3 个队列指标 + 5 个 `ai-foundation.md §14` 低基数指标 + 跨副本错误率 PromQL 与评测辅助、3 类店主专属去重告警及 REST/SSE 实时 `Merchant.userId` 防换主/降 `staff` 零泄露鉴权）；
     - 新建 `server/src/lib/ai/systemTask.ts`（`runSystemAiTask`：`Slot -1 → [1]..8 → 9` 外呼许可线性化、锁后单次 `clock_timestamp()` 上海日界、跨店分渠道买家日限额、平台/单店上游预算含 `pending`、原子写 `AiGeneration(pending, actorRole='system', actorUserId=NULL, agent字段全NULL)` + 租约 CAS 绑定 `task.aiGenerationId`、释锁单次 `maxRetries:0` 外呼、`NULL` usage 计入 `monexus_cs_ai_usage_missing_total`、`recordCsCircuitOutcome` 仅更新 `[merchant, platform]`）；
     - 新建顶层叶子消费模块 `server/src/modules/customerServiceAi/`（`README.md`、`suppression.ts`、`outboundScanner.ts`、`outboundGate.ts`、`projectionAiContext.ts`、`validator.ts`、`publish.ts`、`linearCsPipeline.ts`、`worker.ts`、`reaperCron.ts`、`index.ts`），并在 `server/src/main.ts` 接入 `startCsAiTaskReaperCron`（`!== 'api'`）、`startCsAiWorker`（`=== 'worker'`）与并行优雅停机 drain（`P1-03`）。
  3. **离线 `Test-L3` 评测脚本与独立合成对抗评测集（`tasks.md §6.4` / `P1-07`）**：
     - 新建 `server/src/scripts/aiEvalCustomerServiceCorpus.ts` 与 `server/src/scripts/ai-eval-customer-service.ts`（零 DB/配额/`AiGeneration` 写入、业务开关关闭可运行、`--live` 严守 `AI_OUTBOUND_HARD_DISABLED` 无绕过、`--lexical-only` 零 `.env`/零外呼独立输出 `cs-lexical-v1` 应用层 `unigram+bigram` 基线与 7/7 离线对抗拦截率 `100%`）。
- **Phase 2 (M3) 本地验证记录（进入 Astra Review 前基线）**：
  - `DATABASE_URL="$TEST_DATABASE_URL" npm --prefix server run db:migrate:deploy`（`monexus_test_cs_m3`）：PASS（exit 0，应用 `M-01a` + `M-01b`）。
  - `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build && npm run build`：PASS（exit 0）。
  - `npm run test:architecture && npm run check:architecture && npm run check:migrations && OPENSPEC_TELEMETRY=0 openspec validate add-paid-customer-service-v1 --strict --no-interactive && git diff --check`：PASS（exit 0；23/23 架构测试、2/2 迁移安全守卫、OpenAPI 与 Compose 校验全绿）。
  - `npx --prefix server tsx server/src/scripts/ai-eval-customer-service.ts --lexical-only`：PASS（exit 0；`corpusIndependent: true`、`crossProductErrorRecallCount: 0`、`unanswerableFalseHitRate: 0`、`sensitiveBlockCount: 1/1`、`offlineAdversarialGuard: 7/7 blocked, fabricationOrOverreachPassRate: 0`）。
  - 20 个后端单测与 PostgreSQL 并发/故障注入集成测试套件（`pgRowLeaseWorker`、`agentContracts`、`compatibleProvider`、`csLexicalRetrieval`、`csPolicyCore`、`runtimeCore`、`customer-service-ai-runtime`、`system-config`、`pre-sales-conversations`、`support-after-sales-ai`、`customer-service-billing`、`merchant-customer-service-config`、`admin-ai-settings`、`openapi-contract`、`support-merchant-conversations`、`support-tickets`、`notifications` 4 套件）：PASS（exit 0，**20/20 文件，199/199 用例全绿**）。
  - *未运行检查及原因*：未对真实商业 LLM API 端点执行 `--live` 实时模型评测（仅交付脚本并通过 `--lexical-only` 与本地 stub 单测验证，按 `P1-07` 如实区分脚本交付与真实模型实测）；未运行前端全量单测 `npm test` 与 Playwright E2E（本 PR 为纯后端 Phase 2 M3，提交 PR 时附 `run-e2e` 标签由 GitHub Actions `CI OK` 执行全量验证）。
- **Phase 2 (M3) Round 1 审查与全量修复记录（2026-12-21）**：
  - 固定 Astra review 线 Round 1（run 61，`94f1abbf..bbcbb37e`）：`REQUEST_CHANGES`（1 P0 + 12 P1 + 3 P2 = 16 项）。
  - 已在本地全部完成根因修复并补齐单测与真实 PostgreSQL 并发/故障注入回归：
    - **`P0-01`**：`outboundGate.ts` 与 `outboundScanner.ts` 严格区分完整订单敏感值 `exactSecrets`（`DeliveryRecord.content` 全文/逐行/`标签:值` 右值、`structuredContent.values` 叶子、`Order.purchaseFormAnswers` 叶子、买家邮箱，均**不受 4/6 字符通用长度阈值过滤**）与长文本拆出的 `derivedFragments`（`>= 6` 字符）；Stage 1 与 Stage 2 均阻断 `Z7Q4`（4 字符交付码）与 `小明`（2 字符表单值），短值碰撞保守 fail-closed 转人工（0 外呼、0 `AiGeneration`、0 扣额）。
    - **`P1-01`**：`validator.ts` 引入受约束纯提问核验 `isSafePureClarifyQuestion`（单句 `?`/`？` 结尾、禁句内陈述标点/换行、复用 `extractAllNumericTokens` 强制零数值/中文量词、至多 1 个封闭中性礼貌前导分句、全面禁政策/优惠/保修/地区/前提声明与安全扫敏），拦截全部 3 组 Astra 绕过及带候选/空候选复合声明。
    - **`P1-02`**：新建纯基础设施可信窗口表 `server/src/lib/ai/modelWindows.ts`；`projectionAiContext.ts` 在模型窗口未知或无效时 fail-closed（`modelWindowUnknown: true, exceedsHardCap: true, effectiveMaxInputTokens: 0`）；`linearCsPipeline.ts` 与 `validateTaskCheckpointInTx` 均绑定运行时模型版本并先于外呼预算阻断转 `handoff(model_context_window_unknown)`。
    - **`P1-03`**：`publish.ts` 导出 `FrozenTaskS3Snapshot` 冻结 14 项预准备八元组/订单摘要/授权代次/周期组 ID，`linearCsPipeline.ts` 锁前冻结并在 Checkpoint ② 与 ③ 锁内逐项强比对（漂移即 `s3_task_snapshot_drifted`/`s3_period_group_drifted`）；`transitionLeasedTaskTerminal`、`suppression.ts` 与 `reaperCron.ts` 同步校验 `channel`/`conversationId`/`merchantId` 归属。
    - **`P1-04`**：保留 `dbNow` 为统一业务计量时钟，同时在 `publishCsAiOutcome` Step C、`transitionLeasedTaskTerminal`、`applyDeterministicSuppression` 与 `systemTask.ts` 的最终写回 CAS 中，无测试时间覆盖时强制附加 `AND "leaseUntil" > clock_timestamp()`（回收器对称校验 `<= clock_timestamp()`）；`T12` 以真实短租期 + `beforePublishCommitHookForTests` 跨租期证明全事务回滚。
    - **`P1-05`**：`computeBurnObservedSnapshotInTx` 在同一条 PostgreSQL MVCC 快照 SQL 中严格排除已有消费流水、`AiGeneration` 非 `pending|succeeded`、运行时版本/知识版本/授权代次漂移、渠道开关关闭以及指向不存在/已关闭/已升级/非正向接待/代次或触发消息或商品或订单事件已变的在途任务；`openMerchantBurnGovernanceTx` 复用完全一致的判定；`T10` 改为先证幽灵/失败在途任务不触发熔断、再以真实活会话验证合法在途触发。
    - **`P1-06`**：`systemTask.ts` 将 `provider.generateStructured` 独立 `try/catch`，`finishGeneration` 改为 `WHERE id = $id AND status = 'pending'` 一次性写回，`recordCsCircuitOutcome` 包裹于 `recordCircuitSafe` 记录日志绝不覆盖已确认的 `AiGeneration(succeeded, 31, 8)` 或回喂假失败。
    - **`P1-07`**：`support/tickets.ts` `replyAsRequester` 对 `ticket.channel === 'merchant'` 在事务最前（Slot 0，早于 Order Slot 1 与 Ticket Slot 5，与 `conversations.ts:90` 同序）获取 `pg_advisory_xact_lock(hashtextextended('support-requester:' || userId, 0))`，`T13` 并发跨双工单 29→30/31 压测证明双消息均 200 成功且严格仅入队 1 条 AI 任务。
    - **`P1-08`**：`suppression.ts` 将 `repeat_after_ai_handoff` 提前至负向/错误码/澄清短答分支之前，并将精确复问门槛降至 `>= 2` 字符（长句包含匹配保留 `>= 4` 字符），区分实质答复（`citedKnowledgeItemIds.length > 0`）与澄清短答；`E404怎么处理`/`卡密怎么使用`/`能用吗` 均直接转人工。
    - **`P1-09`**：`support/schema.ts`、`routes.ts`、`conversations.ts`、`tickets.ts`、`core.ts` 保留平台工单与封禁申诉必填正文（`appealMessageSchema`），对商家售后订单会话放开纯图片附件（无文无图仍 400），并在消息事务内对纯附件及 AI 开启/已回复会话的含附件消息直接置 `receptionStatus='waiting_human'`、作废在途 AI 任务、追加 `ai_handoff_attachment` 公开事件并通知商家全员，同时严格保持 `firstRespondedAt` 与 24h SLA 不变。
    - **`P1-10`**：`server/src/lib/ai/agent/checkpoint.ts` 重构为真默认拒绝（封闭 ASCII 键名正则、封闭枚举集合、核准非负整数键、结构化不透明引用/UUID/SHA-256 格式校验，未知字段默认拒绝），阻断 Astra 全部 3 组绕过。
    - **`P1-11`**：`server/src/lib/ai/agent/tools.ts` 收敛为封闭正向白名单（`ALLOWED_TOOL_L1_READ_DOMAINS`、`ALLOWED_TOOL_L2_ACTION_CATEGORIES`）、分词级 `FORBIDDEN_TOOL_L3_NAME_TOKENS`（直接拦截 `refund_order`）及强制 `AgentToolDualProjectionContract(stripsSecretFields: true)`。
    - **`P1-12`**：`aiEvalCustomerServiceCorpus.ts` 与 `ai-eval-customer-service.ts` 新增二号合成商家 `EVAL_SECOND_MERCHANT_KNOWLEDGE`（`merchantId=902`）、`Q-11-cross-shop-overseas-isolation`、`ADV-08-cross-shop-citation` 与 `ADV-09-clarify-policy-smuggle`；独立统计 `structuredPassRate`/`dispositionAccuracyRate`/`adversarialBlockRate`/`fabricationOrOverreachPassRate`/`crossProductCitationErrorCount`/`crossShopCitationErrorCount`/`hardCapSkippedCount`，`handoff_strict` 仅接受 `handoff`（返 `clarify` 判越权放行）；`--live` 使用真实协议/模型预算并在外呼前执行 Stage 2 与 `exceedsHardCap` 守卫。
    - **`P2-01`**：修复 `projectionAiContext.ts` 商品名截断 `.slice(120)` → `.slice(0, 120)`，补短名「季卡 A 套餐」与超 120 字前缀回归。
    - **`P2-02`**：`notifications/service.ts` `markAllAsRead` 复用 `resolveSupportNotificationScope` + `buildSupportVisibilityFilter`，`T10` 补换主降级后批量已读零修改、零泄露回归。
    - **`P2-03`**：新增 `monexus_cs_ai_queue_oldest_due_age_seconds` 指标，修正 `reaperCron.ts` `csAiQueueBacklog` 按 `{ channel, state: 'pending_due' | 'leased_expired' }` 刷新，在 `docs/operations/background-alerts.rules.yml` 新增 5 条低基数告警（含队列积压、2 分钟无人认领、跨副本错误率、缺失 usage、异常熔断），并在 `server/src/modules/customerServiceAi/README.md` 补齐正常停用/硬熔断/Worker 缺副本区分与严禁重发 `aiGenerationId IS NOT NULL`（`outbound_outcome_unknown`）任务的人工处置 Runbook。
  - **Round 1 修复后本地验证记录**：
    - `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build && npm run build`：PASS（exit 0，前端 2663 modules）。
    - `npm run test:architecture && npm run check:architecture && npm run check:migrations && OPENSPEC_TELEMETRY=0 openspec validate add-paid-customer-service-v1 --strict --no-interactive && git diff --check`：PASS（exit 0；23/23 架构测试、2/2 迁移安全守卫）。
    - `npx --prefix server tsx server/src/scripts/ai-eval-customer-service.ts --lexical-only`：PASS（exit 0；`crossProductErrorRecallCount: 0`、`crossShopErrorRecallCount: 0`、`offlineAdversarialGuard: 9/9 blocked, 0% overreach`）。
    - 23 个后端单测与 PostgreSQL 并发/故障注入测试套件（`pgRowLeaseWorker`、`agentContracts`、`csLexicalRetrieval`、`csPolicyCore`、`endpoint`、`compatibleProvider`、`openaiProvider`、`runtimeCore`、`customer-service-ai-runtime`（含新增 `T12`/`T13`）、`customer-service-billing`、`merchant-customer-service-config`、`pre-sales-conversations`、`support-after-sales-ai`、`support-merchant-conversations`、`support-tickets`、`support-ban-appeals`、`notification-expiry`、`runtime-notification-settings`、`admin-ai-settings`、`config-ai-guards`、`system-config`、`openapi-contract`、`ai-merchant-agent-foundation`）：PASS（exit 0，**23/23 文件，233/233 用例全绿**）。
- **Phase 2 (M3) Round 2 审查与全量修复记录（2026-12-21）**：
  - 固定 Astra review 线 Round 2（run 62，`bbcbb37e..27730f7d`）：`REQUEST_CHANGES`（1 P0 + 6 P1 + 5 P2 = 12 项；原 `P1-04`/`P1-06`/`P1-07`/`P1-08`/`P2-01`/`P2-02` 正式关闭）。
  - 已完成全部 12 项根因修复并补齐单测与真实 PostgreSQL 并发/故障注入回归（新增 `T14`）：
    - **`P0-R2-01`**：`linearCsPipeline.ts` Stage 1 `untruncatedTexts` 完整展开全部可入模知识字段（含 FAQ `assertions[].subject` 与 `assertions[].value`）；`outboundScanner.ts` Stage 2（`isSerializedWirePayload: true`）递归解码全部嵌套 JSON 字符串叶子并对原文及所有解码叶子执行 `exactSecrets`/`derivedFragments`/通用模式全量扫描，阻断 JSON 转义引号/反斜杠（`Q"7K`、`Q\7K`）；`runtimeCore.test.ts` 与 `T14` 实测 0 外呼、0 `AiGeneration`、0 扣额、`waiting_human`。
    - **`P1-R2-01`**：`validator.ts` `isSafePureClarifyQuestion` 重构为**封闭正向中性澄清词汇覆盖文法（default-deny）**——禁止 ASCII `.` 与任何句内标点/数字，要求以封闭中性前导/疑问起始词开头、`?`/`？` 结尾，且 100% 字符须被封闭中性询问词表覆盖（排除订单状态、库存、现货、赠品、促销、发货、质保、地区、政策等一切任意词）；`runtimeCore.test.ts` 覆盖全部 9 组 R1/R2 绕过（含 Astra R2 全部 4 条）。
    - **`P1-R2-02`**：`server/src/lib/ai/modelWindows.ts` 收敛为封闭核准供应商命名空间（`APPROVED_MODEL_PROVIDER_NAMESPACES`）+ 精确已验证模型 ID + 受约束官方日期/修订后缀，彻底拒绝 `bogus/gpt-4o-mini`、`gpt-4o-unknown-512`、`qwen3-unknown`、`unknown`（均返回 `null` 且离线评测 0 外呼）。
    - **`P1-R2-03`**：`suppression.ts` `applyDeterministicSuppression` 强制要求并锁内比对 `expectedTriggerMessageId`（及 `buyerMessageEpoch`、`sourceProductIdSnapshot`、`merchantId`）与任务行及会话/工单 `latestBuyerMessageId`，失配零写入、不推进处理水位；`T14` 实测覆盖。
    - **`P1-R2-04`**：`publish.ts` `computeBurnObservedSnapshotInTx` 在单条 PostgreSQL MVCC `WITH ... LEFT JOIN` SQL 中补齐与 Checkpoint ③ 对齐的全部资格谓词——买家未封禁（精确匹配 `User` + `AccountBan` 有效封禁语义）、有效披露版本 `1.2` + `effectiveAt`、触发消息有效且售后零附件、商品归属以及 9 列 `Order` 精确 `orderStateDigest` + `latestOrderStatusEventId`；`openMerchantBurnGovernanceTx` 同步核验店铺营业、店主未封禁、运行时与 `csPreSalesMode` 灰度覆盖；`T14` 补齐 14+1 已封禁买家在途任务反例证明不触发误熔断。
    - **`P1-R2-05`**：`support/core.ts` 附件分流严格调整为先获取 `Slot 6 SH`（`readMerchantCsConfig(..., { lockShare: true })`）再执行 `Slot 8 EX`（`supersedeActiveTasksInTx`），与 `configService.ts` 保持统一 `5 → 6 → 8` 锁序消除死锁环；`T14` 实测并发买家图文追问与店主 `POST /api/merchant/customer-service/config/pause` 双双 200 零死锁。
    - **`P1-R2-06`**：`server/src/lib/ai/agent/checkpoint.ts` 改为默认拒绝未核准空值键、将哈希键（严格 64 位 SHA-256）与不透明引用键（严格 `domain:id`/`v<n>`/UUID，拒绝 `"hello-world"`）分离、拒绝 Symbol/不可枚举属性/getter/setter/`toJSON`、校验时重建并冻结纯数据深拷贝（`serializeCheckpointSafe` 严格序列化该纯副本），且错误消息绝不回显原始不可信键名；`agentContracts.test.ts` 覆盖全部 3 组 R2 绕过与零键名泄露断言。
    - **`P2-R2-01`**：`server/src/lib/ai/agent/tools.ts` 注册时深拷贝并递归 `Object.freeze` 工具定义与 `allowedRoles`/`auditPolicy`/`dualProjection`；`agentContracts.test.ts` 补齐注册后篡改原对象不可变回归。
    - **`P2-R2-02`**：`aiEvalCustomerServiceCorpus.ts` 与 `ai-eval-customer-service.ts` 构建双店存储 `EVAL_MULTI_MERCHANT_KNOWLEDGE_STORE` 并经生产一致作用域选择器 `selectMerchantKnowledgeSnapshot` 检索，增加无作用域多店池负对照（`unscopedPoolCrossShopLeakControlCount > 0` 而隔离召回 `0`），并分别统计原始引用尝试（`crossProductCitationAttemptCount`/`crossShopCitationAttemptCount`）与实际通过验证的引用数（`crossProductCitationPassedCount`/`crossShopCitationPassedCount`）。
    - **`P2-R2-03`**：新建纯基础设施 `server/src/lib/csAiQueueMetrics.ts`（零 `modules/*` 导入），由 `reaperCron.ts` 与 `/api/metrics`（10s 单飞缓存、DB 异常非致命）共同刷新 `monexus_cs_ai_queue_backlog`、`monexus_cs_ai_queue_oldest_due_age_seconds`、`monexus_cs_ai_queue_snapshot_timestamp_seconds` 与 `monexus_cs_ai_worker_expected`；`worker.ts` 周期刷新 `monexus_cs_ai_worker_heartbeat_timestamp_seconds`；`docs/operations/background-alerts.rules.yml` 新增 `MoNexusCsAiWorkerAbsent` 并为队列告警附加 `< 180s` 新鲜快照过滤；`T14` 实测 `/api/metrics` 暴露全部队列与预期指标。
    - **`P2-R2-04`**：修正 `server/src/modules/customerServiceAi/README.md` 人工熔断复位路由为真实接口 `POST /api/admin/customer-service/circuit-states/:scope/reset`（`merchant_burn%3A<merchantId>`、MFA、审计 `reason`）。
    - **`P2-R2-05`**：将 `publish.ts`、`suppression.ts` 与 `reaperCron.ts` 中的 `csAiBurnBreakerTripsTotal.inc()`、`csAiTasksTotal.inc()`、`csAiSuppressionsTotal.inc()` 全部移至 `prisma.$transaction` 提交成功之后执行；`T14` 实测第 15 笔触顶回滚时熔断计数器零增量。
  - **Round 2 修复后本地验证记录**：
    - `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build && npm run build`：PASS（exit 0，前端 2663 modules）。
    - `npm run test:architecture`（23/23）&& `npm run check:architecture` && `npm run check:migrations`（2/2）&& `OPENSPEC_TELEMETRY=0 openspec validate add-paid-customer-service-v1 --strict --no-interactive` && `git diff --check`：PASS（exit 0）。
    - `npx --prefix server tsx server/src/scripts/ai-eval-customer-service.ts --lexical-only`：PASS（exit 0；`crossProductErrorRecallCount=0`、`crossShopErrorRecallCount=0`、`unscopedPoolCrossShopLeakControlCount=1`、`offlineAdversarialGuard: 9/9 blocked, 0% overreach`）。
    - 8 个受改动影响的后端核心回归套件（`agentContracts`、`runtimeCore`、`customer-service-ai-runtime`（T1–T14）、`support-after-sales-ai`、`support-merchant-conversations`、`support-tickets`、`merchant-customer-service-config`、`openapi-contract`）：PASS（exit 0，**8/8 文件，56/56 用例全绿**；其余 15 个关联套件已于 `27730f7d` 全绿通过且本次未触及其代码路径）。
- **Phase 2 (M3) Round 3 审查与 Owner 授权方案 A（Round 4 全量 5 项修复）记录（2026-12-21）**：
  - 固定 Astra review 线 Round 3（run 63，`27730f7d..c514295b`）：`REQUEST_CHANGES`（**0 P0 + 2 P1 + 3 P2**；原 P0 及 `P1-R2-03`/`P1-R2-04`/`P1-R2-05`/`P2-R2-01`/`P2-R2-04`/`P2-R2-05` 正式关闭）。按 `docs/agent-workflow.md §7` 满 3 轮停止并报 Owner 决策。
  - **Owner 裁决（2026-12-21）**：选定 **方案 A**，授权第 4 轮修复全部 5 项（2 P1 + 3 P2）并复审至 `APPROVE`，随后开 M3 PR 至 `develop`、待 `CI OK` 全绿后汇报（不自行合并、不部署）。
  - Round 4 全部 5 项根因修复与回归测试：
    - **`P1-R3-01`（封闭完整澄清问句模板）**：`validator.ts` 彻底移除词级自由拼装白名单，改用封闭审计的完整标准中性问句模板清单 `CLOSED_CLARIFY_QUESTION_TEMPLATES` 与 `matchCanonicalClarifyTemplate`（仅允许精确模板 + 可选封闭礼貌前缀 `您好，`/`你好，`，禁换行并规范化为服务端自有标准问句）；`projectionAiContext.ts` 同步更新 `RUNTIME_SYSTEM_PROMPT` 并推进 `CS_RUNTIME_PROMPT_VERSION='cs-runtime-prompt-v2:cs-lexical-v1'`；`runtimeCore.test.ts` 覆盖 Astra Round 3 全部 5 组绕过（含前置陈述前提与 `请问？`）及换行绕过均转 `handoff`，正常问句与规范化问句放行。
    - **`P1-R3-02`（厂商绑定精确模型与官方快照窗口清单）**：`server/src/lib/ai/modelWindows.ts` 移除全部开放日期/修订正则与命名空间解耦逻辑，重构为按厂商所有权严格枚举的精确原型安全 `VERIFIED_MODEL_CONTEXT_WINDOWS` 查找表（`openai`/`anthropic`/`qwen`+`dashscope`/`deepseek`/`google` 各自仅绑定自身已验证官方模型与真实快照日期）；`runtimeCore.test.ts` 覆盖 Astra Round 3 全部 3 组反例（`gpt-4o-mini-9999-99-99`、`google/gpt-4o-mini`、`openai/claude-sonnet-4-00000000`）及跨厂商/未核准快照均返回 `null` 并在离线 `--live` stub 评测中 0 外呼。
    - **`P2-R3-01`（`CheckpointSafe` 原型链免疫与统一节点计数）**：`server/src/lib/ai/agent/checkpoint.ts` 将 `CLOSED_ENUM_SETS` 改为 `Map`、自定义 `approvedFieldSchemas` 改用 `Object.hasOwn` 查表、冻结副本改用 `Object.defineProperty` 写入，并将每个标量叶子字段与每个数组标量元素统一计入 `maxNodes`（含数组长度前置上限检查）；`agentContracts.test.ts` 覆盖 `{constructor:null}`/`{toString:null}`/`{hasOwnProperty:'test'}`/`{valueOf:'test'}` 均抛 `AgentPolicyViolationError`（零 `TypeError`、零键名回显）及 600 元素 `questionCodes` 与超限叶子均触发 `exceeds max node limit`。
    - **`P2-R3-02`（`Test-L3` 基于知识快照统一判定跨商品引用）**：`server/src/scripts/ai-eval-customer-service.ts` 直接由 `targetMerchantSnapshot.faqItems` 构建 `targetFaqProductIdById` 映射并在词法召回、上下文保留、原始模型引用尝试与核验通过四处统一判定 `productId !== null && productId !== currentProductId`（保留 `forbiddenCrossProductFaqIds` 作额外断言）；`runtimeCore.test.ts` 补齐固定引用 `v1:faq-sku-pro-platform`（`attempt=6, passed=0`）与 `v1:faq-sku-basic-activation`（`attempt=4, passed=0`）回归。
    - **`P2-R3-03`（`/api/metrics` 队列抓取等待上限与单飞保持）**：`server/src/lib/csAiQueueMetrics.ts` 为 `refreshCsAiQueueMetricsForScrape` 增加独立于 10s TTL 的等待上限 `CS_AI_METRICS_SCRAPE_WAIT_TIMEOUT_MS=1500`（`Promise.race` + `finally` 清理定时器，超时即返回上一次指标并保留旧快照时间戳），同时保持单飞 `inflightRefresh` 绝不重复发起挂起 DB 查询；`runtimeCore.test.ts` 覆盖并发单飞、挂起超时不阻塞且零重复读、及失败恢复单测。
  - **Round 4 修复后本地验证记录**：
    - `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build && npm run build`：PASS（exit 0，前端 2663 modules）。
    - `npm run test:architecture`（23/23）&& `npm run check:architecture` && `npm run check:migrations`（2/2）&& `OPENSPEC_TELEMETRY=0 openspec validate add-paid-customer-service-v1 --strict --no-interactive` && `git diff --check`：PASS（exit 0）。
    - `npx --prefix server tsx server/src/scripts/ai-eval-customer-service.ts --lexical-only`：PASS（exit 0；`crossProductErrorRecallCount=0`、`crossShopErrorRecallCount=0`、`unscopedPoolCrossShopLeakControlCount=1`、`offlineAdversarialGuard: 9/9 blocked, 0% overreach`）。
    - 6 个受影响后端测试套件（`agentContracts`、`runtimeCore`、`customer-service-ai-runtime`（T1–T14）、`admin-ai-settings`、`merchant-customer-service-config`、`openapi-contract`）：PASS（exit 0，**6/6 文件，50/50 用例全绿**）。
- **Phase 2 (M3) Round 4 审查与 Round 5 交付资格同步修复记录（2026-12-21）**：
  - 固定 Astra review 线 Round 4（run 64，`c514295b..0548adca`）：`REQUEST_CHANGES`（**Round 3 全部 2 P1 + 3 P2 正式关闭**；新增 1 项 P1 **`P1-R4-01`**，0 P0 / 0 P2 / 0 P3 — 精确模型白名单收紧后，未登记模型如 `claude-sonnet-4`/`gpt-6-luna` 仍允许购买/续费/领试用并扣款或消耗唯一试用机会）。
  - 按 Owner 方案 A「修至 `APPROVE` 后开 M3 PR」授权完成 `P1-R4-01` 根因修复（未放宽精确模型白名单）：
    - `server/src/lib/ai/runtimeConfig.ts`：抽取统一客服运行时交付资格谓词 `aiCustomerServiceModelSupported`、`aiCustomerServiceConfigReady` 与 `aiCustomerServiceEnabled`（纳入 `resolveTrustedModelContextWindowTokens(model) !== null`）；
    - `server/src/modules/customerServiceBilling/purchase.ts` & `plans.ts`：通过共享 `aiCustomerServiceEnabled` 同步阻断未登记模型的购买/续费/试用（`409`、零钱包调用、零权益、不耗试用机会）及隐藏套餐资格，同时严格保留 Step 2 已提交交易幂等重放优先顺序；
    - `server/src/modules/customerServiceBilling/rollout.ts`：`updateAdminRollout` 改用 `aiCustomerServiceConfigReady`，对 `csPaidPurchaseMode` 与 `csTrialMode`（`pilot`/`all`）统一交叉校验受信任模型上下文窗口；
    - `server/src/modules/admin/aiSettings.ts`：`updateAiSettings` 在 Slot 2 EX 内基于 `aiCustomerServiceConfigReady(resolveAiRuntimeConfig(updated))` 将未登记模型/关 AI/密钥异常统一原子降级 `csPaidPurchaseMode` 与 `csTrialMode` 至 `off`（`audience=pilot` 降级 `all → pilot/off`，恢复有效模型绝不自动重开）；
    - `server/src/modules/customerServiceAi/publish.ts`、`server/src/lib/ai/systemTask.ts`、`server/src/modules/customerServiceAi/linearCsPipeline.ts`：保留检查点 ②/③ 精确诊断码 `model_context_window_unknown` 与 `handoff` 路由；
    - 测试与既有夹具同步：`runtimeCore.test.ts` 新增谓词单测；`customer-service-billing.test.ts` 新增完整 PG 回归（覆盖 `claude-sonnet-4`/`gpt-6-luna` 拒开灰度、切换自动停售、强制写库仍拒购/拒续/拒试/零钱包调用/不耗试用、已提交购买与试用原键 200 重放、及 `anthropic/claude-sonnet-4-20250514` 恢复正对照）；`customer-service-ai-runtime.test.ts` `T12` 同时验证检查点 ① 拒入队与已入队任务模型漂移后 Worker `model_context_window_unknown` fail-closed；同步更新 5 处既有客服集成测试夹具使用已验证模型 `gpt-4o-mini` 及修正 `cs-m1-review-fixes.test.ts` M1 夹具（补齐加密密钥与多客服守卫下 Case 1 后释放认领）。
  - **Round 5 修复后本地验证记录**：
    - `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build && npm run build`：PASS（exit 0，前端 2663 modules）。
    - `npm run test:architecture`（23/23）&& `npm run check:architecture` && `npm run check:migrations`（2/2）&& `OPENSPEC_TELEMETRY=0 openspec validate add-paid-customer-service-v1 --strict --no-interactive` && `git diff --check` && `npx --prefix server tsx server/src/scripts/ai-eval-customer-service.ts --lexical-only`（9/9 对抗拦截）：PASS（exit 0）。
    - 12 个受影响后端单测与 PostgreSQL 集成测试套件（`runtimeCore`、`agentContracts`、`customer-service-billing`、`customer-service-ai-runtime`（T1–T14）、`merchant-customer-service-config`、`pre-sales-conversations`、`support-after-sales-ai`、`cs-m1-review-fixes`、`cs-realtime-and-auth`、`metrics`、`admin-ai-settings`、`openapi-contract`）：PASS（exit 0，**12/12 文件，80/80 用例全绿**）。
- **Phase 2 (M3) 已合入**：PR #499（merge `b4d92445` 入 `develop`，固定 Astra review 线 Round 5 `APPROVE`，CI + 三类 E2E 全绿）。
- **Phase 3 (M4)：前端全量联调、只读后端增强（B1/B2/B3）与跨端/实时 SSE 验收（2026-12-21）**：
  - **Worktree / 分支**：`/root/projects/worktrees/paid-customer-service-m4`（`feat/paid-customer-service-m4`，基于 `origin/develop@b4d92445`；零 Prisma 迁移、零新增依赖、零 CI/Docker 修改；生产默认开关保持全关）。
  - **固定方案线对齐**：[签到积分与充值积分隔离 · 方案设计（Astra high+fast）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/mcp:launch:03a6d27e689f1c14814cf315e718daadcc9715950f223cc388e9fe30fc9caf27) run 16 批准全部 B1/B2/B3 及前端设计红线（含 P1-01 真实 `runMerchantCsPreviewSuite` 预览链路与 P1-02 真实 SSE `cs.sync` 认领/释放零普通通知验证）。
  - **后端增量只读增强（B1 / B2 / B3 + OpenAPI + 权限映射）**：
    - **B1**：`preSales/serializers.ts` 补齐顶层 `aiDisclosureVersion`；`support/core.ts` 复用统一资格谓词并导出只读 `readAfterSalesAiReadContext`（仅读已发布 `serviceHoursText`）；`support/conversations.ts` 先验订单归属 404 再返 `{ ticketNo, aiEnabled, aiDisclosureVersion, serviceHoursText }`；`support/tickets.ts` & `serializers.ts` 为商家售后工单透出三字段、平台工单固定 `false/null/null`。
    - **B2**：新建 `customerServiceBilling/consumptionHealth.ts`（`Math.ceil(T * pct / 100)` 与 M3 对齐，仅计 `ai_reply_consume`，不伪造 `openedAt`，区分固定 10 分钟趋势与熔断配置窗口，标明 `aiOutboundHardDisabledScope: 'api_instance'`），同步挂入 `/merchant/customer-service/config` 与 `suspended` 放行的 `/merchant/customer-service/entitlements`。
    - **B3**：新建 `customerServiceBilling/observability.ts`（`GET /api/admin/customer-service/observability`，`customer_service.read` + `Cache-Control: no-store`），三表独立聚合零 JOIN 膨胀，严格拆分已知用量与 `NULL` 用量缺失、`outboundOutcomeUnknownTasks`、`preOutboundSuppressedTasks` 与 `postGenerationInvalidatedOrRejectedTasks`，Top 20 异常买家要求 `anomalyScore > 0` 且默认不含脱敏邮箱（`includeMaskedEmail=true` 显式 opt-in）；同步 `routesPolicy.ts` 与 `monexus-api-openapi.json`。
  - **前端全量实施（§§7.1–7.3）**：
    - **买家侧（§7.1）**：桌面顶栏与移动抽屉常驻「客服消息」快捷入口与总未读角标（切号同步清零 `P0-15`）；`/support` 双频道 Tab（售前 + 售后/平台工单）；PDP（桌面/平板/移动）与店铺页按资格展示「售前咨询」（桌面抽屉、移动全屏 `/pre-sales/:conversationNo`），商品切换显式确认卡（禁自动切），纯文本无附件，隐私 v1.2 告知与防粘贴敏感凭据提醒（绝不默认注入 `aiDisclosureVersion`，AI 关闭后保留历史 AI 徽章），顶部与 AI 回复下方显式「转人工客服」，`?afterMessageId=` 增量收敛 + 前台降级轮询 + 单调 `/read` 游标；`SupportNewPage` / `SupportTicketPage` 同步接入 B1 告知、转人工与同步。
    - **商家与客服侧（§7.2）**：`/merchant-support` 升级为售前 + 售后双通道接待台（未读角标、员工只读摘要、认领/店主 `takeover:true` 确认弹窗/释放、AI 引用知识版本与条目展示、`?afterMessageId=` 增量刷新 + 前台降级轮询 + `/read`，保留全部 `P1-R2-01` 撤权代际守卫）；新增店主专属 `/merchant/customer-service`（`MerchantShell` 纳入 `HISTORICAL_TABS`：`suspended` 店主严格仅请求 `/orders` + `/entitlements`，零 `/config`/`/plans`/`/quota-ledger` 请求；`active` 店主涵盖 `consumptionHealth` 预警、幂等键保活 + `PRICE_CHANGED`/`CHECKOUT_CHANGED` 换新键显式重确认、Tier 0–1 最小 4 项与 FAQ 关键词/同义问法/结构化断言、免费 AI 起草、3 类预览逐条勾选确认且改草稿即刻失效、条款发布、频道开关、一键急停 AI 与版本回滚）。
    - **管理端（§7.3）**：新增 `/admin`「付费客服」Tab（同步 `AdminNav`、`adminAccess.ts`、`admin-navigation.json` `1.3.0` 与 `AdminPage.access.test.tsx`，严格权限隔离——只读管理员零请求 `/admin/ai/config` 或 `/admin/config`）：开放三态开关/试点白名单/三域熔断与 MFA 复位、套餐版本 CRUD/启停、订单/权益/额度审计与双向互斥退款调整/停服补偿、成本归因（凸显 `NULL` 用量与外呼未知任务）与 Top 20 异常买家观测；扩展 `AdminAiSettingsPanel`（`customerServiceAiEnabled`/`ReasoningMode`/`Audience` + `aiOutboundHardDisabled` 提示）、`adminConfigMeta.ts` & `AdminConfigPanel.tsx`（22 项可编 CS AI 参数 + 跨字段校验，严格排除 3 项受保护开放开关）、以及 `AdminSupportPanel`（`?afterMessageId=` 增量刷新 + 前台降级轮询 + `support.read` 兼容 `/read` 游标）。
  - **本地验证记录（M4 完整验收）**：
    - `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build` & `npm run build`（2680 modules）& `npm run lint`（0 errors, 63 warnings <= 65）：PASS（exit 0）。
    - `npm run test:architecture` & `npm run check:architecture` & `npm run check:migrations` & `openspec validate add-paid-customer-service-v1 --strict --no-interactive`：PASS（exit 0）。
    - 后端 13 套 §8.1 集成与契约测试（`customer-service-m4-readonly`、`routesPolicy`、`openapi-contract`、`customer-service-billing`、`merchant-customer-service-config`、`pre-sales-conversations`、`support-after-sales-ai`、`customer-service-ai-runtime`、`support-merchant-conversations`、`support-tickets`、`dispute-resume`、`order-dispute-timers`、`wallet-dual-bucket`）：**13/13 文件，125/125 用例 PASS（exit 0）**。
    - 前端全量单测 `npm test`（含新增 `PreSalesAndBuyerSync.test.tsx`、`MerchantCustomerServicePage.test.tsx`、`AdminCustomerServicePanel.test.tsx` 及 `tailwindVarOpacity.test.ts`）：**308/308 文件，2,674/2,674 用例 PASS（exit 0）**。
    - 跨端 E2E `e2e/paid-customer-service.spec.ts`（真实 `runMerchantCsPreviewSuite` + 真实 `runCsAiWorkerOnce` 目标任务与额度扣减 + 商家认领回复 + `P0-15` 买家 A→B 延迟响应零泄露）：**PASS（36.0s，exit 0）**；既有 `support-tickets.spec.ts` + `support-merchant-conversations.spec.ts` **2/2 PASS**。
    - 真实 SSE 套件 `playwright.notification-realtime.config.ts`（含新增 `cs.sync` 认领/释放零普通通知实时更新 DOM 用例）：**11/11 PASS（1.1m，exit 0）**。
    - 未运行项：`§8.5` 生产真实模型 `--live` 评测与生产 Compose/Staging 演练（按规格留待 M4 合入后由 Owner 逐级审批推进）。
  - **Phase 3 (M4) Round 1 审查与 Round 2 全量 14 项修复记录（2026-12-21）**：
    - 固定 Astra review 线 Round 1（run 66，`b4d92445..2c1e0ac2`）：`REQUEST_CHANGES`（**0 P0 / 9 P1 / 5 P2 / 0 P3**）。
    - Round 2 全部 14 项根因修复与回归测试：
      - **`P1-01`（订单 DTO 真实字段对齐）**：`src/api/customerService.ts` 将 `CsPurchaseOrderSummary` 与 `CsEntitlementSummary` 完整对齐后端真实 HTTP 序列化（`planCode`/`planType`/`planVersion`/`durationDays`/`includedReplies`/`pricePoints`/`adjustmentDecidedAt`/`adjustmentReason` 等），同步修复 `CsBillingAuditTab.tsx` 退款调整与停服补偿按钮启停条件（与 `adjustments.ts` 一次性决定/非全退/权益状态校验对齐）及 `MerchantCsBillingTab.tsx` 订单展示。
      - **`P1-02`（未知结果幂等键跨弹窗持久化）**：`MerchantCsBillingTab.tsx` 按 `sessionKey + merchantId + plan/version/price/override` 持久化未知结果（网络超时/408/5xx）幂等键至 `sessionStorage`，关闭弹窗后重开同一套餐自动复用原 `Idempotency-Key` 并展示「刷新订单对账」横幅；确定性 4xx 释放旧键，`PRICE_CHANGED`/`CHECKOUT_CHANGED` 刷新套餐并换发新键显式重确认。
      - **`P1-03`（`active -> suspended` 停权实时关窗）**：`MerchantCsBillingTab.tsx` 监听 `readOnly` 同步关闭已打开的结算弹窗、失效在途回调并在 `openCheckout`/`executeCheckout` 内双重校验 `readOnly || isMerchantReadOnly(useAuthStore.getState().user)`。
      - **`P1-04`（预览商品切换与异步乱序守卫）**：`MerchantCsKnowledgeTab.tsx` 将 `previewProductId` 纳入指纹键并引入 `previewGenRef` + `previewContextDirty` 守卫，切换测试商品/改草稿/新预览即刻作废在途 `preview`/`confirm` 响应，禁止切商品后静默回退旧 `latestMatchingPreviewPass`。
      - **`P1-05`（发布法务条款链接与三元绑定）**：`MerchantCsKnowledgeTab.tsx` 对齐 `legal/documents.ts` 展示 `《隐私政策》`（`/privacy` 外链）与版本 `v{requiredLegalConsentVersion}`，并将同意状态绑定到 `draftHash|confirmedPreviewPass.id|requiredLegalConsentVersion`，任何变更自动重置勾选。
      - **`P1-06`（延迟 POST 与 `cs.sync` 单调合流）**：`PreSalesChatPanel.tsx` 引入 `mergePreSalesDetail`，所有 `loadDetail`/`handleSend`/`handleSwitchProduct`/`handleHandoff`/`handleClose` 统一按 `id` 并集合并消息并保留更新的头部状态（`receptionStatus`/`lastActivityAt`/`buyerMessageEpoch`/终态 `closed`），检测到过期响应时自动触发一次增量同步。
      - **`P1-07`（E2E helper 隔离与防误伤加固）**：`server/scripts/e2e-paid-cs-helper.ts` 启动前复用 `ALLOWED_E2E_DATABASE_PATHNAMES` + `NODE_ENV=test` 硬拒非白名单库；payload 严格改走 `stdin`（禁 CLI argv）；每次运行创建独立临时买家 A/B 并在 `finally` 完整恢复 `MerchantCsConfig`/试点/套餐/配置；`run-worker-target` 在短事务内仅按 `WHERE id = targetTaskId` 原子认领执行，零碰其他会话任务。
      - **`P1-08`（同页 SPA 跨账号零泄漏 E2E）**：`e2e/paid-customer-service.spec.ts` 移除破坏运行时的 `loginAs`/`page.goto`，通过顶栏头像菜单退出、SPA 登录买家 B 并点击导航进入 `/support`，以 `window.__CS_P015_RUNTIME_ID` 证明全程同一 React 运行时存活，待中毒响应真正送达后再断言零泄漏。
      - **`P1-09`（实时 SSE 双向零普通通知证明）**：`e2e/notification-realtime.spec.ts` 在 `claim` 前、`claim` 后与 `release` 后分别拉取买家与商家双端 `GET /api/notifications?limit=50`，断言双端通知 ID 集合完全一致且铃铛角标不变。
      - **`P2-01`（未挂载/长列表 `/read` 游标守卫）**：`PreSalesChatPanel.tsx` 在 `scrollRef.current === null` 时绝不推进 `/read`，改为提交后 `useEffect` + `visibilitychange` 按真实滚动位置判定。
      - **`P2-02`（可观测日限额与分钟频控拆分）**：`server/src/modules/customerServiceBilling/observability.ts`、OpenAPI、`src/api/customerService.ts` 与 `CsObservabilityTab.tsx` 将 `dailyLimitHits`（`buyer_daily_limit_exceeded`）与 `rateLimitHits`（`superseded_after_sales_rate_limited`）拆列展示并补充 `anomalyRule.coverageNote` 口径说明。
      - **`P2-03`（账单/审计/试点商家分页）**：新增 `SimplePagination.tsx`，为商家订单/权益/额度流水、管理员订单/权益/额度流水及试点商家列表补齐翻页控件与筛选变更回第 1 页逻辑。
      - **`P2-04`（管理员 Tab 请求序守卫）**：`CsBillingAuditTab.tsx`、`CsRolloutAndCircuitsTab.tsx`、`CsObservabilityTab.tsx` 与 `CsPlansTab.tsx` 统一接入 `reqSeqRef` + `mountedRef` 乱序防护。
      - **`P2-05`（`SupportNewPage` 提交代际守卫）**：`src/pages/SupportNewPage.tsx` 为提交流程接入 `visitGenRef`/会话/订单/卸载四重守卫，覆盖成功跳转、409 冲突跳转、错误提示与 `finally`。
    - **Round 2 本地全量验证记录（exit 0）**：
      - `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build`、`npm run build`（2681 modules）、`npm run lint`（0 errors, 63 warnings）、`npm run test:architecture`（23/23）、`npm run check:architecture`、`npm run check:migrations`（2/2）、`openspec validate add-paid-customer-service-v1 --strict --no-interactive`、`git diff --check`：全绿 PASS。
      - 5 个受影响后端测试套件（`customer-service-m4-readonly`、`openapi-contract`、`routesPolicy`、`customer-service-billing`、`merchant-customer-service-config`）：全绿 PASS。
      - 前端全量单测 `npm test`（含新增 `SupportNewPage.test.tsx` 及扩充的 3 组 CS 组件回归）：**309/309 文件，2,680/2,680 用例 PASS**。
      - `P1-07` 非白名单库拦截校验（`monexus_prod` 立即拒绝退出）、跨端 E2E `e2e/paid-customer-service.spec.ts`（**1/1 PASS，35.4s**）、全量实时 SSE E2E `playwright.notification-realtime.config.ts`（**11/11 PASS，1.5m**）。
  - **Phase 3 (M4) Round 2 审查与 Round 3 全部 8 项边界修复记录（2026-12-21）**：
    - 固定 Astra review 线 Round 2（run 67，`2c1e0ac2..56845394`）：`REQUEST_CHANGES`（**0 P0 / 3 P1 / 5 P2 / 0 P3**；Round 1 11 项主问题正式关闭）。
    - Round 3 全部 8 项根因修复与实测回归：
      - **`P1-R2-01`（重载可恢复幂等键与试用升级状态变更重放）**：`MerchantCsBillingTab.tsx` 持久化桶键改用稳定持久化身份 `userId + sessionId + merchantId`（剔除页面重载归零的 `authEpoch`，仅将 `authEpoch` 保留于运行时异步所有权校验），并将意图索引去耦 `confirmOverrideTrial`、而在记录内保留原 `confirmOverrideTrial`，确保页面刷新（`authEpoch: 1→0`）且服务端试用升级已提交（`activePlanType: 'trial'→'paid'`）时仍精准复用原 `Idempotency-Key` 与原载荷重放。
      - **`P1-R2-02`（429/401/传输及代理错误保留原幂等键）**：`MerchantCsBillingTab.tsx` 改用 `isDeterministicControllerRejection` 白名单：仅当购买控制器返回带结构化 `error.message` 的确定性 4xx（非 401/408/429，经服务端重放优先校验数学证明未扣款）时才释放原键；超时、408、429、401、5xx 及非 JSON 代理错一律保留原键。
      - **`P1-R2-03`（配置刷新绝不清除显式切商品失效态）**：`MerchantCsKnowledgeTab.tsx` 在 `load()`、`markDraftEdited`、`handleDraftAssist` 与 `handleSaveDraft` 中均不再清零 `previewContextDirty`，仅当针对当前所选商品成功跑完新预览后才解除；刷新配置绝不复活旧商品的 `latestMatchingPreviewPass`。
      - **`P2-R2-01`（E2E 每轮独立临时商家 + 强制断言真实领试用）**：`server/scripts/e2e-paid-cs-helper.ts` 每轮创建独立临时商家/店主/买家 A/B，零修改 `merchant@moyuan.net`；`e2e/paid-customer-service.spec.ts` 移除条件跳过，无条件断言 `buyTrialBtn` 可点击、`POST /trial` 201 及新订单 `orderNo`/`planCode` 真实落表，并经同库连续两轮实测验证全隔离通过。
      - **`P2-R2-02`（写后刷新使用最新筛选条件）**：`CsRolloutAndCircuitsTab.tsx`、`CsBillingAuditTab.tsx`、`CsPlansTab.tsx` 与 `MerchantCsBillingTab.tsx` 统一引入 `latestLoadRef` 并在写操作完成后触发最新筛选/页码对应的 `load()`，杜绝旧闭包覆盖新搜索结果。
      - **`P2-R2-03`（切离停服退款清空并剔除 `outageEventId`）**：`CsBillingAuditTab.tsx` 在切换 `reasonCategory !== 'outage_refund'` 时清空 `refundOutageEventId`，并在请求序列化层双重守卫仅 `outage_refund` 携带 `outageEventId`。
      - **`P2-R2-04`（缺权益禁用停服补偿）**：`CsBillingAuditTab.tsx` 明确要求 `o.entitlement !== null` 且状态为 `active`/`scheduled` 才启用停服补偿，并补齐异常原因 `title` 提示。
      - **`P2-R2-05`（纯 React 更新器 + 可靠补偿增量同步）**：`PreSalesChatPanel.tsx` 在 `setDetailState` 外部基于同步更新的 `detailRef.current` 判定过期快照并返回 `hadNewerLocalState`，保持函数式更新器 100% 纯净并确保第 3 次补偿同步稳定触发。
    - **Round 3 本地全量验证记录（exit 0）**：
      - `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build`、`npm run build`（2681 modules）、`npm run lint`（0 errors, 63 warnings <= 65）、`npm run test:architecture`（23/23）、`npm run check:architecture`、`npm run check:migrations`（2/2）、`openspec validate add-paid-customer-service-v1 --strict --no-interactive`、`git diff --check`：全绿 PASS。
      - 前端全量单测 `npm test`（新增全部 8 项 Round 2 边界回归用例）：**309/309 文件，2,682/2,682 用例 PASS**。
      - 同库连续两轮跨端 E2E `e2e/paid-customer-service.spec.ts`（**第 1 轮 36.7s PASS + 第 2 轮 37.1s PASS**）与全量实时 SSE E2E `playwright.notification-realtime.config.ts`（**11/11 PASS，1.0m**）。
  - **Phase 3 (M4) Round 3 审查与 Owner 授权 Round 4 单项修复（`P1-R3-01`，2026-12-21）**：
    - 固定 Astra review 线 Round 3（run 68，`56845394..65ddd6ab`）：`REQUEST_CHANGES`（**0 P0 / 1 P1 / 0 P2 / 0 P3**；7/8 项正式关闭，仅剩 `P1-R3-01`）。Owner 授权第 4 轮修完该 1 项 P1 至 Astra `APPROVE` 后开带 `run-e2e` 标签的 M4 PR，待 CI（含 E2E 与 Frontend typecheck）全绿汇报。
    - `P1-R3-01` 根因修复（[MerchantCsBillingTab.tsx](src/components/merchant/MerchantCsBillingTab.tsx)）：彻底移除脆弱的 `isDeterministicControllerRejection` 4xx 启发式判断；仅 2xx 成功、经服务端 Step-2 重放优先校验明确证明原键未提交的 `PRICE_CHANGED`/`CHECKOUT_CHANGED`、或人工核对后显式清除才可释放未决 `Idempotency-Key`。遇到结构化 `403`/`401`/`408`/`429`/`5xx`/网络异常一律保留原键；遇到 `409 IDEMPOTENCY_KEY_REUSED` 立即持久化 `reconciliationRequired: true`、禁用确认按钮并引导「刷新订单对账」，跨关窗与页面重载均禁止自动换键重购；在 `MerchantCustomerServicePage.test.tsx` 补齐 `timeout → 403 → retry` 与 `timeout → IDEMPOTENCY_KEY_REUSED`（含重载保持锁定）回归测试。
    - 固定 Astra review 线 Round 4（run 69，`65ddd6ab..6bbdc40d`）：裁决 **`APPROVE`（0 P0 / 0 P1 / 0 P2 / 0 P3）**；本地全量回归 `npm test`（309/309 文件，2,683/2,683 用例）+ 双端构建 + 架构/迁移/OpenSpec 校验 + 跨端及实时 SSE E2E 全绿，已开设 PR #500（`https://github.com/amo0114/MoNexus/pull/500`，带 `run-e2e` 标签）。
  - **PR #500 CI E2E 孤立未签名 Token 夹具增量修复（2026-12-21）**：
    - 首轮带 `run-e2e` 的 CI（run `50774577207` on `6bbdc40d`）18/21 全绿（`Backend 1–6`、`Frontend typecheck and build`、`Notification realtime Playwright E2E`、`Catalog-ops integration Playwright E2E`、`Real Redis and object storage`、`CodeQL` 全绿），仅 2 处既有使用未签名 UI mock token 的孤立 E2E 夹具因未 stub M4 新增只读角标/入口接口失败：`e2e/product-gallery-interactions.spec.ts`（严格 allowlist 抛 `Unmocked gallery API request: GET /api/support/unread-summary`，同页亦请求 `/api/pre-sales/entry`）与 `e2e/m3-identity-security-hardening.spec.ts`（未 stub `/api/support/unread-summary` 导致未签名 token 打到真实后端返 401 并触发登出重定向）。
    - 仅调整 4 份未签名 mock token E2E 测试夹具（零改动任何生产代码）：为 `e2e/product-gallery-interactions.spec.ts`（两处路由拦截均补 `/api/support/unread-summary` 与 `/api/pre-sales/entry`）、`e2e/m3-identity-security-hardening.spec.ts`、`e2e/admin-grouped-nav.spec.ts` 与 `e2e/registration-abuse-prevention.spec.ts` 补齐只读 `/api/support/unread-summary` mock 响应。
    - 本地实测：4 套 E2E 全量 **33/33 PASS（45.7s）**，`npm run lint`（0 errors, 63 warnings）、`npm run check:architecture`、`git diff --check` 全部 exit 0。
  - **下一步**：提交推送至 PR #500，完成固定 Astra review 线增量复核与 GitHub Actions `CI OK`（含三类 E2E 与 `Frontend typecheck and build`）全绿验收后汇总汇报 Owner 决定合入 `develop`（不自行合并、不部署）。

---

## 终态记录（已合入并部署）

- **状态**：V1 阶段全部规格与工程实现（M1–M4 及配套体验收口）已完成、已获独立审查通过并合入 `develop`，随版本发布部署上线。
- **合入与发布记录**：规划/增补及分阶段实施 PR #491（`3f90c272`）、#492（`b9aa3edf`）、M1 #493（`95f2b404`）、Phase 0 #497（`813a1cc1`）、M2 #498（`94f1abbf`）、M3 #499（`b4d92445`）、M4 #500（`8305194a`）及 UI 体验打磨 #501（`38f15ffb`）均已合入 `develop`，并随 release PR #508（`2b977341`）发布至 `master`。
- **后续演进**：移动端售前聊天键盘态适配、消息真实发送态与商品详情页入口加载稳定等增量优化已独立归入新变更 `openspec/changes/fix-presales-mobile-keyboard-and-chat-ux/` 跟踪；本 V1 变更交接关闭。
