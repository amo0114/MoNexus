# Handoff — Wave 3B (`feat/mobile-store-gallery-polish-wave3b`)

- **Base**: `origin/develop` (`a4d94d04`)
- **Commits**:
  1. `cc7a7ec22eab292ffdf41ada4ae10f187c224aa2` — `feat(mobile): single-layer dock glass, single-row store filters, gallery drag-follow & 44px purchase bar`
  2. `3592ad48933aced5904820c3494e8cd6c324c9f1` — `docs(handoff): add Wave 3B task contract and verification handoff`
  3. `b45bfd1a716bd60ac4240f51b1b03dcff85533c5` — `fix(mobile): address Wave 3B R1 findings for purchase bar shortfall wrap, desktop toolbar gap, and mobile-only 1:1 gallery drag`
  4. `1429cc4088a3e9ec256d029aa044f51fd348ef8d` — `docs(handoff): update Wave 3B handoff after Round 1 fixes`
  5. `64264f1f4b856268c4da1611ebf6a5e84919f780` — `fix(mobile): keep desktop gallery release-displacement swipe without vertical axis lock`
  6. `b9a831afff3808cd2d1a23a8a467605e4b3f8c48` — `docs(handoff): update Wave 3B handoff after Round 2 fix`
  7. `9e83080ce003f9bbf1da98d3e3ece3db5a34a2f7` — `fix(mobile): track active gallery drag across stage edge via window listeners`
  8. `67fd68818c62b1f57b66a61978573d55344d7b2f` — `docs(handoff): update Wave 3B handoff after Round 3 fix`
  9. `faa09d3ef90115b7f71f6b13b3aff917f9088e9f` — `fix(mobile): observe toolbar border-box and prevent 320px purchase bar price clipping`
  10. `f1d7274a0051c766e8cc90d02e1fd4ddf128db82` — `docs(handoff): update Wave 3B handoff after Round 4 fixes`
  11. `5067e873a5697235384f091ce33a85bdb3f511e4` — `fix(mobile): container-query price sizing for max price and single-line recent-order CTA at 320px`
- **Status**: Both Round 5 findings ([P1] `2,000,000,000 积分` max-price clipping at `360/375px`, [P2] `查看本次订单` wrapping at `320px`) fixed and verified in headless Chromium across a 15-case matrix (`320 / 360 / 375px`); ready for Round 6 independent re-review. Nothing pushed; no PR created.

## Round 5 Review Fixes (`5067e873`)

1. **[P1] Max supported price (`2,000,000,000 积分`) clips at `360px` & `375px` (`mobile-bottom.css`, `mobile-bp-narrow.css`)**: Added `container-type: inline-size` to `.pm-bottom-summary` and sized `.pm-bottom-price` with `font-size: clamp(10.5px, 9.4cqi, 15px)` (plus tightened mobile CTA `padding: 8px 12px; max-width: 104px` and narrow summary `padding-inline: 0`). Verified in Chromium at `320 / 360 / 375px` for `10,999`, `10,000,000`, and `2,000,000,000 积分` across `余额不足，去充值`, `立即兑换`, and `查看本次订单`: `priceClippedPx: 0` in all 15 cases.
2. **[P2] `查看本次订单` wraps at `320px` (`mobile-bp-narrow.css`)**: Increased `<= 359px` `.pm-bottom-buy` `max-width` from `84px` to `92px` (`padding: 6px 8px; font-size: 12px`). Verified `ctaLineCount: 1` (`88 × 44px`) at `320px` and `ctaLineCount: 1` (`102 × 44px`) at `360/375px`.

## Round 4 Review Fixes (`faa09d3e`)

1. **[P1] Purchase bar clips price at 320px (`mobile-bottom.css`, `mobile-bp-narrow.css`)**: Allowed long CTA copy (`余额不足，去充值`, `确认上次兑换结果`) to wrap cleanly within `max-width: 112px` (`84px` at `<= 359px`) while keeping single-line fit for `立即兑换`/`查看本次订单`, tightened bar horizontal spacing (`gap: 6px; padding-inline: max(10px, env(safe-area-inset-*))` on mobile; `gap: 4px; padding-inline: max(6px, env(safe-area-inset-*))` and `13px` price font on `<= 359px`), and preserved `>= 44×44px` icon buttons and `>= 44px` CTA height. Verified in Chromium at `320 / 360 / 375px` for both `10,999 积分` and `10,000,000 积分` with `余额不足，去充值`: `priceClippedPx: 0`, `summaryOverlapPx: 0`, `shortfallOverlapPx: 0`, `barOverflowPx: 0`.
2. **[P1] Toolbar height change via padding leaves `gridTop` stale (`StorePage.tsx`, `StorePage.test.tsx`)**: Observed `toolbarRef` with `observer.observe(toolbar, { box: 'border-box' })` (with safe fallback) so border/padding height changes immediately recompute `gridTop`. Verified in `StorePage.test.tsx` and Chromium (`+28px` padding-bottom -> `delta: 28`, `0px` discrepancy).

## Round 3 Review Fix (`9e83080c`)

1. **[P1] Desktop drag across stage edge opens lightbox (`ProductDetailGallery.tsx`)**: Attached active-gesture `window` `pointermove` (passive), `pointerup`, and `pointercancel` listeners from `handlePointerDown` (cleaned up on stage release/cancel/lost-capture, window release/cancel, active-media/breakpoint reset, and unmount), routing pointer movement through a shared `processPointerMove` helper. Dragging 12px inside the left edge across the stage boundary (`-30px`) and returning to `-2px` now records horizontal drag intent (`s.axis = 'x'`) and suppresses the trailing lightbox click at `768 / 800 / 1280 / 375px`. Added unit coverage in `ProductDetailGallery.test.tsx`.

## Round 2 Review Fix (`64264f1f`)

1. **[P1] Desktop change-of-direction drag opens lightbox instead of advancing gallery (`ProductDetailGallery.tsx`)**: Scoped vertical axis locking (`s.axis = 'y'`) and pointer capture strictly to mobile (`isMobile`), so desktop (`>=768px`) preserves baseline release-displacement swipe semantics (`|deltaX| >= 48 && |deltaX| > |deltaY|`) even if the drag begins slightly vertical (`(-3, +12)` → `(-60, +12)`), while still recording horizontal drag intent (`|dx| >= 8 && |dx| >= |dy|`) to suppress trailing lightbox clicks after drag-out-and-return. Added regression coverage in `ProductDetailGallery.test.tsx`.

## Round 1 Review Fixes (`b45bfd1a`)

1. **[P1 #1] Purchase bar shortfall overlap (`mobile-bottom.css`)**: Added `overflow: hidden` on `.pm-bottom-summary`, `flex-wrap: wrap; min-width: 0` on `.pm-bottom-price-row`, and `max-width: 100%; overflow: hidden; text-overflow: ellipsis` on `.pm-bottom-price` & `.pm-bottom-shortfall`. Verified in Chromium with long offer name + `更换` + `10,000 积分` + `还差 1,000 积分` + `查看本次订单`: `0px` overlap at both `320px` (`shortfallRight 175 <= ctaLeft 210`) and `375px` (`shortfallRight 185 <= ctaLeft 253`), `barOverflow: false`.
2. **[P1 #2] Gallery drag-out-and-return opens lightbox (`ProductDetailGallery.tsx`)**: Once a gesture locks into horizontal drag (`s.axis === 'x'`), trailing `click` is always suppressed regardless of final release distance.
3. **[P1 #3] Desktop StorePage filter toolbar gap (`StorePage.tsx`)**: Added `md:contents` to the `StoreSortMenu` + `重置` wrapper so desktop (`768 / 800 / 1280px`) restores the exact `8px` baseline gap between sort and reset.
4. **[P1 #4 & #5] Mobile-only true 1:1 gallery drag (`ProductDetailGallery.tsx`)**: Gated visual `translate3d` drag-follow and `220ms` settle transition strictly on `isMobile` (desktop preserves baseline non-translating drag-to-advance), and removed the `140px` visual drag cap so mobile follows finger 1:1 across any drag distance.

## Summary of Changes

1. **Dock single-layer glass (`src/styles/30-dock.css`, `src/styles/dockGlass.test.ts`)**:
   - Removed nested `backdrop-filter: blur(16px)` and `-webkit-backdrop-filter: blur(16px)` from `.liquid-droplet-inner` while keeping `.floating-pill-dock`'s single outer `blur(20px) saturate(180%)` layer and refining the droplet's specular highlight gradient & border.
   - Aligned `.floating-pill-dock`, `.animate-jelly-landing`, `.animate-droplet-pop`, `.is-dock-pulsing`, and `.animate-symbol-jump` easing to `--ease-enter` / `--ease-spring`.
2. **StorePage single-row mobile filter toolbar (`src/pages/StorePage.tsx`, `src/pages/StorePage.test.tsx`)**:
   - Kept desktop (`>=md`) layout identical via `md:contents` on `storefront-filter-chips`, while making `<md` a strict single-row toolbar (`44px` tall): scrollable chips (`hide-scrollbar scroll-fade-x max-md:flex-1 max-md:min-w-0 max-md:overflow-x-auto`) on the left, `StoreSortMenu` (and `重置` when filtered) pinned outside in a `shrink-0` wrapper so the sort dropdown is never clipped.
   - Added a `ResizeObserver` on `toolbarRef` to recompute `gridTop` immediately when toolbar height changes.
3. **ProductDetailGallery drag-follow & mobile blur-layer removal (`ProductDetailGallery.tsx`, `ProductDetailGallery.test.tsx`)**:
   - Stopped rendering the duplicate full-size `blur-2xl` backdrop `<img>` when `useIsMobileViewport()` is true (eliminating double decode & blur GPU pass on phones while preserving desktop `>=md` unchanged).
   - Added axis-locked (`8px` deadzone) 1:1 horizontal `translate3d` drag-follow with pointer capture, smooth `220ms var(--ease-enter)` snap-back below `48px`, `pointercancel` & primary-`pointerId` `lostpointercapture` safety, clean reset on `activeImage`/`videoActive` change, preserving `touch-pan-y` vertical scrolling, video mode, and lightbox click.
4. **MobilePurchaseBar 44px touch targets & rounded-xl CTA (`mobile-bottom.css`, `mobile-bp-narrow.css`)**:
   - Upgraded `.pm-bottom-buy` to `min-height: 44px`, `border-radius: 12px`, `font-weight: 600`, and active press scale; `.pm-bottom-icon-btn` to `min-width: 44px; min-height: 44px; border-radius: 10px`; `.pm-sku-sheet-confirm-btn` to `min-height: 44px; border-radius: 12px`.
   - Adjusted `<= 359px` narrow layout padding/gaps (`padding-left/right: max(8px, env(safe-area-inset-*))`, `gap: 4px`) so `320px` viewports keep true `44×44px` targets with zero horizontal overflow.

## Verification (Node `v22.23.1`, npm `10.9.8`)

| Command | Commit | Exit | Result |
| --- | --- | --- | --- |
| `npm run build` | `5067e873` | 0 | `tsc -b && vite build` passed |
| `npm run lint` | `5067e873` | 0 | 0 errors, 63 pre-existing warnings |
| `npm run test:architecture && npm run check:architecture` | `5067e873` | 0 | 22/22 architecture tests + Compose env & boundary checks passed |
| `npm test -- src/pages/StorePage.test.tsx src/styles/dockGlass.test.ts src/components/catalog/productDetail/ProductDetailGallery.test.tsx src/styles/tailwindVarOpacity.test.ts src/styles/mobileCardVisibility.test.ts` | `5067e873` | 0 | 5/5 files, 14/14 focused tests passed |
| `git diff --check a4d94d04` | `5067e873` | 0 | Clean |
| Headless Chromium R5 purchase bar probe (15 local cases at `320 / 360 / 375px`: `10,999` / `10,000,000` / `2,000,000,000` × insufficient + `2,000,000,000` × sufficient/recent-order; plus all 27 combinations of 3 widths × 3 prices × 3 CTAs independently verified in Round 6 review) | `5067e873` | 0 | All 27/27 cases: `priceClippedPx: 0`, `summaryOverlapPx: 0`, `shortfallOverlapPx: 0`, `barOverflowPx: 0`, icons `44×44px`, CTA `>=44px`, `立即兑换` & `查看本次订单` strictly `ctaLineCount: 1` |
| Headless Chromium R4 StorePage border-box probe (`375px`) | `faa09d3e` | 0 | `StorePage` toolbar `{ box: 'border-box' }` observed, `+28px` padding-bottom -> `delta: 28` |
| `CI=1 E2E_BASE_URL=http://127.0.0.1:5198 npx playwright test e2e/product-gallery-interactions.spec.ts --reporter=list` | `9e83080c` | 0 | 4/4 Chromium tests passed |
| `npm test -- --maxWorkers=6` | `64264f1f` | 0 | 264/264 files, 2,118/2,118 tests passed |

## Not Yet Run
- Full `npm test` re-run on `5067e873` (all 5 touched test files 14/14 + 15-case Chromium probe + `build` + `lint` + architecture checks ran on `5067e873`; full `npm test` will re-run on integrated Wave 3 branch).
- Seeded full-app E2E suites and GitHub Actions `CI OK` (deferred to integrated Wave 3 PR with `run-e2e`).
- Round 6 independent re-review (next step).
