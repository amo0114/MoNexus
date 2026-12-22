# Handoff: `redesign-presales-entry-and-chat`

- **Branch**: `feat/cs-buyer-entry-and-chat-redesign` (branched from `origin/develop` `e34efb45`)
- **Worktree**: `/root/projects/worktrees/cs-buyer-entry-and-chat-redesign`
- **Status**: All 10 Astra R1 findings + all 4 Astra R2 findings fixed with full strict (`set -euo pipefail`) local verification green; entering Astra R3 independent code review.

## Astra R1 Findings Addressed (10 / 10, Commit `ab72979f`)

- **P0-01**: Strict `trustedLocState` check (`entrySessionKey === currentSessionKey`) before reading `candidateProduct`, `returnTo`, or any router state; all navigation branches tag `entrySessionKey`; product return paths strip account-bound params (`xboardAccountLinkId`); cross-account switch discards old candidate product and re-fetches under new session (`PreSalesPage.test.tsx`, `usePreSalesEntry.test.tsx`).
- **P1-01**: `isDisclosureBannerActuallyVisible` verifies positive intersection with `visualViewport` AND all clipping/scrollable ancestors before submitting `aiDisclosureVersion` (`PreSalesAndBuyerSync.test.tsx`).
- **P1-02**: Removed `candidateProduct` from `getPreSalesEntry` effect deps so async product detail resolution never re-probes or resets drafts; `targetProductId` guarantees `sourceType: 'product'` (`PreSalesPage.test.tsx`).
- **P1-03**: On `/pre-sales/new`, live `getPreSalesEntry` loading/error strictly gates creation (zero stale `locState` fallback; explicit retry button on error) (`PreSalesPage.test.tsx`).
- **P1-04**: Added allowlisted rules for `/shops/:merchantId`, `/pre-sales/new`, `/pre-sales/:conversationNo`, and `/support?tab=...` in `src/utils/returnTo.ts`; unauthenticated PDP clicks use `/login?returnTo=...` via `parseSafeProductReturnTo`, shop/pre-sales clicks use `parseSafeProtectedReturnTo` / `buildProtectedReturnTo` (`returnTo.test.ts`, `usePreSalesEntry.test.tsx`, `PreSalesPage.test.tsx`).
- **P1-05**: `MobilePurchaseBar` Slot-1 freezes action across `pointerdown` → `pointerup` → `click` without focus and cleans up via `window` `pointerup`/`pointercancel`/`blur` + macrotask defer (`MobilePurchaseBar.test.tsx`).
- **P1-06**: Preserved `merchantId` on `PreSalesCandidateProduct`; `PreSalesPage` and `PreSalesChatPanel` verify `candidateProduct.merchantId === detail.merchantId` before rendering switch cards (`PreSalesPage.test.tsx`).
- **P2-01**: Unified mobile & desktop JSX tree in `PreSalesPage.tsx` so `<PreSalesChatPanel>` stays mounted with drafts intact across the `768px` breakpoint (`PreSalesPage.test.tsx`).
- **P2-02**: Switched `/read` bottom-sentinel check to strict positive viewport overlap and restored genuine inner-at-bottom + outer-sentinel-offscreen browser check in `e2e/paid-customer-service.spec.ts` (`PreSalesAndBuyerSync.test.tsx`).
- **P2-03**: Preserved in-app back navigation header on mobile immersive fatal/error/loading/unavailable states (`PreSalesPage.test.tsx`).

## Astra R2 Findings Addressed (4 / 4 + Desktop Loading Polish)

- **P1-R2-01**: Fixed all 6 test fixture/isolation bugs (`PreSalesPage.test.tsx`, `usePreSalesEntry.test.tsx`, `MobilePurchaseBar.test.tsx`): replaced hardcoded session scope keys with real `getAuthSessionScopeKey(useAuthStore.getState())`, replaced `767px` mock media query with real `MOBILE_MEDIA_QUERY`, switched to `vi.resetAllMocks()`, wrapped `vi.runAllTimers()` in `act()`, mocked `../api/support`, and added a dedicated test verifying submission while `getPublicProductDetail` is still pending (`P1-02`). All 314 test files / 2730 tests verified green under strict `set -euo pipefail`.
- **P1-R2-02**: Added `pendingUnknownSendRef` guard in `PreSalesChatPanel.tsx`: when an existing-conversation send ends with an unknown outcome (network/5xx/timeout) and the buyer retries with the same draft after AI disclosure visibility changes, the panel NEVER rotates `Idempotency-Key` silently; instead it reconciles against server `getPreSalesConversation` first — if the message already landed, clears draft & syncs; if still unknown or unverified, refuses to send a duplicate with a different key and prompts retry/refresh; only retries with the exact same `Idempotency-Key` when disclosure eligibility is unchanged or confirmed absent. Covered by `PreSalesAndBuyerSync.test.tsx`.
- **P1-R2-03**: Extracted shared 2D viewport + clipping-ancestor intersection helper `hasPositive2DViewportIntersection` in `PreSalesChatPanel.tsx` (checking both X and Y axes independently against `window.innerWidth`/`innerHeight`, `visualViewport.offsetLeft/width` and `offsetTop/height`, and all clipping ancestors) and applied it to BOTH `isDisclosureBannerActuallyVisible` and `isThreadBottomActuallyVisible` so horizontally panned/zoomed viewports viewing only the desktop rail never advance `/read`. Covered by `PreSalesAndBuyerSync.test.tsx`.
- **P2-R2-01**: Added mobile immersive top back bar (`presales-back-link`) inside `PreSalesChatPanel`'s existing-conversation loading skeleton (`!isNewMode && loading && !detail`), hardened `PreSalesChatPanel` candidate-product `merchantId` check unconditionally (`candidateProduct.merchantId != null && candidateProduct.merchantId === detail.merchantId`), and fixed a 1-frame desktop inline-product-bar flash by passing `hideInlineProductContext={isDesktopViewport}` plus a matching 288px desktop right-rail skeleton in `PreSalesPage.tsx`. Covered by `PreSalesPage.test.tsx` and `PreSalesAndBuyerSync.test.tsx`.

## Verified Checks (R3 Ready — Strict `set -euo pipefail`, Exit 0)

- `npm run build` (`tsc -b && vite build`): exit 0
- `npm run lint`: exit 0
- `npm run test:architecture && npm run check:architecture && npm run check:migrations`: exit 0
- `npm test -- --run`: **314 / 314 test files passed, 2730 / 2730 tests passed** (exit 0)
- `npx playwright test --config=playwright.mobile-island.config.ts e2e/mobile-island-quality.spec.ts`: **17 / 17 passed** (exit 0)
- `npx playwright test e2e/paid-customer-service.spec.ts` (`monexus_test`): **2 / 2 passed** (exit 0)
