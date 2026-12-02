# Task Contract — Wave 2B: Mobile Bottom-Sheet Motion, Swipe-Down Dismiss, Keyboard Viewport & Motion Tokens

- **Branch**: `feat/mobile-sheet-motion-wave2b` (off `origin/develop@8a945c57`)
- **Worktree**: `/root/projects/worktrees/monexus-mobile-ux-wave2`
- **Owner**: Antigravity (UI/UX & motion choreography track)
- **Independent Reviewer**: Codex (`gpt-6.2-sol`, read-only)
- **Companion Parallel Track**: Wave 2A (`fix/mobile-overlay-focus-safety-wave2a`, GPT) — strictly disjoint file sets

## Scope (Allowed Files)
- `src/hooks/useMobileVisualViewport.ts` (+ `.test.ts`)
- `src/hooks/useSheetSwipeDismiss.ts` (+ `.test.tsx`)
- `src/components/ui/Dialog.tsx` (+ `Dialog.motion.test.tsx`)
- `src/components/ui/SideSheet.tsx`
- `src/components/MobileNavDrawer.tsx`
- `src/components/admin/AdminNav.tsx`
- `src/components/catalog/productDetail/mobile/MobileSkuSheet.tsx`
- `src/components/catalog/ProductDetailMobile.tsx`
- `src/styles/00-tailwind-layers.css`
- `src/styles/10-tokens.css`
- `src/styles/40-toast.css`
- `src/styles/50-island-reveal.css`
- `src/styles/60-motion-system.css`
- `src/styles/mobileSheetMotion.test.ts`
- `docs/handoffs/feat-mobile-sheet-motion-wave2b*.md`

## Forbidden Paths (Wave 2A Exclusive / Out of Scope)
- `ProductImageLightbox.tsx`, `ProductSharePanel.tsx`, `MobileSearchIsland.tsx`, `StoreSearchPanel.tsx`, `ScratchReveal.tsx`, `Toast.tsx`, `FluidSegmentedControl.tsx`, `BottomTabBar.tsx`, `ReviewDialog.tsx`
- `server/`, `.github/workflows/`, Docker/deploy files, `StorePage.tsx` (Wave 3)

## Acceptance Criteria
1. Symmetric exit animations for Radix sheets/drawers/overlays (`slideDown` 190ms from `var(--sheet-drag-y, 0px)`, `slideOutRight` 190ms, `overlayOut` 200ms >= Content 190ms so `modalDepth` and scroll lock never release early; `prefers-reduced-motion: reduce` completes in `0.01ms`).
2. Depth-paired z-index for nested dialogs (`useDialogStackLayer`: overlay `45 + 10*L`, content `50 + 10*L`) so child overlays dim parent sheets/dialogs properly.
3. Mobile grab-handle swipe-to-dismiss (`useSheetSwipeDismiss`) strictly bound to the grab handle (`touch-none`), 1:1 downward follow, `-12px` upward rubber-band, distance/velocity dismiss preserving `--sheet-drag-y`, clean snap-back and reset on `pointercancel`, `lostpointercapture`, resize, `disabled`, `SideSheet.locked`, and rejected dismissal.
4. Mobile soft keyboard viewport awareness (`useMobileVisualViewport`) adjusting sheet `maxHeight` and `bottom` on `<768px` without affecting `>=768px` desktop layouts.
5. `MobileNavDrawer` uses `h-[100dvh]`, safe-area padding (`--safe-top`, `--safe-right`, `--safe-bottom`), and `overscroll-contain`.
6. Seamless `MobileSkuSheet` → `PurchaseModal` confirm handoff via `instantClose` (no double-sheet overlap), while normal dismissal still plays `slideDown`.
7. Separate dedicated Commit 2 unifying canonical easing tokens (`--ease-enter`, `--ease-exit`, `--ease-spring`, `--ease-standard`) in `10-tokens.css`, preserving `docs/specs/mobile-ui-polish.md` §9 values (`--ease-standard`, `--ease-spring`, `.sheet-enter` `0.34s`, `--dur-*`) and zero desktop (`>=768px`) visual regressions.
