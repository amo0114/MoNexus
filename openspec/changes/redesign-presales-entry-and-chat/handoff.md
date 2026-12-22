# Handoff: `redesign-presales-entry-and-chat`

- **Branch**: `feat/cs-buyer-entry-and-chat-redesign` (branched from `origin/develop` `e34efb45`)
- **Worktree**: `/root/projects/worktrees/cs-buyer-entry-and-chat-redesign`
- **Status**: All 10 Astra R1 review findings (1 P0, 6 P1, 3 P2) fixed with regression coverage; entering Astra R2 independent code review.

## Astra R1 Findings Addressed (10 / 10)

- **P0-01**: Strict `trustedLocState` check (`entrySessionKey === currentSessionKey`) before reading `candidateProduct`, `returnTo`, or any router state; all navigation branches tag `entrySessionKey`; product return paths strip account-bound params (`xboardAccountLinkId`); cross-account switch discards old candidate product and re-fetches under new session (`PreSalesPage.test.tsx`, `usePreSalesEntry.test.tsx`).
- **P1-01**: `isDisclosureBannerActuallyVisible` verifies positive intersection with `visualViewport` AND all clipping/scrollable ancestors before submitting `aiDisclosureVersion` (`PreSalesAndBuyerSync.test.tsx`).
- **P1-02**: Removed `candidateProduct` from `getPreSalesEntry` effect deps so async product detail resolution never re-probes or resets drafts; `targetProductId` guarantees `sourceType: 'product'` (`PreSalesPage.test.tsx`).
- **P1-03**: On `/pre-sales/new`, live `getPreSalesEntry` loading/error strictly gates creation (zero stale `locState` fallback; explicit retry button on error) (`PreSalesPage.test.tsx`).
- **P1-04**: Added allowlisted rules for `/shops/:merchantId`, `/pre-sales/new`, `/pre-sales/:conversationNo`, and `/support?tab=...` in `src/utils/returnTo.ts`; unauthenticated PDP clicks use `/login?returnTo=...` via `parseSafeProductReturnTo`, shop/pre-sales clicks use `parseSafeProtectedReturnTo` / `buildProtectedReturnTo` (`returnTo.test.ts`, `usePreSalesEntry.test.tsx`, `PreSalesPage.test.tsx`).
- **P1-05**: `MobilePurchaseBar` Slot-1 freezes action across `pointerdown` → `pointerup` → `click` without focus and cleans up via `window` `pointerup`/`pointercancel`/`blur` + macrotask defer (`MobilePurchaseBar.test.tsx`).
- **P1-06**: Preserved `merchantId` on `PreSalesCandidateProduct`; `PreSalesPage` and `PreSalesChatPanel` verify `candidateProduct.merchantId === detail.merchantId` before rendering switch cards (`PreSalesPage.test.tsx`).
- **P2-01**: Unified mobile & desktop JSX tree in `PreSalesPage.tsx` so `<PreSalesChatPanel>` stays mounted with drafts intact across the `768px` breakpoint (`PreSalesPage.test.tsx`).
- **P2-02**: Switched `/read` bottom-sentinel check to strict positive viewport overlap (`bottom > visibleTop && top < visibleBottom`) and restored genuine inner-at-bottom + outer-sentinel-offscreen browser check in `e2e/paid-customer-service.spec.ts` (`PreSalesAndBuyerSync.test.tsx`).
- **P2-03**: Preserved in-app back navigation header on mobile immersive fatal/error/loading/unavailable states (`PreSalesPage.test.tsx`).

## Verified Checks (R2 Ready)

- `npm run build` (`tsc -b && vite build`): exit 0
- `npm run lint`: exit 0 (0 errors, 0 new warnings)
- `npm run test:architecture && npm run check:architecture && npm run check:migrations`: exit 0
- `npm test -- --run`: 314/314 files passed (exit 0)
- `npx playwright test --config=playwright.mobile-island.config.ts e2e/mobile-island-quality.spec.ts`: 17/17 passed (exit 0)
- `npx playwright test e2e/paid-customer-service.spec.ts` (`monexus_test`): 2/2 passed (exit 0)
