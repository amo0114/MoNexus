# Handoff — Wave 2B (`feat/mobile-sheet-motion-wave2b`)

- **Base**: `origin/develop` (`8a945c57`)
- **Commits**:
  1. `c9e6bddc388f814a8e48c35ad2cfa1be9221bc09` — `feat(mobile): add symmetric sheet exits, swipe-down dismiss, visualViewport keyboard safety, and depth-paired z-index`
  2. `f2cabe7dc1376bd62ad988f63932a090923dd2ac` — `style(motion): unify canonical easing tokens in 10-tokens.css while preserving spec aliases`
  3. `8b78b870328009e96ad3a76996b6e0fc9c8100cb` — `docs(handoff): add Wave 2B task contract and verification handoff`
  4. `7cec443c1b8ab779f3135b6629af62935c218e6e` — `fix(mobile): address Wave 2B R1 findings for portal stacking, exit-mode freeze, keyboard viewport, and swipe edge cases`
- **Status**: All 6 Round 1 review findings (2 P1 + 4 P2) fixed with regression tests and full verification; ready for Round 2 independent re-review. Nothing pushed; no PR created.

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
| `npx vitest run src/hooks/useMobileVisualViewport.test.ts src/hooks/useSheetSwipeDismiss.test.tsx src/components/ui/Dialog.motion.test.tsx src/styles/mobileSheetMotion.test.ts src/styles/tailwindVarOpacity.test.ts` | `7cec443c` | 0 | 5/5 files, 24/24 tests passed |
| `npm run lint` | `7cec443c` | 0 | 0 errors, 63 pre-existing warnings outside touched files |
| `npm run build` | `7cec443c` | 0 | Built cleanly; verified emitted CSS (`dist/assets/index-BW0IWnWT.css`) contains `[data-exit-mode=sheet/drawer/modal][data-state=closed]` and `md:data-[state=open]` `slideInRight` rules |
| `npm test` | `7cec443c` | 0 | 259/259 files, 2,093/2,093 tests passed |
| `npm run test:architecture && npm run check:architecture` | `7cec443c` | 0 | 22/22 architecture tests + Compose env & boundary checks passed |
| `git diff --check` | `7cec443c` | 0 | Clean |

## Not Yet Run
- Full browser/Playwright E2E suite (deferred to integrated Wave 2 PR with `run-e2e` CI).
- Round 2 independent re-review (next step).
