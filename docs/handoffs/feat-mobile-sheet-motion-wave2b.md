# Handoff — Wave 2B (`feat/mobile-sheet-motion-wave2b`)

- **Base**: `origin/develop` (`8a945c57`)
- **Commits**:
  1. `c9e6bddc388f814a8e48c35ad2cfa1be9221bc09` — `feat(mobile): add symmetric sheet exits, swipe-down dismiss, visualViewport keyboard safety, and depth-paired z-index`
  2. `f2cabe7dc1376bd62ad988f63932a090923dd2ac` — `style(motion): unify canonical easing tokens in 10-tokens.css while preserving spec aliases`
- **Status**: Implementation complete, locally verified, ready for independent review (Round 1). Nothing pushed; no PR created.

## Summary of Changes

### Commit 1 (`c9e6bddc`)
- **Visual viewport keyboard safety (`src/hooks/useMobileVisualViewport.ts`)**: Subscribes to `window.visualViewport` (`resize`/`scroll`/`orientationchange`, rAF-coalesced) strictly on `<768px` when open; reports `keyboardOpen`, `maxHeightPx`, and `bottomOffsetPx` (accounting for iOS `offsetTop`) so open sheets lift above the soft keyboard.
- **Grab-handle swipe-to-dismiss (`src/hooks/useSheetSwipeDismiss.ts`)**: Pointer-capture drag strictly on the dedicated grab handle (`touch-none`) so internal scrollable regions remain 100% native. Supports 1:1 downward follow, `-12px` upward rubber-band, `>=80px` or fast-flick (`>=28px && >=0.55 px/ms`) dismissal, seamless `--sheet-drag-y` continuity into `slideDown`, smooth `settling` snap-back below threshold, fallback recovery if a parent blocks close, and clean cancellation on `pointercancel`, `lostpointercapture`, resize, `disabled`, or reopen.
- **Symmetric exit animations & depth-paired stacking (`Dialog.tsx`, `SideSheet.tsx`, `AdminNav.tsx`, `MobileNavDrawer.tsx`, `00-tailwind-layers.css`, `40-toast.css`, `50-island-reveal.css`, `60-motion-system.css`)**:
  - `slideUp` uses `backwards` fill-mode so inline swipe transforms are never blocked after entrance.
  - Added `@keyframes slideDown` (from `var(--sheet-drag-y, 0px)` to `100%`, `190ms`), `@keyframes slideOutRight` (`190ms`), `@keyframes overlayOut` (`200ms` >= Content `190ms` to hold `modalDepth` and scroll lock until sheet exit finishes), and desktop `.modal[data-state='closed']` opacity fade (`150ms`).
  - Added `useDialogStackLayer` assigning `45 + 10*L` (overlay) and `50 + 10*L` (content) across `DialogContent`, `SideSheet`, `AdminNav`, and `MobileNavDrawer`.
  - Preserved `>=768px` `AdminNav` horizontal enter (`md:[animation:slideInRight_0.3s_cubic-bezier(0.16,1,0.3,1)_forwards]`) and added symmetric `md:data-[state=closed]` `slideOutRight` exit.
  - Updated `MobileNavDrawer` to `h-[100dvh]`, safe-area padding (`--safe-top`, `--safe-right`, `--safe-bottom`), and `overscroll-contain`.
- **Seamless SKU → Checkout handoff (`MobileSkuSheet.tsx`, `ProductDetailMobile.tsx`)**: Passes `instantClose` on confirm so `MobileSkuSheet` unmounts immediately (`animation: none !important` on `[data-instant-close='true'][data-state='closed']`) without overlapping `PurchaseModal`, while normal cancellation still plays `slideDown`.

### Commit 2 (`f2cabe7d`)
- **Motion Token unification (`10-tokens.css`, `60-motion-system.css`, `50-island-reveal.css`)**:
  - Defined canonical easing tokens (`--ease-enter`, `--ease-exit`, `--ease-spring`, `--ease-standard`) once in `10-tokens.css` (single source of truth), preserving exact `docs/specs/mobile-ui-polish.md` §9 values (`--ease-standard`, `--ease-spring`, `.sheet-enter` `0.34s`, `--dur-*`).
  - Removed duplicate `:root` `--ease-standard`/`--ease-spring` definitions from `60-motion-system.css`.
  - Replaced ad-hoc `cubic-bezier(0.16, 1, 0.3, 1)` literals in `50-island-reveal.css` with `var(--ease-enter)`.

## Verification (Node `v22.23.1`, npm `10.9.8`)

| Command | Commit | Exit | Result |
| --- | --- | --- | --- |
| `npm ci --no-audit --no-fund` | working tree | 0 | 443 packages installed |
| `npm test` | `c9e6bddc` (pre-commit) | 0 | 259/259 files, 2,086/2,086 tests passed |
| `npm run test:architecture && npm run check:architecture` | `c9e6bddc` (pre-commit) | 0 | 22/22 architecture tests + boundary checks passed |
| `npx vitest run src/styles/mobileSheetMotion.test.ts src/styles/tailwindVarOpacity.test.ts src/components/ui/Dialog.motion.test.tsx src/hooks/useSheetSwipeDismiss.test.tsx src/hooks/useMobileVisualViewport.test.ts` | `f2cabe7d` | 0 | 5/5 files, 18/18 tests passed |
| `npm run lint` | `f2cabe7d` | 0 | 0 errors, 63 pre-existing warnings outside touched files |
| `npm run build` | `f2cabe7d` | 0 | Built cleanly; verified emitted CSS contains `@keyframes slideUp/slideDown/slideInRight/slideOutRight/overlayOut`, `[data-sheet-surface=true][data-state=closed]`, `.drawer-enter[data-state=closed]`, `.modal-overlay[data-state=closed]`, and `md:data-[state=closed]` `slideOutRight` |
| `git diff --check` | `f2cabe7d` | 0 | Clean |

## Not Yet Run
- Full `npm test` after Commit 2 (only CSS token unification + 1 new guard test; targeted 18/18 tests + `lint` + `build` ran on `f2cabe7d`).
- Browser/Playwright E2E (deferred to integrated Wave 2 PR with `run-e2e` CI).
- Independent heterogeneous review (next step).
