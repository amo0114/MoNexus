# Handoff — Wave 2B (`feat/mobile-sheet-motion-wave2b`)

- **Base**: `origin/develop` (`8a945c57`)
- **Commits**:
  1. `c9e6bddc388f814a8e48c35ad2cfa1be9221bc09` — `feat(mobile): add symmetric sheet exits, swipe-down dismiss, visualViewport keyboard safety, and depth-paired z-index`
  2. `f2cabe7dc1376bd62ad988f63932a090923dd2ac` — `style(motion): unify canonical easing tokens in 10-tokens.css while preserving spec aliases`
  3. `8b78b870328009e96ad3a76996b6e0fc9c8100cb` — `docs(handoff): add Wave 2B task contract and verification handoff`
  4. `7cec443c1b8ab779f3135b6629af62935c218e6e` — `fix(mobile): address Wave 2B R1 findings for portal stacking, exit-mode freeze, keyboard viewport, and swipe edge cases`
  5. `18ffb69a66a561a79f6ffb060c3a101fc97a74e0` — `docs(handoff): update Wave 2B handoff for Round 1 review fixes`
  6. `2d28da601932b08ceda34480ae626b4cfdbc7b8a` — `fix(mobile): address Wave 2B R2 findings for checkin handoff, uncoordinated sheet resize, reopen sync, and mid-entrance close`
  7. `ca5780c1553b0b77f5a98bef112fed9c91e4773a` — `docs(handoff): update Wave 2B handoff for Round 2 review fixes`
  8. `a0ea93a674f3d99730ca8899e67e066eac2084b3` — `fix(mobile): capture sheet entrance interrupt offset only on committed close and reset on desktop-to-mobile resize`
  9. `d012b9c375f7233f0679b3833f241f44e4e782e0` — `docs(handoff): update Wave 2B handoff for Round 3 review fixes`
  10. `9691cca6343de8879bd6be9208efb7bc365a23fc` — `fix(mobile): sample live slideUp translateY in memory via self-stopping rAF and apply only on committed close`
  11. `e8d238357e204a4d751170e61e7f1471c241bb49` — `docs(handoff): update Wave 2B handoff for Round 4 review fix`
  12. `226501c3d094085352a2ad7fef17af1d16d39b6b` — `fix(mobile): refresh live slideUp offset in render phase before controlled close commit`
- **Status**: All Round 1–5 review findings fixed, verified in headless Chromium (`< 0.005px` continuity even when parent's earlier rAF triggers controlled `open=false` before the entrance sampler runs); ready for Round 6 independent re-review. Nothing pushed; no PR created.

## Round 5 Review Fix (`226501c3`)

- **[P2] Earlier-rAF controlled close 1-frame lag (`Dialog.tsx`, `SideSheet.tsx`, `AdminNav.tsx`)**:
  - Called in-memory-only `entranceInterrupt.sampleBeforeDismiss()` during the render phase (before React commits `data-state="closed"` to the DOM) and on close-button `onClick`, still applying `--sheet-drag-y` exclusively on committed dismissal (`data-state="closed"`).
  - Verified in headless Chromium across 3 consecutive runs where a parent `requestAnimationFrame` callback registered **before** resizing triggered controlled `setDlgOpen(false)` ahead of the entrance sampler:
    - Run 1: `prevFrameY 470.34px` → live `393.265px` → `slideDown` `393.27px` (`--sheet-drag-y: 393.27px`)
    - Run 2: `prevFrameY 470.04px` → live `393.415px` → `slideDown` `393.42px` (`--sheet-drag-y: 393.42px`)
    - Run 3: `prevFrameY 470.22px` → live `393.636px` → `slideDown` `393.64px` (`--sheet-drag-y: 393.64px`)

## Round 4 Review Fix (`9691cca6`)

- **[P2] Sub-pixel `slideUp` → `slideDown` handoff (`useSheetSwipeDismiss.ts`, `Dialog.tsx`, `SideSheet.tsx`, `AdminNav.tsx`)**:
  - Replaced timestamp cubic-bezier estimation with `useSheetEntranceInterrupt(surfaceRef)`: a self-stopping rAF sampler (runs strictly while `slideUp` is running, stops on `animationend` / `data-state="closed"` / reduced-motion / unmount) that caches the exact live compositor `translateY` (`getComputedStyle(el).transform`) in memory **without mutating `--sheet-drag-y` while open**, refreshes in-memory on `onEscapeKeyDown` / `onPointerDownOutside`, and applies `--sheet-drag-y` **only when dismissal commits** (`data-state="closed"`).
  - Verified directly in headless Chromium against built `dist/assets/index-*.css`:
    - `800px` → `390ms` → resize `390px` → controlled `open=false` mid-`slideUp`: `99.76px` → `99.76px` (`--sheet-drag-y: 99.76px`).
    - Escape mid-`slideUp` at `390px` on `DialogContent`: `99.64px` → `99.64px` (`--sheet-drag-y: 99.64px`).
    - Escape mid-`slideUp` at `390px` on `SideSheet`: `160.26px` → `164.40px` (`--sheet-drag-y: 160.26px`, moving smoothly downward).
    - Right-click backdrop mid-`slideUp` → wait to rest → Escape: `--sheet-drag-y: ''` throughout open frames and on rest Escape (`6.46px`).

## Round 3 Review Fixes (`a0ea93a6`)

1. **[P2] Right-click on backdrop during `slideUp` leaves stale `--sheet-drag-y` (`Dialog.tsx`, `SideSheet.tsx`, `AdminNav.tsx`, `useSheetSwipeDismiss.ts`)**:
   - Removed eager `--sheet-drag-y` writes from `onPointerDownOutside` / `onEscapeKeyDown` / close button clicks.
   - `captureSheetEntranceInterruptOffset` now runs **exclusively** on committed close (`data-state="closed"` in `MutationObserver` for `DialogContent`, `open: true -> false` in `useLayoutEffect` for `SideSheet` & `AdminNav`), passing `slideUpStartedAtRef.current` (cleared on `slideUp` `onAnimationEnd`). Rejected outside interactions (right-click, `locked`, prevented close) never touch `--sheet-drag-y`.
2. **[P2] Controlled close after desktop-to-mobile resize jumps upward (`Dialog.tsx`, `SideSheet.tsx`, `AdminNav.tsx`)**:
   - Tracked `slideUpStartedAtRef` from both `isMobile` transitions (`false -> true`) and `onAnimationStart` (`animationName === 'slideUp'`), and cleared it on `onAnimationEnd` (`animationName === 'slideUp'`) or desktop switch, so controlled `open=false` mid-`slideUp` after resizing `800px -> 390px` computes the live `slideUp` offset cleanly.

## Round 2 Review Fixes (`2d28da60`)

1. **[P1] `MobileNavDrawer` → `CheckinModal` handoff (`MobileNavDrawer.tsx`, `50-island-reveal.css`)**:
   - Enabled `instantClose` on `MobileNavDrawer` (overlay + drawer content + `.drawer-enter[data-instant-close='true'][data-state='closed']`) when clicking **每日签到**, immediately unmounting the drawer and its overlay on handoff (mirroring `MobileSkuSheet` → `PurchaseModal`), while resetting on reopen so normal dismiss still plays `slideOutRight` + `overlayOut`.
2. **[P1] Uncoordinated `max-md:sheet-enter` dialogs stranded on resize across `md` (`00-tailwind-layers.css`)**:
   - Removed the `.sheet-enter:not([data-exit-mode])[data-state='closed']` fallback so dialogs without frozen `data-exit-mode` (`RejectMerchantDialog`, `AdminOrderDetailDialog`, `AdminGuestReviewDialog`) never enter Radix `unmountSuspended` waiting for a media-query-gated animation that disappears on resize across `768px`.
3. **[P2] `DialogContent` retains mobile `exitMode` when reopened on desktop before unmount (`Dialog.tsx`)**:
   - Added a `MutationObserver` on `data-state` in `DialogContentSurface` so returning to `open` immediately resyncs `exitMode` to `isMobileRef.current ? 'sheet' : 'modal'` and clears any stale `--sheet-drag-y`.
4. **[P2] Closing a sheet mid-`slideUp` entrance jumps upward before exiting (`useSheetSwipeDismiss.ts`, `Dialog.tsx`, `SideSheet.tsx`, `AdminNav.tsx`)**:
   - Added `captureSheetEntranceInterruptOffset` (reading live computed `translateY` while `slideUp` is running, with `--ease-standard` cubic-bezier fallback and `prefers-reduced-motion` guard) wired to Escape, pointerdown-outside, close button, and controlled close so `slideDown` begins seamlessly from the live visual offset.

## Round 1 Review Fixes (`7cec443c`)

1. **[P1] Portal-scoped stacking lifecycle & explicit `z-*` pairing (`Dialog.tsx`, `SideSheet.tsx`, `AdminNav.tsx`, `MobileNavDrawer.tsx`)**:
   - Replaced outer `open`-based layer reservation with `useDialogPortalPresence(minContentZ)` backed by `Map<symbol, number>` and invoked exclusively by portal-mounted children (`DialogOverlay` + `*Surface`).
   - Closed persistent dialogs (`<Dialog open={false}><DialogContent>`) mount nothing inside `DialogPortal` and claim zero slots (fixes `UserDetailSheet` → `BanUserDialog`).
   - Exiting drawers/sheets retain their stacking slot for the entire Radix Presence exit (200ms overlay >= 190ms content), so newly opened dialogs always stack above exiting panels (fixes `MobileNavDrawer` → `CheckinModal` handoff).
   - Explicit `z-*` / `!z-[120]` / `!z-[130]` callers parse their z-index, reserve their ceiling in `activeDialogLayers`, get paired overlays at `z - 5`, and allow higher nested dialogs to supersede conflicting `z-*` classes cleanly.
2. **[P1] Crossing `md` during exit releases scroll lock early (`00-tailwind-layers.css`, `Dialog.tsx`, `SideSheet.tsx`, `AdminNav.tsx`)**:
   - Froze `data-exit-mode="sheet" | "drawer" | "modal"` once closing begins so resizing across `768px` mid-exit never switches `animation-name` or restarts Content past Overlay's `200ms` fade-out.
   - Scoped `SideSheet` and `AdminNav` desktop entrance utilities to `md:data-[state=open]:[animation:slideInRight_0.3s_cubic-bezier(0.16,1,0.3,1)_...]` (also restoring exact baseline `0.3s cubic-bezier(0.16,1,0.3,1)` on desktop `SideSheet`) so exit rules never conflict with entrance utilities.
3. **[P2] Short keyboard viewport header clipping + close jump (`useMobileVisualViewport.ts`, `SideSheet.tsx`, `AdminNav.tsx`)**:
   - Removed the `220px` floor that exceeded short `visualViewport.height` values; `maxHeightPx` is strictly `<= visibleHeight - topGutter` so sheet headers stay inside `[offsetTop, offsetTop + visibleHeight]` even at `height=190, offsetTop=35`.
   - Moved `useMobileVisualViewport(true)` inside the portal-mounted `*Surface` components so keyboard `bottom` and `maxHeight` remain intact throughout the 190ms exit animation with zero jump to `0px`.
4. **[P2] Secondary finger `lostpointercapture` cancels primary drag (`useSheetSwipeDismiss.ts`)**:
   - Checked `(e.pointerId ?? 0) === s.pointerId` in `onLostPointerCapture` so lifting a second finger never cancels the primary drag.
5. **[P2] Paused drag still qualifies as fast flick (`useSheetSwipeDismiss.ts`)**:
   - Required `pauseMs = (e.timeStamp || performance.now()) - s.lastTime <= 80` on `pointerup` before honoring velocity-based flick dismissal.
6. **[P2] Grab handle drag during `slideUp` entrance (`useSheetSwipeDismiss.ts`, `Dialog.tsx`, `SideSheet.tsx`, `AdminNav.tsx`)**:
   - Passed `surfaceRef` into `useSheetSwipeDismiss` and ignored `pointerdown` while `surfaceRef.current.getAnimations()` has a running `slideUp` animation (or `data-state="closed"`).

## Verification (Node `v22.23.1`, npm `10.9.8`)

| Command | Commit | Exit | Result |
| --- | --- | --- | --- |
| `npx vitest run src/hooks/useMobileVisualViewport.test.ts src/hooks/useSheetSwipeDismiss.test.tsx src/components/ui/Dialog.motion.test.tsx src/styles/mobileSheetMotion.test.ts src/styles/tailwindVarOpacity.test.ts` | `226501c3` | 0 | 5/5 files, 28/28 tests passed |
| `npm run lint` | `226501c3` | 0 | 0 errors, 63 pre-existing warnings outside touched files |
| `npm run build` | `226501c3` | 0 | Built cleanly |
| `npm run test:architecture && npm run check:architecture` | `226501c3` | 0 | 22/22 architecture tests + Compose env & boundary checks passed |
| `git diff --check` | `226501c3` | 0 | Clean |
| Headless Chromium earlier-rAF controlled close probe (3 runs) | `226501c3` | 0 | `< 0.005px` continuity (`393.265→393.27`, `393.415→393.42`, `393.636→393.64`) |
| `npm test` | `e8d23835` (R5 review) | 0 | 259/259 files, 2,097/2,097 tests passed |

## Not Yet Run
- Full `npm test` on `226501c3` (all 5 touched/contract test files 28/28 + Chromium probe + `lint` + `build` + architecture checks ran on `226501c3`).
- Full browser/Playwright E2E suite (deferred to integrated Wave 2 PR with `run-e2e` CI).
- Round 6 independent re-review (next step).
