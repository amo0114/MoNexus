# Tasks: `fix-presales-mobile-keyboard-and-chat-ux`

## 1. 共享底层抽象（严格控制在四项）
- [x] **T1.1**：扩展 `src/hooks/useMobileVisualViewport.ts`，抽取纯测量函数 `measureMobileVisualViewport` 与底层 Hook `useMobileVisualViewportRaw`（输出 `supported`/`height`/`offsetTop`/`offsetLeft`/`scale`/`pinchZoomed`/`bottomOffsetPx`/`keyboardOpen`/`layoutHeight`），兼容既有 `useMobileVisualViewport` 接口并避免双指缩放误判为键盘弹起。
- [x] **T1.2**：更新 `src/components/support/AiDisclosureBanner.tsx`，全站统一为 `《隐私政策》v1.2` 添加 `whitespace-nowrap`（售前 + 售后共用），精简冗余「转人工」说明并完善 `compact` 2–3 行常驻变体。
- [x] **T1.3**：新增 `src/components/support/chatTimeline.ts`（`Asia/Shanghai` 业务日历时间格式化 + 5 分钟合并 + 跨日强制分隔，不改全局 `formatTime`）与 `src/components/support/chatStyles.ts`（`--color-primary` / `--color-on-primary` 本人主色气泡、对方气泡、内部备注与居中时间分隔共享样式，零 Tailwind `var()` 透明度后缀）。

## 2. 移动端售前键盘顶飞修复、布局紧凑化与逐条真实发送态
- [x] **T2.1**：更新 `src/components/Layout.tsx` 与 `src/styles/20-base.css`，仅在移动沉浸 `/pre-sales/*`（非双指缩放、非横屏短屏降级，含全部键盘态）以 `fixed` 对齐 `visualViewport.offsetTop`/`height`（无 `visualViewport` 退 `100dvh`）并挂载可恢复的 `.presales-immersive-lock` 根滚动限制，打通 `<main>` `min-h-0` 收缩链。
- [x] **T2.2**：更新 `src/pages/PreSalesPage.tsx` 与 `src/components/preSales/PreSalesChatPanel.tsx`：
  - 打通 `PreSalesPage` 与 `PreSalesChatPanel` 收缩链（锁定/键盘态 `min-h-0`、解除消息区 `225px` 下限、键盘态移除重复 `var(--safe-bottom)`，保留短屏降级与 `R3a`/`R3b`/`R4` 门禁）；
  - 紧凑化移动端 AppBar（键盘态单行压缩并保留返回、店名、接待状态、`AiDisclosureBanner` 与「···」菜单）；
  - 紧凑化移动端商品条/切换商品条，首次完整展示「发送此商品」，键盘真占位时自动收起为单行恢复入口并支持手动收起/恢复，绝不自动切换商品；
  - 实现买家消息逐条真实发送态（`发送中…` / `已发送` / `待确认·重试核对` / `发送失败`，无回执不显「已送达」「已读」，不伪造思考动画）并与既有 `R3b` `Idempotency-Key` 核对链对齐；
  - 输入区减重（纯文本提示进 `placeholder`、AI 模式去底部重复防敏文案、纯人工模式保留底部防敏短提示、移动端 `>= 1500` 字才显字数、桌面保留实时计数、键盘态隐藏底部辅助行但近上限仍提示）；
  - 接入 `chatTimeline.ts` 与 `chatStyles.ts`（买家气泡品牌主色、去视觉「我 ·」留 `sr-only`、居中时间分隔 + 5 分钟合并/跨日强制分隔）。

## 3. 全站对话流同类统一与商品详情/店铺客服入口零跳变修复
- [x] **T3.1**：将 `src/components/support/TicketThread.tsx` 与 `src/components/merchant/MerchantPreSalesSheet.tsx` 接入共享 `chatTimeline.ts` 与 `chatStyles.ts`（买家 `requesterThread` 去视觉「我 ·」留 `sr-only`，商家/管理端多协作场景保留发信人与内部备注区分），并记录售后页告知门禁缺失为独立 P1 后续核查项。
- [x] **T3.2**：扩展 `src/hooks/usePreSalesEntry.ts` 暴露 `status` / `loading` 并支持 `productId` 并行探测；更新 `ProductDetailPage.tsx`、`MobilePurchaseBar.tsx`、`DesktopPurchasePanel.tsx`、`ProductDetailTablet.tsx`、`MerchantSupportModal.tsx`、`ShopPage.tsx`、`PreSalesEntryTrigger.tsx` 与对应样式，消除冷打开「售后指引 → 客服 AI」先错后对跳变。

## 4. 交接欠账回写
- [x] **T4.1**：回写 `openspec/changes/redesign-presales-entry-and-chat/handoff.md` 已合入部署终态、`openspec/changes/add-paid-customer-service-v1/handoff.md` 终态段（不含试点账号/额度等运营事实），并补齐本变更 `openspec/changes/fix-presales-mobile-keyboard-and-chat-ux/handoff.md`。

## 5. 测试与验证（按 `docs/testing-policy.md` 分层）
- [x] **T5.1**：前端单元与组件测试（Vitest）：新增/更新 `src/hooks/useMobileVisualViewport.test.ts`、`src/hooks/usePreSalesEntry.test.tsx`、`src/components/support/chatTimeline.test.ts`、`src/components/preSales/PreSalesAndBuyerSync.test.tsx`、`src/components/catalog/productDetail/mobile/MobilePurchaseBar.test.tsx`、`src/pages/PreSalesPage.test.tsx`、`src/pages/ShopPage.test.tsx`、`src/pages/SupportTicketPage.test.tsx`、`src/pages/MerchantSupportPage.test.tsx`，覆盖 iOS 键盘顶飞/双指缩放/短屏降级、键盘态 `aiDisclosureVersion` 上报、商品条收起恢复、逐条发送态与 `R3b` 幂等保活、输入区字数/防敏矩阵、跨日与 5 分钟时间分组、全站气泡与冷打开入口无跳变；执行 `npm test`。
- [x] **T5.2**：规格、构建、Lint 与架构守卫：执行 `openspec validate fix-presales-mobile-keyboard-and-chat-ux --strict`、`npm run build`、`npm run lint`、`npm run test:architecture && npm run check:architecture && npm run check:migrations`。
- [x] **T5.3**：浏览器 E2E 回归（真实浏览器行为：视口键盘占位、冷打开入口稳定性、移动端安全区与 2D `/read` 门禁）：执行 `npx playwright test --config=playwright.mobile-island.config.ts e2e/mobile-island-quality.spec.ts` 与 `npx playwright test e2e/paid-customer-service.spec.ts`（并检查 `e2e/product-gallery-interactions.spec.ts`）。
- [ ] **T5.4**：独立 Astra 代码审查循环至 `APPROVE`，推送分支并创建带 `run-e2e` 标签的 PR 至 `develop`，逐项核对 GitHub Actions CI（含 CodeQL、所有 E2E 及 skipped 说明）全绿后停下汇报 Owner。
