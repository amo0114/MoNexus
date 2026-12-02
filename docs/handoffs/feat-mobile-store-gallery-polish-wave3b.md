# Handoff — Wave 3B (`feat/mobile-store-gallery-polish-wave3b`)

- **Base**: `origin/develop` (`a4d94d04`)
- **Commit**: `cc7a7ec22eab292ffdf41ada4ae10f187c224aa2` — `feat(mobile): single-layer dock glass, single-row store filters, gallery drag-follow & 44px purchase bar`
- **Status**: Implementation complete, verified across Vitest, Playwright Chromium gallery E2E, and headless Chromium 320/375/800px geometry probes; ready for independent review (Round 1). Nothing pushed; no PR created.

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
| `npm ci --no-audit --no-fund` | working tree | 0 | 443 packages installed |
| `npx vitest run src/styles/dockGlass.test.ts src/styles/mobileCardVisibility.test.ts src/styles/tailwindVarOpacity.test.ts src/components/catalog/productDetail/ProductDetailGallery.test.tsx src/pages/StorePage.test.tsx` | `cc7a7ec2` | 0 | 5/5 files, 13/13 tests passed |
| `npm run lint` | `cc7a7ec2` | 0 | 0 errors, 63 pre-existing warnings |
| `npm run build` | `cc7a7ec2` | 0 | Built cleanly |
| `npm test` | `cc7a7ec2` | 0 | 264/264 files, 2,117/2,117 tests passed |
| `npm run test:architecture && npm run check:architecture` | `cc7a7ec2` | 0 | 22/22 architecture tests + Compose env & boundary checks passed |
| `git diff --check` | `cc7a7ec2` | 0 | Clean |
| `CI=1 E2E_BASE_URL=http://127.0.0.1:5198 npx playwright test e2e/product-gallery-interactions.spec.ts --retries=0 --workers=1 --reporter=list` | `cc7a7ec2` | 0 | 4/4 Chromium tests passed (desktop drag, lightbox, 375px CDP touch swipe, video playback across 1280/820/390px) |
| Headless Chromium geometry probe against built `dist/assets/` CSS at `320 / 375 / 800px` | `cc7a7ec2` | 0 | Verified `droplet backdropFilter: none`, `toolbarHeight: 44px` on 320/375px (`chipsDisplay: contents` at 800px), `sortWrapOverflowX: visible`, `barOverflow: false` at 320/375px, `icon: 44×44px`, `ctaH: 44px`, `ctaRadius: 12px` |

## Not Yet Run
- Seeded full-app E2E suites (`mobile-ui-polish.spec.ts`, `mobile-regression.spec.ts`) and GitHub Actions `CI OK` (deferred to integrated Wave 3 PR with `run-e2e`).
- Independent heterogeneous review (next step).
