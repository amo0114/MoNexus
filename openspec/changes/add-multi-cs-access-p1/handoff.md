# Handoff: add-multi-cs-access-p1

- Spec / 契约: `openspec/changes/add-multi-cs-access-p1/`（`proposal.md`、`design.md`、`specs/*`、`tasks.md` — R6 获批版）
- 方案评审线: `[多客服 P1+P2 方案线 (Astra)](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Af71e2e8a-bd9e-40a6-abe0-fdf9f994c376%3Adelegate-task%3A20a654ed-945d-43b5-8176-0c4dd832df3a)`（R6 `APPROVE`）
- 代码审查线: `[多客服 P1+P2 审查线 (Astra)](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Af71e2e8a-bd9e-40a6-abe0-fdf9f994c376%3Adelegate-task%3Amulti-cs-p1-code-review-r1)`（R7 `APPROVE` @ `8adae255`；补提极小前端 CI 修复增量进入 R8 快速终审同步至最新 HEAD）
- 写入负责人: gemini-4-neon (xhigh)（更新时间 2026-12-26）
- 分支 / worktree: `feat/multi-cs-p1` / `/root/projects/worktrees/feat-multi-cs-p1`
- Base: `origin/develop@49e4f931bd2c2712ffbb4de9e3db89e60a32fdae`
- 隔离资源: 独立临时 PostgreSQL 16.15 测试库 `monexus_test_multi_cs_p1`（仅用于本 worktree 串行验证）

## 已完成（附证据）
- **OpenSpec R6 终审通过**：Astra 方案线 R6 给出 `APPROVE`，独立 P1 售后 2D 可视区门禁确认另立独立 `fix/` PR。
- **P1 初始实施（commit `5a912728`）**：完成数据库 Schema、6 个迁移、4 档可移植备份兼容、纯策略层 `csAccessPolicy.ts`、值班双重 CAS、共享开关与不可变审计、通知显式方向过滤、前端公共组件抽取与撤权清缓存。
- **R1 审查闭环（全部 4 项 P0、8 项 P1、2 项 P2、1 项 P3）**：
  - **P0-01**：`MerchantSupportPage` `loadSelf()` 在 `sharedReadRevoked || tenureChanged || merchantChanged` 时同步推进代次并清空列表/未读/汇总；`ConversationSheet` 与 `MerchantPreSalesSheet` 在渲染期同步递增 `policyRevocationGen` 刷新 `sheetScope`，立即卸载旧消息正文、附件 Blob URL 与草稿，`merchantCsAccess.ts` 二次兜底拒绝过期的 `shared_readonly` 快照；补齐后台 GET 失败、迟到 GET、迟到 mutation 与 `revokeObjectURL` 组件测试。
  - **P0-02**：在 `csAccessPolicy.ts` 实现与 `evaluateLogicalPeriodGroup` 一一对应的 `isPreSalesPeriodGroupLogicallyClosed` 与 `buildPreSalesLogicallyClosedSql(dbNow)`，将售前逻辑到期纳入 `listMerchantPreSales`（分页/总数/视图过滤）、`getMerchantUnreadSummary`、`notifications/service.ts` SQL 及 `canReceiveSupportRealtimeNotification`（`RepeatableRead` 单快照），并补齐 `graceCloseCron` 未运行时的跨 5 入口后端集成测试。
  - **P0-03**：`InvalidationScheduler` 对 `notifications.cs_access` 立即无阻塞派发全部订阅者（保留普通主题的 `inflight + dirty` 合并），经真实 `InvalidationScheduler` 回归测试验证。
  - **P0-04**：`listForMember`、`listMerchantPreSales`、`getMerchantUnreadSummary` 全部进入事务持 Slot 1 SH + Slot 3.5 SH（`merchant-staff` + `Merchant`）+ 成员重验 + Slot 4 SH（`MerchantCsConfig`）线性化授权；通知 SQL 同语句联表核验 `MerchantStaff` + `MerchantCsConfig`，实时通知判定包入 `RepeatableRead` 单快照。
  - **P1-01**：迁移 1a 三条既有表 epoch `CHECK` 改为 `NOT VALID`，移至迁移 1b `VALIDATE CONSTRAINT` 独立非阻塞校验（新分支未应用迁移，已通过 `check:migrations` 与 9 条 `convalidated=true` 校验）。
  - **P1-02**：双通道 `markReadSchema` 保留原始未 `trim` 的 `publicReceiptEpoch`，事务内严格非空精确匹配；未传目标/空值/失配均仅推进个人游标并返回 `publicReceiptMessageId: null`；前端移除 `!hasServerAccess` 放行条件，要求显式服务端 `publicReceiptEpoch` 后才启动 dwell。
  - **P1-03**：`ConversationSheet` 显式保留接管公开回复意图（`takeover ? false : ...`），服务端 Zod 与服务层双重拒绝 `internal: true && takeover: true`（400）。
  - **P1-04**：`resolveAsMember` 严格执行 5d（非空公开附言撞他人认领 → `409 ALREADY_CLAIMED`）早于 5g（`canResolve` → `403 CONVERSATION_ACTION_FORBIDDEN`）；新增 `stateConflict()` 统一商家工作台状态冲突返回 `409 STATE_CONFLICT`。
  - **P1-05**：`replyAsMember` 写事务内精确重放分支校验 `!access.canReadFullText → 404`（并在 pre-commit 异常回收上传对象），授权精确重放锁内序列化并通过 `discardUnrecorded` 回收重复上传对象；补齐上传后失权并发重放与对象计数断言。
  - **P1-06**：使用真实 `hashtextextended('merchant-staff:<id>', 0)` + 独立 `pg.Client` 观测 `pg_locks`/`pg_blocking_pids`，分批 ≤3 路（防低核 CI 连接池饿死）完成售后+售前 10 个读/列表/未读入口正向阻塞屏障、`PUT /settings/shared-read` 反向阻塞屏障，及 `storage.getObjectStream` 暂停期间 Slot 3.5 EX 无锁证明。
  - **P1-07**：修复 `markAsRead(userId, notifId)` 参数顺序并验证撤权前可正常已读；补齐 `removeStaff` 与买家 `/withdraw`、管理员 `close`、`closeStaleResolvedTickets` 双向 PG 行锁并发屏障（含 `pg_blocking_pids` 递归闭包观测 tuple 链式排队）；补齐 `active v1` 复聘、缺行 `v0` 复聘+自动认领保护、旧任职期无法释放新任职期会话，及 Slot 4.5 自动认领 vs 批量退出并发测试。
  - **P1-08**：修正 `cs-m1-migrations-and-backup.test.ts` 中 4 条精确并发索引名，补齐全量 P1 v3 恢复、M1/pre-P1 恢复后迁移前清理校验、3 枚触发器绑定与 9 条 `convalidated=true` 约束断言，并构造迁移前已离任复聘业务数据验证 1b 回填将旧关闭工单 `assigneeStaffId` 置 `NULL` 而保留当前有效分派与认领。
  - **P2-01 & P2-02**：修复 `AnnouncementCenter` 与 `NotificationsPage` 最新有效请求结束 loading 与权威刷新失败可重试提示；`appStore.refreshNotificationUnread({ force: true })` 在 `notifications.cs_access` 时作废在途旧计数并防止迟到响应回写。
  - **P3-01**：对齐 `e2e/paid-customer-service.spec.ts` 4 处 `viewerAccess` 模拟为 `owner_handler`、`sharedReadEnabled: false`、真实 epoch 格式并加 `satisfies ViewerAccess` 类型约束。
- **R2 复审增量收口**：
  - 修复 `NotificationsPage.tsx` 两条竞态：追踪 `activeForegroundLoadRef` 与 `authoritativeRefreshPendingRef`，确保 `notifications.cs_access` 之后普通 `notifications` 刷新维持权威替换语义且在无在途前台加载时终止 loading 并呈现可重试错误；`all.visible` 在 `'all' | 'support'` 下无条件走权威刷新并作废迟到的首次加载。
  - `AnnouncementCenter.tsx` 与 `useNavBadgeSync.ts` 在 `all.visible` 同步带 `{ force: true }` 刷未读计数。
  - 新增真实 `InvalidationScheduler` 回归测试 `src/pages/NotificationsPage.csAccess.test.tsx`，并修正 `NotificationsPage.test.tsx` 第 331 行构造参数。
  - 修正 `e2e/paid-customer-service.spec.ts` 售后店主 `publicReceiptEpoch` 为 `unclaimed:owner:<id>:0`（与 `csAccessPolicy.ts:380` 一致）。
  - 在 `multi-cs-p1-access-and-duty.test.ts` 恢复 R1 中旧版 `revokeStaff` 关闭工单复聘隔离、`removeStaff` 直接清空已关闭工单 `lastHandled*`，以及双通道同时批量释放（`releasedPreSalesCount: 1` + `releasedAfterSalesCount: 2`）断言。
- **R3 复审边缘收口**：
  - `MerchantSupportPage.tsx`、`MerchantPreSalesSheet.tsx`、`merchantCsAccess.ts` 引入 `strictPolicyConfirmGen` 与 `viewerAccess?.canReadFullText` 渲染门禁，覆盖初始 `/self` 曾为过期 `false` 时打开短暂放开的 `shared_readonly` 会话后 `/self` 再次确认 `false` 的同步清空与附件 Blob 回收（不干扰本人 `handler` 会话）。
  - `NotificationsPage.tsx` 在 `all.visible` + `filter === 'all'` 下通过 `preserveNonSupportHistory: true` 保留已翻页的非客服历史与分页游标（满足 `SPEC-NOTIFY-RT-001 T-FE-003`），同时仍裁剪所有缓存 `support` 行并作废在途首次/追加加载。
  - 在 `MerchantCsP1.test.tsx` 与 `NotificationsPage.csAccess.test.tsx` 补充两条对应回归测试。
- **R4 复审闭环（commit `493d4fc8`，1 P0 + 2 P1）**：
  - **[P0]** `MerchantSupportPage.tsx` 与 `MerchantPreSalesSheet.tsx` 在请求发起时捕获 `strictPolicyConfirmGenRef.current`，对售后/售前列表、详情与 mutation 响应在提交前拒绝跨严格确认代次的 `shared_readonly` 快照（保留合法本人 `handler` 会话），且 `allowFreshServerDetail` 仅当 `strictPolicyConfirmGen` 精确匹配时才放行；补齐 4 条双通道在途列表/详情回归用例。
  - **[P1]** `NotificationsPage.tsx` 引入 `prunedSupportIdsRef`，当 `all.visible` 在 `filter === 'all'` 裁剪了页 2+ 的 `support` 通知（`id < firstPageCutoff`）时，在保留非客服历史的同时将 `nextCursor` / `hasMore` 重置至新首页游标边界，确保合法历史客服通知仍可通过「加载更多」按 ID 去重恢复；补齐对应回归测试。
  - **[P1]** `multi-cs-p1-access-and-duty.test.ts` 在旧版 `revokeStaff` 模拟前补齐双通道（售后带附件 `t4Claim` 与售前 `ps4Claim`）实际认领+关闭（未分派）与分派+撤回（`t4Assign`），验证离任前 200 可访问、旧锚点非空留库，以及复聘后详情/附件 404 与通知隔离。
- **R5 复审闭环（commit `9d6679e4`，1 P1 + 1 P2，零 P0）**：
  - **[P1]** `src/utils/notificationMerge.ts` 的 `appendUniqueNotifications` 按服务端 `id` 降序去重合并，确保游标回退后重新加载的页 2+ 同订单客服回复（如 ID 100）始终位于旧订单通知（如 ID 99）之前，`groupNotificationsByOrder` 保留最新客服回复为主卡片并正确导航 `/support/T88`；补齐 `notificationMerge.test.ts` 与真实调度器/路由回归测试 `NotificationsPage.csAccess.test.tsx`。
  - **[P2]** `MerchantSupportPage.tsx` 与 `MerchantPreSalesSheet.tsx` 在拒绝跨代次 `shared_readonly` 快照后的自动重拉，以及无有效快照时被撤权/后台同步触发的重拉失败路径上，均退出加载骨架并展示可重试的 `<ErrorState>`（保留已有合法快照时的后台静默刷新语义），同时修复严格模式二次确认清除已缓存 `shared_readonly` 列表时同步重置 `committedListSeqRef` / `preSalesCommittedSeqRef` 并以 `activeListRequestsRef` / `activePreSalesRequestsRef` 避免并发列表请求耗尽后停留骨架；补齐 6 条双通道列表/详情回归用例。
- **R6 复审闭环与 R7 `APPROVE`（commit `8adae255`）**：
  - **[P2]** `src/utils/notificationMerge.ts` 的 `appendUniqueNotifications` 在保留按服务端 `id` 降序合并的同时恢复既有「`history` 优先」去重语义（`if (!byId.has(item.id))`），防止重叠在途的分页响应在 `markAllAsRead` / `markAsRead` 成功后将已确认的 `read` 状态回退为 `unread`；在 `notificationMerge.test.ts` 与 `NotificationsPage.csAccess.test.tsx` 补齐并发回归测试。Astra R7 给出 **`APPROVE`**。
- **前端 CI 专项收口**：
  - 消除本次改动在 `MerchantSupportPage.tsx` 与 `MerchantPreSalesSheet.tsx` 引入的 5 条 `react-hooks/exhaustive-deps` 告警，使 `npm run lint` 回到 64 条告警（`<= 65` 预算，零新增告警）。
  - 修复 `AnnouncementCenter.tsx` 在必读公告确认完毕（`forceAnnouncementTab: true -> false`）且存在未读消息时自动切换回 `messages` 标签页（满足 `AC-RT-026`），并在 `AnnouncementCenter.test.tsx` 补齐回归用例。

## 待完成
- 固定 Astra 审查线增量复核最新 HEAD SHA 至 `APPROVE`
- 核对全量 CI（含 E2E）逐项至 `CI OK`
- 停下等待 Owner 批准合入 `develop`（不自行合并/发版/部署）

## 待 Owner 后续知悉（非阻塞）
1. **独立 P1（售后工单页 `aiDisclosureVersion` 缺 2D 可视区门禁）**：与 Astra 一致确认不纳入本 PR，另立小 `fix/` PR 同步修复 `SupportTicketPage.tsx` 与 `SupportNewPage.tsx`。
2. **隐私政策法律文本（`privacy` v1.3）**：未改 `privacy` 版本与 AI 告知 v1.2 文案，已在店主开关处提供平台隐私/审计责任告知与二次确认；若后续需补充条款，另起 `privacy` v1.4 变更。

## 验证记录（最新全量结果）
| 命令 | 结果（exit code） | 说明 |
|---|---|---|
| `DATABASE_URL="$TEST_DATABASE_URL" npm --prefix server run db:migrate:deploy` | 0 | 全新空库 PG 16.15 全量 173 个迁移部署通过（后端代码自 `493d4fc8` 未改动） |
| `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build` | 0 | 后端 `tsc` + `check:build` 通过 |
| `npm run lint` | 0 | 0 errors / 64 warnings（`<= 65` 预算，零新增告警） |
| `npm run build` | 0 | 前端 `tsc -b && vite build` 通过 |
| `npm run test:architecture && npm run check:architecture && npm run check:migrations` | 0 | 23/23 架构测试、架构与 OpenAPI 检查、2/2 迁移安全测试与静态检查全通过 |
| `openspec validate add-multi-cs-access-p1 --strict && git diff --check origin/develop` | 0 | OpenSpec 严格校验与空白检查通过 |
| `npm test` | 0 | 329/329 前端测试文件、3,010/3,010 用例全通过（含 `AnnouncementCenter.test.tsx` 7/7、`NotificationsPage.csAccess.test.tsx` 6/6、`MerchantCsP1.test.tsx` 21/21） |
| `cs-m1-migrations-and-backup.test.ts` | 0 | 4/4 通过（`493d4fc8` 验证，后端无改动） |
| 12 套后端客服/工单/通知集成测试（`multi-cs-p1-access-and-duty`、`cs-read-receipts`、`pre-sales-conversations`、`support-merchant-conversations`、`cs-im-list-backend`、`cs-m1-review-fixes`、`cs-realtime-and-auth`、`cs-unified-inbox`、`support-after-sales-ai`、`support-tickets`、`notification-expiry`、`notification-remediation-concurrency`） | 0 | 12/12 文件、79/79 用例全通过（`493d4fc8` 验证，后端无改动） |

## 未运行 / 无法验证
- 完整 Playwright E2E 与后端全量 6 分片交由 GitHub Actions CI（携带 `run-e2e` 标签）验证并逐项核对至 `CI OK`。

## 下一步
- 等待最新 HEAD 的 Astra 增量复核 `APPROVE` 与全量 CI `CI OK`，然后停下等待 Owner 批准合入 `develop`。
