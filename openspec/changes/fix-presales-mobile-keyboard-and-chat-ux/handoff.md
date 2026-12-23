# Handoff: `fix-presales-mobile-keyboard-and-chat-ux`

- Spec / 契约: `openspec/changes/fix-presales-mobile-keyboard-and-chat-ux/`（`proposal.md`、`design.md`、`specs/presales-mobile-chat-ux/spec.md`、`tasks.md`）
- 审查记录: 待提交独立 Astra 审查（`gpt-6.3-astra` high+priority）
- 写入负责人: Neon 主线程（更新时间 2026-12-23）
- 分支 / worktree: `fix/presales-mobile-keyboard-and-chat-ux` / `/root/projects/worktrees/presales-mobile-keyboard-and-chat-ux`
- Base: `origin/develop@bc687fcb`；已验证 revision: 待本地全量验证与提交后更新
- 隔离资源: 独立 worktree（未改动主工作区 `/root/projects/MoNexus-new`）；纯前端范围，零后端 API/Prisma/迁移/CI 改动

## 已完成（附证据）

- 严格按 OpenSpec 2.1.0 建档并通过 `openspec validate fix-presales-mobile-keyboard-and-chat-ux --strict --no-interactive`（4/4 artifacts complete）。
- **四项公共抽象落地**：
  1. `src/hooks/useMobileVisualViewport.ts`：新增底层 `measureMobileVisualViewport` / `useMobileVisualViewportRaw`（真实 `height`/`offsetTop`/`scale`/`pinchZoomed`/`isShortViewport`/`keyboardOpen`，区分双指缩放与 Android `resizes-content`），保留既有 `useMobileVisualViewport` 向后兼容。
  2. `src/components/support/AiDisclosureBanner.tsx`：全变体为 `《隐私政策》v1.2` 添加 `whitespace-nowrap`，移除重复「转人工」引导，收紧 `compact` 变体为 2–3 行常驻紧凑展示。
  3. `src/components/support/chatTimeline.ts`：新增严格基于 `Asia/Shanghai` 的居中时间分隔与 5 分钟合并工具（跨日强制分隔；绝不修改全局 `formatTime`）。
  4. `src/components/support/chatStyles.ts`：抽取共享买家/对方/AI/内部备注气泡与居中时间分隔样式令牌（买家气泡使用主题已验对比度的 `--color-primary` / `--color-on-primary`，零 `var()` 透明度修饰）。
- **P1 移动端 iOS 键盘顶飞修复与布局压缩**：
  - `src/components/Layout.tsx` + `src/styles/20-base.css` + `src/pages/PreSalesPage.tsx`：仅在移动端售前沉浸路由按 `visualViewport` 锁定壳高与偏移（无 `visualViewport` 退 `100dvh`，双指缩放与横屏短屏降级自动解锁，离开路由/卸载完整清理 `.presales-immersive-lock`）；打通 `min-h-0` 收缩链，解除锁屏/键盘态消息区 `225px` 下限，键盘态移除重复底部安全区，确保 `AiDisclosureBanner` 真实可见且发送稳定携带 `aiDisclosureVersion`。
  - `src/components/preSales/PreSalesChatPanel.tsx`：键盘态单行压缩顶栏（保留接待状态、告知条、紧凑转人工与「···」菜单）；商品条首次完整展示、键盘真占位自动收起并保留恢复入口、支持手动收起/恢复且绝不自动切换商品；实现纯前端真实逐条发送态（`发送中…` / `已发送` / `待确认·重试核对` 复用原 `K1` / `发送失败` 重试与取消，绝不展示无回执的「已送达」「已读」与伪造思考动画）；输入区减重（纯文本进 placeholder、AI 态去重复底部防敏警示、纯人工态保留短提示、移动端 `>= 1500` 字显计数、桌面保留实时计数、输入态隐藏辅助行但近上限仍提示）。
- **P2 同类全站核查与统一**：
  - `src/components/support/TicketThread.tsx` 与 `src/components/merchant/MerchantPreSalesSheet.tsx` 同步接入 `chatTimeline.ts` 与 `chatStyles.ts`；买家侧隐藏视觉 `我 ·`（保留 `sr-only`），商家/管理员/AI/内部备注保留发件人与审计标识。
- **补充缺陷（2026-12-23 13:58 真机反馈）：商品详情页及全站客服入口稳定渲染**：
  - 根因：PDP 串行等待商品详情返回后再发 `/api/pre-sales/entry`，且 `usePreSalesEntry` 缺少 `loading` 状态，探测期间 `MobilePurchaseBar` 默认渲染「售后指引」再跳变「客服 AI」。
  - 修复：`usePreSalesEntry.ts` 新增 `productId` 并行探测与 `status`/`loading` 显式状态；`ProductDetailPage.tsx` 挂载即并行发单个 `?productId=` 探测（自营商品返回后同步退出不留骨架）；`MobilePurchaseBar.tsx` 探测中渲染固定 `48×44` 中性骨架并在空闲时同步切换至最终态（零 1 帧闪现「售后指引」，同时保留聚焦/按压/弹窗交互锁 `P1-05`）；`DesktopPurchasePanel.tsx`、`ProductDetailTablet.tsx`、平板滚动底栏、`PreSalesEntryTrigger.tsx`、`MerchantSupportModal.tsx` 与 `ShopPage.tsx` 全站同批统一并行探测与中性骨架。
  - 全站其余入口核查：`OrderDetailModal.tsx`（`联系商家`/`联系平台`）、`NavbarActions.tsx` 与 `MobileNavDrawer.tsx`（`客服消息`/`店铺客服`）均为静态或随订单快照同步判定，无先错后对跳变。
- **交接欠账回写**：同 PR 补齐 `redesign-presales-entry-and-chat/handoff.md` 与 `add-paid-customer-service-v1/handoff.md` 终态记录（未记录任何运营账号/额度事实）。

## 待完成

- 完成全量本地验证（OpenSpec strict、build、lint、架构/迁移检查、全量 Vitest 单测、Playwright 移动端及售前 E2E）。
- 完成独立 Astra 代码审查循环直至 `APPROVE`，开 PR 回 `develop`（带 `run-e2e` 标签）并核对全部 CI 检查项（含 CodeQL）全绿后汇报 Owner 停下。

## 已批准的设计决策

- Owner 批准三项体验与合规方案全部按 Astra 推荐实施（2026-12-23），并纳入 2026-12-23 13:58 补充缺陷（PDP 冷打开客服入口跳变 + 全站入口同类核查）。
- 明确不做项：告知移入消息流/可关闭/默认折叠/键盘态隐藏、本地缓存绕过 R3a、伪造思考/在线/已读、全站永久锁滚、修改全局 `formatTime`、移除寒暄防滥用规则、后端 `aiReplyState`（二期另立）。

## 风险与阻断（及独立登记的 P1 后续项）

- **另立 P1 后续核查（本 PR 不硬套）**：核查 `src/pages/SupportTicketPage.tsx` 与 `src/pages/SupportNewPage.tsx` 发现售后工单建单/追问在发送 `aiDisclosureVersion` 前尚未实施与售前对等的 2D 可视区可见性门禁（仅靠 `AiDisclosureBanner` 渲染条件提交）；已按范围约束记录为独立 P1 后续核查任务，待另立专项处理。

## 验证记录

| 命令 | 结果（exit code） | revision |
|---|---|---|
| `OPENSPEC_TELEMETRY=0 openspec validate fix-presales-mobile-keyboard-and-chat-ux --strict --no-interactive` | PASS（exit 0，valid） | R1 待审查提交 |
| `npm run build` (`tsc -b && vite build`) | PASS（exit 0，2685 modules） | R1 待审查提交 |
| `npm run lint` | PASS（exit 0） | R1 待审查提交 |
| `npm run test:architecture && npm run check:architecture && npm run check:migrations` | PASS（exit 0） | R1 待审查提交 |
| `npm test -- --run`（全量前端 Vitest，含 `tailwindVarOpacity.test.ts`） | PASS（exit 0，317/317 文件，2,799/2,799 用例） | R1 待审查提交 |
| `npx playwright test --config=playwright.mobile-island.config.ts e2e/mobile-island-quality.spec.ts` | PASS（exit 0，18/18 用例，含冷打开 PDP 延迟探测零跳变） | R1 待审查提交 |
| `CI=1 E2E_BASE_URL=http://127.0.0.1:5189 npx playwright test e2e/paid-customer-service.spec.ts -g "mobile full-screen pre-sales chat"` | PASS（exit 0，1/1 用例，含 7 视口、`P2-R2-01`、`P2-R3-01` 与 iOS 键盘 `visualViewport` 告知/上报校验） | R1 待审查提交 |
| `CI=1 E2E_BASE_URL=http://127.0.0.1:5189 npx playwright test e2e/product-gallery-interactions.spec.ts` | PASS（exit 0，12/12 用例） | R1 待审查提交 |
| `git diff --check` | PASS（exit 0） | R1 待审查提交 |

## 未运行 / 无法验证

- `e2e/paid-customer-service.spec.ts` 第 1 条全栈数据库用例（依赖后端 + `monexus_test` 数据库）与后端 6 个 shard：本 PR 为纯前端改动，零后端/Prisma/迁移改动；创建 PR 时携带 `run-e2e` 标签，由 GitHub Actions CI 完整执行并逐项核对 `CI OK`（含 CodeQL）。

## 下一步

- 提交 R1 快照并派发独立 Astra 代码审查（`gpt-6.3-astra` high+priority），修复复审至 `APPROVE` 后开带 `run-e2e` 标签的 PR 回 `develop`，等 CI 全绿后停下汇报 Owner。
