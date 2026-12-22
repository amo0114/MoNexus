# Handoff: `redesign-presales-entry-and-chat`

- **Branch**: `feat/cs-buyer-entry-and-chat-redesign` (branched from `origin/develop` `e34efb45`)
- **Worktree**: `/root/projects/worktrees/cs-buyer-entry-and-chat-redesign`
- **Status**: All R1 (10/10), R2 (4/4), and R3 (6/6: 3 P1 + 3 P2) Astra findings fixed under Owner Round 4 authorization (2026-12-22), with full strict (`set -euo pipefail`) local verification green; entering Astra R4 independent code review.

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

## Astra R2 Findings Addressed (4 / 4, Commit `dc4f2794`)

- **P1-R2-01**: Fixed all 6 test fixture/isolation bugs (`PreSalesPage.test.tsx`, `usePreSalesEntry.test.tsx`, `MobilePurchaseBar.test.tsx`) and added dedicated test verifying submission while `getPublicProductDetail` is still pending.
- **P1-R2-02**: Added `pendingUnknownSendRef` guard in `PreSalesChatPanel.tsx` so unknown-outcome retries reconcile against server first and never rotate `Idempotency-Key` silently.
- **P1-R2-03**: Extracted shared 2D viewport + clipping-ancestor intersection helper `hasPositive2DViewportIntersection` covering both X and Y axes independently for `/read` and disclosure visibility.
- **P2-R2-01**: Added mobile immersive top back bar inside existing-conversation loading skeleton, hardened standalone `candidateProduct.merchantId` check, and eliminated 1-frame desktop inline-product-bar flash.

## Astra R3 Findings Addressed (6 / 6 — Round 4 Authorized by Owner)

- **P1-R3-01**: Preserved `matchingPending` (original `Idempotency-Key`, original `priorMaxMessageId`, original context, and `attemptedDisclosureVersions`) across non-fatal retry errors including HTTP `429` and `409 IDEMPOTENCY_KEY_REUSED` so subsequent retries NEVER silently rotate `Idempotency-Key`. On `409 IDEMPOTENCY_KEY_REUSED`, reconciles against server before surfacing conflict notice (`PreSalesAndBuyerSync.test.tsx`).
- **P1-R3-02**: Tightened unknown-outcome delivery reconciliation on both paths:
  - Existing conversation (`matchesPendingBuyerMessage`): checks `m.id > priorMaxMessageId`, `kind === 'message'`, `author === 'buyer'`, `body`, `contextProductIdSnapshot`, and `attemptedDisclosureVersions` (matching `m.aiDisclosureVersion ?? undefined`).
  - New conversation (`matchesPendingCreatedConversation`): checks `sourceType`, `initialProduct?.id === productId`, `merchantId` (shop-sourced), and the first buyer message's `body`, `contextProductIdSnapshot`, and `aiDisclosureVersion`.
  - Unmatched same-body messages/conversations from other tabs never clear the draft or navigate into the wrong product conversation (`PreSalesAndBuyerSync.test.tsx`).
- **P1-R3-03**: Distinguished "AI disclosure banner temporarily offscreen" (`aiStillRequiresDisclosure === true`) from "AI disabled / conversation in grace" (`aiStillRequiresDisclosure === false`, banner unmounted). When AI is disabled/in grace and server reconciliation confirms no matching committed message (and conversation is not closed), immediately retries human-only (omitting `aiDisclosureVersion`) reusing the **exact same `Idempotency-Key`** (`K1`); if Attempt 1 had committed in the race window, backend enforces `409 IDEMPOTENCY_KEY_REUSED` (zero duplicates) and catch reconciles cleanly (`PreSalesAndBuyerSync.test.tsx`).
- **P2-R3-01**: Preserved the initial `matchingPending.priorMaxMessageId` across consecutive timeouts so synced delivery is still detected during reconciliation (`PreSalesAndBuyerSync.test.tsx`).
- **P2-R3-02**: In `hasPositive2DViewportIntersection`, once real layout is detected, clipping ancestors with `clipsX && pRect.width <= 0` or `clipsY && pRect.height <= 0` immediately return `false`, blocking `/read` and omitting `aiDisclosureVersion` while preserving the no-layout jsdom fallback (`PreSalesAndBuyerSync.test.tsx`).
- **P2-R3-03**: Exposed `loading: Boolean(conversationNo && !detail && !activeError)` in `PreSalesPanelSyncSnapshot` and gated the 288px desktop right-rail skeleton (`presales-right-rail-skeleton`) on `panelLoading` in `PreSalesPage.tsx` so non-fatal initial GET failures clear the skeleton immediately and restore it on retry (`PreSalesPage.test.tsx`).

## Verified Checks (R4 Ready — Strict `set -euo pipefail`, Exit 0)

- `npm run build` (`tsc -b && vite build`): exit 0
- `npm run lint`: exit 0 (0 errors, 0 new warnings)
- `npm run test:architecture && npm run check:architecture && npm run check:migrations`: exit 0
- `npm test -- --run`: **314 / 314 test files passed, 2738 / 2738 tests passed** (exit 0)
- `npx playwright test --config=playwright.mobile-island.config.ts e2e/mobile-island-quality.spec.ts`: **17 / 17 passed** (exit 0)
- `npx playwright test e2e/paid-customer-service.spec.ts` (`monexus_test`): **2 / 2 passed** (exit 0)
