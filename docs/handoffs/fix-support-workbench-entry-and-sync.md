# Handoff: fix-support-workbench-entry-and-sync

- **Spec / 契约**: [`docs/handoffs/fix-support-workbench-entry-and-sync.contract.md`](fix-support-workbench-entry-and-sync.contract.md)
- **审查记录**:
  - 方案复审（Astra `gpt-6.3-astra` `reasoningEffort: high`, `serviceTier: priority`）：R1 → R4 全量 10 项 Finding 收口后 **APPROVE**。
  - 代码 R1 独立复审（Astra，`704154a2..a8ff9434`）：**REQUEST_CHANGES**（4 P0 + 8 P1 + 3 项测试完备性意见），见 [Astra 代码 R1 独立复审（704154a2..a8ff9434）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3A93b00d92-c26f-4d16-81ba-02db44bf9a3a%3Adelegate-task%3Aastra-code-review-r1-a8ff9434)。整改提交：`4ee1292def9a9d25d2da71accb8511219d3c6dff`。
  - 代码 R2 独立复审（Astra，`704154a2..4ee1292d`，增量 `a8ff9434..4ee1292d`）：**REQUEST_CHANGES**（闭环 R1 中 `P1-01`/`P1-03`/`P1-04`/`P1-06`/`P1-08` 与 `T1`，余/新增 8 项阻断 Finding：2 P0 + 6 P1，F1–F8），见 [Astra 代码 R2 独立复审（704154a2..4ee1292d）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3A93b00d92-c26f-4d16-81ba-02db44bf9a3a%3Adelegate-task%3Aastra-code-review-r2-4ee1292d)。全部 8 项 Finding（F1–F8）已完成整改并验证通过，即将提交固定 SHA 送 Astra 代码 R3 复审。
- **写入负责人**: Antigravity（更新时间 2026-12-27）
- **分支 / worktree**: `fix/support-workbench-entry-and-sync` / `/root/projects/worktrees/fix-support-workbench-entry-and-sync`
- **Base**: `origin/develop@704154a2eeb4fda523698a011d6a2de342add776`
- **隔离资源**: 独立可丢弃 PostgreSQL 16 Docker 容器 `monexus-test-support-wb`（端口 `127.0.0.1:55432`，库名 `monexus_test_support_wb` / `monexus_test`，`REDIS_ENABLED=false`；终态交付前清理容器）

## 已完成（附证据）

1. **全站入口防误导与共享组件收口**
   - 新增 [`src/components/support/SupportEntryLinks.tsx`](../../src/components/support/SupportEntryLinks.tsx) 与 `hasMerchantSupportEntry`（[`src/auth/merchantAccess.ts`](../../src/auth/merchantAccess.ts)），在营店主、停用可读店主与在职客服在顶栏、移动抽屉、头像悬浮卡、个人中心商家卡、商家中心导航、付费客服页、商家申请页与邀请加入页统一呈现「商家接待台」(`/merchant-support`) 与实时角标；`pending`/`rejected`（无客服任职）、普通买家、管理员与封禁账号均不可见（同步收口 `MerchantShell` 的 `conversations` 门禁）。
   - 全站买家视角入口、返回链接与无障碍标签统一为「我的咨询」/「返回我的咨询」/「全部我的咨询」/「我的咨询列表」/「我的咨询工作台空状态」/「我的咨询频道」/「搜索我的咨询」（含 `PreSalesChatPanel.tsx` 移动端致命错误页返回链接）。
2. **商家接待台全屏三栏工作台、自动频道定位与跨频道待人工强提醒**
   - [`src/pages/MerchantSupportPage.tsx`](../../src/pages/MerchantSupportPage.tsx)、[`src/components/merchant/MerchantAfterSalesPane.tsx`](../../src/components/merchant/MerchantAfterSalesPane.tsx)、[`src/components/merchant/MerchantPreSalesSheet.tsx`](../../src/components/merchant/MerchantPreSalesSheet.tsx) 废除聊天 `SideSheet`，实现 `>=1280px` 三栏、`1024–1279px` 二栏 + 可折叠上下文抽屉、`<1024px` 独立全屏单栏钻取 + 上下文抽屉；店主复用 `MerchantShell navPresentation="drawer"`（[`PanelShell.tsx`](../../src/components/navigation/PanelShell.tsx) 同步修正 `drawer` 模式下 `contentClassName` flex-height 传递，确保 `h-full` 工作台严格贴合视口）无 240px 侧栏占宽；覆盖 7 视口（含 11 人满员 + 全部顶部条 + 邮箱未验证横幅）零横向溢出与 4 主题 WCAG AA `>= 4.5:1`。
   - 后端 [`server/src/modules/support/readState.ts`](../../server/src/modules/support/readState.ts) 单条 CTE SQL 原子返回 `merchantId`、`dutyTenureKey`、`preSalesWaitingHuman`、`afterSalesWaitingHuman`、`totalWaitingHuman` 与未读数；[`server/src/lib/conversationListSummaries.ts`](../../server/src/lib/conversationListSummaries.ts) 以单语句 MVCC 原子分页 + 同快照授权 + `LEFT JOIN LATERAL` 输出商家列表及 `lastMessage` 预览（`canReadFullText: false` 恒返回 `null`）。
   - 裸 `/merchant-support` 在内存态按待人工自动定位（不改写 URL `?channel=`），跨频道待人工常驻角标与强提醒条（桌面顶部 + 移动端打开态顶栏内置）支持一键跳转至对侧 `waiting_human` 第 1 页。
3. **买家与商家双端消息即时同步、三域预览覆盖层与乐观发送**
   - 模块级前景共享降级轮询时钟（[`src/hooks/useCsConversationSync.ts`](../../src/hooks/useCsConversationSync.ts)）、15 个 `support.*` + 7 个 `presales.*` 静默失效矩阵（[`src/realtime/notificationInvalidation.ts`](../../src/realtime/notificationInvalidation.ts)）、`appStore` 商家摘要协调器（`dispatchSeq` 去重 + `(merchantId, dutyTenureKey)` 作用域 + `summaryAccessEpoch` + `merchantSummaryForbiddenSeq`）、父级共享授权与同步控制器（`bulk_release` `bulkAuthGen`、目标会话级 `targetRevocationGensRef` 迟到撤权与迟到 2xx 拦截、双频道 `release` `409 STATE_CONFLICT` 保守失效）。
   - 仅用于展示的三域独立新鲜度预览覆盖层（[`src/components/support/threadPreviewOverlay.ts`](../../src/components/support/threadPreviewOverlay.ts)）、同作用域背景单飞 + trailing 增量拉取、受控列表→详情即时驱动，以及三路径确认契约的乐观发送（[`src/components/support/optimisticOutgoing.ts`](../../src/components/support/optimisticOutgoing.ts)、[`src/components/support/ReplyComposer.tsx`](../../src/components/support/ReplyComposer.tsx) 发送即清草稿且失败恢复）。
4. **Astra 代码 R2 复审全部 8 项 Finding（F1–F8）收口**
   - **F1 [P0]**：[`merchantWorkbenchTypes.ts`](../../src/components/merchant/merchantWorkbenchTypes.ts) 引入 `MerchantProjectionAuthGuard`（`bulkAuthGen`/`targetRevocationGen`/`strictPolicyConfirmGen`）；[`MerchantSupportPage.tsx`](../../src/pages/MerchantSupportPage.tsx) 维护同步 `targetRevocationGensRef`（在目标撤权与列表权降级 `canReadFullText: false` 时立即递增，驱逐/切店铺/切任期清零）与 `filterGuardedProjection`（拒绝过期 2xx 复活预览或权限，仅保留 `clearOptimisticClientId` 清理）；双频道面板在 `loadDetail` / `act` / `reply` 请求起始抓取守卫快照，并在切走后 2xx 分支对 `shared_readonly` 显式校验 `strictPolicyConfirmGen`。
   - **F2 [P0]**：[`appStore.ts`](../../src/stores/appStore.ts) 增加 `merchantSummaryForbiddenSeq` 与 `getMerchantSupportSummarySeq()`；`confirmMerchantSupportScope` 在同一 `(sessionKey, merchantId, dutyTenureKey)` 下不再递增 `confirmedSeq`，背景 `/self` 永不吞掉同任期活跃 summary 403；真正跨任期（如离职再入职）或更新的前景恢复（`allowSameScopeRecovery && startedAtSummarySeq >= merchantSummaryForbiddenSeq`）才清除 `forbidden`；[`MerchantSupportPage.tsx`](../../src/pages/MerchantSupportPage.tsx) 在 `getMemberSelf()` 前抓取 `reqSummarySeq`，若 `postConfirm` 仍对当前作用域保持 `forbidden` 则立即驱逐。
   - **F3 [P1]**：双频道面板新增跨缓存清除保留的 `lastConsumedDowngradeKeyRef`（仅切换目标/作用域时重置）与 `lastFgStartSeqRef`，列表降级信号 `${targetNo}:${snapshotStartSeq}` 仅消费一次并触发单次前景重验 `loadDetail` 与列表刷新，切走前重新获权 200 收敛于 1 次 GET、零循环。
   - **F4 [P1]**：[`conversationListSummaries.ts`](../../server/src/lib/conversationListSummaries.ts) 新增单语句 PostgreSQL CTE MVCC 原子分页查询 `loadSupportMerchantListPageAtomic` / `loadPreSalesMerchantListPageAtomic`（`eligible` + `total_cte` + `paged` + `User cb/asgn` + `LEFT JOIN LATERAL`），同快照输出 `total` 与全量可变状态（含 `claimedAt`、`claimExpiresAt`、`claimedBy`、`assignee`、`escalatedAt`、`firstRespondedAt`、`lastActivityAt`、`resolvedAt`、`closedAt`、`graceCloseAt`）；[`merchantTickets.ts`](../../server/src/modules/support/merchantTickets.ts) 与 [`preSales/merchantService.ts`](../../server/src/modules/preSales/merchantService.ts) 直接消费原子分页结果（彻底移除二次 `droppedUndiscoverable` 扣减），消除跨页重复与 `total` 双重扣减。
   - **F5 [P1]**：[`PreSalesChatPanel.tsx`](../../src/components/preSales/PreSalesChatPanel.tsx) 以 `lastPublishedOptRef` + `clearOptimisticClientId` 替代无条件 `optimisticMessage: null`；切走会话后旧发送 2xx 在同会话未撤权前提下精准清除对应 `clientId` 并投影确认消息与 `businessMeta`（`isMutationCommit: true`）同时触发列表刷新；旧发送失败仅清对应 `clientId` 并在 401/403/404 时按 `/pre-sales/${targetNo}` 触发目标级撤权。
   - **F6 [P1]**：[`PanelShell.tsx`](../../src/components/navigation/PanelShell.tsx) 修复 `navPresentation="drawer"` 下 `contentClassName` 缺省 `min-h-0 flex flex-col` 导致纵向溢出；[`MerchantCsTeamPresenceStrip.tsx`](../../src/components/merchant/MerchantCsTeamPresenceStrip.tsx) 成员胶囊改为单行横向可滚（`overflow-x-auto whitespace-nowrap`），11 人长昵称满员高度恒定；[`MerchantSupportPage.tsx`](../../src/pages/MerchantSupportPage.tsx) 桌面状态条单行横向可滚且取消强行 `min-h-[340px]`，双频道桌面消息区 `min-h-[64px]`，确保 11 人满员 + 全顶部条在 `1024×768` / `1280×800` / `1440×900` 初始 `scrollTop === 0` 时全部操作按钮完整可见可点。
   - **F7 [P1]**：[`10-tokens.css`](../../src/styles/10-tokens.css) 与 [`80-themes.css`](../../src/styles/80-themes.css) 新增四主题 AA 令牌 `--color-danger-badge-bg` / `--color-danger-badge-text`（`5.32:1–6.83:1`）并切至 [`CountBadge.tsx`](../../src/components/ui/CountBadge.tsx)；[`00-tailwind-layers.css`](../../src/styles/00-tailwind-layers.css) 提升 `.input::placeholder` 至 `--color-chat-muted`（四主题 `>= 6.1:1`）；[`merchantCsAccess.ts`](../../src/components/merchant/merchantCsAccess.ts) 与 [`MerchantCsSharedReadControl.tsx`](../../src/components/merchant/MerchantCsSharedReadControl.tsx) 全量对齐高对比度 chat 令牌，[`chatContrast.test.ts`](../../src/components/support/chatContrast.test.ts) 纳入全量静态与四主题数值守卫。
   - **F8 [P1]**：[`merchant-workbench-summary-and-preview.test.ts`](../../server/src/__tests__/merchant-workbench-summary-and-preview.test.ts) 补齐 `claimedAt`/`claimExpiresAt` 脱敏、`summarySqlCount === 1` 与 22 条跨页并发接管 `pageQueryCount === 1 && total === 21` 回归；[`SupportWorkbenchReviewRegressions.test.tsx`](../../src/components/support/SupportWorkbenchReviewRegressions.test.tsx) 升级为 9/9 非假阳性用例（独立逐条验证 5 条迟到错误路径含真实 800ms 2D dwell、F1 三路径迟到 2xx 拦截、F2 同任期 `/self` + 真实 `getAuthSessionScopeKey` 再入职恢复、F3 双频道重验 200 单次收敛、F5 买家售前切走 2xx 确认、F8-4 严格 `page1Seq(1) < detailSeq(2) < page2Seq(3)`）；[`e2e/support-workbench-entry-and-sync.spec.ts`](../../e2e/support-workbench-entry-and-sync.spec.ts) 升级为 11 人满员 + 全部顶部条 + 启用的回复/解决按钮 + `scrollTop === 0` + 严格 `elementFromPoint`（禁止命中遮挡祖先）。
5. **红线守卫**
   - 未改动单向已读回执规则、800ms 2D dwell 门禁（叠加 `modalDepth > 0` 与抽屉遮挡暂停）、AI 告知条常驻（`version = '1.2'`）、严格模式/共享开关与认领归属语义；未修改 `prisma/schema.prisma`、迁移、CI workflow、Dockerfile 或依赖。

## 待完成

- 提交 R2 整改提交并以固定 SHA 送 Astra 独立代码 R3 复审至 `APPROVE`。
- 推送分支并创建 PR（`base: develop`，创建时即带 `run-e2e` 标签），跟踪 GitHub Actions CI 至逐项全绿（`CI OK`）。
- 清理本地临时测试 Docker 容器 `monexus-test-support-wb`，停等 Owner 批准合入 `develop`。

## 已批准的设计决策

- 全量 10 项架构与并发决策详见 [`docs/handoffs/fix-support-workbench-entry-and-sync.contract.md`](fix-support-workbench-entry-and-sync.contract.md)，均已获 Astra R1–R4 方案复审 `APPROVE`。

## 风险与阻断

- 当前无阻断；最终合并门禁以 GitHub Actions `CI OK`（含全量 6-shard 后端测试与 `run-e2e` 全部 E2E 套件）与 Astra 代码复审 `APPROVE` 为准。

## 验证记录（R2 整改后提交前工作区）

| 命令 | 结果（exit code） | 备注 |
|---|---|---|
| `NODE_OPTIONS="--max-old-space-size=4096" npm run build` | PASS (0) | 前端 `tsc -b` + `vite build` |
| `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build` | PASS (0) | 后端 `tsc` + `check:build` |
| `npm run lint` | PASS (0) | 0 errors，64 warnings（上限 65） |
| `npm run test:architecture && npm run check:architecture && npm run check:migrations` | PASS (0) | 23/23 架构测试、规则与迁移检查全过 |
| `NODE_OPTIONS="--max-old-space-size=4096" npm test` | PASS (0) | **334/334 测试文件，3,051/3,051 用例通过**（含 `SupportWorkbenchEntryAndSync.test.tsx` 12/12、`SupportWorkbenchReviewRegressions.test.tsx` 9/9 与四主题对比度 `chatContrast.test.ts` 3/3） |
| `TEST_DATABASE_URL=... REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- src/__tests__/merchant-workbench-summary-and-preview.test.ts src/__tests__/multi-cs-p1-access-and-duty.test.ts src/__tests__/cs-im-list-backend.test.ts src/__tests__/cs-read-receipts.test.ts src/__tests__/cs-realtime-and-auth.test.ts src/__tests__/support-merchant-conversations.test.ts src/__tests__/pre-sales-conversations.test.ts` | PASS (0) | 隔离 PG16 容器 `monexus-test-support-wb` **7/7 文件、39/39 用例全通过**（含 F4 22 条跨页并发接管单语句 MVCC 原子分页、`claimedAt`/`claimExpiresAt` 脱敏与 `summarySqlCount === 1`） |
| `npx playwright test --workers=1 e2e/support-workbench-entry-and-sync.spec.ts` | PASS (0) | **2/2 通过**（11 人满员团队 + 全顶部条 + 邮箱未验证横幅下全 7 视口 `scrollTop === 0` + 启用态 `回复买家`/`标记已解决`/`merchant-cross-channel-jump` 严格 `elementFromPoint` 命中 + 4 主题零溢出 + 裸路径自动定位） |
| `npx playwright test --workers=1 e2e/support-merchant-conversations.spec.ts` | PASS (0) | **1/1 通过** |
| `npx playwright test --workers=1 e2e/paid-customer-service.spec.ts -g "mobile chat composer single-line\|Phase 1 PR 3:\|Phase 2 PR 6:\|Order A:\|Order B:"` | PASS (0) | **5/5 核心跨端/滚动/2D 回执/工作台回归用例全通过** |
| `npx playwright test --config playwright.mobile-island.config.ts e2e/mobile-island-merchant-final.spec.ts` | PASS (0) | **12/12 通过** |

## 未运行 / 无法验证

- 全量 6-shard 后端套件、真实 Redis/MinIO 集成测试及 `paid-customer-service.spec.ts` 其余 R2–R25 列表分页 E2E 分片将在 PR（带 `run-e2e` 标签）的 GitHub Actions CI 中完整执行并逐项核对。

## 下一步

- 提交 R2 整改提交并基于 `704154a2..HEAD`（增量 `4ee1292d..HEAD`）发起 Astra（`gpt-6.3-astra` `reasoningEffort: high`, `serviceTier: priority`）代码 R3 独立复审。
