# Handoff — Phase 2 · PR 5: Unified Multi-Channel Inbox Frontend

- **Change**: `openspec/changes/add-cs-read-receipts-and-im-inbox`
- **Branch**: `feat/cs-unified-inbox-ui`
- **Base (`origin/develop`)**: `ff3c917b56550a0c5897c4c4a883f67e64dcb13e` (includes merged PR #512, PR #514, PR #515, PR #516, and Dependabot PR #513)
- **Verified Round 1 Code Commit SHA**: `018db211214abf097c2e9ab2a472225fea5711cf` (fixed Round 1 HEAD `c17ef996dfc8b1ac6129dca1f8b0741dae0376b2`)
- **Verified Round 2 Code Commit SHA**: `55096941b3a9e55cf475ae27e7388e0e5a856a6a`
- **Status**: Ready for Round 2 independent review (`Astra`)

## Prior Milestone Terminal Records (PR 1–4 of 6)

- **PR #512 (`feat/cs-read-receipts-foundation`)**: Squash-merged to `develop` at `19615daebb78c4b23ef6fe2dfbe58fd595ead298` (Astra R3 APPROVE, CI 21/21 green).
- **PR #514 (`feat/cs-im-list-backend`)**: Squash-merged to `develop` at `ee06f674990bbae8df67f38e37f7461d789541b4` (Astra R3 APPROVE on PG 14 & PG 16, CI 22/22 green).
- **PR #515 (`feat/cs-read-receipts-and-im-list-ui`)**: Squash-merged to `develop` at `4090a860621a000b6ab14462e1001ddf8dc4de87` (Astra R7 APPROVE, CI 16/16 settled).
- **PR #516 (`feat/cs-unified-inbox-backend`)**: Squash-merged to `develop` at `ec7d059d5c491b21f94cd8a322c40ea2420a1289` (Astra R3 APPROVE on PG 16, CI 22/22 settled including all 6 backend shards & all 4 Playwright E2E jobs).

## Scope Summary (PR 5 of 6)

Implements `tasks.md` items `5.1`–`5.2` (Phase 2 Unified Inbox Frontend — pure frontend + E2E, zero `server/` or DB migration changes):

1. **Unified Inbox Client, Types & Store Sync (`tasks.md` 5.1)**:
   - `src/types/support.ts`: adds `InboxChannelFilter`, `InboxStatusFilter`, `InboxItemChannel`, `InboxSourceType`, `UnifiedInboxOrderSummary`, `UnifiedInboxItem`, and `UnifiedInboxResponse` matching PR 4's `GET /api/support/inbox` contract.
   - `src/api/support.ts`: adds `listSupportInbox(params)` over `api` (`src/api/client.ts`), trimming & stripping NUL bytes from `q`, passing `channel`, `status`, `unreadOnly`, `limit`, and opaque `cursor`.
   - `src/stores/appStore.ts`: adds session-scope-gated `syncSupportUnreadSummary(summary, expectedSessionKey)` (bumping `supportUnreadRequestSeq` so stale `/unread-summary` responses cannot overwrite a fresher unified inbox snapshot, and rejecting cross-account writes).
   - `src/components/support/imListFormatters.ts`: adds `getUnifiedInboxStatusPrefix` (reusing exact max-1 priority rules across `pre_sales`, `after_sales`, and `platform`) and `resolveUnifiedInboxPreview`.

2. **Unified `/support` UI, Compact Filter Sheet & Scroll-Anchored Realtime Reconciliation (`tasks.md` 5.1)**:
   - `src/components/support/inboxReconciliation.ts`: pure, unit-tested helpers for URL parameter parsing (including backwards compatibility with legacy `/support?tab=pre-sales`), total-order comparator mirroring `(lastVisibleActivityAt DESC, sourceType DESC, sourceId DESC)`, cursor-page dedup append (`appendInboxPage`), multi-page / scrolled-down / in-flight-loadMore refresh reconciliation (`reconcileInboxRefresh` — deduping moved-to-top rows, dropping filtered-out page-1 items instead of resurrecting them, and preserving older tail rows while scrolled down so bottom items never vanish), upward-jump-safe anchor selection (`pickSurvivingScrollAnchor`), and false-positive-free new-activity detection (`detectNewActivityAboveAnchor` — ignores read-receipt-only or mark-read updates).
   - `src/components/support/InboxFilterSheet.tsx`: compact accessible filter drawer using `SideSheet` (`size="md"`, bottom sheet on mobile, right drawer on desktop) for status (`全部 / 进行中 / 已关闭`) and `只看未读` switch, with draft apply (single request) and 1-tap reset.
   - `src/pages/SupportPage.tsx`:
     - Consumes `GET /api/support/inbox` with 4 channel pills (`全部 / 售前 / 售后 / 平台`) and per-channel unread badges (`1–99`/`99+`), preserving existing test IDs (`support-channel-presales`, `support-im-list`, `presales-conversation-row`, `support-ticket-row`) and legacy `?tab=pre-sales` deep links.
     - Debounced (250ms) business-field search bar with Enter submit and clear button; active filter badge, inline removable filter chips, and 1-tap reset.
     - Cursor-based "加载更多" pagination guarded against concurrent/stale responses and reconciled cleanly with background refreshes.
     - Realtime `cs.sync` (`cs.buyer`, `all.visible`, degraded foreground polling) captures visible row anchor candidates before updating state while scrolled down (`scrollY > 48px`), restores exact viewport pixel position synchronously in `useLayoutEffect` (zero paint jump), displays a zero-flow-height sticky clickable `有新消息` pill (`support-inbox-new-pill`), and auto-dismisses the pill when clicking it or scrolling back to top.
     - Render-time `sessionKey` gates (`activeInbox`, `error`, `searchInput`, `debouncedQuery`, `filterSheetOpen`, `hasNewActivity`) guarantee zero cross-account titles, previews, search queries, or drawers leak even on React Commit #1 during account switches (`P0-15` / `P1-01`), and `401`/`403`/`404` responses immediately evict stale rows.

3. **Unit Tests & Chromium Playwright E2E (`tasks.md` 5.2)**:
   - `src/components/support/inboxReconciliation.test.ts`: 5 unit tests covering URL parsing (incl. `?tab=pre-sales`), tie-break comparator, page append dedup, multi-page & scrolled-down reconciliation, upward-jump-safe scroll anchor selection, and false-positive-free new-activity detection.
   - `src/pages/SupportPage.test.tsx`: 5 component tests covering unified inbox default load + channel unread badges + avatars/prefixes/cues, legacy `?tab=pre-sales` + cursor load-more + debounced search + filter sheet, scrolled-down `cs.buyer` anchor restoration + clickable "有新消息" pill + zero false positive on read-receipt sync, `Profiler` Commit #1 account-switch isolation (including search box input!), and `403` stale-row eviction.
   - `e2e/paid-customer-service.spec.ts`: updated PR 3 test step 4 to mock `/api/support/inbox`, and added dedicated `Phase 2 PR 5` Chromium E2E verifying unified multi-channel rendering, real pixel scroll anchoring (`<= 1.5px` shift) + clickable `有新消息` pill on realtime arrival, cursor pagination, channel tab switching, business-field search + clear, and compact filter sheet apply + reset.

## Round 1 Review Closure (`REQUEST_CHANGES`: 5 P1 · 3 P2 → Round 2 Fixes)

| Finding | Severity | Root Cause & Round 2 Fix (`55096941`) | Regression Coverage |
|---|---|---|---|
| R1-01 | P1 | Delayed background refresh could restore rows after pagination 403/401/404. Added unified `evictOnAccessError` invalidating `queryGenRef`, `backgroundSeqRef`, `refreshEpochRef`, and `loadMoreTokenRef` while clearing `inboxStateRef`, `pendingAnchorRef`, `loadingMore`, and `hasNewActivity`. | `SupportPage.test.tsx` (`R2 P1-01`) |
| R1-02 | P1 | Background sync collided with in-flight foreground search/channel switch (reconciling against old query or leaving stuck skeleton on 500). Added `queryKey` identity on `ScopedInboxState`, decoupled `backgroundSeqRef` from `queryGenRef`, deferred/coalesced background refreshes while `foregroundLoadingRef` is true, and updated `inboxStateRef` synchronously before dispatching deferred refreshes. | `SupportPage.test.tsx` (`R2 P1-02`) |
| R1-03 | P1 | Delayed page-2 response under `unreadOnly=true` resurrected already-read rows and regressed `unreadSummary` (`45 -> 46`). Added monotonic `beginSupportUnreadRequest()` + `supportUnreadAppliedSeq` gating in `appStore.ts`, `refreshEpochRef` stale-pagination rejection + 1-shot fresh refetch in `SupportPage.tsx`, and multi-page fresh revalidation (`preserveTail = false`) for filtered views (`unreadOnly || status !== 'all'`). | `appStore.test.ts` (monotonic unread), `SupportPage.test.tsx` (`R2 P1-03`), `inboxReconciliation.test.ts` |
| R1-04 | P1 | >1 full page of brand-new arrivals (e.g. 21) created a permanent pagination gap when stitching `fresh` + `prevItems` with `prevNextCursor`. Added `isFreshRangeContinuousWithPrev` (ignoring upward-bumped existing rows as false overlaps), cursor gap-bridging loop up to `MAX_BACKGROUND_FETCH_PAGES = 6` in `SupportPage.tsx`, and safe `discontinuousReset` fallback using `fresh.nextCursor`. | `inboxReconciliation.test.ts`, `SupportPage.test.tsx` (`R2 P1-04`), Chromium E2E `Phase 2 PR 5 R2` (67/67 reachable) |
| R1-05 | P1 | Mark-read removal under `unreadOnly=true` shifted every surviving row `-1` index, causing anchor rejection (`-69px` jump) and false `有新消息` pill. Replaced index-only heuristic with content-based `isRowPromotedByActivity`, removal-safe `pickSurvivingScrollAnchor(candidates, prevItems, nextItems)`, and `detectNewActivityAboveAnchor` ignoring upward index shifts and older page-2 rows sliding up. | `inboxReconciliation.test.ts`, `SupportPage.test.tsx` (`R2 P1-05`), Chromium E2E `Phase 2 PR 5 R2` (`<= 1.5px` shift, 0 false pill) |
| R1-06 | P2 | Stale `loadMore` from a prior filter ran unconditional `finally` and unlocked a newer in-flight `loadMore`. Added `loadMoreTokenRef` / `activeLoadMoreTokenRef` ownership guard in `finally`. | `SupportPage.test.tsx` (`R2 P2-06`) |
| R1-07 | P2 | Search `q` and browser URL diverged on clear and SPA history navigation. Added bidirectional URL `q` sync (`parseInboxSearchParam`, `lastSyncedUrlQRef`, `updateUrlParams({ q })`, and clearing `q` on account switch). | `inboxReconciliation.test.ts`, `SupportPage.test.tsx` (`R2 P2-07`), Chromium E2E `Phase 2 PR 5 R2` (live `popstate` + `goBack`) |
| R1-08 | P2 | Switching accounts while `InboxFilterSheet` was open with unsaved draft kept Radix exiting portal in `document.body` during 190ms exit animation. Keyed `<InboxFilterSheet key={...currentSessionKey} />` so React synchronously unmounts the prior portal and draft on Commit #1. | `SupportPage.test.tsx` (`R2 P2-08`, `Profiler` + `document.body` Commit #1 check), Chromium E2E `Phase 2 PR 5 R2` |

## Verification Ledger

### Bound to Round 2 Code SHA `55096941b3a9e55cf475ae27e7388e0e5a856a6a` (Node v22.23.1, npm 10.9.8, OpenSpec 2.1.0)

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check origin/develop..55096941` | 0 | Clean |
| `git diff --exit-code origin/develop..55096941 -- server/ src/components/support/supportLabels.ts src/utils/datetime.ts` | 0 | Zero `server/` or forbidden file changes |
| `npm run check:migrations` | 0 | Migration safety passed (2/2) |
| `npm run test:architecture` | 0 | 23/23 passed (FE-01..FE-03 & static cycles) |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `eslint --max-warnings 0` on all 10 touched `src/` files + stdin check on `e2e/paid-customer-service.spec.ts` | 0 | 0 errors, 0 warnings |
| `npm run build` | 0 | `tsc -b` + `vite build` passed |
| `npm test -- --run` (full frontend Vitest suite) | 0 | **322/322 files, 2,875/2,875 tests passed** |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 1 PR 3" --retries=0` | 0 | 1/1 passed (13.6s) |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 2 PR 5" --repeat-each=3 --retries=0` | 0 | **6/6 passed** (2 specs × 3 repeats, 3.0–3.1s each) |

### Bound to Round 1 Code SHA `018db211214abf097c2e9ab2a472225fea5711cf` (Historical)

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check origin/develop..018db211` | 0 | Clean |
| `git diff --exit-code origin/develop..018db211 -- server/` | 0 | Zero `server/` changes |
| `npm run check:migrations` | 0 | Migration safety passed (2/2) |
| `npm run test:architecture` | 0 | 23/23 passed (FE-01..FE-03 & static cycles) |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `eslint --max-warnings 0` on all 9 touched `src/` files | 0 | 0 errors, 0 warnings |
| `npm run build` | 0 | `tsc -b` + `vite build` passed |
| `npm test -- --run` (full frontend Vitest suite) | 0 | **322/322 files, 2,866/2,866 tests passed** |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 1 PR 3" --retries=0` | 0 | 1/1 passed (13.5s) |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 2 PR 5" --repeat-each=3 --retries=0` | 0 | 3/3 passed (3.1s, 3.5s, 3.0s) |

### Not Run Locally (Deferred to GitHub Actions CI)
- Backend integration test shards (zero `server/` changes in PR 5).
- Full Playwright E2E suite across unrelated specs, CodeQL, and GitHub Actions `CI OK` (PR 5 will carry the `run-e2e` label).
