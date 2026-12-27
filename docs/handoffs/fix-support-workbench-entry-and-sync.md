# Handoff: fix-support-workbench-entry-and-sync

- **Spec / 契约**: [`docs/handoffs/fix-support-workbench-entry-and-sync.contract.md`](fix-support-workbench-entry-and-sync.contract.md)
- **审查记录**:
  - 方案复审（Astra `gpt-6.3-astra` `reasoningEffort: high`, `serviceTier: priority`）：R1 → R4 全量 10 项 Finding 收口后 **APPROVE**。
  - 代码 R1 独立复审（Astra，`704154a2..a8ff9434`）：**REQUEST_CHANGES**（4 P0 + 8 P1 + 3 项测试完备性意见），见 [Astra 代码 R1 独立复审（704154a2..a8ff9434）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3A93b00d92-c26f-4d16-81ba-02db44bf9a3a%3Adelegate-task%3Aastra-code-review-r1-a8ff9434)。整改提交：`4ee1292def9a9d25d2da71accb8511219d3c6dff`。
  - 代码 R2 独立复审（Astra，`704154a2..4ee1292d`，增量 `a8ff9434..4ee1292d`）：**REQUEST_CHANGES**（2 P0 + 6 P1，F1–F8），见 [Astra 代码 R2 独立复审（704154a2..4ee1292d）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3A93b00d92-c26f-4d16-81ba-02db44bf9a3a%3Adelegate-task%3Aastra-code-review-r2-4ee1292d)。整改提交：`6b68aebf2f2bacf9bd0989f9398095295244e0fe`。
  - 代码 R3 独立复审（Astra，`704154a2..6b68aebf`，增量 `4ee1292d..6b68aebf`）：**REQUEST_CHANGES**（2 P0 + 6 P1，`P0-01`、`P0-02`、`P1-01`–`P1-06`），见 [Astra 代码 R3 独立复审（704154a2..6b68aebf）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Ad17d587a-68db-4596-aa6b-bdb91159431a%3Adelegate-task%3Aastra-code-review-r3-6b68aebf)。全部 8 项 Finding 已完成整改与非假阳性验证，即将提交固定 SHA 送 Astra 代码 R4 复审。
- **写入负责人**: Antigravity（更新时间 2026-12-27）
- **分支 / worktree**: `fix/support-workbench-entry-and-sync` / `/root/projects/worktrees/fix-support-workbench-entry-and-sync`
- **Base**: `origin/develop@704154a2eeb4fda523698a011d6a2de342add776`
- **隔离资源**: 独立可丢弃 PostgreSQL 16 Docker 容器 `monexus-test-support-wb`（端口 `127.0.0.1:55432`，库名 `monexus_test_support_wb` / `monexus_test`，`REDIS_ENABLED=false`；终态交付前清理容器）

## 已完成（附证据）

1. **全站入口防误导与共享组件收口**
   - 新增 [`src/components/support/SupportEntryLinks.tsx`](../../src/components/support/SupportEntryLinks.tsx) 与 `hasMerchantSupportEntry`（[`src/auth/merchantAccess.ts`](../../src/auth/merchantAccess.ts)），在营店主、停用可读店主与在职客服在顶栏、移动抽屉、头像悬浮卡、个人中心商家卡、商家中心导航、付费客服页、商家申请页与邀请加入页统一呈现「商家接待台」(`/merchant-support`) 与实时角标；`pending`/`rejected`（无客服任职）、普通买家、管理员与封禁账号均不可见（同步收口 `MerchantShell` 的 `conversations` 门禁）。
   - 全站买家视角入口、返回链接与无障碍标签统一为「我的咨询」/「返回我的咨询」/「全部我的咨询」/「我的咨询列表」/「我的咨询工作台空状态」/「我的咨询频道」/「搜索我的咨询」（含 `PreSalesChatPanel.tsx` 移动端致命错误页返回链接）。
2. **商家接待台全屏三栏工作台、自动频道定位与跨频道待人工强提醒**
   - [`src/pages/MerchantSupportPage.tsx`](../../src/pages/MerchantSupportPage.tsx)、[`src/components/merchant/MerchantAfterSalesPane.tsx`](../../src/components/merchant/MerchantAfterSalesPane.tsx)、[`src/components/merchant/MerchantPreSalesSheet.tsx`](../../src/components/merchant/MerchantPreSalesSheet.tsx) 废除聊天 `SideSheet`，实现 `>=1280px` 三栏、`1024–1279px` 二栏 + 可折叠上下文抽屉、`<1024px` 独立全屏单栏钻取 + 上下文抽屉；店主复用 `MerchantShell navPresentation="drawer"`（[`PanelShell.tsx`](../../src/components/navigation/PanelShell.tsx) 同步修正 `drawer` 模式下 `contentClassName` flex-height 传递，[`PanelNav.tsx`](../../src/components/navigation/PanelNav.tsx) 抽屉触发器与面板表面全面采用四主题 AA 令牌）无 240px 侧栏占宽；覆盖 7 视口（含 11 人满员 + 全部顶部条 + 邮箱未验证横幅）零横向溢出与 4 主题 WCAG AA `>= 4.5:1`。
   - 后端 [`server/src/modules/support/readState.ts`](../../server/src/modules/support/readState.ts) 单条 CTE SQL 原子返回 `merchantId`、`dutyTenureKey`、`preSalesWaitingHuman`、`afterSalesWaitingHuman`、`totalWaitingHuman` 与未读数；[`server/src/lib/conversationListSummaries.ts`](../../server/src/lib/conversationListSummaries.ts) 以单语句 MVCC 原子分页 + 同快照全量可变字段（含售前 `closeReason`、`sourceProductId`、`sourceProduct` 与售后/售前 `claimedAt`/`claimExpiresAt` 等）+ `LEFT JOIN LATERAL` 输出商家列表及 `lastMessage` 预览（`canReadFullText: false` 恒返回 `null`）。
   - 裸 `/merchant-support` 在内存态按待人工自动定位（不改写 URL `?channel=`），跨频道待人工常驻角标与强提醒条（桌面顶部 + 移动端打开态顶栏内置）支持一键跳转至对侧 `waiting_human` 第 1 页。
3. **买家与商家双端消息即时同步、三域预览覆盖层与乐观发送**
   - 模块级前景共享降级轮询时钟（[`src/hooks/useCsConversationSync.ts`](../../src/hooks/useCsConversationSync.ts)）、15 个 `support.*` + 7 个 `presales.*` 静默失效矩阵（[`src/realtime/notificationInvalidation.ts`](../../src/realtime/notificationInvalidation.ts)）、`appStore` 商家摘要协调器（`dispatchSeq` 去重 + `(merchantId, dutyTenureKey)` 作用域 + `summaryAccessEpoch` + 独立单调 `merchantSummaryForbiddenGen`）、父级共享授权与同步控制器（`bulk_release` `bulkAuthGen`、目标会话级 `targetRevocationGensRef` 本地提交/已读/投影全链路校验、双频道 `release` `409 STATE_CONFLICT` 保守失效）。
   - 仅用于展示的三域独立新鲜度预览覆盖层（[`src/components/support/threadPreviewOverlay.ts`](../../src/components/support/threadPreviewOverlay.ts)）、同作用域背景单飞 + trailing 增量拉取、受控列表→详情即时驱动，以及三路径确认契约的乐观发送（[`src/components/support/optimisticOutgoing.ts`](../../src/components/support/optimisticOutgoing.ts)、[`src/components/support/ReplyComposer.tsx`](../../src/components/support/ReplyComposer.tsx) 发送即清草稿且失败恢复）。
4. **Astra 代码 R3 复审全部 8 项 Finding（`P0-01`、`P0-02`、`P1-01`–`P1-06`）收口**
   - **P0-01**：双频道工作台面板（[`MerchantAfterSalesPane.tsx`](../../src/components/merchant/MerchantAfterSalesPane.tsx)、[`MerchantPreSalesSheet.tsx`](../../src/components/merchant/MerchantPreSalesSheet.tsx)）在 `loadDetail`（`stillCurrent` / `releaseBgAndRunTrailing` / `membersStillCurrent`）、`reportReadIfVisible`、`commitPublicReceipt`、`act`/`runAction` 与 `replyWithOptions`/`submitReply` 的本地提交及已读触发前全部同步校验 `getTargetRevocationGen(targetNo) === reqTargetRevocationGen`；调整 reset effect 位于降权 effect 之前，并新增 `activeFgTargetRevocationGenRef`——列表降权（`canReadFullText: false`）若发现已加载或任意在途前景 GET 持有过期 `targetRevocationGen`，立即清除本地缓存并独立发起单次新前景重验 GET（旧 200 永不写入缓存、永不触发已读、永不投影）。
   - **P0-02**：[`MerchantSupportPage.tsx`](../../src/pages/MerchantSupportPage.tsx) 新增 `summaryConfirmedDifferentScope` 判定与渲染期同步门禁（`!self || summaryConfirmedDifferentScope || currentScopeSummaryForbidden` 立即卸载旧店铺列表/详情/附件/dwell 并停用旧店铺 presence 心跳）；`evictForScopeTransition` 同步作废旧店铺全部请求、缓存、覆盖层、打开面板与双频道筛选/页码，保留新作用域有效摘要并触发单次前景 `/self` 重验（内建 `scopeTransitionAttemptRef` 防抖断路，避免 `/self` 与摘要瞬时不一致导致 ping-pong 循环）。
   - **P1-01**：[`appStore.ts`](../../src/stores/appStore.ts) 引入独立单调递增的撤权确认代次 `merchantSummaryForbiddenGen`（与 `merchantSummaryRequestSeq` 彻底解耦，并在网络错误分支保护既有 `forbidden` 不被降级为 `error`）；`loadSelf()` 在请求启动时快照是否已观察到当前 `forbidden` 及其代次（`startedWithForbiddenGen`），启动于 403 确认之前的前景 `/self` 恒为 `null`（或旧代次），永不可吞掉后续确认的同任期 403，同时完整保留跨任期/再入职与 403 后人工重试的恢复能力。
   - **P1-02**：[`conversationListSummaries.ts`](../../server/src/lib/conversationListSummaries.ts) 在 `buildPreSalesMerchantAtomicListPageQuery` 单语句 MVCC 原子分页中补齐 `c."closeReason"`、`c."sourceProductId"` 与 `LEFT JOIN "Product" sp`（投影 `sourceProduct` 完整字段），[`preSales/merchantService.ts`](../../server/src/modules/preSales/merchantService.ts) 直接以原子快照覆盖 `closeReason`、`sourceProductId` 与 `sourceProduct`，彻底杜绝原子 SQL 与 Prisma hydration 混合两套快照。
   - **P1-03**：[`MerchantSupportPage.tsx`](../../src/pages/MerchantSupportPage.tsx) 新增 `resetChannelFiltersAndAutoRoute()`，在店铺/任期切换、`evictForScopeTransition`、`evictRevokedView` 与切号时同步原子重置双频道 `view`/`page`/`preSalesView`/`preSalesPage`、`activeFilterRef`/`activePreSalesFilterRef`、`userNavGenRef` 与自动定位状态，确保切入新店铺后始终从第 1 页加载并可见待人工会话。
   - **P1-04**：[`SupportTicketPage.tsx`](../../src/pages/SupportTicketPage.tsx) 新增 `notifyLateThreadRevocation` 辅助函数并在 `reply`、`act`、`load`、`advanceReadCursor` 的切走同会话 catch 分支按原目标路径 `/support/${reqTicketNo}` 调用 `notifyThreadAccessRevoked` 立即擦除左侧预览，同时在写路径严格保留 `EMAIL_VERIFICATION_REQUIRED` 业务例外不误撤权。
   - **P1-05**：[`PanelNav.tsx`](../../src/components/navigation/PanelNav.tsx) 抽屉触发器与 `PanelNavDrawerSurface` 全面采用四主题 AA 达标令牌（`--color-chat-muted`、`--color-chat-action`、`--color-chat-mine-bg`/`--color-chat-mine-text`、`--color-danger-badge-bg`），[`chatContrast.test.ts`](../../src/components/support/chatContrast.test.ts) 补齐 `PanelNav.tsx` 静态回归守卫与四主题实际前/背景 `>= 4.5:1` 数值校验。
   - **P1-06**：[`SupportWorkbenchReviewRegressions.test.tsx`](../../src/components/support/SupportWorkbenchReviewRegressions.test.tsx) 将 `bulk_release` F1 测试改造为抗变异用例（释放后保持列表/详情重验挂起使 `targetRevocationGen === 0`，先回流旧 `replyA` 200 再结算 `postBulkList`，删除 `bulkStale` 必败），并补齐 `R3 P0-01`、`P0-02`、`P1-01`、`P1-03`、`P1-04` 独立回归；[`merchant-workbench-summary-and-preview.test.ts`](../../server/src/__tests__/merchant-workbench-summary-and-preview.test.ts) 补齐 `P1-02` 原子查询后、hydration 前并发切商品+买家关单测试。
5. **红线守卫**
   - 未改动单向已读回执规则、800ms 2D dwell 门禁（叠加 `modalDepth > 0` 与抽屉遮挡暂停）、AI 告知条常驻（`version = '1.2'`）、严格模式/共享开关与认领归属语义；未修改 `prisma/schema.prisma`、迁移、CI workflow、Dockerfile 或依赖。

## 待完成

- 提交 R3 整改提交并以固定 SHA 送 Astra 独立代码 R4 复审至 `APPROVE`。
- 推送分支并创建 PR（`base: develop`，创建时即带 `run-e2e` 标签），跟踪 GitHub Actions CI 至逐项全绿（`CI OK`）。
- 清理本地临时测试 Docker 容器 `monexus-test-support-wb`，停等 Owner 批准合入 `develop`。

## 已批准的设计决策

- 全量 10 项架构与并发决策详见 [`docs/handoffs/fix-support-workbench-entry-and-sync.contract.md`](fix-support-workbench-entry-and-sync.contract.md)，均已获 Astra R1–R4 方案复审 `APPROVE`。

## 风险与阻断

- 当前无阻断；最终合并门禁以 GitHub Actions `CI OK`（含全量 6-shard 后端测试与 `run-e2e` 全部 E2E 套件）与 Astra 代码复审 `APPROVE` 为准。

## 验证记录（R3 整改后提交前工作区）

| 命令 | 结果（exit code） | 备注 |
|---|---|---|
| `NODE_OPTIONS="--max-old-space-size=4096" npm run build` | PASS (0) | 前端 `tsc -b` + `vite build` |
| `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build` | PASS (0) | 后端 `tsc` + `check:build` |
| `npm run lint` | PASS (0) | 0 errors，warnings 在 65 上限内 |
| `npm run test:architecture && npm run check:architecture && npm run check:migrations` | PASS (0) | 23/23 架构测试、规则与迁移检查全过 |
| `NODE_OPTIONS="--max-old-space-size=4096" npm test` | PASS (0) | **334/334 测试文件，3,056/3,056 用例全通过**（含 `SupportWorkbenchEntryAndSync.test.tsx` 12/12、`SupportWorkbenchReviewRegressions.test.tsx` 14/14、四主题对比度 `chatContrast.test.ts` 3/3 覆盖 `PanelNav.tsx`） |
| `TEST_DATABASE_URL=... REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- src/__tests__/merchant-workbench-summary-and-preview.test.ts src/__tests__/multi-cs-p1-access-and-duty.test.ts src/__tests__/cs-im-list-backend.test.ts src/__tests__/cs-read-receipts.test.ts src/__tests__/cs-realtime-and-auth.test.ts src/__tests__/support-merchant-conversations.test.ts src/__tests__/pre-sales-conversations.test.ts` | PASS (0) | 隔离 PG16 容器 `monexus-test-support-wb` **7/7 文件、40/40 用例全通过**（含 `P1-02` 售前原子查询后/hydration 前并发切商品+关单快照一致性验证） |
| `npx playwright test --workers=1 e2e/support-workbench-entry-and-sync.spec.ts` | PASS (0) | **2/2 通过**（11 人满员 + 全顶部条 + 邮箱未验证横幅下全 7 视口 `scrollTop === 0` + 启用态按钮严格 `elementFromPoint` + 4 主题零溢出 + 裸路径自动定位） |
| `npx playwright test --workers=1 e2e/support-merchant-conversations.spec.ts` | PASS (0) | **1/1 通过** |
| `npx playwright test --workers=1 e2e/paid-customer-service.spec.ts -g "mobile chat composer single-line\|Phase 1 PR 3:\|Phase 2 PR 6:\|Order A:\|Order B:"` | PASS (0) | **5/5 通过** |
| `npx playwright test --config playwright.mobile-island.config.ts e2e/mobile-island-merchant-final.spec.ts` | PASS (0) | **12/12 通过** |

## 未运行 / 无法验证

- 全量 6-shard 后端套件、真实 Redis/MinIO 集成测试及 `paid-customer-service.spec.ts` 其余 R2–R25 列表分页 E2E 分片将在 PR（带 `run-e2e` 标签）的 GitHub Actions CI 中完整执行并逐项核对。

## 下一步

- 提交 R3 整改提交并基于 `704154a2..HEAD`（增量 `6b68aebf..HEAD`）发起 Astra（`gpt-6.3-astra` `reasoningEffort: high`, `serviceTier: priority`）代码 R4 独立复审。
