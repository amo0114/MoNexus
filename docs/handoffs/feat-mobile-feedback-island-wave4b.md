# Handoff — Wave 4B (`feat/mobile-feedback-island-wave4b`)

- **Base**: `origin/develop` (`dbba4d71`)
- **Commits**:
  1. `5b73c0654bfa87f2fc76f8925aab0135382ad30a` — `feat(mobile): add FeedbackIslandNotice expanded Dynamic Island renderer`
  2. `a508a253a3470c130e612aec0a77ab5a7a995cf6` — `docs(handoff): add Wave 4B task contract and verification handoff`
  3. `9a198410e4355d441a9ec4c2e458fb9fea57083d` — `fix(mobile): address Wave 4B R1 findings for DOM-committed onPresented, stable callbacks, live regions, touch-action, and drag resets`
- **Status**: All 7 Round 1 review findings fixed with regression coverage and locally verified under Node `v22.23.1`; ready for Round 2 independent re-review by GPT. Nothing pushed; no PR created.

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
| `npm test -- src/components/FeedbackIslandNotice.test.tsx src/styles/tailwindVarOpacity.test.ts` | `9a198410` | 0 | 2/2 files, 10/10 tests passed |
| `npm run lint` | `9a198410` | 0 | 0 errors, 63 pre-existing warnings |
| `npm run build` | `9a198410` | 0 | `tsc -b && vite build` passed |
| `npm run test:architecture && npm run check:architecture` | `9a198410` | 0 | 22/22 architecture tests + Compose env & boundary checks passed |
| `git diff --check origin/develop` | `9a198410` | 0 | Clean |

## Not Yet Run
- Full `npm test`, browser E2E (`mobile-chrome`, `mobile-island-quality`, real `有用` rejection), and GitHub Actions `CI OK` (covered in Wave 4A integration & final Wave 4 PR).
- Round 2 independent re-review by GPT (next step).
