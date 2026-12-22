# Proposal: Redesign Buyer Pre-Sales Entry & Chat Experience

- **Change ID**: `redesign-presales-entry-and-chat`
- **Status**: Owner approved (2026-12-22), aligned with Astra design review (`gpt-6.3-astra`); desktop drawer retired in favor of direct full-page Option B navigation per Owner final decision.
- **Base Branch**: `develop` (`e34efb45`)

## Why

Production & local baseline screenshots revealed five UX gaps in the V1 buyer pre-sales customer service surface:
1. **Hidden entry on mobile PDP (`390×844`)**: The pre-sales entry sits inside the mid-page「服务保障」card rather than the persistent bottom purchase bar, and tapping「售后指引」in the bottom bar opens an extra modal before reaching pre-sales.
2. **Hidden entry on desktop PDP (`1440×900`)**: The sticky right-hand purchase footer only exposes「立即兑换」and「收藏」; the pre-sales button lives inside the scrollable middle body and scrolls out of view on multi-offer products.
3. **Desktop drawer friction**: Owner rejected the right-side drawer UX on desktop (cramped right-edge focus, double header, `55dvh` height cap) and selected direct navigation to the centered full-page Option B chat workspace instead.
4. **Heavy card-in-card mobile chat page (`390×844`)**: `/pre-sales/*` renders inside the full 77px site navbar, outer gray padding, a bordered `.card`, and `LayoutFooter`, squeezing the message list and wasting horizontal/vertical space.
5. **Isolated narrow desktop chat page (`1440×900`)**: `/pre-sales/*` floats a narrow `max-w-3xl` card capped at `55dvh` with `LayoutFooter` peeking underneath and no persistent product/shop context rail.

## Scope (Owner Final Approved Combination)

1. **Product Detail Taobao-style persistent customer service entry (Mobile + Tablet + Desktop)**:
   - Shared per-`(session, merchantId, productId)` entry probe hook (`usePreSalesEntry`) eliminating duplicate requests and CLS.
   - All viewports navigate directly to `/pre-sales/:conversationNo` or `/pre-sales/new` (or `/login` with `returnTo` when unauthenticated), retiring `PreSalesChatDrawer`.
   - Mobile bottom bar Slot-1 upgrades from「售后指引」to「客服」(with subtle AI capability badge when `aiEnabled`) only when pre-sales is available, falling back to「售后指引」while loading/unavailable/self-operated, and delaying swap while focused/pressed/modal-open. Middle「服务保障」card keeps `ProductSupportButton` (`data-pdp-support`) for after-sales accessibility and modal focus restore.
   - Tablet (`768–1023px`) exposes persistent「客服」in both the first-screen in-flow purchase card and scrolled bottom bar.
   - Desktop (`≥1024px`) upgrades the sticky `.pd-purchase-footer` to 3 persistent actions (`[客服] + [收藏] + [立即兑换]`).
2. **Mobile full-screen immersive pre-sales chat (`/pre-sales/new`, `/pre-sales/:conversationNo` ONLY)**:
   - Dedicated `isPreSalesRoute(pathname)` shell mode hides mobile site Navbar and Footer while preserving `NotificationRealtimeBridge`, `AuthRefreshUncertainBanner`, `EmailVerificationBanner`, `VerifiedActionGate`, `AnnouncementBanner`, `OfflineBanner`, and disabling Dynamic Island hosting (`useLayoutIslands`) so banners/toasts stay visible.
   - Native 3-part IM layout: compact AppBar (absorbing `serviceHoursText` subtitle + overflow menu for close action), always-visible compact compliant `AiDisclosureBanner`, single-row product context / explicit switch card, full-bleed bubble stream, and flow-positioned auto-growing plain-text composer.
3. **Desktop Option B focused chat window + right product context rail**:
   - Full-height centered workspace (`max-w-[1040px]`, no Footer, no `55dvh` cap) with return breadcrumb（「← 返回商品详情」/「← 客服消息」）, left adaptive main chat column (housing the always-visible AI disclosure), and right `280–296px` context rail separating `sourceProduct` (「查看商品详情」) from `candidateProduct` (explicit「发送此商品」) plus shop service info.

## Non-Goals

- After-sales ticket chat pages (`/support/:ticketNo`, `/support/new`) are out of scope for this change.
- Multi-conversation desktop sidebar (Option A) is deferred to a future enhancement.
- Zero backend API or database schema changes.
