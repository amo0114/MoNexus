# Wave 4A implementation handoff

- [Approved task contract](feat-mobile-toast-island-unification-wave4a.contract.md)
- Sole writer was Codex on 2026-12-03.
- Branch `feat/mobile-toast-island-unification-wave4a` in `/root/.t3/worktrees/MoNexus-new/t3-344217ac-7f178d156ce2a63f`.
- Wave 4B base `a508a253a3470c130e612aec0a77ab5a7a995cf6`. Verified implementation `ec2f2820fb438aad195c9de8e56ddb6dd60d5cfc` had a clean worktree. The follow-up commit records verification only.
- The Chromium suite owned Vite on port 5192 with mocked APIs. It used no database and the server has stopped.

## Implemented behavior

- Below 768px the navbar uses a compact pill for short ordinary feedback and the Wave 4B expanded renderer for long, warning, and error feedback. Urgent feedback interrupts lower-priority islands without displacing action or order state. Up to three urgent items wait behind the active notice. Errors precede warnings, and each tone preserves arrival order. Overflow evicts the oldest item at the lowest pending priority.
- Mobile search owns active warning and error feedback. Ordinary feedback waits for search to exit. Events retain their announcement and remaining-time state across hosts. Feedback dismissal returns focus when the feedback held it.
- The Radix portal coordinator gives the topmost live Content the Toast region, including the shared Dialog and SideSheet and all ten direct consumers. During overlay-only exit, feedback waits. Desktop and standalone mobile pages use the app-level Toast outside modals. Merchant support uses the same coordinator with its centered card.
- Chromium verified the own-review rejection over the email reminder, search focus and exit, the 120/130/140 dialog stack and overlay handoff, support email copy and FAQ navigation, standalone login, and the 767/768px boundary with desktop favorite and checkout.

## Verification

All npm commands ran with Node `v22.23.1` and npm `10.9.8` on `ec2f2820`.

| Command | Exit code | Result |
| --- | ---: | --- |
| `npm ci --no-audit --no-fund` | 0 | 443 packages installed |
| `npm run lint` | 0 | 0 errors and 63 warnings |
| `npm run build` | 0 | TypeScript passed. Vite transformed 2,624 modules and reported the chunk-size warning. |
| `npm run test:architecture && npm run check:architecture` | 0 and 0 | 22 tests passed. Compose environment coverage, architecture boundaries, and OpenAPI references passed. |
| Focused `npm test` below | 0 | 259 tests across 27 files |
| `npm test` | 0 | 2,146 tests across 269 files |
| `npm run e2e:mobile-island -- e2e/mobile-chrome.spec.ts e2e/mobile-island-quality.spec.ts e2e/mobile-island-merchant-final.spec.ts` | 0 | 22 Chromium tests passed across 3 specs |
| `git status --short` | 0 | Empty output |
| `git diff --check a508a253..HEAD` | 0 | Empty output |
| `git diff --name-only a508a253..HEAD` | 0 | Zero of the five Wave 4B files were changed by Wave 4A |

```sh
npm test -- \
  src/stores/appStore.test.ts \
  src/stores/islandQueue.test.ts \
  src/components/layout/useLayoutIslands.test.ts \
  src/hooks/useIslandQueuePause.test.ts \
  src/components/ActionIslandNotice.test.tsx \
  src/components/OrderSuccessIsland.test.tsx \
  src/components/QuietIslandNotice.test.tsx \
  src/components/FavoriteIsland.test.tsx \
  src/components/MobileSearchIsland.test.tsx \
  src/components/FeedbackIslandHost.test.tsx \
  src/components/FeedbackIslandNotice.test.tsx \
  src/components/Toast.test.tsx \
  src/components/ui/Dialog.motion.test.tsx \
  src/components/catalog/MerchantSupportModal.test.tsx \
  src/lib/completionFeedback.test.ts \
  src/components/EmailVerificationBanner.test.tsx \
  src/components/OrderDetailModal.test.tsx \
  src/components/admin/AdminSettlementPanel.test.tsx \
  src/components/catalog/AdminOfferManagerModal.test.tsx \
  src/components/catalog/AdminCatalogWorkflows.test.tsx \
  src/components/catalog/CategoryApplicationPanel.test.tsx \
  src/components/merchandising/MerchantPromotionPage.test.tsx \
  src/components/profile/InviteCard.test.tsx \
  src/lib/productPublicationFeedback.test.ts \
  src/pages/AdminPage.phase2d.test.tsx \
  src/pages/MerchantDashboardPage.test.tsx \
  src/pages/merchant/ProductCreateWizard.test.tsx
```

## Round 1 review fixes

Independent review of `a508a253..c64fea21` returned `REQUEST_CHANGES`. The four fixes are in `d5658cb6632c00e6be1b8fd75e790b9f9ac65c43`.

- The urgent queue prioritizes errors and preserves FIFO within each tone. The queue tests cover dismissal and new arrivals during an error backlog, warning preemption, deduplication, and overflow with warnings or errors pending.
- Quiet feedback clears interaction state when exit finishes and on unmount, so a notice after a hovered dismissal expires at 2.4s. A unit test checks that swapping the interaction callback during exit leaves the timer in place.
- Dialog Toast sits above the lightbox header and close control. Chromium opens the real product lightbox and verifies that a pointer dismissal closes the Toast while the lightbox stays open.
- Navbar default content stays inert until expanded feedback finishes its exit. The nickname error regression checks the state immediately before and after the 220ms boundary.

The first Chromium run on `d5658cb6` exited 1 with 22 passed and one timeout. At 320px, Playwright scrolled the compact search trigger into view and the trigger detached. The fixture now uses keyboard activation with focus that preserves the scroll offset. That test-only change is in `43b6604c3c4cfcacbec38c03ba525fb428ff9d6e`.

### Round 1 verification

All npm commands used Node `v22.23.1` and npm `10.9.8`. Both verified revisions had clean worktrees. Chromium used isolated Vite on port 5192 and mocked APIs. The server has stopped.

| Command | Exit code | Result | Revision |
| --- | ---: | --- | --- |
| Focused `npm test` command above | 0 | 262 tests across 27 files | `d5658cb6` |
| `npm test` | 0 | 2,149 tests across 269 files | `d5658cb6` |
| `npm run lint` | 0 | 0 errors and 63 warnings | `d5658cb6` |
| `npm run build` | 0 | TypeScript and Vite passed. Vite transformed 2,624 modules and reported the chunk-size warning. | `d5658cb6` |
| `npm run test:architecture && npm run check:architecture` | 0 and 0 | 22 tests passed. Compose environment coverage, architecture boundaries, and OpenAPI references passed. | `d5658cb6` |
| `npm run e2e:mobile-island -- e2e/mobile-chrome.spec.ts e2e/mobile-island-quality.spec.ts e2e/mobile-island-merchant-final.spec.ts` | 0 | 23 Chromium tests across 3 specs | `43b6604c` |
| `git status --short` and `git diff --check a508a253..HEAD` | 0 and 0 | Empty output | Handoff commit |
| `git diff --name-only a508a253..HEAD` | 0 | Zero Wave 4B files in the diff | Handoff commit |

Independent re-review and GitHub Actions `CI OK` remain pending.
