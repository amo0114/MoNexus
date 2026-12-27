# Handoff: fix-support-workbench-entry-and-sync

- **Spec / 契约**: [`docs/handoffs/fix-support-workbench-entry-and-sync.contract.md`](fix-support-workbench-entry-and-sync.contract.md)
- **审查记录**:
  - 方案复审（Astra `gpt-6.3-astra` `reasoningEffort: high`, `serviceTier: priority`）：R1 → R4 全量 10 项 Finding 收口后 **APPROVE**。
  - 代码 R1 独立复审（Astra，`704154a2..a8ff9434`）：**REQUEST_CHANGES**（4 P0 + 8 P1 + 3 项测试完备性意见），见 `[Astra 代码 R1 独立复审（704154a2..a8ff9434）](t3-thread://v2/f68715a5-e123-4146-a0d6-ecd29e5b9dc2/thread:delegated-task:command%3Amcp%3A93b00d92-c26f-4d16-81ba-02db44bf9a3a%3Adelegate-task%3Aastra-code-review-r1-a8ff9434)`。全部 12 项代码问题与 3 项测试完备性意见已完成整改并验证通过，即将提交固定 SHA 送 Astra 代码 R2 复审。
- **写入负责人**: Antigravity（更新时间 2026-12-27）
- **分支 / worktree**: `fix/support-workbench-entry-and-sync` / `/root/projects/worktrees/fix-support-workbench-entry-and-sync`
- **Base**: `origin/develop@704154a2eeb4fda523698a011d6a2de342add776`
- **隔离资源**: 独立可丢弃 PostgreSQL 16 Docker 容器 `monexus-test-support-wb`（端口 `127.0.0.1:55432`，库名 `monexus_test_support_wb` / `monexus_test`，`REDIS_ENABLED=false`；终态交付前清理容器）

## 已完成（附证据）

1. **全站入口防误导与共享组件收口**
   - 新增 [`src/components/support/SupportEntryLinks.tsx`](../../src/components/support/SupportEntryLinks.tsx) 与 `hasMerchantSupportEntry`（[`src/auth/merchantAccess.ts`](../../src/auth/merchantAccess.ts)），在营店主、停用可读店主与在职客服在顶栏、移动抽屉、头像悬浮卡、个人中心商家卡、商家中心导航、付费客服页、商家申请页与邀请加入页统一呈现「商家接待台」(`/merchant-support`) 与实时角标；`pending`/`rejected`（无客服任职）、普通买家、管理员与封禁账号均不可见（同步收口 `MerchantShell` 的 `conversations` 门禁）。
   - 全站买家视角入口、返回链接与无障碍标签统一为「我的咨询」/「返回我的咨询」/「全部我的咨询」/「我的咨询列表」/「我的咨询工作台空状态」/「我的咨询频道」/「搜索我的咨询」（含 `PreSalesChatPanel.tsx` 移动端致命错误页返回链接）。
2. **商家接待台全屏三栏工作台、自动频道定位与跨频道待人工强提醒**
   - [`src/pages/MerchantSupportPage.tsx`](../../src/pages/MerchantSupportPage.tsx)、[`src/components/merchant/MerchantAfterSalesPane.tsx`](../../src/components/merchant/MerchantAfterSalesPane.tsx)、[`src/components/merchant/MerchantPreSalesSheet.tsx`](../../src/components/merchant/MerchantPreSalesSheet.tsx) 废除聊天 `SideSheet`，实现 `>=1280px` 三栏、`1024–1279px` 二栏 + 可折叠上下文抽屉、`<1024px` 独立全屏单栏钻取 + 上下文抽屉；店主复用 `MerchantShell navPresentation="drawer"` 无 240px 侧栏占宽；覆盖 7 视口零横向溢出与 4 主题 WCAG AA `>= 4.5:1`。
   - 后端 [`server/src/modules/support/readState.ts`](../../server/src/modules/support/readState.ts) 在线性化事务内扩展 `merchantId`、`dutyTenureKey`、`preSalesWaitingHuman`、`afterSalesWaitingHuman`、`totalWaitingHuman`（计入售前逻辑到期）；[`server/src/lib/conversationListSummaries.ts`](../../server/src/lib/conversationListSummaries.ts) 以单语句同快照授权 + `LEFT JOIN LATERAL` 输出商家列表 `lastMessage` 预览（`canReadFullText: false` 恒返回 `null`）。
   - 裸 `/merchant-support` 在内存态按待人工自动定位（不改写 URL `?channel=`），跨频道待人工常驻角标与强提醒条支持一键跳转至对侧 `waiting_human` 第 1 页。
3. **买家与商家双端消息即时同步、三域预览覆盖层与乐观发送**
   - 模块级前景共享降级轮询时钟（[`src/hooks/useCsConversationSync.ts`](../../src/hooks/useCsConversationSync.ts)）、15 个 `support.*` + 7 个 `presales.*` 静默失效矩阵（[`src/realtime/notificationInvalidation.ts`](../../src/realtime/notificationInvalidation.ts)）、`appStore` 商家摘要协调器（`dispatchSeq` 去重 + `(merchantId, dutyTenureKey)` 作用域 + `summaryAccessEpoch`）、父级共享授权与同步控制器（`bulk_release` `bulkAuthGen`、目标会话级迟到撤权清理与双频道 `release` `409 STATE_CONFLICT` 保守失效）。
   - 仅用于展示的三域独立新鲜度预览覆盖层（[`src/components/support/threadPreviewOverlay.ts`](../../src/components/support/threadPreviewOverlay.ts)）、同作用域背景单飞 + trailing 增量拉取、受控列表→详情即时驱动，以及三路径确认契约的乐观发送（[`src/components/support/optimisticOutgoing.ts`](../../src/components/support/optimisticOutgoing.ts)、[`src/components/support/ReplyComposer.tsx`](../../src/components/support/ReplyComposer.tsx) 发送即清草稿且失败恢复）。
4. **Astra 代码 R1 复审全部 12 项 Finding + 3 项测试完备性收口**
   - **P0-01**：双频道工作台详情面板（[`MerchantAfterSalesPane.tsx`](../../src/components/merchant/MerchantAfterSalesPane.tsx)、[`MerchantPreSalesSheet.tsx`](../../src/components/merchant/MerchantPreSalesSheet.tsx)）在全部 5 条请求路径（详情 GET、个人 `/read`、公开回执、回复 POST、操作 POST）的迟到/失焦 catch 分支接入 `notifyLateErrorIfSameShop`，切会话 A→B 或卸载后仍按目标 `conversationNo` 即时擦除 A 的缓存/列表预览并正确触发跨会话店铺撤权。
   - **P0-02**：严格区分普通 GET 与成功 mutation 提交（`lastAuthorizingMutationCommitSeqRef` 与 `businessMetaLayer.isMutationCommit === true`），普通详情 GET 永不可覆写列表权降级（`canReadFullText: false`）。
   - **P0-03**：`appStore` 持久化当前作用域 `merchantSupportSummaryForbiddenScope/Reason`，当前活跃 `(sessionKey, merchantId, dutyTenureKey)` 的 summary 403 立即驱逐已打开工作台；`loadSelf()` 成功前同步调用 `confirmMerchantSupportScope` 保证离职再入职不误驱逐。
   - **P0-04**：[`conversationListSummaries.ts`](../../server/src/lib/conversationListSummaries.ts) 在同一 SQL MVCC 快照内返回实时授权字段与 `LATERAL` 预览；[`merchantTickets.ts`](../../server/src/modules/support/merchantTickets.ts) 与 [`preSales/merchantService.ts`](../../server/src/modules/preSales/merchantService.ts) 按 `liveAuth` 复算权限，并发接管/归还/改派时剔除不可发现行（修正 `total`）或同步收紧 `viewerAccess`/`receptionStatus`/`claimedBy`/`assignee` 与 `lastMessage: null`。
   - **P1-01**：[`readState.ts`](../../server/src/modules/support/readState.ts) 将 `getMerchantUnreadSummary` 改为单条 CTE SQL 语句（`ps_disc`/`as_disc`），4 项计数共享同一 MVCC 原子快照。
   - **P1-02**：三域覆盖层按乐观消息 `clientId` 精准清理（`clearOptimisticClientId`），A→B 切换后 A 的 2xx/错误仅清除自身 `clientId`（并在 2xx 时投影确认消息），绝不误清或遮挡较新消息。
   - **P1-03**：[`SupportInboxPanel.tsx`](../../src/components/support/SupportInboxPanel.tsx) 为每页分页结果记录行级 `rowSnapshotSeqByRoute`，Page 2 显式 `readByCounterparty: null` 正确覆盖早于 Page 2 的详情已读态。
   - **P1-04**：双频道 `loadDetail` 在初始前景 GET 尚在途且背景增量 GET 失败时始终释放单飞锁并排空合并的 trailing 刷新。
   - **P1-05**：桌面端收紧顶部条、值班/在线态双栏与工作台纵向高度（`overflow-y-auto` + 桌面端消息区 `min-h-[84px]`），移动端保留触控内边距；实机 Playwright `elementFromPoint` 覆盖 7 视口全按钮可点零裁切。
   - **P1-06**：`<1024px` 移动端全屏详情顶部内置跨频道待人工强提醒条与一键跳转，同时背景页头隐藏重复条并加 `inert` / `aria-hidden`。
   - **P1-07**：清零商家工作台、值班/在线/接待条、输入器及入口组件中的低对比度 token，[`chatContrast.test.ts`](../../src/components/support/chatContrast.test.ts) 增补 8 文件静态回归守卫与 4 主题 `>= 4.5:1` 断言。
   - **P1-08**：[`MerchantCustomerServicePage.tsx`](../../src/pages/merchant/MerchantCustomerServicePage.tsx)、[`MerchantApplyPage.tsx`](../../src/pages/MerchantApplyPage.tsx)、[`MerchantSupportJoinPage.tsx`](../../src/pages/MerchantSupportJoinPage.tsx) 全部切到共享 `<MerchantSupportEntryLink>` 并严格拦截管理员与封禁账号。
   - **测试完备性**：修正买家工作台非假阳性同步用例，新增 [`SupportWorkbenchReviewRegressions.test.tsx`](../../src/components/support/SupportWorkbenchReviewRegressions.test.tsx)（8/8 覆盖 P0-01..P0-03、P1-02..P1-08），扩展 [`merchant-workbench-summary-and-preview.test.ts`](../../server/src/__tests__/merchant-workbench-summary-and-preview.test.ts)（并发释放/改派/`merchant_internal` 优先/双频道 `bulk_release` 原子摘要），扩展 [`e2e/support-workbench-entry-and-sync.spec.ts`](../../e2e/support-workbench-entry-and-sync.spec.ts)（7 视口 `elementFromPoint` 真可点校验）。
5. **红线守卫**
   - 未改动单向已读回执规则、800ms 2D dwell 门禁（叠加 `modalDepth > 0` 与抽屉遮挡暂停）、AI 告知条常驻（`version = '1.2'`）、严格模式/共享开关与认领归属语义；未修改 `prisma/schema.prisma`、迁移、CI workflow、Dockerfile 或依赖。

## 待完成

- 提交 R1 整改提交并以固定 SHA 送 Astra 独立代码 R2 复审至 `APPROVE`。
- 推送分支并创建 PR（`base: develop`，创建时即带 `run-e2e` 标签），跟踪 GitHub Actions CI 至逐项全绿（`CI OK`）。
- 清理本地临时测试 Docker 容器 `monexus-test-support-wb`，停等 Owner 批准合入 `develop`。

## 已批准的设计决策

- 全量 10 项架构与并发决策（单语句 MVCC 授权预览、父级共享授权代次 + `release` 409 目标级撤权、发送三路径确认、三域独立新鲜度覆盖层、`merchantId` + `dutyTenureKey` 协调器、全站文案与移动端错误页链接）详见 [`docs/handoffs/fix-support-workbench-entry-and-sync.contract.md`](fix-support-workbench-entry-and-sync.contract.md)，均已获 Astra R1–R4 方案复审 `APPROVE`。

## 风险与阻断

- 当前无阻断；最终合并门禁以 GitHub Actions `CI OK`（含全量 6-shard 后端测试与 `run-e2e` 全部 E2E 套件）与 Astra 代码复审 `APPROVE` 为准。

## 验证记录（R1 整改后提交前工作区）

| 命令 | 结果（exit code） | 备注 |
|---|---|---|
| `NODE_OPTIONS="--max-old-space-size=4096" npm run build` | PASS (0) | 前端 `tsc -b` + `vite build` |
| `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build` | PASS (0) | 后端 `tsc` + `check:build` |
| `npm run lint` | PASS (0) | 0 errors，64 warnings（上限 65） |
| `npm run test:architecture && npm run check:architecture && npm run check:migrations` | PASS (0) | 23/23 架构测试、规则与迁移检查全过 |
| `NODE_OPTIONS="--max-old-space-size=4096" npm test` | PASS (0) | **334/334 测试文件，3,050/3,050 用例通过**（含 `SupportWorkbenchEntryAndSync.test.tsx` 12/12、`SupportWorkbenchReviewRegressions.test.tsx` 8/8 与四主题对比度 `chatContrast.test.ts` 3/3） |
| `TEST_DATABASE_URL=... REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- src/__tests__/merchant-workbench-summary-and-preview.test.ts src/__tests__/multi-cs-p1-access-and-duty.test.ts src/__tests__/cs-im-list-backend.test.ts src/__tests__/cs-read-receipts.test.ts src/__tests__/cs-realtime-and-auth.test.ts src/__tests__/support-merchant-conversations.test.ts src/__tests__/pre-sales-conversations.test.ts` | PASS (0) | 隔离 PG16 容器 `monexus-test-support-wb` **7/7 文件、38/38 用例全通过**（含 P0-04 并发接管/归还/改派 MVCC 隔离、平台内部备注过滤与 P1-01 双频道 `bulk_release` 单语句原子摘要） |
| `npx playwright test e2e/support-workbench-entry-and-sync.spec.ts` | PASS (0) | 2/2 通过（含全 7 视口 `elementFromPoint` 实测 `merchant-cross-channel-jump`、`回复买家`、`标记已解决` 零裁切可点） |
| `npx playwright test e2e/support-merchant-conversations.spec.ts` | PASS (0) | 1/1 通过 |
| `npx playwright test e2e/paid-customer-service.spec.ts -g "mobile chat composer single-line\|Phase 1 PR 3:\|Phase 2 PR 6:\|Order A:\|Order B:"` | PASS (0) | 5/5 核心跨端/滚动/2D 回执/工作台回归用例全通过 |
| `npx playwright test --config playwright.mobile-island.config.ts e2e/mobile-island-merchant-final.spec.ts` | PASS (0) | 12/12 通过 |

## 未运行 / 无法验证

- 全量 6-shard 后端套件、真实 Redis/MinIO 集成测试及 `paid-customer-service.spec.ts` 其余 R2–R25 列表分页 E2E 分片将在 PR（带 `run-e2e` 标签）的 GitHub Actions CI 中完整执行并逐项核对。

## 下一步

- 提交 R1 整改提交并基于 `704154a2..HEAD`（增量 `a8ff9434..HEAD`）发起 Astra（`gpt-6.3-astra` `reasoningEffort: high`, `serviceTier: priority`）代码 R2 独立复审。
