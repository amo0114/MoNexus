# Handoff — Wave 2B (`feat/mobile-sheet-motion-wave2b`)

- **Base**: `origin/develop` (`8a945c57`)
- **Commits**:
  1. `c9e6bddc388f814a8e48c35ad2cfa1be9221bc09` — `feat(mobile): add symmetric sheet exits, swipe-down dismiss, visualViewport keyboard safety, and depth-paired z-index`
  2. `f2cabe7dc1376bd62ad988f63932a090923dd2ac` — `style(motion): unify canonical easing tokens in 10-tokens.css while preserving spec aliases`
  3. `8b78b870328009e96ad3a76996b6e0fc9c8100cb` — `docs(handoff): add Wave 2B task contract and verification handoff`
  4. `7cec443c1b8ab779f3135b6629af62935c218e6e` — `fix(mobile): address Wave 2B R1 findings for portal stacking, exit-mode freeze, keyboard viewport, and swipe edge cases`
  5. `18ffb69a66a561a79f6ffb060c3a101fc97a74e0` — `docs(handoff): update Wave 2B handoff for Round 1 review fixes`
  6. `2d28da601932b08ceda34480ae626b4cfdbc7b8a` — `fix(mobile): address Wave 2B R2 findings for checkin handoff, uncoordinated sheet resize, reopen sync, and mid-entrance close`
- **Status**: All Round 1 and Round 2 review findings fixed with regression tests and fresh build; ready for Round 3 independent re-review. Nothing pushed; no PR created.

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
| `npx vitest run src/hooks/useMobileVisualViewport.test.ts src/hooks/useSheetSwipeDismiss.test.tsx src/components/ui/Dialog.motion.test.tsx src/styles/mobileSheetMotion.test.ts src/styles/tailwindVarOpacity.test.ts` | `2d28da60` | 0 | 5/5 files, 26/26 tests passed |
| `npm run lint` | `2d28da60` | 0 | 0 errors, 63 pre-existing warnings outside touched files |
| `npm run build` | `2d28da60` | 0 | Built cleanly (verified updated CSS bundle) |
| `npm run test:architecture && npm run check:architecture` | `2d28da60` | 0 | 22/22 architecture tests + Compose env & boundary checks passed |
| `git diff --check` | `2d28da60` | 0 | Clean |
| `npm test` | `7cec443c` | 0 | 259/259 files, 2,093/2,093 tests passed |

## Not Yet Run
- Full `npm test` on `2d28da60` (all 5 touched/contract test files 26/26 + `lint` + `build` + architecture checks ran on `2d28da60`; full 259-file suite ran on `7cec443c`).
- Full browser/Playwright E2E suite (deferred to integrated Wave 2 PR with `run-e2e` CI).
- Round 3 independent re-review (next step).
