# Proposal

- **Change ID**: `fix-presales-mobile-keyboard-and-chat-ux`
- **Status**: Owner 批准三项推荐方案并授权实施与固定 Astra 复审闭环（2026-12-23）
- **Base**: `origin/develop` (`bc687fcb`)

## Why

2026-12-23 生产只读排查（会话 1 试点店）证实：iOS 软键盘弹起后将移动沉浸式售前聊天壳顶离可视区，导致顶栏与 `AiDisclosureBanner` 离屏，前端 R3a 2D 视口可见性门禁因此省略 `aiDisclosureVersion`，使三条买家消息落库 `aiDisclosureVersion = NULL` 并走纯人工路径、AI 客服未入队。同时，真机实测暴露了移动端售前聊天的空间挤压与 IM 体验短板（合规告知条与底部提示重复、隐私链接断行、商品条在键盘态挤占消息区、发送后缺少逐条真实状态、买家气泡辨识度偏弱且每条重复「我 · 完整时间戳」），以及冷打开商品详情页时客服入口先渲染「售后指引」再跳变为「客服 AI」的先错后对闪烁缺陷。

## What Changes

1. **P1 · iOS 软键盘顶飞修复与收缩链打通**：
   - 在 `src/hooks/useMobileVisualViewport.ts` 抽取底层 `visualViewport` 原始测量（`height`/`offsetTop`/`offsetLeft`/`scale`/`pinchZoomed`/真实键盘占位 `keyboardOpen`），保持既有 `useMobileVisualViewport` 对 `Dialog`/`SideSheet`/`PanelNav` 的接口兼容并增加双指缩放安全防护。
   - 在 `src/components/Layout.tsx` 移动端售前沉浸分支（仅 `/pre-sales/new` 与 `/pre-sales/:conversationNo`）以 `position: fixed` 对齐 `visualViewport.offsetTop` 与 `visualViewport.height`（无 `visualViewport` 退回 `100dvh`，双指缩放时绝不锁定、不禁用缩放），仅在售前沉浸路由加可恢复的根滚动限制，保留短屏降级（如 `667×375` 横屏非键盘态）与既定 `R3a`/`R3b`/`R4` 门禁。
   - 打通 `Layout → main → PreSalesPage → PreSalesChatPanel → message list` 收缩链：锁定态与键盘态使用 `min-h-0`、解除消息区 `225px` 固定下限、键盘态取消底部重复 `var(--safe-bottom)`，确保键盘态 `AiDisclosureBanner` 真实可见且发送稳定携带 `aiDisclosureVersion`。
2. **P1 · 合规告知条常驻紧凑化与顶栏/商品条压缩**：
   - 共享 `AiDisclosureBanner` 全站统一为 `《隐私政策》v1.2` 添加 `whitespace-nowrap`（售前 + 售后同步受益），扩展紧凑变体至常驻 2–3 行，删除重复「转人工」说明；告知条永不移入消息流、不可关闭、不默认折叠、不在键盘态隐藏。
   - 移动端 AppBar 紧凑化，键盘态进一步压缩为单行，隐藏营业时间副标题但保留返回、店名、**接待状态徽章**、`AiDisclosureBanner` 与「···」菜单。
   - 移动端商品条/切换商品条首次完整显示「发送此商品」/「查看商品」，键盘真占位时自动暂时收起为精简恢复入口，支持手动收起与恢复，绝不自动切换商品。
3. **P1 · 买家消息逐条真实发送态（纯前端真实态）**：
   - 为售前买家发出的消息呈现真实逐条状态：`发送中…` → `已发送` / `待确认·重试核对`（未知结果保留原 `Idempotency-Key` 与 R3b 核对链）/ `发送失败`（支持重试）。无回执绝不展示「已送达」「已读」，不伪造思考/在线状态。
4. **P2 · 输入区减重、买家气泡主色与居中时间分组（含全站同类核查）**：
   - 售前输入区将「仅支持纯文本」提示移入 `placeholder`，AI 模式下删除底部重复防敏文案（由常驻告知条承载），纯人工模式保留底部可见防敏短提示（不只放 `placeholder`）；移动端满 1,500 字后才显示计数，桌面保留实时计数；键盘输入态隐藏底部辅助行，近上限（`>= 1500` 字）仍提示。
   - 抽取共享聊天时间格式化与 5 分钟合并分组（`chatTimeline.ts`，严格使用 `Asia/Shanghai` 业务日历、跨日强制分隔、不改全局 `formatTime`）与共享气泡/分隔样式（`chatStyles.ts`）：买家/本人气泡采用 `--color-primary` / `--color-on-primary` 品牌主色令牌，移除买家侧视觉「我 ·」（保留 `sr-only` 无障碍名）。
   - 同批核查全站对话流（`TicketThread` 覆盖售后工单、平台工单、封禁申诉、商家售后接待台与管理端工单，`MerchantPreSalesSheet` 覆盖商家售前接待台），复用同批时间分组与气泡样式抽象；售后页（`SupportTicketPage` / `SupportNewPage`）缺少告知条 2D 视口可见性门禁问题登记为独立 P1 后续核查项，不在本变更硬套。
5. **P1 · 商品详情页与全站客服入口稳定渲染（消除「售后指引 → 客服 AI」先错后对跳变）**：
   - 根因：`ProductDetailPage` 在 `GET /api/products/:id` 完成后才串行请求 `GET /api/pre-sales/entry`，且 `usePreSalesEntry` 未暴露 `loading`/`status` 态，`MobilePurchaseBar` 将探测中的 `available === false` 误判为不可用而先渲染「售后指引」，几百毫秒后接口返回再跳变为「客服 AI」；桌面/平板购买条、`MerchantSupportModal` 与 `ShopPage` 也存在同类探测延迟弹出/顶开布局问题。
   - 修复：`usePreSalesEntry` 明确暴露 `status: 'idle' | 'loading' | 'ready' | 'error'` 与 `loading: boolean`；`ProductDetailPage` 与 `ShopPage` 分别与商品/店铺详情并行发起唯一一次 `/api/pre-sales/entry` 探测（`product.merchant == null` 自营商品立即收口为 `idle` 零骨架）；探测未落定期间在移动端底栏 Slot-1（固定 `48×44px`）、桌面/平板购买条、`PreSalesEntryTrigger`（店铺页与指引弹窗）均使用中性骨架占位，绝不先渲染错误文案再跳变；完成全站入口（商品详情、店铺页、订单详情、全站常驻导航）核查。
6. **流程交接欠账回写（同 PR）**：
   - 回写 `openspec/changes/redesign-presales-entry-and-chat/handoff.md` 已合入部署终态、`openspec/changes/add-paid-customer-service-v1/handoff.md` 终态段（不记录试点账号/额度等运营事实），以及本变更 `handoff.md`。

## Capabilities

### New Capabilities
- `presales-mobile-chat-ux`: 移动端售前沉浸式聊天的 `visualViewport` 键盘贴合与收缩链、常驻紧凑合规告知、键盘态商品条收起/恢复、买家逐条真实发送态、输入区减重以及全站客服/工单聊天的居中时间分组与品牌主色气泡规范。

### Modified Capabilities
- （无：`openspec/specs/` 中现有主规格 `web-route-loading` 与 `web-fallback-and-recovery` 无需求变更。）

## Out of Scope

- 不将合规告知条移入消息流、不设为可关闭/默认折叠/键盘态隐藏，不使用本地缓存绕过 R3a 真实 DOM/视口可见性校验。
- 不实现后端 `aiReplyState`（二期另立），不伪造 AI 思考动画、客服在线绿点、「已送达」或「已读」回执。
- 不实施全站永久锁滚、不修改全局 `formatTime` / `formatDateTime`、不移除后端寒暄/重复消息防滥用规则。
- 不在本 PR 硬套售后页（`SupportTicketPage` / `SupportNewPage`）告知条 2D 视口可见性门禁（单列 P1 后续核查项）。
- 零后端 API、Prisma schema、数据库迁移、CI 工作流或 Docker 配置改动。

## AGENTS.md Hard Constraints Touched

- **幂等与重放（Idempotency-Key / R3b）**：逐条发送态中的 `待确认·重试核对` 严格复用既有 `pendingUnknownSendRef` 与 `Idempotency-Key` 保护链，覆盖网络/5xx 未知结果、429/409 冲突、确定性 4xx 失败与核对重放分支，绝不静默轮换幂等键。
- **业务时间（Asia/Shanghai）**：居中时间分隔与跨日强制分隔严格使用 `Asia/Shanghai` 时区计算日历日与时间标签，禁止宿主机本地时区判断。
- **前端样式约束**：买家主色气泡与所有新增样式严格使用 `--color-primary` / `--color-on-primary` / `--color-primary-tint` / `color-mix(...)`，绝不对 `var()` 使用 Tailwind 透明度后缀（受 `src/styles/tailwindVarOpacity.test.ts` 守卫）。
- **未触及约束**：不涉及资金/积分/钱包写入、不涉及后端并发锁序或定时任务、不涉及数据库迁移或权限模型变更。

## Impact

- **前端核心文件**：`src/hooks/useMobileVisualViewport.ts`、`src/hooks/usePreSalesEntry.ts`、`src/components/Layout.tsx`、`src/styles/20-base.css`、`src/pages/PreSalesPage.tsx`、`src/pages/ProductDetailPage.tsx`、`src/pages/ShopPage.tsx`、`src/components/preSales/PreSalesChatPanel.tsx`、`src/components/preSales/PreSalesEntryTrigger.tsx`、`src/components/catalog/productDetail/mobile/MobilePurchaseBar.tsx`、`src/components/catalog/productDetail/desktop/DesktopPurchasePanel.tsx`、`src/components/catalog/productDetail/ProductDetailTablet.tsx`、`src/components/catalog/MerchantSupportModal.tsx`、`src/components/catalog/product-detail/mobile-bottom.css`、`src/components/catalog/product-detail/desktop-purchase.css`、`src/components/support/AiDisclosureBanner.tsx`、`src/components/support/chatTimeline.ts`（新增）、`src/components/support/chatStyles.ts`（新增）、`src/components/support/TicketThread.tsx`、`src/components/merchant/MerchantPreSalesSheet.tsx`。
- **测试与验证**：`src/hooks/useMobileVisualViewport.test.ts`、`src/hooks/usePreSalesEntry.test.tsx`、`src/components/support/chatTimeline.test.ts`（新增）、`src/components/preSales/PreSalesAndBuyerSync.test.tsx`、`src/components/catalog/productDetail/mobile/MobilePurchaseBar.test.tsx`、`src/pages/PreSalesPage.test.tsx`、`src/pages/ShopPage.test.tsx`、`src/pages/SupportTicketPage.test.tsx`、`src/pages/MerchantSupportPage.test.tsx`、`e2e/paid-customer-service.spec.ts`、`e2e/mobile-island-quality.spec.ts`。
- **文档回写**：`openspec/changes/redesign-presales-entry-and-chat/handoff.md`、`openspec/changes/add-paid-customer-service-v1/handoff.md`、`openspec/changes/fix-presales-mobile-keyboard-and-chat-ux/handoff.md`。
