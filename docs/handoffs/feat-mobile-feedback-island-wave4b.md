# Handoff — Wave 4B (`feat/mobile-feedback-island-wave4b`)

- **Base**: `origin/develop` (`dbba4d71`)
- **Commits**:
  1. `5b73c0654bfa87f2fc76f8925aab0135382ad30a` — `feat(mobile): add FeedbackIslandNotice expanded Dynamic Island renderer`
  2. `a508a253a3470c130e612aec0a77ab5a7a995cf6` — `docs(handoff): add Wave 4B task contract and verification handoff`
  3. `9a198410e4355d441a9ec4c2e458fb9fea57083d` — `fix(mobile): address Wave 4B R1 findings for DOM-committed onPresented, stable callbacks, live regions, touch-action, and drag resets`
  4. `8c5c2ef91d251f39c06bc8147ad19b59996a578a` — `docs(handoff): update Wave 4B handoff after Round 1 fixes`
  5. `1eef200c2ee41e288333718a8ab48c42d860fff0` — `fix(mobile): set touch-action none on short navbar body and avoid StrictMode unmount flicker`
  6. `3d40b681aef9e92d61c11cf881db21cad97c3fba` — `docs(handoff): update Wave 4B handoff after Round 2 fixes`
  7. `1e40570daa3c41b4b050801fcfc98f7907693bec` — `fix(mobile): keep touch-scroll pause across pointercancel, detect ancestor unmount via isConnected, and key live-region updates by notice ID`
  8. `5c6137121b71db6cac149eb3fe38646bb0956437` — `docs(handoff): update Wave 4B handoff after Round 3 fixes`
  9. `c3716973470ff4a0c12eabd088970de84e4cc6a4` — `fix(mobile): track panel-scoped touch identifiers so outside touches do not stall expiry`
- **Status**: Round 4 [P2] finding fixed with multi-touch regression coverage (14/14 Vitest, 0 new lint warnings, `tsc --noEmit` passed); ready for Round 5 independent re-review by GPT. Nothing pushed; no PR created.

## Round 4 Review Fix (`c3716973`)
1. **[P2] Outside touch keeps expiry paused (`FeedbackIslandNotice.tsx`)**: Replaced document-wide `ev.touches.length > 0` check with a panel-scoped `activeTouchIdsRef` set populated from `onTouchStart`'s `changedTouches` and pruned on `touchend`/`touchcancel`. Lifting the panel touch while an outside touch stays active now emits `onInteractingChange(false)` immediately. Added unit coverage in `FeedbackIslandNotice.test.tsx`.

## Round 3 Review Fixes (`1e40570d`)
1. **[P2] Ancestor `<section>` unmount under StrictMode (`FeedbackIslandNotice.tsx`)**: Checked `sentinel.isConnected` (when connected at setup) instead of `sentinel.parentNode !== null` in the unmount cleanup so removing an ancestor element emits `false` for both visibility and interaction while StrictMode's synthetic mount cleanup still emits `[true]` only.
2. **[P1] Touch-scroll hold pauses expiry across `pointercancel` (`FeedbackIslandNotice.tsx`)**: Added `onTouchStart` + `window` `touchend`/`touchcancel` tracking (`touchActiveRef`) combined into `emitInteracting()`. Verified in real headless Chromium CDP: scrolling overflowing body 87px fires `pointercancel` while `interactingLog` stays `[true]` until `touchend:0` flips it to `false`.
3. **[P1] New error ID with identical announcement text (`FeedbackIslandNotice.tsx`)**: Wrapped live-region text in `<span key={liveAnnouncement.id}>` inside the persistent `role="alert"` / `role="status"` container so a new notice ID with identical copy triggers a real DOM `childList` mutation while same-ID tone changes still emit zero duplicate insertions.

## Round 2 Review Fixes (`1eef200c`)
1. **[P1] Short navbar notice body `touch-action` (`FeedbackIslandNotice.css`)**: Added `.feedback-island-layer--navbar .feedback-island-body[data-scrollable='false'] { touch-action: none; }` (since `touch-action` does not inherit onto the `overflow-y: auto` body). Verified in headless Chromium with CDP `Input.dispatchTouchEvent` 44px upward swipe on short text: `shortTA: "none"`, `pointerdown → pointermove×6 → pointerup` with zero `pointercancel`.
2. **[P2] React StrictMode double-invoke `true → false → true` (`FeedbackIslandNotice.tsx`)**: Attached a persistent sentinel ref to the always-mounted live-region `<span>` and checked `sentinel.parentNode !== null` in the unmount cleanup so React StrictMode's synthetic mount cleanup skips emitting `false` while real unmount emits `false` synchronously. Verified in `FeedbackIslandNotice.test.tsx` under `<StrictMode>`.

## Round 1 Review Fixes (`9a198410`)
1. **[P1] `onPresented` DOM commit timing**: Gated on `content && content.id === notice.id && panelRef.current` so `onPresented(id)` only runs after the panel exists in the DOM.
2. **[P1] `onVisibleChange` sync & exit timer stability**: Stored callbacks in refs (zero timer restart on callback replacement), deduplicated `true`/`false` transitions via `lastVisibleRef`, and ensured unmount cleanup emits `false` when visible.
3. **[P1] Live regions empty-first mount & single insertion**: Mounted both `role="alert"` and `role="status"` empty on first commit, populating in `useEffect` at most once per `(id, announcement)` key so switching tone on the same ID never double-inserts text.
4. **[P1] Touch pause on close button & callback replacement**: Removed `stopPropagation` on close button `pointerdown` (interactive targets already skip drag capture after setting `pressRef = true`) and moved `onInteractingChange` to a ref so unmount cleanup never fires early on prop change.
5. **[P1] Navbar touch swipe `touch-action`**: Set `touch-action: none` on `.feedback-island-layer--navbar .feedback-island-panel` and dynamically set `data-scrollable="true"` (`touch-action: pan-y`) on `.feedback-island-body` only when the text actually overflows vertically.
6. **[P1] 10px flick & placement-change drag abort**: Removed the extra `12px` flick distance cutoff (`d.dy < 0 && velocity <= -0.45 && recency <= 80ms`) and aborted/cleared any active drag whenever `placement` changes away from `'navbar'`.
7. **[P2] Rapid same-ID reopen offset reset**: Tracked `wasOpenRef` and `lastContentIdRef` so reopening the same ID before the 220ms exit completes resets `--feedback-drag-y` to `0px` and aborts any stale drag state.

## Summary of Changes
- Added [FeedbackIslandNotice.tsx](file:///root/projects/worktrees/monexus-mobile-ux-wave4b/src/components/FeedbackIslandNotice.tsx) and [FeedbackIslandNotice.css](file:///root/projects/worktrees/monexus-mobile-ux-wave4b/src/components/FeedbackIslandNotice.css) implementing the frozen Wave 4 expanded Dynamic Island contract for `navbar` and `search` placements.
- Added [FeedbackIslandNotice.test.tsx](file:///root/projects/worktrees/monexus-mobile-ux-wave4b/src/components/FeedbackIslandNotice.test.tsx) (9 tests) covering all contract and Round 1 regression cases.

## Verification (Node `v22.23.1`, npm `10.9.8`)
| Command | Commit | Exit | Result |
| --- | --- | ---: | --- |
| `npm test -- src/components/FeedbackIslandNotice.test.tsx src/styles/tailwindVarOpacity.test.ts` | `c3716973` | 0 | 2/2 files, 14/14 tests passed |
| `npm run lint` | `c3716973` | 0 | 0 errors, 63 pre-existing warnings |
| `./node_modules/.bin/tsc --noEmit` | `c3716973` | 0 | Passed |
| `git diff --check origin/develop` | `c3716973` | 0 | Clean |
| `npm run build && npm run test:architecture && npm run check:architecture` | `1e40570d` | 0 | Passed (22/22 architecture tests) |
| Headless Chromium CDP touch scroll-hold probe (`390×844`) | `1e40570d` | 0 | `scrollTop: 87`, `pointercancel` fired while `interactingLog` stayed `[true]` until `touchend:0` -> `[true, false]` |

## Not Yet Run
- Full `npm test`, browser E2E (`mobile-chrome`, `mobile-island-quality`, real `有用` rejection), and GitHub Actions `CI OK` (covered in Wave 4A integration & final Wave 4 PR).
- Round 5 independent re-review by GPT (next step).
