# Design: Redesign Buyer Pre-Sales Entry & Chat Experience

## 1. Shared Entry Qualification (`src/hooks/usePreSalesEntry.ts`)

- Single `GET /api/pre-sales/entry` probe scoped by `scopeKey = "${currentSessionKey ?? 'guest'}:${merchantId ?? ''}:${productId ?? ''}"`.
- Synchronously clears stale entry state whenever `scopeKey` changes (`P0-15`).
- Direct full-page navigation across **all viewports** (Mobile, Tablet, Desktop) — `PreSalesChatDrawer` is retired so there is one single chat container site-wide (zero dual-container sync or draft-handoff races).
- Passes safe internal `returnTo` & `returnLabel` via router state so users arriving from `/product/:id` or `/shop/:id` can jump back in one click.
- Interaction-safe Slot-1 swap guard on mobile bottom bar:
  - Slot-1 keeps fixed dimensions (`width: 48px; min-width: 48px; min-height: 44px; flex-shrink: 0`) regardless of state (zero CLS).
  - If the user has focus on Slot-1, is pointer-pressing Slot-1, or `MerchantSupportModal` is currently open, defer transitioning Slot-1 from `售后指引` to `客服` until blur/release/close.
- Never displays site-wide unread counts as a shop badge; `AI` badge is purely a static capability indicator when `entry.aiEnabled === true`.
- Separate accessible naming & markers:
  - Bottom bar `客服` button: `aria-label={resolvedConvNo ? '客服，继续售前咨询' : '客服，售前咨询'}`, `data-testid="presales-entry-button"`, NO `data-pdp-support`.
  - Middle「服务保障」`ProductSupportButton`: retains `data-pdp-support=""` and original accessible name so `MerchantSupportModal` focus restore always finds a live target.

## 2. Mobile Immersive Shell (`Layout.tsx`, `routeMatch.ts`, `useLayoutIslands.ts`)

- New predicate `isPreSalesRoute(pathname)` matching strictly `['/pre-sales/new', '/pre-sales/:conversationNo']`.
- On `isMobileViewport && isPreSalesRoute`:
  - `Layout` omits `<nav>` and `<LayoutFooter />`, uses `h-[100dvh] min-h-min` so normal portrait screens lock cleanly to `100dvh` with ONLY the message list scrolling while ultra-short/landscape screens (`667×375`, `320×568`) degrade gracefully to scroll without ever crushing the message list or composer.
  - `Layout` sets `--navbar-current-h` to `0px` while mounted without `<nav>` and restores ResizeObserver measurement immediately upon leaving `/pre-sales/*`.
  - `useLayoutIslands` receives `islandHostingDisabled: isMobileViewport && isPreSalesRoute` and sets `setIslandNoticeAvailable(false)` while active so `EmailVerificationBanner` and toast fallback banners render visibly instead of returning `null`.
  - Keeps `NotificationRealtimeBridge`, `AuthRefreshUncertainBanner`, `EmailVerificationBanner`, `VerifiedActionGate`, `AnnouncementBanner`, and `OfflineBanner` mounted.
- On `≥md && isPreSalesRoute`: keeps top site `<nav>`, omits `<LayoutFooter />`, and sizes `<main>` cleanly so the Option B desktop workspace fills `calc(100dvh - var(--navbar-current-h, 4.75rem) - 2rem)`.

## 3. Compliance & Read-Visibility Invariants (`PreSalesChatPanel.tsx`, `AiDisclosureBanner.tsx`)

- **AI Disclosure Visibility Proof**:
  - `AiDisclosureBanner` supports `hideServiceHours` when `serviceHoursText` is displayed in the compact AppBar / header subtitle (`data-testid="cs-service-hours"`).
  - The disclosure banner itself (privacy v1.2 link + third-party AI notice + sensitive-info warning) is ALWAYS rendered in the main chat column when `effectiveAiEnabled && effectiveDisclosureVersion === SUPPORTED_CS_AI_DISCLOSURE_VERSION` — never default-collapsed and never moved exclusively to a collapsible/hideable right rail.
  - `PreSalesChatPanel` verifies the rendered disclosure banner DOM node (`disclosureBannerRef.current`) is mounted and visible (checking computed visibility/display and layout box when a real layout engine is present) before submitting `aiDisclosureVersion`; otherwise omits `aiDisclosureVersion` per spec so human-only communication still works.
- **Read Cursor (`P2-01`)**:
  - Composer sits in normal flex flow (`shrink-0`), never `position: fixed` over the message stream.
  - Retains full `isThreadBottomActuallyVisible` check (inner scroll near bottom, ancestor overflow clipping, `visualViewport.offsetTop` + height, `bottomSentinelRef` intersection, `document.visibilityState === 'visible'`).
- **Full-Tree Session Isolation (`P0-15`)**:
  - `PreSalesPage` scopes `entry`, `fetchedProduct`, and panel detail state by `currentSessionKey` and keys the chat + context rail workspace by `${currentSessionKey ?? 'guest'}:${conversationNo ?? 'new'}:${merchantId ?? ''}:${productId ?? ''}`, guaranteeing zero stale leakage across account switches.

## 4. Desktop Option B Standalone Workspace & Approved Element Spec (`PreSalesPage.tsx`, `PreSalesChatPanel.tsx`)

- **Desktop (`≥1024px`)**: Centered `max-w-[1040px]` full-height 2-column workspace (`732px` main chat card + `20px` gap + `288px` right context rail, no Footer, no `md:max-h-[55dvh]` truncation, no outer scroll at `1440×900`):
  - Top return bar: safe back link（「← 返回商品详情」/「← 返回店铺」/「← 返回客服消息」）+ right shortcut「全部客服消息」to `/support?tab=pre-sales` (omitted when left link already points there).
  - Left main column (`flex-1 min-w-0`): `PreSalesChatPanel` with compact shop header (shop initial emblem, shop name, lifecycle + reception dual badges, `serviceHoursText` subtitle with `data-testid="cs-service-hours"`, conditional「转人工客服」and「结束咨询」), always-visible main-column AI disclosure strip, full-height message stream on `--color-background` canvas (with `product_card` visual cards, AI sender badge + per-AI-reply「未解决？转人工客服」), and normal-flow plain-text composer with live `0 / 2000` counter.
  - Right context rail (`hidden lg:flex w-[288px] shrink-0 flex-col gap-4`):
    1. **正在浏览同店另一款商品 (`candidateProduct` when `showSwitchProductCard`)**: positioned at the top of the rail with explicit full-width primary「发送此商品」confirmation button (NEVER auto-switches!).
    2. **当前咨询商品 / 拟咨询商品 (`detail?.sourceProduct` or new-chat `candidateProduct`)**: thumbnail/placeholder, title, tabular points price (`--color-points`), and「查看商品详情」link to `/product/:id`.
    3. **店铺服务说明**: `serviceHoursText` (or「店铺暂未填写营业时间」— never fake online green dots), honest buyer-visible service mode (never leaking merchant quota/billing internals), and order after-sales pointer to `/orders`.
- **Empty `/pre-sales/new` Quick Prompts (Owner approved V1 static fill-only)**:
  - Centered welcome block + 4 static neutral digital-goods prompts（「购买后如何交付？」「支持哪些设备？」「有效期从何时算起？」「使用前需要准备什么？」）.
  - Clicking a chip ONLY populates the textarea & focuses with cursor at end (never auto-sends, never creates an empty conversation, never consumes quota).
- **Tablet (`768–1023px`)**: Right rail collapses cleanly into a single-row inline product/switch bar inside the main chat card (zero duplicate switch actions).
- **Mobile (`<768px`)**: Full-screen immersive shell (`100dvh`, zero outer card border/padding/shadow, `34px` safe-area bottom respected):
  - Compact AppBar (`72px`): back button (`40×40`), shop name + single prioritized visible badge (`open` -> `receptionStatus`, `grace`/`closed` -> lifecycle status) + `serviceHoursText` subtitle, primary「转人工客服」pill when `canRequestHuman`, and `···` overflow menu housing「全部客服消息」「店铺服务说明」(sheet/dialog) and「结束咨询」(danger item opening existing `ConfirmDialog`).
  - Always-visible compact AI disclosure strip, single-row product/switch strip, generous message stream, and normal-flow auto-growing composer.
- **Complete State Matrix**:
  - `open + aiEnabled=false` (e.g., quota exhausted / AI paused / disabled): clean human-only mode without AI disclosure banner or handoff buttons and ZERO leakage of merchant internal quota/billing state; historical AI messages retain `AI` badges.
  - `grace`: moss-paper warning notice with `graceCloseAt` (or「即将自动关闭」), human-only text replies, no AI/switch card.
  - `closed`: composer replaced by read-only banner differentiated by `closeReason` (`buyer_closed`, `merchant_closed`, `service_grace_ended`, fallback).
  - `requiresEmailVerification` / `!canStart`: clear gate replacement in place of composer & quick prompts.
