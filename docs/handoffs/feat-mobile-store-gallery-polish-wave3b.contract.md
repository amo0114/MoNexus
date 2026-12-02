# Task Contract — Wave 3B: Dock Single-Layer Glass, Store Single-Row Filters, Gallery Drag-Follow & 44px Purchase Bar

- **Branch**: `feat/mobile-store-gallery-polish-wave3b` (off `origin/develop@a4d94d04`)
- **Worktree**: `/root/projects/worktrees/monexus-mobile-ux-wave3`
- **Owner**: Antigravity (UI/UX, material discipline & mobile touch polish track)
- **Independent Reviewer**: Codex (`gpt-6.2-sol`, read-only)
- **Companion Parallel Track**: Wave 3A (`feat/mobile-chrome-island-sync-wave3a`, GPT) — strictly disjoint file sets

## Scope (Allowed Files)
- `src/styles/30-dock.css` (+ `src/styles/dockGlass.test.ts`)
- `src/pages/StorePage.tsx` (+ `src/pages/StorePage.test.tsx`)
- `src/components/catalog/productDetail/ProductDetailGallery.tsx` (+ `ProductDetailGallery.test.tsx`)
- `src/components/catalog/product-detail/mobile-bottom.css`
- `src/components/catalog/product-detail/mobile-bp-narrow.css`
- `docs/handoffs/feat-mobile-store-gallery-polish-wave3b*.md`

## Forbidden Paths (Wave 3A Exclusive / Out of Scope)
- `useNavbarScroll.ts`, `Layout.tsx`, `NavbarActions.tsx`, `MobileSearchIsland.tsx`, `useIslandQueuePause.ts`, `useLayoutIslands.ts`, `OrderSuccessIsland.tsx`, `ActionIslandNotice.tsx`, `QuietIslandNotice.tsx`, `FavoriteIsland.tsx`, `appStore.ts`, `e2e/*`
- `server/`, `.github/workflows/`, Docker/deploy files

## Acceptance Criteria
1. **Dock single-layer glass (`30-dock.css`)**: Remove nested `backdrop-filter` and `-webkit-backdrop-filter` from `.liquid-droplet-inner` while keeping `.floating-pill-dock`'s single outer glass blur and aligning dock animations to canonical `--ease-enter` / `--ease-spring` tokens.
2. **StorePage single-row mobile filter toolbar (`StorePage.tsx`)**: On `<md`, filter chips (`仅看有货`, `自动秒发`, `积分可兑`) live in a horizontal scroll strip (`hide-scrollbar scroll-fade-x max-md:flex-1 max-md:min-w-0 max-md:overflow-x-auto`) while `StoreSortMenu` stays pinned outside (`shrink-0`) so its `absolute top-full` popover is never clipped; desktop (`>=md`) keeps identical layout via `md:contents`; `ResizeObserver` on toolbar keeps `gridTop` synced within `<= 2px`.
3. **ProductDetailGallery mobile drag-follow & perf (`ProductDetailGallery.tsx`)**: Skip rendering the duplicate full-size `blur-2xl` backdrop `<img>` on mobile (`<md`) while preserving it on desktop (`>=md`); add axis-locked 1:1 horizontal drag-follow (`translate3d`) with smooth snap-back, `pointercancel` / secondary-pointer `lostpointercapture` safety, preserving exact `48px` swipe threshold, `touch-pan-y`, video mode, and lightbox click.
4. **MobilePurchaseBar touch targets & rounded-xl CTA (`mobile-bottom.css`, `mobile-bp-narrow.css`)**: Upgrade `.pm-bottom-buy` (`min-height: 44px`, `border-radius: 12px`, tactile press feedback), `.pm-bottom-icon-btn` (`min-width: 44px; min-height: 44px`), and `.pm-sku-sheet-confirm-btn` (`min-height: 44px; border-radius: 12px`), with zero horizontal overflow at `320px` and `375px` and single safe-area inset preserved.
