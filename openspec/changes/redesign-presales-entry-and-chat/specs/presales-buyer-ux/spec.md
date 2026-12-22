## ADDED Requirements

### Requirement: R1 — P0 Account and Session Isolation
Switching accounts, logging out, or changing target conversations/products MUST synchronously prevent prior messages, unsent drafts, product rail data, candidate cards, reception status, unread indicators, or late async responses from appearing in the new view. Router state MUST be ignored unless `entrySessionKey` matches the active session, and product return links MUST strip account-bound query parameters.

#### Scenario: Switching from Buyer A to Buyer B discards router state and reloads under Buyer B
- **WHEN** Buyer A opens `/pre-sales/new` or `/pre-sales/:conversationNo` with session-tagged router state and the active auth session switches to Buyer B
- **THEN** the workspace synchronously clears Buyer A's messages, drafts, candidate product snapshots, and return hints (stripping `xboardAccountLinkId`), and re-probes entry/product data under Buyer B's session

#### Scenario: Late async responses from a prior session or visit are ignored
- **WHEN** an in-flight detail fetch, reconciliation GET, or send mutation from an earlier session or conversation resolves after switching accounts or conversations
- **THEN** the late response is discarded without mutating visible messages, drafts, read cursors, or navigation state

### Requirement: R2a — P1 Direct Full-Page Pre-Sales Entry Across Viewports
Clicking「客服」from mobile, tablet, or desktop MUST navigate directly to `/pre-sales/:conversationNo` or `/pre-sales/new` (or `/login` with an allowlisted `returnTo` when unauthenticated), and the desktop slide-over drawer (`PreSalesChatDrawer`) MUST be retired. Tablet (`768–1023px`) SHALL expose「客服」in both the first-screen purchase card and scrolled bar; desktop (`≥1024px`) SHALL expose「客服」in `.pd-purchase-footer` without fake per-shop unread badges.

#### Scenario: Unauthenticated buyer clicking pre-sales entry preserves allowlisted returnTo
- **WHEN** a guest clicks「客服」on a product or shop page, or visits `/pre-sales/new` directly
- **THEN** the app redirects to `/login` carrying a validated allowlisted `returnTo` path so signing in returns to the intended destination

### Requirement: R2b — P1 Mobile Purchase Bar Slot-1 and After-Sales Accessibility
On mobile (`<768px`), bottom purchase bar Slot-1 SHALL display「客服」(with an optional static non-live `AI` micro-badge when `aiEnabled` is true) when pre-sales is available, and「售后指引」(`data-pdp-support`) while probing, on failure, or when unavailable (including self-operated products). Slot-1 MUST keep fixed ≥44×44px bounds, defer swapping during focus/press/open modal, and middle「服务保障」MUST retain `ProductSupportButton` (`data-pdp-support`).

#### Scenario: Mobile bottom purchase bar upgrades Slot-1 safely without breaking after-sales access
- **WHEN** a buyer opens a merchant product detail page on mobile (`<768px`) where pre-sales is available
- **THEN** Slot-1 upgrades to「客服」only when not focused, pressed, or holding an open support modal, while middle「服务保障」retains `data-pdp-support` to open `MerchantSupportModal` and restore focus on close

### Requirement: R3a — P1 AI Disclosure Visibility and Identity
`aiDisclosureVersion` MUST be submitted ONLY when the supported-version AI disclosure banner is mounted, CSS-visible, and has a positive 2D intersection with `visualViewport` and all clipping ancestors in the main chat flow. The disclosure banner MUST NOT be default-collapsed or confined to a hideable sidebar. AI replies SHALL retain the `AI` badge, `店铺名 · AI 客服` identity, conditional「转人工客服」actions, plain-text-only restriction, and grace notices.

#### Scenario: Offscreen or zero-dimension clipped disclosure banner omits aiDisclosureVersion
- **WHEN** the AI disclosure banner is scrolled offscreen or clipped by a zero-height `overflow-y: hidden` ancestor at send time
- **THEN** the send request omits `aiDisclosureVersion` so the message is processed via the human-only path

### Requirement: R3b — P1 Idempotent Retry and Strict Reconciliation
Unknown-outcome sends MUST preserve their original `Idempotency-Key` and initial `priorMaxMessageId` across non-fatal retries (including HTTP `429` and `409 IDEMPOTENCY_KEY_REUSED`), reconcile strictly by message/conversation context and unknown-outcome attempted disclosures before claiming delivery, and retry human-only with the same key ONLY after reconciliation confirms AI is disabled or in grace while the target remains open/available.

#### Scenario: Unknown-outcome retry preserves Idempotency-Key and avoids false delivery attribution
- **WHEN** an initial send carrying `aiDisclosureVersion` times out, followed by HTTP `429`, AI disabling, reconciliation `503`/unavailable, or another tab sending identical text under a different product or disclosure version
- **THEN** retries never silently rotate `Idempotency-Key`, never allow definitive `4xx` retries to pollute reconciliation matching, never POST when reconciliation fails or entry is unavailable, and recover cleanly to human-only retry with the same key once reconciliation confirms AI is disabled or in grace

### Requirement: R4 — P1 Mobile Immersive Shell, Viewport, and Read Cursor
The mobile immersive shell MUST apply strictly to `/pre-sales/new` and `/pre-sales/:conversationNo` (NOT `/support/*`), disabling Dynamic Island hosting (`setIslandNoticeAvailable(false)`) so verification/system banners remain visible and restoring `--navbar-current-h` on exit. The composer MUST stay in normal flow without horizontal overflow at `390×844` (`34px` safe-bottom), and `/read` MUST require positive 2D bottom-sentinel visibility across scroll, clipping ancestors, and `visualViewport`.

#### Scenario: Mobile immersive pre-sales preserves banners and in-app back navigation across states
- **WHEN** a buyer visits `/pre-sales/new` or `/pre-sales/:conversationNo` on mobile (`<768px`), including loading, error, or fatal 404 states
- **THEN** site Navbar, Footer, and BottomTabBar are hidden, Dynamic Island hosting is disabled so `EmailVerificationBanner` remains visible, and an in-app back navigation control stays reachable

#### Scenario: Read cursor waits for genuine 2D bottom-sentinel visibility
- **WHEN** the thread bottom sentinel sits below the viewport, is panned horizontally out of `visualViewport`, or is clipped by a zero-width `overflow-x: hidden` ancestor
- **THEN** `markBuyerPreSalesRead` is NOT called until the sentinel genuinely intersects the visible viewport in both axes

### Requirement: R5 — P1 Desktop Option B Workspace and Product Semantics
Opening pre-sales MUST NEVER create an empty conversation or auto-switch product context. Desktop `/pre-sales/*` SHALL render a centered `max-w-[1040px]` full-height workspace (no Footer) with a safe back link and a `≥1024px` right rail separating `sourceProduct` from same-merchant `candidateProduct` (explicit「发送此商品」), collapsing to inline context on `768–1023px` without losing drafts, and clearing the right-rail loading skeleton on any initial load failure.

#### Scenario: Desktop Option B workspace keeps product switch explicit and clears right-rail skeleton on failure
- **WHEN** a buyer opens an existing conversation on desktop (`≥1024px`) with a different same-merchant `?productId` or encounters an initial load failure concurrent with `cs.buyer` invalidation
- **THEN** product switching requires explicit confirmation on「发送此商品」(rejecting cross-merchant products), and an initial load failure clears the right-rail loading skeleton while presenting a working retry state
