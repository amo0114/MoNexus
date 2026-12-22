# Handoff: `redesign-presales-entry-and-chat`

- **Branch**: `feat/cs-buyer-entry-and-chat-redesign` (branched from `origin/develop` `e34efb45`)
- **Worktree**: `/root/projects/worktrees/cs-buyer-entry-and-chat-redesign`
- **Status**: All R1 (10/10), R2 (4/4), R3 (6/6), and R4 (4/4: 1 P1 + 3 P2) Astra findings fixed under Owner Round 5 authorization (2026-12-22), with strict OpenSpec validation (`openspec validate --strict`) and full strict (`set -euo pipefail`) local verification green; entering Astra R5 independent code review.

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

## Astra R3 Findings Addressed (6 / 6, Commit `7d951961`)

- **P1-R3-01**: Preserved `matchingPending` (original `Idempotency-Key`, original `priorMaxMessageId`, original context) across non-fatal retry errors including HTTP `429` and `409 IDEMPOTENCY_KEY_REUSED`.
- **P1-R3-02**: Tightened unknown-outcome delivery reconciliation on both paths (`matchesPendingBuyerMessage` & `matchesPendingCreatedConversation`).
- **P1-R3-03**: Distinguished offscreen AI disclosure banner from AI-disabled/grace state, recovering cleanly with human-only retry reusing the exact same `Idempotency-Key`.
- **P2-R3-01**: Preserved initial `priorMaxMessageId` across consecutive timeouts.
- **P2-R3-02**: Zero-width (`clipsX && pRect.width <= 0`) and zero-height (`clipsY && pRect.height <= 0`) clipping ancestors immediately return `false` when real layout is present.
- **P2-R3-03**: Exposed `loading` on `PreSalesPanelSyncSnapshot` so desktop right-rail skeleton exits immediately on initial GET failure.

## Astra R4 Findings Addressed (4 / 4 — Round 5 Authorized by Owner)

- **P1-R4-01**: Only append `effectiveDisclosureForSend` into `attemptedDisclosureVersions` when the retry attempt itself ended with an unknown outcome (`status === undefined || status >= 500`); definitive `4xx` rejections (`429`, `409`, etc.) still retain `K1` and `matchingPending` without polluting reconciliation matching with `undefined` (`PreSalesAndBuyerSync.test.tsx`, both existing-conversation and `/new` regression cases).
- **P2-R4-01**: Explicitly separated `reconcilePendingSend` outcomes into `committed` | `closed` | `unavailable` | `failed` | `ai_status`; when reconciliation fails (e.g. `503`) or `/new` entry is unavailable (`!available` or `!canStart`), `handleSend` keeps draft and `K1` and stops with an actionable error toast instead of continuing to POST (`PreSalesAndBuyerSync.test.tsx`).
- **P2-R4-02**: In `loadDetail`, when a background sync (`cs.buyer` / poll) preempts an in-flight initial load before any authoritative `detail` exists (`stillMissingDetail === true`) and fails non-fatally, the latest request now commits `errorState` (while never downgrading an existing fatal 401/403/404 error), ensuring both chat and desktop right-rail skeletons exit cleanly with a working Retry UI (`PreSalesPage.test.tsx`).
- **P2-R4-03**: Formatted `openspec/changes/redesign-presales-entry-and-chat/specs/presales-buyer-ux/spec.md` with strict OpenSpec 2.1.0 `## ADDED Requirements`, `### Requirement:`, and `#### Scenario:` blocks; `openspec validate redesign-presales-entry-and-chat --strict` passes with exit code 0.

## Verified Checks (R5 Ready — Strict `set -euo pipefail`, Exit 0)

- `openspec validate redesign-presales-entry-and-chat --strict` (`@fission-ai/openspec@2.1.0`): valid (exit 0)
- `npm run build` (`tsc -b && vite build`): exit 0
- `npm run lint`: exit 0 (0 errors, 0 new warnings)
- `npm run test:architecture && npm run check:architecture && npm run check:migrations`: exit 0
- `npm test -- --run`: **314 / 314 test files passed, 2742 / 2742 tests passed** (exit 0)
- `npx playwright test --config=playwright.mobile-island.config.ts e2e/mobile-island-quality.spec.ts`: **17 / 17 passed** (exit 0)
- `npx playwright test e2e/paid-customer-service.spec.ts` (`monexus_test`): **2 / 2 passed** (exit 0)
