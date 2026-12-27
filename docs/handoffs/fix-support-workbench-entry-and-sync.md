# Handoff: fix-support-workbench-entry-and-sync

- **Spec / 契约**: [`docs/handoffs/fix-support-workbench-entry-and-sync.contract.md`](fix-support-workbench-entry-and-sync.contract.md)
- **审查记录**:
  - 方案复审（Astra `gpt-6.3-astra` `reasoningEffort: high`, `serviceTier: priority`）：R1 → R4 全量 10 项 Finding 收口后 **APPROVE**。
  - 代码 R1 独立复审（Astra，`704154a2..a8ff9434`）：**REQUEST_CHANGES**（4 P0 + 8 P1 + 3 项测试完备性意见），见 [Astra 代码 R1 独立复审（704154a2..a8ff9434）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3A93b00d92-c26f-4d16-81ba-02db44bf9a3a%3Adelegate-task%3Aastra-code-review-r1-a8ff9434)。整改提交：`4ee1292def9a9d25d2da71accb8511219d3c6dff`。
  - 代码 R2 独立复审（Astra，`704154a2..4ee1292d`，增量 `a8ff9434..4ee1292d`）：**REQUEST_CHANGES**（2 P0 + 6 P1，F1–F8），见 [Astra 代码 R2 独立复审（704154a2..4ee1292d）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3A93b00d92-c26f-4d16-81ba-02db44bf9a3a%3Adelegate-task%3Aastra-code-review-r2-4ee1292d)。整改提交：`6b68aebf2f2bacf9bd0989f9398095295244e0fe`。
  - 代码 R3 独立复审（Astra，`704154a2..6b68aebf`，增量 `4ee1292d..6b68aebf`）：**REQUEST_CHANGES**（2 P0 + 6 P1，`P0-01`、`P0-02`、`P1-01`–`P1-06`），见 [Astra 代码 R3 独立复审（704154a2..6b68aebf）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Ad17d587a-68db-4596-aa6b-bdb91159431a%3Adelegate-task%3Aastra-code-review-r3-6b68aebf)。整改提交：`19a95ebcca22f57c3bba32d4e42beebc0e1ad475`。
  - 代码 R4 独立复审（Astra，`704154a2..19a95ebc`，增量 `6b68aebf..19a95ebc`）：**REQUEST_CHANGES**（1 P0 + 3 P1，`P0-01`、`P1-01`–`P1-03`），见 [Astra 代码 R4 独立复审（704154a2..19a95ebc）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Ad17d587a-68db-4596-aa6b-bdb91159431a%3Adelegate-task%3Aastra-code-review-r4-19a95ebc)。整改提交：`0db8d1f03c406347c03f38efc63fa483c03aaf01`。
  - 代码 R5 独立复审（Astra，`704154a2..0db8d1f0`，增量 `19a95ebc..0db8d1f0`）：**REQUEST_CHANGES**（1 P0 + 3 P1，`P0-01`、`P1-01`–`P1-03`），见 [Astra 代码 R5 独立复审（704154a2..0db8d1f0）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Ad17d587a-68db-4596-aa6b-bdb91159431a%3Adelegate-task%3Aastra-code-review-r5-0db8d1f0)。整改提交：`3525c6ee7091d996f22335a6e0e0470387f0dde0`。
  - 代码 R6 独立复审（Astra，`704154a2..3525c6ee`，增量 `0db8d1f0..3525c6ee`）：**REQUEST_CHANGES**（0 P0 + 3 P1，`P1-01`–`P1-03`），见 [Astra 代码 R6 独立复审（704154a2..3525c6ee）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Ad17d587a-68db-4596-aa6b-bdb91159431a%3Adelegate-task%3Aastra-code-review-r6-3525c6ee)。整改提交：`db1592c7ea6b575fb1a8b7005683c82be12650ae`。
  - 代码 R7 独立复审（Astra，`704154a2..db1592c7`，增量 `3525c6ee..db1592c7`）：**REQUEST_CHANGES**（1 P0 + 3 P1，`P0-01`、`P1-01`–`P1-03`；R4/R5/R6 全部 73 项独立+仓库回归及 20/20 E2E 全绿），见 [Astra 代码 R7 独立复审（704154a2..db1592c7）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3A3729484f-1d9d-4c96-ad94-a30d48bb4e64%3Adelegate-task%3Aastra-code-review-r7-db1592c7)。全部 4 项 Finding 已完成整改与双端验证，即将提交固定 SHA 送 Astra 代码 R8 独立复审。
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
   - 模块级前景共享降级轮询时钟（[`src/hooks/useCsConversationSync.ts`](../../src/hooks/useCsConversationSync.ts)）、15 个 `support.*` + 7 个 `presales.*` 静默失效矩阵（[`src/realtime/notificationInvalidation.ts`](../../src/realtime/notificationInvalidation.ts)）、`appStore` 商家摘要协调器（`dispatchSeq` 去重 + `(merchantId, dutyTenureKey)` 作用域 + `summaryAccessEpoch` + 独立单调 `merchantSummaryForbiddenGen`）、父级共享授权与同步控制器（`bulk_release` `bulkAuthGen`、目标会话级 `targetRevocationGensRef` + 响应式 `listDowngradeGens` 渲染门禁与单次重验、结构化不可读水位 `threadListAuthStateRef`、双频道 `release` `409 STATE_CONFLICT` 保守失效）。
   - 仅用于展示的三域独立新鲜度 + 独立显式认领凭据层预览覆盖层（[`src/components/support/threadPreviewOverlay.ts`](../../src/components/support/threadPreviewOverlay.ts)）、同作用域背景单飞 + trailing 增量拉取、受控列表→详情即时驱动，以及三路径确认契约的乐观发送（[`src/components/support/optimisticOutgoing.ts`](../../src/components/support/optimisticOutgoing.ts)、[`src/components/support/ReplyComposer.tsx`](../../src/components/support/ReplyComposer.tsx) 发送即清草稿且失败恢复）。
4. **Astra 代码 R7 复审全部 4 项 Finding（`P0-01`、`P1-01`–`P1-03`）收口**
   - **R7 P0-01 + P1-01**：[`MerchantSupportPage.tsx`](../../src/pages/MerchantSupportPage.tsx) 新增独立的响应式目标降权代次 `listDowngradeGens`（每次真实列表降权递增 `targetRevocationGensRef` 时同步写入状态，不因同批后续列表缺行而丢失），透传 `listDowngradeGen` 至双频道面板（[`MerchantAfterSalesPane.tsx`](../../src/components/merchant/MerchantAfterSalesPane.tsx)、[`MerchantPreSalesSheet.tsx`](../../src/components/merchant/MerchantPreSalesSheet.tsx)）。双频道面板在 `ticketState`/`detailState` 与 `latest*SnapshotRef` 记录提交时 `targetRevocationGen`，渲染期同步门禁立即失效 `targetRevocationGen < listDowngradeGen` 的旧正文与 `ticketRef`/`detailRef`，并由独立 `listDowngradeGen` 消费 `useEffect` 对已加载缓存或已失效前景 GET 单次清缓存并触发重验，彻底解决同批两份列表（`A claimable` → 仅剩 `B`）导致正文残留与冷启动骨架屏卡死。
   - **R7 P1-02**：[`threadPreviewOverlay.ts`](../../src/components/support/threadPreviewOverlay.ts) 新增独立 `claimAuthorityLayer`（记录显式认领/接管的 `seq`、`activityAt`、`targetRevocationGen`），普通详情 GET 与非认领回复可更新 `messageLayer`/`businessMetaLayer` 但永不授予或抹除 `claimAuthorityLayer`，仅在 `canReadFullText === false`、撤权清理或作用域切换时清除；[`MerchantSupportPage.tsx`](../../src/pages/MerchantSupportPage.tsx) 的 `load()`/`loadPreSales()` 豁免判断与列表行渲染统一改读 `claimAuthorityLayer`，确保撤权前旧列表与普通详情 GET 任意先后顺序均保留并升级新消息预览。
   - **R7 P1-03**：[`server/src/__tests__/support-after-sales-ai.test.ts`](../../server/src/__tests__/support-after-sales-ai.test.ts) 第 833 行对齐契约新增字段，保留原有 `preSalesUnread: 1`/`afterSalesUnread: 4`/`totalUnread: 5` 校验并覆盖 `merchantId`、`dutyTenureKey` 及三个待人工计数（全量审计确认后端测试中无其它严格 `toEqual` 遗漏）。
   - **回归测试**：[`SupportWorkbenchReviewRegressions.test.tsx`](../../src/components/support/SupportWorkbenchReviewRegressions.test.tsx) 新增 `R7 P0-01`、`R7 P1-01`、`R7 P1-02`（含旧列表先到与普通 GET 先到双序）双频道回归（全文件 28/28 通过）。
5. **红线守卫**
   - 未改动单向已读回执规则、800ms 2D dwell 门禁（叠加 `modalDepth > 0` 与抽屉遮挡暂停）、AI 告知条常驻（`version = '1.2'`）、严格模式/共享开关与认领归属语义；未修改 `prisma/schema.prisma`、迁移、CI workflow、Dockerfile 或依赖。

## 待完成

- 提交 R7 整改提交并以固定 SHA 送 Astra 独立代码 R8 复审至 `APPROVE`。
- 推送分支并创建 PR（`base: develop`，创建时即带 `run-e2e` 标签），跟踪 GitHub Actions CI 至逐项全绿（`CI OK`）。
- 清理本地临时测试 Docker 容器 `monexus-test-support-wb`，停等 Owner 批准合入 `develop`。

## 已批准的设计决策

- 全量 10 项架构与并发决策详见 [`docs/handoffs/fix-support-workbench-entry-and-sync.contract.md`](fix-support-workbench-entry-and-sync.contract.md)，均已获 Astra R1–R4 方案复审 `APPROVE`。

## 风险与阻断

- 当前无阻断；最终合并门禁以 GitHub Actions `CI OK`（含全量 6-shard 后端测试与 `run-e2e` 全部 E2E 套件）与 Astra 代码复审 `APPROVE` 为准。

## 验证记录（R7 整改后提交前工作区）

| 命令 | 结果（exit code） | 备注 |
|---|---|---|
| `NODE_OPTIONS="--max-old-space-size=4096" npm run build` | PASS (0) | 前端 `tsc -b` + `vite build` |
| `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build` | PASS (0) | 后端 `tsc` + `check:build` |
| `npm run lint` | PASS (0) | 0 errors，64 warnings（<= 65 上限） |
| `npm run test:architecture && npm run check:architecture && npm run check:migrations` | PASS (0) | 架构测试、规则与迁移检查全过 |
| `NODE_OPTIONS="--max-old-space-size=4096" npm test` | PASS (0) | **334/334 测试文件，3,070/3,070 用例全通过**（含 `SupportWorkbenchReviewRegressions.test.tsx` 28/28、`SupportWorkbenchEntryAndSync.test.tsx` 12/12、`chatContrast.test.ts` 3/3、`MerchantSupportPage.test.tsx` 22/22、`MerchantCsP1.test.tsx` 21/21、`PreSalesAndBuyerSync.test.tsx` 70/70、`appStore.test.ts` 21/21） |
| `TEST_DATABASE_URL=... REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- src/__tests__/merchant-workbench-summary-and-preview.test.ts src/__tests__/multi-cs-p1-access-and-duty.test.ts src/__tests__/cs-im-list-backend.test.ts src/__tests__/cs-read-receipts.test.ts src/__tests__/cs-realtime-and-auth.test.ts src/__tests__/cs-unified-inbox.test.ts src/__tests__/support-merchant-conversations.test.ts src/__tests__/pre-sales-conversations.test.ts src/__tests__/support-tickets.test.ts src/__tests__/support-after-sales-ai.test.ts` | PASS (0) | 隔离 PG16 容器 `monexus-test-support-wb` **10/10 文件、59/59 用例全通过**（注：批量执行中 `cs-im-list-backend.test.ts:982` 曾因前序表截断后的 PG 统计波动出现一次 `Sort` 节点，单独复跑 5/5 退出码 0 通过；`support-after-sales-ai.test.ts` 含 R7 P1-03 一次性通过） |
| `npx playwright test --workers=1 e2e/support-workbench-entry-and-sync.spec.ts` | PASS (0) | **2/2 通过**（11 人满员 + 全顶部条 + 邮箱未验证横幅下全 7 视口 `scrollTop === 0` + 启用态按钮严格 `elementFromPoint` + 4 主题零溢出 + 裸路径自动定位） |
| `npx playwright test --workers=1 e2e/support-merchant-conversations.spec.ts` | PASS (0) | **1/1 通过**（重置并重新 seed `monexus_test` 后执行） |
| `npx playwright test --workers=1 e2e/paid-customer-service.spec.ts -g "mobile chat composer single-line\|Phase 1 PR 3:\|Phase 2 PR 6:\|Order A:\|Order B:"` | PASS (0) | **5/5 通过** |
| `npx playwright test --config playwright.mobile-island.config.ts e2e/mobile-island-merchant-final.spec.ts` | PASS (0) | **12/12 通过** |

## 未运行 / 无法验证

- 全量 6-shard 后端套件、真实 Redis/MinIO 集成测试及 `paid-customer-service.spec.ts` 其余 R2–R25 分片将在 PR（带 `run-e2e` 标签）的 GitHub Actions CI 中完整执行并逐项核对。

## 下一步

- 提交 R7 整改提交并基于 `704154a2..HEAD`（增量 `db1592c7..HEAD`）发起 Astra（`gpt-6.3-astra` `reasoningEffort: high`, `serviceTier: priority`）代码 R8 独立复审。
