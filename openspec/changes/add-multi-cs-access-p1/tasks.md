# Tasks: 多客服 P1（同店共享开关、权限收紧、人工认领/释放与 PG 值班状态）

## 1. 方案评审与 OpenSpec 冻结
- [x] 1.1 完成基线代码核查与旧 handler 权限遗漏清单，完成 Astra 方案线 R1–R5 评审（确认独立 P1 售后 2D 可视区门禁单立小 `fix/` PR）。
- [x] 1.2 修订 OpenSpec R6 闭环 Astra R5 最后 3 项发现（售前/售后拆分为两枚独立触发器函数、触发器分支 4 覆盖旧版释放 `resolved + human_active` 工单、`releaseActiveClaims: true` 强制 `expectedTenureKey` + `expectedVersion` 双重 CAS 并统一 `nextVersion = (row?.version ?? 0) + 1`），通过 `openspec validate --strict` 并交固定 Astra 方案线复审至 `APPROVE`。

## 2. 数据库 Schema、6 步分事务迁移与 4 类归档备份兼容
- [x] 2.1 更新 `server/prisma/schema.prisma`：`MerchantCsConfig` 新增 3 列及反向 relation；新增 `MerchantCsPolicyAudit`（结构化 `reasonCode`、`previousClaimantUserId`、`nextClaimantUserId`、反向 relation）；新增 `MerchantCsDutyState`（含 `staffId` 任职期外键）；`PreSalesConversation` 新增 `lastHandledByUserId` + `lastHandledStaffId` + `claimEpoch`；`SupportTicket` 新增 `lastHandledByUserId` + `lastHandledStaffId` + `claimEpoch` + `assigneeStaffId` + `assignmentEpoch` 及全部索引与 relation。
- [x] 2.2 生成 6 个向前兼容迁移：`1a` 纯元数据 DDL（新表 + NULL 安全 CHECK + 不可变审计触发器函数 `public.cs_policy_audit_immutable()` + 两枚独立表级兼容触发器函数 `public.cs_sync_presales_last_handled()` 与 `public.cs_sync_support_ticket_last_handled()` 覆盖重开/终态/含 `resolved` 释放 + `ADD COLUMN` + `NOT VALID` FK）+ `1b` 独立安全回填（覆盖活跃认领与合法在职分派，不误绑迁移前复聘旧关闭工单）+ `VALIDATE CONSTRAINT` + 4 个单语句 `CREATE INDEX CONCURRENTLY` 迁移；运行 `npm --prefix server run db:generate` 与 `npm run check:migrations`。
- [x] 2.3 更新 `server/src/modules/portable-backups/service.ts`（注册 `MULTI_CS_P1_TABLES` 并新增独立 `MULTI_CS_P1_TARGET_ONLY_PREAMBLE`，清理全部 P1 触发器、三枚函数 `cs_policy_audit_immutable()` / `cs_sync_presales_last_handled()` / `cs_sync_support_ticket_last_handled()` 及 6 条反向 FK）及 `server/src/__tests__/setup.ts`。

## 3. 后端纯策略层、并发锁序、通知中心与全量接口收紧
- [x] 3.1 扩展 `server/src/lib/httpError.ts` 新增细分子码（`CONVERSATION_CLAIM_REQUIRED` / `CONVERSATION_ACTION_FORBIDDEN` / `CONVERSATION_TAKEOVER_FORBIDDEN` / `DUTY_STATUS_NOT_ACTIVE`）；扩展 `server/src/lib/csLocks.ts` 新增 `Slot 4.5` advisory lock（`lockMerchantCsDutyShared/Exclusive`）与 `Slot 5 SH` 行锁。
- [x] 3.2 新增无模块依赖纯策略层 `server/src/lib/csAccessPolicy.ts`（统一 6 步判定序、Active/Terminal 划分、`assigneeStaffId` 与 `lastHandledStaffId` 双任职期锚点、`canResolve` vs `canReplyPublic` 分离、无重叠 `canEmitPublicReceipt` + `publicReceiptEpoch` 含独立 `assignmentEpoch`、以及 4 类显式通知业务方向事件集），严守 `AG-05` 无循环依赖。
- [x] 3.3 新增 `server/src/modules/support/csDutyState.ts`（`Slot 4.5`、`staffId` 任职期绑定、`dutyTenureKey`、`releaseActiveClaims: true` 校验 `canWrite` + `expectedTenureKey` & `expectedVersion` 双重 CAS + 全路径唯一公式 `nextVersion = (row?.version ?? 0) + 1` + 4 阶段单调批量释放）与 `server/src/modules/support/csTeamPolicy.ts`（D1 开关、`Slot 3.5 EX`、结构化不可变审计、`cs.sync` + `publishReadInvalidation`）。
- [x] 3.4 全面收紧 `server/src/modules/support/`：
  - `merchantTickets.ts`：`GET` 详情/`?afterMessageId`/附件锁内线性化（附件释放 DB 锁后读对象存储）；`assign` 持 `Slot 3.5 SH` 维护 `assigneeStaffId` 与 `assignmentEpoch`；`resolve` 非空公开 `note` 查接待归属；禁止认领 `resolved`；所有认领与自动认领持 `Slot 4.5 SH`、维护 `lastHandled*` 并递增 `claimEpoch`；统一 6 步判定序与通用 `redacted_after_action` 安全回读；
  - `readState.ts`：`Slot 2->3->3.5 SH->4 SH->5 SH->6 SH`、强制校验非空精确匹配 `publicReceiptEpoch`（缺失/过期仅推个人游标返 `null`）、旁观已读抑制、`unread-summary` 按 `canDiscover` 对齐；
  - `merchantMembers.ts`：`resolveMerchantMember` 与锁内重验携带 `staffId`；`acceptInvite` 复聘时如存在旧 `MerchantCsDutyState` 行同步重置为当前 `staffId` + `offline` + `version + 1`；`revokeStaff`（含移除与退出）持 `Slot 3.5 EX -> 4 SH -> 4.5 EX -> 5 EX`，推进 `MerchantCsDutyState.version + 1`、清全状态 `lastHandled*` 并递增 `claimEpoch`/`assignmentEpoch`；核查 `notifyMerchantSide` 不向旁观广播；`members` 返回值班态；
  - `claimTimeoutCron.ts`、`autoCloseCron.ts`、`tickets.ts`、`adminTickets.ts`：统一维护 `lastHandled*` 与 `claimEpoch`；
  - `merchantController.ts`、`routes.ts`、`schema.ts`：挂载 `/settings`（`owner && canRead`）、`/settings/shared-read`、`/duty-status`，扩展 `/self` 与 `/read` `publicReceiptEpoch`。
- [x] 3.5 全面收紧 `server/src/modules/preSales/`：`merchantService.ts`（`GET` 详情/`?afterMessageId` 线性化、统一 6 步判定序、全部认领与自动认领持 `Slot 4.5 SH`、维护 `lastHandled*` 并递增 `claimEpoch`、逻辑宽限到期拦截、接管审计、通用 `redacted_after_action`、`POST /read` 强制校验非空精确 `publicReceiptEpoch` 与旁观抑制）、`service.ts`、`graceCloseCron.ts`、`core.ts`、`schema.ts`。
- [x] 3.6 全面收紧 `server/src/modules/notifications/service.ts`：接入 `lib/csAccessPolicy.ts` 显式方向分类与 SQL `EXISTS`（双锚定 `assigneeStaffId` 与 `lastHandledStaffId`），覆盖 `listNotifications`（含 `archived`）、`getUnreadCount`、`markAsRead`、`markAllAsRead`、`getRealtimeEnvelope`，完整保留商家发起的平台工单 `*_requester`、买家、管理员与店主专属额度告警通知。
- [x] 3.7 更新 `server/src/modules/merchantCustomerService/readConfig.ts` 与 `configService.ts` 输出 `staffSharedReadEnabled`（含必填 `updatedAt`，不改 `authEpoch`，不反向依赖 `support`）。

## 4. 前端公共组件抽取、撤权清缓存与双端工作台/通知中心改造
- [x] 4.1 更新 `src/types/support.ts`、`src/api/merchantSupport.ts`、`src/api/preSales.ts` 接入判别联合响应（`accessState: 'full' | 'redacted_after_action'`）、`viewerAccess`（含 `publicReceiptEpoch`）、`dutyStatus`、`dutyStatusVersion`、`dutyTenureKey`、`sharedReadEnabled`、`canManageTeamPolicy` 与新端点。
- [x] 4.2 修复 `src/hooks/useMerchantReadReceiptDwell.ts`：新增 `'ignored'` 提交结果立即停止当前代次循环并触发详情刷新；双页面 `enabled` 强制包含 `canEmitPublicReceipt && publicReceiptEpoch`，`scopeKey` 编入 `publicReceiptEpoch`，提交 `/read` 必传 `publicReceiptEpoch` 并校验响应。
- [x] 4.3 落地前端通知缓存撤权清理（移动 + 桌面双端）：扩展 `src/utils/notificationMerge.ts`、`src/components/NotificationRealtimeBridge.tsx`（`cs.sync(merchant)` 同步发布 `'notifications.cs_access'`）、`src/pages/NotificationsPage.tsx`、`src/components/AnnouncementCenter.tsx` 与顶栏未读刷新，清除已失权客服通知同时保留普通新通知分页合并。
- [x] 4.4 抽取 `src/components/merchant/merchantCsAccess.ts`（含 `purgeConversationSheetCache` 与判别联合类型守卫）、`MerchantCsDutyBar.tsx`、`MerchantCsReceptionBar.tsx`、`MerchantCsSharedReadControl.tsx`（移动 + 桌面双端，严守 Tailwind `var()` 规则）。
- [x] 4.5 更新 `src/pages/MerchantSupportPage.tsx` 与 `src/components/merchant/MerchantPreSalesSheet.tsx`：落地 `purgeConversationSheetCache()`、修复 `ALREADY_CLAIMED` 错码与单会话 `403`、补齐 `setSelfState` 比较字段、解耦只读店主 `canManageTeamPolicy` 设置入口、补齐重连/恢复可见/降级轮询撤权收敛、新增售后 `waiting_human`/`claimed_by_me` 视图。

## 5. 测试补齐、既有测试对齐与本地验证
- [x] 5.1 新增 `server/src/__tests__/multi-cs-p1-access-and-duty.test.ts`，全覆盖 R1–R6 全部场景（双向锁屏障、迁移前复聘回填隔离、混合版本旧离任/旧重开/旧释放 `resolved + human_active` 人工与超时释放、真实售前表结构下触发器回填与 UPDATE、跨任职期全组合缺行与连续复聘 `expectedTenureKey` + `expectedVersion` 双重 CAS、离任与买家/管理员/自动关闭并发、通知工作台过滤 + 商家发起平台工单生命周期、缺失/过期/X→Z→X 改派 `publicReceiptEpoch` 拒收、`suspended` vs 真正 `history.read` 只读两类能力夹具、三方 `resolve` 解耦与零剥夺迁移）；对齐全部受影响既有后端测试（含 `cs-m1-migrations-and-backup.test.ts` 四版本真实归档恢复及三枚函数/6 条外键断言）及 `e2e/paid-customer-service.spec.ts` 模拟响应夹具。
- [x] 5.2 新增/更新前端测试 `src/components/merchant/MerchantCsP1.test.tsx`、`src/pages/MerchantSupportPage.test.tsx`、`src/hooks/useMerchantReadReceiptDwell.test.tsx`、`src/pages/NotificationsPage.test.tsx`、`src/components/AnnouncementCenter.test.tsx`，覆盖工作台 `purgeConversationSheetCache` + Blob `URL.revokeObjectURL`、通知页与铃铛撤权清理（含迟到旧响应拦截）、dwell 必传 `publicReceiptEpoch` + `ignored` 止循环、只读与停用店主入口、`ALREADY_CLAIMED`、单会话 `403` 与样式检查。
- [x] 5.3 执行全量静态与本地验证：
  - `openspec validate add-multi-cs-access-p1 --strict`
  - `npm run test:architecture && npm run check:architecture && npm run check:migrations`
  - `npm run build && npm --prefix server run build`
  - `npm test`
  - 独立 `monexus_test_multi_cs_p1`（PostgreSQL 16.15）迁移 + 25 套受影响/相邻后端集成测试
- [ ] 5.4 更新 `openspec/changes/add-multi-cs-access-p1/handoff.md`，交固定 Astra review 线审查并循环修复至 `APPROVE`，随后推送 `feat/multi-cs-p1`、创建 PR（base `develop`，带 `run-e2e` 标签）并逐项核对 CI 至 `CI OK`（停下待 Owner 批准合入）。
