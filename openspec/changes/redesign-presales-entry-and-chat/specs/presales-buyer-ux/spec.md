# Spec: Buyer Pre-Sales Entry & Chat Redesign

## Requirements

### R1 — P0 Account & Session Isolation
- Switching accounts, logging out, or switching target conversations/products MUST synchronously prevent prior messages, unsent drafts, product context rail data, candidate product cards, reception status, unread indicators, or late async responses from appearing in the new view.

### R2 — P1 Product Detail Persistent Entry & Accessibility
- Clicking「客服」from any viewport (mobile, tablet, desktop) navigates directly to `/pre-sales/:conversationNo` or `/pre-sales/new` (or `/login` with `returnTo` when unauthenticated); desktop drawer is retired.
- On mobile (`<768px`), when pre-sales is available for the product's shop, the persistent bottom purchase bar Slot-1 displays「客服」(with an optional non-live `AI` capability micro-badge when `aiEnabled === true`).
- While probing, on probe failure, or when pre-sales is unavailable (including platform self-operated products), Slot-1 displays「售后指引」(`data-pdp-support`) and opens `MerchantSupportModal`.
- Slot-1 keeps fixed layout bounds (≥44×44px) with zero CLS and defers swapping while focused, pressed, or while `MerchantSupportModal` is open.
- Middle「服务保障」(`MobileMerchantSection`, `ProductDetailTablet`, `DesktopPurchasePanel`) MUST retain `ProductSupportButton` (`data-pdp-support`) so after-sales guidance and modal focus restore remain reachable.
- On tablet (`768–1023px`),「客服」is accessible both in the first-screen purchase card and the scrolled bottom bar.
- On desktop (`≥1024px`), the sticky `.pd-purchase-footer` displays persistent「客服」alongside「收藏」and「立即兑换」when available.
- No fake per-shop unread badge is rendered on product detail entry buttons.

### R3 — P1 AI Disclosure Compliance & Identity
- `aiDisclosureVersion` MUST be submitted ONLY when the supported-version AI disclosure banner (third-party AI model notice, privacy policy link, and sensitive-info warning) is visibly rendered in the main chat flow.
- Disclosure MUST NOT be default-collapsed and MUST NOT live solely inside a responsive/hideable desktop sidebar.
- AI messages retain the `AI` badge, `店铺名 · AI 客服` identity, and conditional「转人工客服」buttons in both the top bar and below AI replies. Plain-text-only restriction (zero file inputs) and grace-period human-only notices remain intact.

### R4 — P1 Mobile Immersive Shell, Viewport & Read Cursor
- Mobile immersive shell applies strictly to `/pre-sales/new` and `/pre-sales/:conversationNo` (NOT `/support/*`).
- Hiding the mobile site navbar MUST disable Dynamic Island feedback hosting (`setIslandNoticeAvailable(false)`) so `EmailVerificationBanner`, `AuthRefreshUncertainBanner`, `VerifiedActionGate`, `OfflineBanner`, and toast fallbacks stay visible, and MUST restore `--navbar-current-h` measurement on route exit.
- Composer uses normal flow layout (never fixed-overlapping messages); `/read` advances ONLY when the bottom sentinel is genuinely visible across inner scroll, ancestor clipping, `visualViewport.offsetTop`, and tab visibility.
- At `390×844` with `34px` bottom safe-area and an active product switch card, composer input and send button remain visible and interactive on first paint, and the message stream scrolls cleanly without horizontal overflow.

### R5 — P1 Desktop Option B Workspace & Product Semantics
- Opening pre-sales NEVER creates an empty conversation and NEVER auto-switches the conversation's product context.
- Desktop standalone `/pre-sales/*` renders a centered `max-w-[1040px]` full-height workspace (no Footer, no `55dvh` message list cap) with a safe back link to the origin product/support list and a `≥1024px` right context rail separating `sourceProduct` (「查看商品详情」) from `candidateProduct` (explicit「发送此商品」confirmation), collapsing cleanly to inline context on `768–1023px`.
