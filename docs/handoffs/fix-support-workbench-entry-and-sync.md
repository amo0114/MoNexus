# Handoff: fix-support-workbench-entry-and-sync

- **Spec / 契约**: [`docs/handoffs/fix-support-workbench-entry-and-sync.contract.md`](fix-support-workbench-entry-and-sync.contract.md)
- **审查记录**:
  - 方案复审（Astra `gpt-6.3-astra` `reasoningEffort: high`, `serviceTier: priority`）：R1 → R4 全量 10 项 Finding 收口后 **APPROVE**。
  - 代码 R1 独立复审（Astra，`704154a2..a8ff9434`）：**REQUEST_CHANGES**（4 P0 + 8 P1 + 3 项测试完备性意见），见 [Astra 代码 R1 独立复审（704154a2..a8ff9434）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3A93b00d92-c26f-4d16-81ba-02db44bf9a3a%3Adelegate-task%3Aastra-code-review-r1-a8ff9434)。整改提交：`4ee1292def9a9d25d2da71accb8511219d3c6dff`。
  - 代码 R2 独立复审（Astra，`704154a2..4ee1292d`，增量 `a8ff9434..4ee1292d`）：**REQUEST_CHANGES**（2 P0 + 6 P1，F1–F8），见 [Astra 代码 R2 独立复审（704154a2..4ee1292d）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3A93b00d92-c26f-4d16-81ba-02db44bf9a3a%3Adelegate-task%3Aastra-code-review-r2-4ee1292d)。整改提交：`6b68aebf2f2bacf9bd0989f9398095295244e0fe`。
  - 代码 R3 独立复审（Astra，`704154a2..6b68aebf`，增量 `4ee1292d..6b68aebf`）：**REQUEST_CHANGES**（2 P0 + 6 P1，`P0-01`、`P0-02`、`P1-01`–`P1-06`），见 [Astra 代码 R3 独立复审（704154a2..6b68aebf）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Ad17d587a-68db-4596-aa6b-bdb91159431a%3Adelegate-task%3Aastra-code-review-r3-6b68aebf)。整改提交：`19a95ebcca22f57c3bba32d4e42beebc0e1ad475`。
  - 代码 R4 独立复审（Astra，`704154a2..19a95ebc`，增量 `6b68aebf..19a95ebc`）：**REQUEST_CHANGES**（1 P0 + 3 P1，`P0-01`、`P1-01`–`P1-03`；R3 8 项中 7 项已完全闭环，含 `P1-06` 抗变异通过），见 [Astra 代码 R4 独立复审（704154a2..19a95ebc）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3Ad17d587a-68db-4596-aa6b-bdb91159431a%3Adelegate-task%3Aastra-code-review-r4-19a95ebc)。全部 4 项 Finding 已完成整改与回归验证，即将提交固定 SHA 送 Astra 代码 R5 独立复审。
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
   - **P0-01**（R3）→ 在 R4 中由 R4 P0-01/P1-01/P1-02 完整补齐；**P0-02**、**P1-01**、**P1-02**、**P1-03**、**P1-04**（买家售后）、**P1-05**、**P1-06**（抗变异通过）均已获 Astra R4 核验通过。
5. **Astra 代码 R4 复审全部 4 项 Finding（`P0-01`、`P1-01`–`P1-03`）收口**
   - **R4 P0-01**：分离业务状态新鲜度（`isMutationCommit`）与显式认领/接管授权新鲜度（`grantsClaimAuthority` + `activityAt`）（[`threadPreviewOverlay.ts`](../../src/components/support/threadPreviewOverlay.ts)、[`MerchantAfterSalesPane.tsx`](../../src/components/merchant/MerchantAfterSalesPane.tsx)、[`MerchantPreSalesSheet.tsx`](../../src/components/merchant/MerchantPreSalesSheet.tsx)、[`MerchantSupportPage.tsx`](../../src/pages/MerchantSupportPage.tsx)）。仅显式认领/接管（`claimMemberTicket` / `claimMerchantPreSales` / `activateDutyAndClaim` / `takeover: true`）标记 `grantsClaimAuthority: true`；普通回复、内部备注、分派、解决、关闭等一律为 `false`，永不可凭客户端 `commitSeq` 豁免严格模式列表降权；即便是显式认领，当降权列表携带严格更新的服务端 `lastActivityAt` 时也必须立即清除正文并重验。
   - **R4 P1-01**：[`MerchantSupportPage.tsx`](../../src/pages/MerchantSupportPage.tsx) 新增作用域内 `lastListFullTextByThreadRef`，仅在会话真实发生可读→不可读降权跃迁或存在待清覆盖层时递增 `targetRevocationGen`，连续相同的 `canReadFullText: false` 列表响应不再重复递增代次；双频道面板移除列表降权触发时的自反馈 `onChanged()` 与易误杀在途重验的 `fgPredatesDowngrade`，确保慢速前景重验 GET 可收敛完成且零刷新循环。
   - **R4 P1-02**：在 `lastListFullTextByThreadRef` 阻断在途 `claim` POST 期间重复 `claimable` 列表误增代次的基础上，双频道面板叠加双层纵深兜底：（1）`act`/`runAction` 及 `takeover` 回复若遇 `targetRevocationGen` 变动仍停留在同目标，立即发起单次受控前景重验；（2）当面板停留在 `claimRequired` 认领卡且更新的列表快照（`snapshotStartSeq > lastFgStartSeqRef.current`）升级为 `canReadFullText: true` 时自动重载详情并解除认领卡。
   - **R4 P1-03**：[`PreSalesChatPanel.tsx`](../../src/components/preSales/PreSalesChatPanel.tsx) 新增 `notifyLatePreSalesRevocation` 并在全部 7 处非 owning 错误出口（`advanceReadCursorIfVisible`、`loadDetail`、`reconcileUncertainSend`、`handleSend`、`handleSwitchProduct`、`handleHandoff`、`handleClose`）统一执行同会话原目标路径 `/pre-sales/${targetNo}` 的迟到 401/403/404 撤权与左栏预览清除，同时严格保留 `EMAIL_VERIFICATION_REQUIRED` 与切换商品 `PRODUCT_NOT_FOUND` 例外。
   - **回归测试**：[`SupportWorkbenchReviewRegressions.test.tsx`](../../src/components/support/SupportWorkbenchReviewRegressions.test.tsx) 新增 `R4 P0-01`、`R4 P1-01`、`R4 P1-02`（含中途重复 claimable 列表与他端认领列表升级自动恢复）及 `R4 P1-03` 回归用例（全文件 18/18 通过）。
6. **红线守卫**
   - 未改动单向已读回执规则、800ms 2D dwell 门禁（叠加 `modalDepth > 0` 与抽屉遮挡暂停）、AI 告知条常驻（`version = '1.2'`）、严格模式/共享开关与认领归属语义；未修改 `prisma/schema.prisma`、迁移、CI workflow、Dockerfile 或依赖。

## 待完成

- 提交 R4 整改提交并以固定 SHA 送 Astra 独立代码 R5 复审至 `APPROVE`。
- 推送分支并创建 PR（`base: develop`，创建时即带 `run-e2e` 标签），跟踪 GitHub Actions CI 至逐项全绿（`CI OK`）。
- 清理本地临时测试 Docker 容器 `monexus-test-support-wb`，停等 Owner 批准合入 `develop`。

## 已批准的设计决策

- 全量 10 项架构与并发决策详见 [`docs/handoffs/fix-support-workbench-entry-and-sync.contract.md`](fix-support-workbench-entry-and-sync.contract.md)，均已获 Astra R1–R4 方案复审 `APPROVE`。

## 风险与阻断

- 当前无阻断；最终合并门禁以 GitHub Actions `CI OK`（含全量 6-shard 后端测试与 `run-e2e` 全部 E2E 套件）与 Astra 代码复审 `APPROVE` 为准。

## 验证记录（R4 整改后提交前工作区）

| 命令 | 结果（exit code） | 备注 |
|---|---|---|
| `NODE_OPTIONS="--max-old-space-size=4096" npm run build` | PASS (0) | 前端 `tsc -b` + `vite build` |
| `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build` | PASS (0) | 后端零改动，延续 `19a95ebc` 通过记录 |
| `npm run lint` | PASS (0) | 0 errors，warnings 在 65 上限内 |
| `npm run test:architecture && npm run check:architecture && npm run check:migrations` | PASS (0) | 架构测试、规则与迁移检查全过 |
| `NODE_OPTIONS="--max-old-space-size=4096" npm test` | PASS (0) | **334/334 测试文件，3,060/3,060 用例全通过**（含 `SupportWorkbenchReviewRegressions.test.tsx` 18/18、`SupportWorkbenchEntryAndSync.test.tsx` 12/12、`chatContrast.test.ts` 3/3、`MerchantSupportPage.test.tsx` 22/22、`MerchantCsP1.test.tsx` 21/21、`PreSalesAndBuyerSync.test.tsx` 70/70、`appStore.test.ts` 21/21） |
| `TEST_DATABASE_URL=... REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- ...`（7 套后端集成套件） | PASS (0) | R4 整改仅触及前端，后端零变更；隔离 PG16 容器 7/7 文件、40/40 用例于 `19a95ebc` 全通过 |
| `npx playwright test --workers=1 e2e/support-workbench-entry-and-sync.spec.ts` | PASS (0) | **2/2 通过**（11 人满员 + 全顶部条 + 邮箱未验证横幅下全 7 视口 `scrollTop === 0` + 启用态按钮严格 `elementFromPoint` + 4 主题零溢出 + 裸路径自动定位） |
| `npx playwright test --workers=1 e2e/support-merchant-conversations.spec.ts` | PASS (0) | **1/1 通过** |
| `npx playwright test --workers=1 e2e/paid-customer-service.spec.ts -g "mobile chat composer single-line\|Phase 1 PR 3:\|Phase 2 PR 6:\|Order A:\|Order B:"` | PASS (0) | **5/5 通过** |
| `npx playwright test --config playwright.mobile-island.config.ts e2e/mobile-island-merchant-final.spec.ts` | PASS (0) | **12/12 通过** |

## 未运行 / 无法验证

- R4 整改零后端文件变更，未重复运行后端 PG 集成测试（已于 `19a95ebc` 7/7 文件 40/40 通过）；全量 6-shard 后端套件、真实 Redis/MinIO 集成测试及 `paid-customer-service.spec.ts` 其余 R2–R25 分片将在 PR（带 `run-e2e` 标签）的 GitHub Actions CI 中完整执行并逐项核对。

## 下一步

- 提交 R4 整改提交并基于 `704154a2..HEAD`（增量 `19a95ebc..HEAD`）发起 Astra（`gpt-6.3-astra` `reasoningEffort: high`, `serviceTier: priority`）代码 R5 独立复审。
