# Handoff — Phase 2 · PR 5: Unified Multi-Channel Inbox Frontend

- **Change**: `openspec/changes/add-cs-read-receipts-and-im-inbox`
- **Branch**: `feat/cs-unified-inbox-ui`
- **Base (`origin/develop`)**: `ff3c917b56550a0c5897c4c4a883f67e64dcb13e` (includes merged PR #512, PR #514, PR #515, PR #516, and Dependabot PR #513)
- **Verified Round 1 Code Commit SHA**: `018db211214abf097c2e9ab2a472225fea5711cf` (fixed Round 1 HEAD `c17ef996dfc8b1ac6129dca1f8b0741dae0376b2`)
- **Verified Round 2 Code Commit SHA**: `55096941b3a9e55cf475ae27e7388e0e5a856a6a` (fixed Round 2 HEAD `c3d578dc97c9a6759fd03f49144c40c414eb2bf4`)
- **Verified Round 3 Code Commit SHA**: `3b7e44ab539565750957705d3ae6d05b71ff4cfe` (fixed Round 3 HEAD `cf16f4c8e1fe0819ce27a48ae0d46859ed6b8a24`)
- **Verified Round 4 Code Commit SHA**: `8bf003a52c5da2831152742d80ab6971937d98d3` (fixed Round 4 HEAD `51c2948684f8380cf0efc38facc871788da43de8`)
- **Verified Round 5 Code Commit SHA**: `f2247f4a139f052361e0d1317c8eb205ad904789` (fixed Round 5 HEAD `5336f154f219aae206905e3d7cbdb362fcb4d308`)
- **Verified Round 6 Code Commit SHA**: `525d69e843cdf86dd3eeebe0160f78decae96b5a` (fixed Round 6 HEAD `ef259ed0d1061f2f7a55ee9dde8062eb2fe7d49f`)
- **Verified Round 7 Code Commit SHA**: `b7f1f3837316e551c1e5d68f933899e8ce515486` (fixed Round 7 HEAD `e645153dc7146fbade22b69c723f734ebfeeddf0`)
- **Verified Round 8 Code Commit SHA**: `719f797f9020f15018204e40cbfc84d081de262d` (fixed Round 8 HEAD `5cd9f2d539aba948d0b35f2a26498a9c83a693be`)
- **Verified Round 9 Code Commit SHA**: `d3aa01b9e68993965f09a08f6ec2b7b3c77306ff` (fixed Round 9 HEAD `7ceb8e0e76ad7acffa7a683d14d50f545340657c`)
- **Verified Round 10 Code Commit SHA**: `8eefb0d2cd9eaea4b8965e239524855a09bb835b` (fixed Round 10 HEAD `27313813df75ea4096fcc8cc05ecd4b6895fcf41`)
- **Verified Round 11 Code Commit SHA**: `46624873d0e854038b456507061feb7702a0854a` (fixed Round 11 HEAD `6b4f86ffcd882c58bb3588a0b706a7900fc667d8`)
- **Verified Round 12 Code Commit SHA**: `73294d36f234cd3ef5bd1296bc4e56b290b93689` (fixed Round 12 HEAD `b3883b816dfcc7620b5c2b0cdab5bc40368abf79`)
- **Verified Round 13 Code Commit SHA**: `67a357c8f31d6e8eab733fd19f49db0e6c63a806` (fixed Round 13 HEAD `497f02d88ce64e131a5723ce1e80403031db252a`)
- **Verified Round 14 Code Commit SHA**: `c20cecf2c911a6bfba9e9560b9391d878f839af4` (fixed Round 14 HEAD `db3b1473c263d93e4886cc5e0b3e35953a9c4505`)
- **Verified Round 15 Code Commit SHA**: `be31188c2d58d3e1668b1ea2798c0c3580d6bce8` (code `315107dc` + E2E alignment `be31188c`; fixed Round 15 HEAD `a4f7620277864b719fc891ebda73da10059275c0`)
- **Verified Round 16 Code Commit SHA**: `60cf92e11f96a02acf3da0686fbaf4e275f1d6b2` (fixed Round 16 HEAD `825a72a6828b2243b6e71b02a2398ab98c66948b`)
- **Verified Round 17 Code Commit SHA**: `045f5a0cce5d5fdcbbbb1b725d2c54e0a247dddc` (fixed Round 17 HEAD `9eeb86e3475272d54c8f792f49863e50d8b56553`)
- **Verified Round 18 Code Commit SHA**: `6b28b36f863fb2c6d2d753ffe82affea80245375` (fixed Round 18 HEAD `8857c5206318e0c8e263d752d992e29b8a2607d8`)
- **Verified Round 19 Code Commit SHA**: `0ebe37824222dc217ecb526911ea8f0f35333bc9` (fixed Round 19 HEAD `328c90560fc6b368a624692f2d4fdea46455352f`)
- **Verified Round 20 Code Commit SHA**: `92bf6ba9a28b8ff882b9ba18d1d6c121a5003b6a` (`7b9ccb18` fixes + `92bf6ba9` StrictMode-idempotent R9/R10 E2E init handlers; fixed Round 20 HEAD `ea8db1280d9c293a033fa37587bb831f156b8439`)
- **Verified Round 21 Code Commit SHA**: `fbfb606da55a09fee2b8d9fa444b7a4024254865` (fixed Round 21 HEAD `b1514071ab34a8fefd35ff44a4813cabaf57f74f`)
- **Verified Round 22 Code Commit SHA**: `89e01ddda6f7dfb896986638351a310af28b1844` (fixed Round 22 HEAD `ca6133b1be3c42c38f190e1adb28f416c8a57331`)
- **Verified Round 23 Code Commit SHA**: `aaf5ac30ed995d85720e24736ff832f82d6f6742` (fixed Round 23 HEAD `9e45bfd105db965113d284b61bd2ad865c3f7fe9`)
- **Verified Round 24 Code Commit SHA**: `5a187f01799d968d556bd7464ded6b12468cb804` (`98806d4e` R23-01 fix + `5a187f01` deterministic R20 E2E ordering; fixed Round 24 HEAD `8bfd4eebd44ea6c6d804037c2db7e8bafb287fd9`)
- **Verified Round 25 Code Commit SHA**: `a53d4f49a4ffaffc7e6d1af87dbf6d5d3dde59b2`
- **Status**: Ready for Round 25 independent review (`Astra`)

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

## Round 2 Review Closure (`REQUEST_CHANGES`: 4 P1 · 2 P2 → Round 3 Fixes)

7 of 8 Round 1 findings (`R1-01`, `R1-02`, `R1-04`, `R1-05`, `R1-06`, `R1-07`, `R1-08`) were verified closed in Round 2; Round 3 addresses the remaining R1-03 gap (`R2-01`) and all 5 new Round 2 findings (`R2-02`–`R2-06`):

| Finding | Severity | Root Cause & Round 3 Fix (`3b7e44ab`) | Regression Coverage |
|---|---|---|---|
| R2-01 (R1-03) | P1 | Independent `refreshSupportUnread()` (including when accompanying background inbox refresh returns 500) updated `supportUnreadAppliedSeq` without incrementing `refreshEpochRef`, allowing delayed page-2 rows to append. Exposed `isSupportUnreadRequestStale(requestToken)` in `appStore.ts` and checked `refreshEpochRef.current !== startRefreshEpoch \|\| isSupportUnreadRequestStale(unreadToken)` in `SupportPage.tsx` before appending, triggering a bounded transparent fresh refetch (`retryDepth < 2`). | `appStore.test.ts` (`isSupportUnreadRequestStale`), `SupportPage.test.tsx` (`R3 R2-01`) |
| R2-02 | P1 | Filtered (`unreadOnly=true` / `status=active`) arrival while scrolled to the bottom of page 1 stopped after 1 fresh page (same document height -> max scroll clamped -> `+69px` shift). Unified background refresh now fetches fresh pages down to `prevTail` whenever `loadedPages > 1`, scrolled down, or `loadMore` is active, so the document grows cleanly with `<= 1.5px` shift. | Chromium E2E `Phase 2 PR 5 R2` (`R2-02` both `unreadOnly=true` & `status=active`) |
| R2-03 | P1 | Background refresh captured `targetRevalidatePages` before a concurrent `loadMore` completed page 3, shrinking 60 rows back to 40. Background refresh loop now dynamically re-reads live `inboxStateRef.current` (`loadedPages`, `prevTail`, and `maxPages`) on every iteration, automatically extending coverage to newly loaded page 3. | `SupportPage.test.tsx` (`R3 R2-03`) |
| R2-04 | P1 | Fixed 6-page cap truncated deep 7-page (`140`-row) filtered lists back to 6 pages (`120` rows, `1,380px` jump) on ordinary sync. Replaced fixed cap with `maxPages = prevNow.loadedPages + MAX_BURST_EXTRA_PAGES` (`MAX_BURST_EXTRA_PAGES = 5`), keeping 6-page burst limit for 1-page lists while revalidating deep multi-page lists without truncation. | `SupportPage.test.tsx` (`R3 R2-04`), Chromium E2E `Phase 2 PR 5 R2` (`R2-04`, 140/140 rows, `<= 1.5px` shift) |
| R2-05 | P2 | Unfiltered multi-page background refreshes only fetched page 1 and stitched stale page-2 rows, leaving page-2 unread badges and `readByCounterparty` (`已读`) stale. Unified background refresh now freshly revalidates all loaded pages (`preserveTail: false`) for both unfiltered and filtered views. | `SupportPage.test.tsx` (`R3 R2-05`), Chromium E2E `Phase 2 PR 5 R2` (`R2-05`) |
| R2-06 | P2 | Chromium scroll-anchor baselines raced against `.fade-in`'s 380ms 8px entrance translateY animation. Added `waitForSupportEntranceAnimations()` before measuring `topBefore` in PR 5 E2E tests while keeping the strict `<= 1.5px` threshold (and upgraded PR 5 E2E mock to real keyset cursor slicing). | Chromium E2E `Phase 2 PR 5` `--repeat-each=6 --retries=0` (**12/12 passed**) |

## Round 3 Review Closure (`REQUEST_CHANGES`: 3 P1 · 1 P3 → Round 4 Fixes)

All 6 Round 2 findings (`R2-01`–`R2-06`) passed in Round 3; Round 4 addresses all 4 new Round 3 findings (`R3-01`–`R3-04`):

| Finding | Severity | Root Cause & Round 4 Fix (`8bf003a5`) | Regression Coverage |
|---|---|---|---|
| R3-01 | P1 | Stale held background page 2 could resurrect already-read conversation 25 after a newer manual `loadMore` or independent `refreshSupportUnread()` committed. Tracked `batchStartUnreadToken` at background batch start and checked `isSupportUnreadRequestStale(batchStartUnreadToken)` after `firstPage`, after every `nextPage`, and right before commit — discarding stale batches without mutating the DOM and scheduling a bounded fresh trailing reconciliation (`MAX_STALE_BG_RETRIES = 3`). | `SupportPage.test.tsx` (`R4 R3-01` both manual `loadMore` & independent `refreshSupportUnread`, updated `R3 R2-03`), Chromium E2E `Phase 2 PR 5 R4` |
| R3-02 | P1 | `captureVisibleAnchors` stopped at 4 candidates and included rows hidden behind the sticky navbar; displacing 4+ top visible rows dropped the anchor (`-207px` / `+69px` jump) and fallback `candidates[0].key` at index `0` suppressed `有新消息` pill. Collected ALL viewport-intersecting rows below the sticky navbar (`visibleTop`) with no 4-row cap, and added `fallbackCutoffItem` to `detectNewActivityAboveAnchor` so even 100%-promoted viewports still surface `有新消息` without false positives on removals. | `inboxReconciliation.test.ts` (100%-promoted cutoff & removals), `SupportPage.test.tsx` (`R4 R3-02`), Chromium E2E `Phase 2 PR 5 R4` (`R3-02a` & `R3-02b`, `<= 1.5px` shift + pill) |
| R3-03 | P1 | Overlapping degraded polling ticks incremented `backgroundSeqRef` and repeatedly aborted deep multi-page refreshes (7 pages × 1.7s > 10s poll). Converted background reconciliation to single-flight (`backgroundInFlightRef`) per query/session with coalesced trailing refresh (`trailingBackgroundRefreshRef`), while preserving immediate invalidation on query changes, account switches, unmount, and 401/403/404 access eviction. | `SupportPage.test.tsx` (`R4 R3-03`), Chromium E2E `Phase 2 PR 5 R4` (`R3-03`) |
| R3-04 | P3 | Removed unused `preserveTail` stitching branch & obsolete comments in `inboxReconciliation.ts`, aligned `inboxReconciliation.test.ts`, and updated `SupportPage.tsx` burst comment (`loadedPages + MAX_BURST_EXTRA_PAGES`). | `inboxReconciliation.test.ts`, `SupportPage.tsx` |

## Round 4 Review Closure (`REQUEST_CHANGES`: 2 P1 → Round 5 Fixes)

All 4 Round 3 findings (`R3-01`–`R3-04`) passed in Round 4; Round 5 addresses both new Round 4 findings (`R4-01`–`R4-02`):

| Finding | Severity | Root Cause & Round 5 Fix (`f2247f4a`) | Regression Coverage |
|---|---|---|---|
| R4-01 | P1 | Scrolled to the bottom (`scrollY = maxScrollY`), promoting an existing row below the reading anchor to index 0 left `reachedPrevTail` satisfied with unchanged list height (`hasMore=true`) or had no further page (`hasMore=false`), clamping scroll compensation and shifting the anchor `+69px`. Added `needsBottomScrollRoom` check in background refresh loop (fetching 1 more real page when `hasMore=true` and `neededDeltaPx > remainingRoom`) plus synchronous temporary bottom spacer allocation (`bottomSpacerRef` in `useLayoutEffect`, auto-collapsing smoothly on upward scroll / return-to-top / `loadMore`) for `hasMore=false`. | Chromium E2E `Phase 2 PR 5 R5` (`R4-01a` `hasMore=true` & `R4-01b` `hasMore=false`, both `<= 1.5px` shift + spacer resets to `0px` on top return) |
| R4-02 | P1 | Continuous `cs.buyer` arrivals triggered concurrent `useNavBadgeSync` `refreshSupportUnread()`, advancing `supportUnreadAppliedSeq` while coalesced events kept resetting `staleBackgroundRetriesRef`, starving slow multi-page refreshes until events stopped. Added monotonic `supportUnreadDecreaseEpoch` in `appStore.ts`, `loadMoreCommitSeqRef` and `batchPeakUnread` in `SupportPage.tsx`, and refined `abortIfStaleBatch()` to abort only when a manual `loadMore` committed OR an unread counter decreased (preserving `R3-01` stale rejection without aborting pure arrival streams), plus bounded `MAX_STALE_BG_RETRIES` without resetting on coalesced events. | `appStore.test.ts` (`getSupportUnreadDecreaseEpoch`), `SupportPage.test.tsx` (`R5 R4-02`), Chromium E2E `Phase 2 PR 5 R5` (`R4-02` commits mid-stream without starving) |

## Round 5 Review Closure (`REQUEST_CHANGES`: 3 P1 → Round 6 Fixes)

Round 4's pure arrival stream (`R4-02`, both 390ms/1250ms and 185ms/550ms), `R4-01` bottom promotions (0px), and `R3-02`–`R3-04` passed in Round 5; Round 6 resolves all 3 new Round 5 findings (`R5-01`–`R5-03`):

| Finding | Severity | Root Cause & Round 6 Fix (`525d69e8`) | Regression Coverage |
|---|---|---|---|
| R5-01 | P1 | Exhausting `MAX_STALE_BG_RETRIES` returned `false` from `abortIfStaleBatch()`, admitting a known-stale batch into the DOM on the 4th pause. Decoupled retry throttling from stale admission: `abortIfStaleBatch()` now ALWAYS returns `true` (rejecting known-stale batches without DOM mutation); `MAX_STALE_BG_RETRIES` only caps automatic immediate restarts, and idle external invalidations reset the retry counter cleanly. | `SupportPage.test.tsx` (`R6 R5-01 & R5-02`, 4 consecutive paused stale batches) |
| R5-02 | P1 | Aggregate unread decrease heuristics missed `+1 arrival & -1 read` cancelling out to an identical total (`47 -> 47`) in `unreadOnly=true`. Yielded one microtask before reserving `batchStartUnreadToken` (so same-tick parent `useNavBadgeSync` never self-poisons the batch) and made `unreadOnly=true` reject ANY `isSupportUnreadRequestStale(batchStartUnreadToken)` unconditionally (while `unreadOnly=false` / `status=active` continues making uninterrupted forward progress under `R4-02`). Removed now-unused `supportUnreadDecreaseEpoch` from `appStore.ts`. | `SupportPage.test.tsx` (`R6 R5-01 & R5-02`), Chromium E2E `Phase 2 PR 5 R5` (`R5-02` `47 -> 47` + trailing 500) |
| R5-03 | P1 | Chromium's native CSS Scroll Anchoring (`overflow-anchor: auto`) fought manual bottom-spacer shrinking on wheel-up (`101px` vs `25px`, `77px` vs `1px`) and `loadMore` spacer reset (`163px` -> `-203px`). Disabled native scroll anchoring on `document.documentElement` while `SupportPage` is mounted (restoring prior value on unmount) and on `[data-testid="support-page"]`. | `SupportPage.test.tsx` (`overflowAnchor` mount/unmount), Chromium E2E `Phase 2 PR 5 R5` (`R5-03` real `mouse.wheel` `-25` / `-1` & `R5-03b` 138px spacer + `loadMore`) |

## Round 6 Review Closure (`REQUEST_CHANGES`: 3 P1 → Round 7 Fixes)

All 3 Round 5 findings (`R5-01`–`R5-03`) plus `R4-01`, `R4-02`, and `R3-01`–`R3-04` were verified closed in Round 6; Round 7 resolves all 3 Round 6 findings (`R6-01`–`R6-03`):

| Finding | Severity | Root Cause & Round 7 Fix (`b7f1f383`) | Regression Coverage |
|---|---|---|---|
| R6-01 | P1 | Unconditional token rejection on `unreadOnly=true` starved 7-page refresh under a 14-event pure arrival stream (`160 -> 174`). Unified `isUnreadSnapshotStale()` tracks `batchStartSummary`, `batchPeakUnread`, and `supportUnreadDecreaseEpoch` (restored in `appStore.ts`): under `unreadOnly=true`, pure arrival streams where zero counters decreased and the active channel's unread count strictly increased relative to `batchStartSummary` commit forward progress mid-stream, while same-total `+1/-1` cancellations (`47 -> 47`, `R5-02`) and all decreases (`R5-01`) remain strictly rejected. | `SupportPage.test.tsx` (`R7 R6-01`), Chromium E2E `Phase 2 PR 5 R7` (`R6-01`, 140/160 rows, 185ms/page, 550ms arrival stream) |
| R6-02 | P1 | Removing unread-decrease detection allowed stale `status=active` background page 2 to expand 20 -> 40 rows with stale unread badge `1` after summary dropped `1 -> 0`. Unified `isUnreadSnapshotStale()` now rejects confirmed unread decreases (`getSupportUnreadDecreaseEpoch() !== startUnreadDecreaseEpoch` or `hasAnyUnreadDecrease(batchPeakUnread, latest)`) on ALL views (including `status=active` and `all`), while still allowing pure arrival streams (`R4-02`) to make uninterrupted forward progress. | `appStore.test.ts` (`getSupportUnreadDecreaseEpoch`), `SupportPage.test.tsx` (`R7 R6-02`), Chromium E2E `Phase 2 PR 5 R7` (`R6-02`, trailing 500) |
| R6-03 | P1 | Foreground `loadInbox()` committed `firstPage.items` directly without checking unread snapshot freshness, admitting already-read row 25 when toggling to `unreadOnly=true` while summary dropped `1 -> 0`. Extended the 1-microtask same-tick coordination and `isUnreadSnapshotStale()` check with bounded refetch (`MAX_STALE_FG_RETRIES = 2`) to foreground `loadInbox()`, falling back cleanly to `ErrorState` if retries fail or remain stale (never admitting stale rows and never leaving a stuck skeleton). | `SupportPage.test.tsx` (`R7 R6-03`), Chromium E2E `Phase 2 PR 5 R7` (`R6-03`, retry 500 renders clean `ErrorState` with 0 stale rows) |

## Round 7 Review Closure (`REQUEST_CHANGES`: 2 P1 → Round 8 Fixes)

All 3 Round 6 findings (`R6-01`–`R6-03`) plus `R5-01`, `R5-02` (original `47 -> 47` case), `R5-03`, `R4-01`, `R4-02`, `R3-01`–`R3-04`, and `R1-02` were verified closed in Round 7; Round 8 resolves both new Round 7 findings (`R7-01`–`R7-02`):

| Finding | Severity | Root Cause & Round 8 Fix (`719f797f`) | Regression Coverage |
|---|---|---|---|
| R7-01 | P1 | Comparing `latest` only against `batchStartSummary` (`46`) allowed an earlier arrival (`46 -> 47`) to mask a subsequent same-total `+1/-1` cancellation (`47 -> 47`, or `47 -> 47 -> 48`). Replaced raw decrease counters in `appStore.ts` with sequence-scoped transition high-water marks (`supportUnreadLastDecreaseSeq` and per-channel `supportUnreadLastNonIncreasingSeq[channel]`) exposed as `hasSupportUnreadDecreasedSince(requestToken)` and `hasSupportUnreadNonIncreasingSince(requestToken, channel)` (so same-tick concurrent triggers with `seq < batchStartUnreadToken` never self-poison). In `SupportPage.tsx`, `isUnreadSnapshotStale()` rejects any intervening non-increasing summary commit strictly after `batchStartUnreadToken`, AND tracks `pageStartUnreadToken` + `pagePeakBeforeRequest` so page-level external commits must strictly increase above the prior pages' peak, while pure arrival streams (`R6-01`) remain unaffected. | `appStore.test.ts` (seq-scoped decrease, non-increasing `46->46->47`, and same-tick earlier `seq < batchToken` isolation), `SupportPage.test.tsx` (`R8 R7-01` `cs_buyer`, `independent_refresh`, and `cancel_then_48` with `MutationObserver`), Chromium E2E `Phase 2 PR 5 R8` (`R7-01` with tuple cursors & `MutationObserver`) |
| R7-02 | P1 | When no external summary committed (`!isSupportUnreadRequestStale(batchStartUnreadToken)`), an early return bypassed validation even when page 2 itself reported a lower `unreadSummary` (`21 -> 20`) proving page 1's `#101` was already read. Added `intraBatchUnreadDecreased` check before merging each subsequent page in `SupportPage.tsx` (independent of external summary-token staleness) so inconsistent batches abort before DOM mutation and schedule fresh reconciliation; added symmetric protection in manual `loadMoreInternal` (syncing authoritative lower summary and reconciling from top with `minPages` instead of appending onto stale page 1). | `SupportPage.test.tsx` (`R8 R7-02` both background multi-page and manual `loadMore` with `MutationObserver`), Chromium E2E `Phase 2 PR 5 R8` (`R7-02` with backend-format tuple cursors & `MutationObserver`) |

## Round 8 Review Closure (`REQUEST_CHANGES`: 2 P1 · 1 P3 → Round 9 Fixes)

All 4 variants of `R7-01`, the original `R7-02` scenarios, and `R6-01`–`R6-03`, `R5-01`–`R5-03`, `R4-01`–`R4-02`, `R3-01`–`R3-04`, and `R1-02` were verified closed in Round 8; Round 9 resolves all 3 new Round 8 findings (`R8-01`–`R8-03`):

| Finding | Severity | Root Cause & Round 9 Fix (`d3aa01b9`) | Regression Coverage |
|---|---|---|---|
| R8-01 | P1 | `batchPeakUnread` only tracked inbox page summaries, missing an intervening authoritative external unread peak committed while page 1 was held (`[21, ext 22, page2 21]`). Right before allocating `pageStartUnreadToken` for each subsequent background page in `SupportPage.tsx`, when `isSupportUnreadRequestStale(batchStartUnreadToken)` holds, `batchPeakUnread` now folds in `useAppStore.getState().supportUnreadSummary`, so any subsequent page reporting `< 22` sets `intraBatchUnreadDecreased = true` and aborts before merging or rendering (preserving `R6-01` pure arrival streams). | `SupportPage.test.tsx` (`R9 R8-01` `cs_buyer` and `independent_refresh` with `MutationObserver`), Chromium E2E `Phase 2 PR 5 R9` (`R8-01` with backend tuple cursors & `MutationObserver`) |
| R8-02 | P1 | Manual `loadMoreInternal` retries re-read the post-drop store summary (`20`) as baseline instead of retaining the rendered snapshot's original baseline (`21`), permitting an unsafe append (`21` rows alongside summary `20`) across independent summary refresh, `cs.buyer` + bg 500, delayed bg refresh, and post-500 2nd Load More clicks. Stored `snapshotUnreadSummary` and `snapshotUnreadToken` directly on `ScopedInboxState`; added `isSnapshotInvalidatedByUnread(snap)` (checking demonstrated decreases strictly after `snap.snapshotUnreadToken` without treating unchanged tab-focus `46 -> 46` commits as invalidating manual Load More), folded external peaks into `baselinePeakBeforePage`, and required top reconciliation (`loadInbox({ background: true, minPages: loadedPages + 1, reportLoadMoreError: true })`) whenever rendered pages are invalidated (surfacing `loadMoreError` cleanly on reconciliation 500 and clearing it on successful commit). | `SupportPage.test.tsx` (`R3 R2-01` updated for top reconciliation + `R9 R8-02` all 4 Astra variants with `MutationObserver`), Chromium E2E `Phase 2 PR 5 R9` (`R8-02` bg 500 + reconcile 500 + 2nd loadMore 500 + recovery 200, AND delayed bg refresh, both with `MutationObserver`) |
| R8-03 | P3 | Updated E2E tuple cursor fixtures in `e2e/paid-customer-service.spec.ts` (`Phase 2 PR 5 R8` & `R9`) from `{ t, k, id }` to the exact backend `encodeInboxCursor` contract `{ v: 1, ts, t, id }`. | `e2e/paid-customer-service.spec.ts` (`Phase 2 PR 5 R8` & `R9`) |

## Round 9 Review Closure (`REQUEST_CHANGES`: 2 P1 → Round 10 Fixes)

`R8-03`, the original 4 combinations of `R8-01`, the 4 requested variants + external-peak crossover of `R8-02`, and all `R7-01`–`R1-02` scenarios passed in Round 9; Round 10 resolves both new Round 9 findings (`R9-01`–`R9-02`) and closes the minor coverage note in `SupportPage.test.tsx`:

| Finding | Severity | Root Cause & Round 10 Fix (`8eefb0d2`) | Regression Coverage |
|---|---|---|---|
| R9-01 | P1 | Same-dispatch `useNavBadgeSync` `refreshSupportUnread()` intentionally reserves an earlier request token (`seq < batchStartUnreadToken`), so `isSupportUnreadRequestStale(batchStartUnreadToken)` stayed `false` even when that same-dispatch summary committed a higher peak (`22`) during held page 1 (or page 2) before page 2 returned `21`. Added monotonic `supportUnreadCommitVersion` in `appStore.ts` (`getSupportUnreadCommitVersion()`, incremented on every authoritative commit), captured `startCommitVersion` at `loadInbox` entry (and `snapshotCommitVersion` on `ScopedInboxState`), and folded `useAppStore.getState().supportUnreadSummary` into `batchPeakUnread` whenever `getSupportUnreadCommitVersion() !== startCommitVersion` (both before requesting `nextPage` and — for same-dispatch commits with `!isSupportUnreadRequestStale(pageStartUnreadToken)` — right after `nextPage` resolves, without affecting `R6-01` mid-page arrivals or same-dispatch calibration). | `appStore.test.ts` (`getSupportUnreadCommitVersion`), `SupportPage.test.tsx` (`R10 R9-01` both `during_page1` and `during_page2` with `MutationObserver`), Chromium E2E `Phase 2 PR 5 R10` (`R9-01` with backend tuple cursors & `MutationObserver`) |
| R9-02 | P1 | When an independent unchanged `21` summary advanced `supportUnreadAppliedSeq` past held manual page 2's `unreadToken`, page 2 returning `20` detected the decrease but skipped `syncSupportUnreadSummary`, and a subsequent top-reconciliation 500 + rebound arrival (`#102`, total back to `21`) allowed the 2nd Load More click to append via the old cursor. Added `invalidatedSnapshotEpochRef` in `SupportPage.tsx` latched synchronously onto `refreshEpochRef.current` whenever a demonstrated decrease invalidates the rendered snapshot (in both `loadMoreInternal` and background abort paths) and cleared only on successful authoritative snapshot replacement, account switch, eviction, or unmount. Also implemented the explicit external-peak crossover (`[21, ext 22, loadMore p2 = 21]`) sub-case inside `R9 R8-02`. | `SupportPage.test.tsx` (`R9 R8-02` Variant 5 crossover + `R10 R9-02` rebound arrival with `MutationObserver`), Chromium E2E `Phase 2 PR 5 R10` (`R9-02` verifying 2nd Load More sends zero cursor & drops `#101` while surfacing `#102` + `#19`) |

## Round 10 Review Closure (`REQUEST_CHANGES`: 2 P1 → Round 11 Fixes)

Both original Round 9 reproductions (`R9-01` & `R9-02`), same-dispatch `46 -> 46` calibration, the explicit `R8-02` Variant 5 crossover test, and all `R8-01`–`R1-02` regressions passed in Round 10; Round 11 resolves both new Round 10 findings (`R10-01`–`R10-02`):

| Finding | Severity | Root Cause & Round 11 Fix (`46624873`) | Regression Coverage |
|---|---|---|---|
| R10-01 | P1 | Manual `loadMoreInternal` captured `baselinePeakBeforePage` before issuing its request and never folded an earlier-requested higher summary (`seq < unreadToken`, e.g. held `all.visible` navbar refresh returning `22`) that committed while manual page 2 was in flight. Captured `startCommitVersion = getSupportUnreadCommitVersion()` before `listSupportInbox`, and when manual page 2 resolves, computed `resolvedBaselinePeak` by folding `useAppStore.getState().supportUnreadSummary` whenever `getSupportUnreadCommitVersion() !== startCommitVersion && !isSupportUnreadRequestStale(unreadToken)`, requiring top reconciliation whenever `next.unreadSummary` drops below `resolvedBaselinePeak`. | `SupportPage.test.tsx` (`R11 R10-01` with `MutationObserver`), Chromium E2E `Phase 2 PR 5 R11` (`R10-01` with backend tuple cursors & `MutationObserver`) |
| R10-02 | P1 | An already-running background refresh started before a manual response demonstrated invalidation (with stale `unreadToken`, so summary write was skipped) did not observe the newer invalidation, committed stale `#101`, and cleared `invalidatedSnapshotEpochRef`. Replaced `invalidatedSnapshotEpochRef` with monotonic `snapshotInvalidationSeqRef` and `reconciledInvalidationSeqRef`: `loadInbox` captures `startInvalidationSeq` at entry, `abortIfStaleBatch()` unconditionally rejects whenever `snapshotInvalidationSeqRef.current !== startInvalidationSeq` (preserving `trailingBackgroundRefreshRef`, `pendingBackgroundMinPagesRef`, and `pendingBackgroundReportLoadMoreErrorRef` without committing or clearing invalidation), and `reconciledInvalidationSeqRef` advances only after a replacement reconciliation started AFTER that invalidation succeeds (or on foreground replacement / account switch / eviction / unmount). | `SupportPage.test.tsx` (`R11 R10-02` with `MutationObserver`), Chromium E2E `Phase 2 PR 5 R11` (`R10-02` verifying old bg1 aborts, replacement 500 surfaces `重叠对账500`, and 2nd Load More after rebound `#102` starts from top with zero cursor & zero `#101 + #19` coexistence) |

## Round 11 Review Closure (`REQUEST_CHANGES`: 2 P1 → Round 12 Fixes)

Both original Round 10 findings (`R10-01` & `R10-02`), same-dispatch `46 -> 46` calibration, and all `R9-01`–`R1-02` regressions were verified closed in Round 11; Round 12 resolves both new Round 11 findings (`R11-01`–`R11-02`):

| Finding | Severity | Root Cause & Round 12 Fix (`73294d36`) | Regression Coverage |
|---|---|---|---|
| R11-01 | P1 | Single-page top background refreshes (`scrollY=0`, `loadedPages=1`) exited before the pagination loop and let an old `firstPage` (`21`) bypass token staleness and overwrite a same-dispatch higher peak (`22`) or drop-then-rebound (`21 -> 20 -> 21`), erasing the evidence needed by subsequent manual pagination. Added `supportUnreadLastDecreaseCommitVersion` (`hasSupportUnreadDecreasedSinceCommitVersion(commitVersion)`) in `appStore.ts`; extended `isUnreadSnapshotStale()` in `SupportPage.tsx` to reject whenever (a) an authoritative decrease committed after `startCommitVersion` and `firstPage` did not itself reflect that decrease (also bumping `snapshotInvalidationSeqRef` in `abortIfStaleBatch()`), OR (b) a same-dispatch commit (`commitAdvanced && !tokenStale`) raised the store above `firstPage` (`hasAnyUnreadDecrease(latest, batchStartSummary)`), and preserved `committedSnapshotPeak` on commit (while keeping unchanged `46 -> 46` calibration and `R6-01` / `R4-02` pure arrival streams intact). | `appStore.test.ts` (`hasSupportUnreadDecreasedSinceCommitVersion`), `SupportPage.test.tsx` (`R12 R11-01` both same-dispatch peak `22` and independent `21->20->21` with `MutationObserver`, plus `R10 R9-01` verifying `during_page1` rejects immediately without wasted page-2 request), Chromium E2E `Phase 2 PR 5 R12` (`R11-01` with backend tuple cursors & `MutationObserver`) |
| R11-02 | P1 | Reversing the R10-02 response order (overlapping background page 1 `#101` at `21` committing BEFORE manual page 2 resolved with `20`) made `sameRenderedSnapshot` false, causing `loadMoreInternal` to skip the decrease check and retry against the old cursor. Computed `latestEffectivePeak` from `latest.snapshotUnreadSummary` (folding any newer store commit on `latest`) and checked `hasAnyUnreadDecrease(latestEffectivePeak, next.unreadSummary)` unconditionally in `renderedInvalidated`, latching `snapshotInvalidationSeqRef` and requiring top reconciliation across both immediate retries and post-500 subsequent Load More clicks. | `SupportPage.test.tsx` (`R12 R11-02` both immediate reconciliation and retry-500 + 2nd click with `MutationObserver`), Chromium E2E `Phase 2 PR 5 R12` (`R11-02` verifying post-500 2nd Load More sends zero cursor & ZERO `#101 + #19` coexistence) |

## Round 12 Review Closure (`REQUEST_CHANGES`: 1 P1 → Round 13 Fixes)

Both original Round 11 findings (`R11-01` A/B & `R11-02` Variants 1/2), `46 -> 46` calibration, 14-event `cs.buyer` arrival streams (`160 -> 174`), and all `R10-01`–`R1-02` regressions were verified closed in Round 12; Round 13 resolves the sole remaining Round 12 finding (`R12-01`) and its manual-pagination / multi-page-failure twins:

| Finding | Severity | Root Cause & Round 13 Fix (`67a357c8`) | Regression Coverage |
|---|---|---|---|
| R12-01 | P1 | When `isUnreadSnapshotStale()` rejected a conflicting first-page vs authoritative-summary pair while the store itself remained at `21` (Variant A: earlier navbar committed unchanged `21` while background page 1 returned `20`; Variant B: background page 1 captured `22` while a subsequent visibility event committed `21`), `abortIfStaleBatch()` only bumped `snapshotInvalidationSeqRef` for intra-batch or store-recorded decreases, dropping the decrease evidence across a failed automatic retry (500) so subsequent manual pagination accepted a rebound `21` via the old cursor. Added bounded recent-commit tracking `hasSupportUnreadCommittedBelowSince(requestToken, summary)` in `appStore.ts`; in `SupportPage.tsx`, added `hasDemonstratedBatchUnreadDecrease()` covering first-page/peak vs authoritative/rendered summary decreases, latched `snapshotInvalidationSeqRef` in `abortIfStaleBatch()` whenever `!invalidationAdvanced && (unreadStale || hasDemonstratedBatchUnreadDecrease())` (and in background `catch` when an earlier page had already demonstrated a decrease), extended `isSnapshotInvalidatedByUnread()` with `hasSupportUnreadDecreasedSinceCommitVersion(snap.snapshotCommitVersion)`, preserved `committedFgPeak` on foreground commit, and closed the symmetric manual-pagination `22 -> 21` (and `22 -> 21 -> 22`) twin inside `loadMoreInternal` gated on `sameRenderedSnapshot` — while keeping unchanged `46 -> 46` calibration and strictly increasing arrival-stream progress (`R4-02` / `R6-01`) intact. | `appStore.test.ts` (`hasSupportUnreadCommittedBelowSince`), `SupportPage.test.tsx` (`R13 R12-01` Variants A, B & manual twin C with `MutationObserver`, plus `R12 R11-01` Variant A verifying direct top reconciliation with zero cursor), Chromium E2E `Phase 2 PR 5 R13` (Variants A & B with backend `{ v: 1, ts, t, id }` tuple cursors & live `MutationObserver`) |

## Round 13 Review Closure (`REQUEST_CHANGES`: 1 P1 → Round 14 Fixes)

`R12-01` Variants A & B, the manual pagination `22->21` / `22->21->22` twins, 128-entry recent-commit overflow & session-reset behavior, `46 -> 46` calibration, `R4-02` & `R6-01` 14-event arrival streams (`160 -> 174`), and all `R11-01`–`R1-02` regressions were verified closed in Round 13; Round 14 resolves the sole remaining Round 13 finding (`R13-01`):

| Finding | Severity | Root Cause & Round 14 Fix (`c20cecf2`) | Regression Coverage |
|---|---|---|---|
| R13-01 | P1 | In a multi-page background refresh (`loadedPages >= 2`), when background page 1 already demonstrated an unread decrease relative to the rendered snapshot (`41 -> 40`, excluding read `#101`) and proceeded to await background page 2, the decrease evidence remained local to the background batch until `abort` or `catch`, allowing a manual Load More click during held page 2 (after `#102` rebounded total to `41`) to append via the stale `#738` cursor onto stale `#101`. Synchronously latched `snapshotInvalidationSeqRef.current += 1` immediately after `firstPage` passes `abortIfStaleBatch()` whenever `hasDemonstratedBatchUnreadDecrease()` holds, while advancing this batch's own `startInvalidationSeq` (tracked via `selfLatchedInvalidation`) so THIS batch never self-aborts and reconciles cleanly if subsequent pages succeed, while any concurrent manual pagination (clicked either before or after page 1) sees `snapshotInvalidationSeqRef > reconciledInvalidationSeqRef` and coalesces onto top reconciliation instead of issuing the stale cursor. Preserves `46 -> 46` calibration and strictly increasing arrival streams (`R4-02` / `R6-01`). | `SupportPage.test.tsx` (`R14 R13-01` Sub-case A exact pending-page-2 click + 500, Sub-case B pre-clicked manual page 3 + 200, Sub-case C clean multi-page 200 commit without self-abort, with `MutationObserver`), Chromium E2E `Phase 2 PR 5 R14` (exact pending-page-2 click + control post-500 click with backend `{ v: 1, ts, t, id }` tuple cursors & live `MutationObserver`) |

## Round 14 Review Closure (`REQUEST_CHANGES`: 2 P1 → Round 15 Fixes)

`R13-01` (pending-page-2 click, post-500 control, pre-click manual-first, bg-200 + click, normal 200 commit), `46 -> 46` calibration, `R4-02` & `R6-01` 14-event arrival streams (`160 -> 174`), `R12-01` A/B, manual `22->21` / `22->21->22` twins, and all `R11-01`–`R1-02` regressions were verified closed in Round 14; Round 15 resolves both new Round 14 findings (`R14-01`–`R14-02`):

| Finding | Severity | Root Cause & Round 15 Fix (`315107dc` + `be31188c`) | Regression Coverage |
|---|---|---|---|
| R14-01 | P1 | Background page 1 observing a higher unread peak (`42`) kept that peak only in batch-local `batchPeakUnread`, so concurrent manual pagination (with a subsequent navbar `41` commit, without navbar commit, or after bg page 2 failed 500) only compared against the rendered `41` snapshot and appended `#739` onto stale `#101`. Added `observedSnapshotPeakRef` scoped to `(sessionKey, queryKey, refreshEpoch)` (cleared on commit/switch/eviction/unmount), recorded immediately when any background `firstPage` or `nextPage` raises the peak; wired `getActiveObservedPeak()` into `isSnapshotInvalidatedByUnread()` (latching `snapshotInvalidationSeqRef` before request if a subsequent store commit dropped below the observed peak, aborting stale in-flight bg batches) AND folded it into `baselinePeakBeforePage`, `resolvedBaselinePeak`, and `latestEffectivePeak` inside `loadMoreInternal` so `42 -> 41` decreases are caught even without a 2nd navbar refresh. Preserves unchanged `46 -> 46` calibration (explicit E2E added) and strictly increasing arrival streams (`R4-02` / `R6-01`). Aligned legacy `R3-01` E2E (`47 -> 46`) to assert zero transient resurrection via `MutationObserver` and 40 fresh rows after top reconciliation. | `SupportPage.test.tsx` (`R15 R14-01 & R14-02` Sub-cases 1 & 2 with `MutationObserver`), Chromium E2E `Phase 2 PR 5 R15` (`r1401_nav`, `r1401_nonav`, & `calib_46` with backend tuple cursors & live `MutationObserver`) + `Phase 2 PR 5 R4` (`R3-01` `MutationObserver`) |
| R14-02 | P1 | When a pre-clicked manual page 3 was held while background page 1 (`40`) and background page 2 (`41`, `hasMore: false`) committed first, `reconciledInvalidationSeqRef` advanced and `latest.hasMore` became `false`, so the delayed manual page 3 silently exited `!sameRenderedSnapshot` leaving 40 rows with `#102` missing and the Load More button hidden. Added `snapshotHasUnfetchedTopArrival` on `ScopedInboxState` (true when `combinedSummary > firstPage.unreadSummary`); when `!combinedHasMore && hasUnfetchedTopArrival`, background commit immediately schedules a trailing top refresh preserving any active `loadMore`'s `loadedPages + 1` depth; and `loadMoreInternal` now captures `startInvalidationSeq` & `startLoadedPages`, triggering top reconciliation (`Math.max(latest.loadedPages, startLoadedPages + 1)`) whenever `latest.snapshotHasUnfetchedTopArrival` is true OR `!latest.hasMore && latest.loadedPages < startLoadedPages + 1` across an invalidation or arrival (preserving `R2 P1-03` cursor retry when `latest.hasMore === true` and `snapshotHasUnfetchedTopArrival === false`). | `SupportPage.test.tsx` (`R15 R14-01 & R14-02` Sub-case 3 for both `bgPage2Summary = 41` and `40` with `MutationObserver`), Chromium E2E `Phase 2 PR 5 R15` (`r1402_late_manual` verifying automatic 41 rows headed by `#102` with zero `#101 + #739` coexistence) |

## Round 15 Review Closure (`REQUEST_CHANGES`: 2 P1 → Round 16 Fixes)

`R14-01` (with & without 2nd navbar refresh, both 500 & 200 outcomes), `R14-02` (both `bgPage2Summary = 41` & `40`), `46 -> 46` calibration, `R3-01`, `R4-02` & `R6-01` 14-event arrival streams (`160 -> 174`), `R13-01`, `R12-01` A/B, and all `R11-01`–`R1-02` regressions were verified closed in Round 15; Round 16 resolves both new Round 15 findings (`R15-01`–`R15-02`):

| Finding | Severity | Root Cause & Round 16 Fix (`60cf92e1`) | Regression Coverage |
|---|---|---|---|
| R15-01 | P1 | When Batch A observed peak `42` on page 1 and failed 500 on page 2, and Batch B subsequently observed `41` on page 1 for the same rendered epoch, `recordObservedPeakForRenderedSnapshot` merged `42` and `41` to `42` without recording the demonstrated cross-batch decrease, so a rebound to `42` let concurrent manual pagination append via the stale `#738` cursor. Updated `recordObservedPeakForRenderedSnapshot` to detect `sameEpoch && hasAnyUnreadDecrease(prev.peak, obs)` before merging and return `true`, setting `crossBatchPeakDecreased = true` inside `loadInbox` and feeding it into `hasDemonstratedBatchUnreadDecrease()` so Batch B immediately latches `snapshotInvalidationSeqRef` (while advancing its own `startInvalidationSeq` so Batch B itself can still commit cleanly) — closing both Batch B navbar `500` and `42` variants while keeping `46 -> 46` calibration and strictly increasing streams unaffected. | `SupportPage.test.tsx` (`R16 R15-01 & R15-02` both `fail500` & `return42` variants with `MutationObserver`), Chromium E2E `Phase 2 PR 5 R16` (`r1501_nav500` & `r1501_nav42` with backend tuple cursors & live `MutationObserver`) |
| R15-02 | P1 | When background commit left `hasMore: true` alongside `snapshotHasUnfetchedTopArrival: true` (`p1 = 41`, `p2 = 42`), a subsequent Load More click entered the normal cursor-append path instead of reconciling from the top, stranding `#102` once the final cursor page returned `hasMore: false`. Checked `current.snapshotHasUnfetchedTopArrival` directly at `loadMoreInternal` entry to trigger top reconciliation covering `current.loadedPages + 1` (without unnecessarily bumping `snapshotInvalidationSeqRef` when not decrease-invalidated), and also guarded the normal manual-append path (`manualHasUnfetchedTopArrival`) so cursor exhaustion (`!next.hasMore`) on an unread-count increase top-reconciles instead of dropping a top-of-list arrival (and propagates `snapshotHasUnfetchedTopArrival` when `next.hasMore` remains true). | `SupportPage.test.tsx` (`R16 R15-01 & R15-02` Sub-case 2 verifying Call 5 has zero cursor & renders 42 rows headed by `#102`), Chromium E2E `Phase 2 PR 5 R16` (`r1502_postclick` verifying zero cursor & 42 rows `#102..#740`) |

## Round 16 Review Closure (`REQUEST_CHANGES`: 2 P1 → Round 17 Fixes)

`R15-01` (navbar 500, navbar 42, and Batch B page-2 200 commit), `R15-02` (post-commit click and ordinary manual append), `46 -> 46` calibration, `R3-01`, `R4-02` & `R6-01` 14-event arrival streams (`160 -> 174`), `R14-01`–`R1-02`, and `R2 P1-03` were verified closed in Round 16; Round 17 resolves both new Round 16 findings (`R16-01`–`R16-02`) with a unified cross-epoch arrival check:

| Finding | Severity | Root Cause & Round 17 Fix (`045f5a0c`) | Regression Coverage |
|---|---|---|---|
| R16-01 | P1 | When a background refresh committed (`41`) before a concurrent manual pagination response resolved with a higher unread count (`42`), `sameRenderedSnapshot` became `false`, discarding the `42` peak and recursively retrying via cursor `#738` against the `41` baseline — missing a subsequent `42 -> 41` read of `#101`. Hoisted `recordObservedPeakForSnapshot` as a shared callback and added `manualRevealsNewerArrival = hasAnyUnreadDecrease(next.unreadSummary, latest.snapshotUnreadSummary) && (!isSupportUnreadRequestStale(unreadToken) || hasAnyUnreadDecrease(next.unreadSummary, resolvedBaselinePeak))` at the top of the `!sameRenderedSnapshot \|\| isSupportUnreadRequestStale(unreadToken)` branch: preserving the observed higher peak on `latest`, syncing store if non-stale, and reconciling directly from the top (no cursor retry) while keeping `R2 P1-03`'s truly stale pre-drop `46` (`next === baseline` & stale token) strictly isolated. | `SupportPage.test.tsx` (`R17 R16-01 & R16-02` Sub-case 1 with `MutationObserver`), Chromium E2E `Phase 2 PR 5 R17` (`r1601` verifying null cursor & 41 rows headed by `#102` with zero `#101 + #739` mix) |
| R16-02 | P1 | When a background refresh already covered `loadedPages = 3` (`hasMore: false`, 42 rows) before a concurrent manual response resolved with `43`, `latest.loadedPages < startLoadedPages + 1` (`3 < 3`) blocked the top-arrival branch and silently dropped `#103`. Evaluating `manualRevealsNewerArrival` BEFORE `latest.loadedPages < startLoadedPages + 1` decouples confirmed top-of-list arrival reconciliation from pagination depth so `43 > 42` triggers immediate top reconciliation delivering all 43 rows headed by `#103` and badge `43`. | `SupportPage.test.tsx` (`R17 R16-01 & R16-02` Sub-case 2 verifying Call 7 has zero cursor & renders 43 rows headed by `#103`), Chromium E2E `Phase 2 PR 5 R17` (`r1602` verifying 43 rows headed by `#103` & badge `43`) |

## Round 17 Review Closure (`REQUEST_CHANGES`: 1 P1 → Round 18 Fixes)

`R16-01`, `R16-02`, `R2 P1-03`, `46 -> 46` calibration, `R3-01`, `R4-02` & `R6-01` 14-event arrival streams (`160 -> 174`), `R15-01`–`R1-02`, and forbidden-file guards were verified closed in Round 17; Round 18 resolves the sole remaining Round 17 finding (`R17-01`):

| Finding | Severity | Root Cause & Round 18 Fix (`6b28b36f`) | Regression Coverage |
|---|---|---|---|
| R17-01 | P1 | An external unread peak committed during a background (or foreground) refresh (e.g. navbar `43` while bg fetched `42` across pages 1..3, or navbar `42` while bg fetched `41` across pages 1..2) was folded into `committedSnapshotPeak` (`snapshotUnreadSummary`), while `hasUnfetchedTopArrival` only compared `combinedSummary` vs `firstPage.unreadSummary` (`42 == 42`), leaving `snapshotHasUnfetchedTopArrival = false` and masking `manualRevealsNewerArrival` (`43 > 43` = `false`). Separated fetched page-1 baseline `snapshotFirstPageUnreadSummary` from `snapshotUnreadSummary` peak on `ScopedInboxState`; computed `hasUnfetchedTopArrival = hasAnyUnreadDecrease(committedSnapshotPeak, firstPage.unreadSummary)` on background commit (and `fgHasUnfetchedTopArrival` on foreground commit), scheduling trailing top reconciliation whenever `!combinedHasMore && hasUnfetchedTopArrival` (or `!fgFirstPage.hasMore && fgHasUnfetchedTopArrival`); and compared manual pagination responses (`manualRevealsNewerArrival` and `manualHasUnfetchedTopArrival`) against `latest.snapshotFirstPageUnreadSummary` (plus permitting `sameRenderedSnapshot` in `manualRevealsNewerArrival` when an unchanged poll bumped the store token, while keeping `R2 P1-03` cross-epoch stale isolation intact). | `SupportPage.test.tsx` (`R18 R17-01` covering all 4 Astra variants: `43>42 hasMore=false` & `42>41 hasMore=true`, each with independent `refreshSupportUnread()` and `all.visible + trailing 500`), Chromium E2E `Phase 2 PR 5 R18` (all 4 variants with backend `{ v: 1, ts, t, id }` tuple cursors) |

## Round 18 Review Closure (`REQUEST_CHANGES`: 1 P1 · 2 P2 → Round 19 Fixes)

All 4 variants of `R17-01`, foreground external-peak probes (`hasMore=false` & `true`), `R2 P1-03`, `46 -> 46` calibration, `R4-02` & `R6-01` continuous arrival streams, `R16-01`–`R1-02`, and forbidden-file guards were verified closed in Round 18; Round 19 resolves all 3 new Round 18 findings (`R18-01`–`R18-03`):

| Finding | Severity | Root Cause & Round 19 Fix (`0ebe3782`) | Regression Coverage |
|---|---|---|---|
| R18-01 | P1 | When an external unread rebound committed AFTER a background commit (initial `43` → bg commits `42` with `hasMore=false` → post-commit external summary commits `43` → held old manual response returns `43`), `manualRevealsNewerArrival` was false (stale token, cross-epoch, `43 === resolvedBaselinePeak 43`) and `latest.snapshotHasUnfetchedTopArrival` was false, stranding `#103` with Load More hidden. Computed `latestHasUnfetchedTopArrival = Boolean(latest.snapshotHasUnfetchedTopArrival) \|\| hasAnyUnreadDecrease(latestEffectivePeak, latest.snapshotFirstPageUnreadSummary)` in cross-epoch resolution so any newer authoritative store/observed peak strictly above `latest.snapshotFirstPageUnreadSummary` reconciles from the top while keeping `R2 P1-03` stale-manual isolation intact (`45 === 45`). | `SupportPage.test.tsx` (`R19 R18-01 & R18-02` Part 1 covering independent `refreshSupportUnread()` & `all.visible + trailing 500`), Chromium E2E `Phase 2 PR 5 R19` (`r1801_indep` & `r1801_trailing500` with backend tuple cursors) |
| R18-02 | P2 | Reversing response order (manual `43` resolving before bg `42` committed `hasMore=false`) coalesced manual reconciliation into the pending background refresh; when that trailing reconciliation failed 500, `activeInbox.hasMore` was `false`, hiding Load More and leaving zero retry action alongside the error banner. Added session/query-scoped `reconcileRetryState` (set on `effectiveReportLoadMoreError` failures & stale-retry exhaustion, cleared on clean commit / foreground / switch / eviction / unmount), honored `pendingRetryMinPages` inside `loadMoreInternal`, added `retryFailedReconciliation()`, and rendered an explicit `重试同步` button (`data-testid="support-inbox-retry-reconcile"`) preserving requested pagination depth independently of cursor availability. | `SupportPage.test.tsx` (`R19 R18-01 & R18-02` Part 2 covering 500 -> retry button -> 2nd 500 -> recovery to 43 rows headed by `#103`), Chromium E2E `Phase 2 PR 5 R19` (`r1802_reverse_retry`) |
| R18-03 | P2 | In `Phase 2 PR 5 R18`, `v1_43_indep` and `v3_42_indep` dispatched a second `visibilitychange`, firing `all.visible` alongside `refreshSupportUnread()` and masking R17 regressions. Updated both independent browser variants to hold the initial mount `/api/support/unread-summary` request so the first `all.visible` queues `appStore`'s own trailing `refreshSupportUnread()`; releasing summary #1 later dispatches a strictly independent summary #2 (`seq > bg & manual tokens`) with ZERO second `all.visible` event, plus explicit intermediate-state & zero-trailing-call assertions before releasing manual pagination. | Chromium E2E `Phase 2 PR 5 R18` (`v1_43_indep` & `v3_42_indep` + `v2_43_trailing500` & `v4_42_trailing500`) |

## Round 19 Review Closure (`REQUEST_CHANGES`: 1 P1 · 3 P2 → Round 20 Fixes)

`R18-01` (original 2 rebound timings), `R18-02` (original merged-refresh failure & manual retry recovery), `R18-03` (independent browser test passing on HEAD and failing 2/2 in R17 negative control), `R2 P1-03`, `46 -> 46` calibration, `R4-02` & `R6-01` arrival streams, `R17-01` all 4 variants, `R16-01`–`R1-02`, and 7 account/filter/403/stale-exhaustion isolation probes passed in Round 19; Round 20 resolves all 4 new Round 19 findings (`R19-01`–`R19-04`) plus React/Zustand tearing and E2E StrictMode hardening:

| Finding | Severity | Root Cause & Round 20 Fix (`7b9ccb18` + `92bf6ba9`) | Regression Coverage |
|---|---|---|---|
| R19-01 | P1 | When an old held manual pagination response (`43`) resolved BEFORE a late independent `/api/support/unread-summary` (`43`) committed against an exhausted `42`-row snapshot (`hasMore=false`), the subsequent summary update only updated the badge without triggering reconciliation. Added a deduplicated exhausted-snapshot `useEffect` on `(activeInbox, unreadSummary)` that reconciles once per `(sessionKey, queryKey, snapshotCommitVersion, commitVersion)` whenever `!activeInbox.hasMore`, `commitVersion !== activeInbox.snapshotCommitVersion`, `unreadSummary` strictly exceeds `activeInbox.snapshotFirstPageUnreadSummary`, and no foreground/background load is running (preserving `unresolvedManualReconcileRef` pagination depth & error-retry ownership, while deferring to same-tick `all.visible`/`cs.buyer` refreshes). Also added `snapshotRefreshEpoch` on `ScopedInboxState` so neither `inboxStateRef.current` nor the effect can tear against a pre-commit Zustand render before `setInboxState` flushes. | `SupportPage.test.tsx` (`R20 R19-01..R19-04` Part 1 both 200 & 500-retry recovery; `R19 R18-01` updated for immediate independent reconciliation), Chromium E2E `Phase 2 PR 5 R20` (`r1901_late_summary`) |
| R19-02 | P2 | Direct manual pagination HTTP 500 in `loadMoreInternal`'s `catch` only wrote `loadMoreError` without setting `reconcileRetryState`, leaving zero retry button when a background commit had already exhausted the cursor (`!hasMore \|\| !nextCursor`). Re-checked `inboxStateRef.current` on direct failure: when cursor is exhausted and reconciliation is still needed (`isSnapshotInvalidatedByUnread`, `snapshotHasUnfetchedTopArrival`, `latestEffectivePeak > snapshotFirstPageUnreadSummary`, or invalidation advance), retained `reconcileRetryState` with `Math.max(latest.loadedPages, startLoadedPages + 1)` alongside scoped `loadMoreErrorState` (and suppressed dead un-retryable errors if a newer snapshot already reconciled cleanly). | `SupportPage.test.tsx` (`R20 R19-01..R19-04` Part 2), Chromium E2E `Phase 2 PR 5 R20` (`r1902_direct_500`) |
| R19-03 | P2 | `loadMoreError` and `support-inbox-retry-reconcile` were nested inside the non-empty list JSX branch, hiding them when `unreadOnly=true` dropped to 0 items and a subsequent rebound top reconciliation failed 500. Moved both (and `bottomSpacerRef`) into the shared `activeInbox` wrapper covering both empty and non-empty lists, and render-time-scoped `loadMoreErrorState` to `(sessionKey, queryKey)` alongside `reconcileRetryState` for Commit #1 isolation. | `SupportPage.test.tsx` (`R20 R19-01..R19-04` Part 3), Chromium E2E `Phase 2 PR 5 R20` (`r1903_empty_retry`) |
| R19-04 | P2 | When a user-triggered top reconciliation (`effectiveReportLoadMoreError === true`, after `loadMoreInternal` released `activeLoadMoreTokenRef`) observed a newer arrival while reaching `!combinedHasMore`, the chained trailing refresh only inherited error reporting and depth when `activeLoadMoreTokenRef.current !== null`, losing retry state if the chained refresh failed 500. Extended `!combinedHasMore && hasUnfetchedTopArrival` propagation to check `activeLoadMoreTokenRef.current !== null \|\| effectiveReportLoadMoreError`, preserving `Math.max(pendingBackgroundMinPagesRef, effectiveMinPages, ...)` and `pendingBackgroundReportLoadMoreErrorRef = true` across arbitrary reconciliation chains. Also hardened `Phase 2 PR 5 R9`/`R10` E2E initial route handlers to be React StrictMode-idempotent (`init && !cursor`, verified 30/30 passes). | `SupportPage.test.tsx` (`R20 R19-01..R19-04` Part 4), Chromium E2E `Phase 2 PR 5 R20` (`r1904_chained_500`) + `R9`/`R10` 30/30 stress pass |

## Round 20 Review Closure (`REQUEST_CHANGES`: 0 P0 · 0 P1 · 2 P2 · 1 P3 → Round 21 Fixes)

All 4 original Round 19 findings (`R19-01`–`R19-04`, incl. strict-order 200 & 500 recovery), `R9`/`R10` 30/30 stress, 10 additional Vitest/Chromium account & filter isolation probes, `R2 P1-03`, `46 -> 46` calibration, `R4-02` & `R6-01` arrival streams, `R18-01`–`R18-03`, `R17-01` all 4 variants, and `R16-01`–`R1-02` passed in Round 20; Round 21 resolves all 3 remaining Round 20 items (`R20-01`–`R20-03`):

| Finding | Severity | Root Cause & Round 21 Fix (`fbfb606d`) | Regression Coverage |
|---|---|---|---|
| R20-01 | P2 | After a stale manual response recorded `unresolvedManualReconcileRef` on an exhausted 42-row snapshot, dispatching `all.visible` started an overlapping background inbox request (`effectiveReportLoadMoreError = false`) while its summary committed `43`; when that background request failed 500, the exhausted-snapshot effect had skipped while `backgroundInFlightRef` was true and `catch` had no retry ownership, leaving `rows=42, badge=43, alerts=0, retry=0`. Inherited matching `unresolvedManualReconcileRef.minPages` at background start and across chained `!combinedHasMore && hasUnfetchedTopArrival` commits, and added `getMatchingUnresolvedForFailure()` in both `catch` and `abortIfStaleBatch()` retry-exhaustion paths so a failing overlapping background refresh consumes `unresolvedManualReconcileRef` and exposes `reconcileRetryState` + `loadMoreErrorState` whenever the exhausted snapshot still needs reconciliation (while staying silent if no arrival/invalidation exists). | `SupportPage.test.tsx` (`R21 R20-01 & R20-02` Part 1), Chromium E2E `Phase 2 PR 5 R21` (`r2001_concurrent_500`) |
| R20-02 | P2 | `loadMoreInternal`'s `catch` checked historical `snapshotInvalidationSeqRef.current !== startInvalidationSeq` even after a newer successful reconciliation had already advanced `reconciledInvalidationSeqRef` and delivered all 43 rows (`#103`), causing a late obsolete manual HTTP 500 to display a misleading alert and retry button. Removed the historical `snapshotInvalidationSeqRef.current !== startInvalidationSeq` clause so `needsReconcileRetry` evaluates only outstanding unreconciled invalidation (`isSnapshotInvalidatedByUnread(latest)`), `snapshotHasUnfetchedTopArrival`, and `latestEffectivePeak > snapshotFirstPageUnreadSummary`. | `SupportPage.test.tsx` (`R21 R20-01 & R20-02` Part 2), Chromium E2E `Phase 2 PR 5 R21` (`r2002_obsolete_500`) |
| R20-03 | P3 | Replaced fixed `waitForTimeout(80)` in `Phase 2 PR 5 R20` (`r1901_late_summary`) with explicit `waitForResponse` + `response.finished()` + two animation frames before releasing independent summary #2, guaranteeing strict HTTP completion ordering. | Chromium E2E `Phase 2 PR 5 R20` (`r1901_late_summary`) |

### Round 21 Findings Closed (in `89e01ddda6f7dfb896986638351a310af28b1844`)

| Finding | Severity | Root Cause & Fix | Regression Coverage |
|---|---|---|---|
| R21-01 | P2 | `getMatchingUnresolvedForFailure()` hand-rolled a partial snapshot-needs-reconcile predicate that omitted `observedSnapshotPeakRef`, so when navbar remained at `42`, background page 1 observed `43` (`#103`), and background page 2 failed 500, unresolved manual intent lost its retry action (`rows=42, badge=42, alerts=0, retry=0`). Extracted unified `getEffectivePeakForSnapshot(snap)` and `doesSnapshotNeedTopReconcile(snap)` shared by both `loadInbox` and `loadMoreInternal` so earlier-page observed arrival peaks (`observedSnapshotPeakRef`) surface `重试同步` on page-2 failure. | `SupportPage.test.tsx` (`R22 R21-01, R21-02 & R21-03` Part 1), Chromium E2E `Phase 2 PR 5 R22` (`r2101`) |
| R21-02 | P2 | When an obsolete manual pagination request failed HTTP 500 against a newer exhausted 42-row snapshot while an overlapping `all.visible` refresh held both summary (`43`) and concurrent inbox (`500`), `loadMoreInternal`'s `catch` suppressed the obsolete error without recording latent `unresolvedManualReconcileRef`, causing the subsequent summary commit (`43`) and concurrent inbox 500 to lose retry ownership. Added `recordUnresolvedManualIntent(...)` in `loadMoreInternal`'s `catch` `else` branch (symmetric with the `try` path), preserving zero-alert suppression after clean recovery (`R20-02`) while retaining latent manual intent if the overlapping refresh proves behind and fails. | `SupportPage.test.tsx` (`R22 R21-01, R21-02 & R21-03` Part 2), Chromium E2E `Phase 2 PR 5 R22` (`r2102`) |
| R21-03 | P2 | When an explicit `重试同步` button was already visible (`reconcileRetryStateRef`) and a subsequent automatic refresh committed an incomplete intermediate exhausted snapshot (page 1 = `42`, pages 2–3 = `43`, `hasMore=false`) whose automatically chained top refresh failed HTTP 500, the intermediate commit cleared `reconcileRetryStateRef` without carrying existing retry ownership or `minPages` into the chained trailing refresh. Inherited matching `reconcileRetryStateRef` ownership and depth at background start, inside the pagination loop, across incomplete intermediate commit chaining (and already-coalesced trailing refreshes), and in the exhausted-snapshot summary effect; retry clears cleanly once reconciliation succeeds. | `SupportPage.test.tsx` (`R22 R21-01, R21-02 & R21-03` Parts 3 & 4 clean control), Chromium E2E `Phase 2 PR 5 R22` (`r2103`) |

### Round 22 Findings Closed (in `aaf5ac30ed995d85720e24736ff832f82d6f6742`)

| Finding | Severity | Root Cause & Fix | Regression Coverage |
|---|---|---|---|
| R22-01 | P2 | After a clean 43-row reconciliation already satisfied a superseded manual pagination request, the obsolete manual HTTP 500 (and its `try` 200 OK twin when `next === latest`) still unconditionally called `recordUnresolvedManualIntent(...)`, causing a later unrelated passive `all.visible` refresh (`43 -> 44`, inbox 500) to inherit ownership and surface an unsolicited alert + `重试同步` button. Added session-scoped `isSupportUnreadRefreshInFlight(expectedSessionKey)` to `appStore.ts`, gated `recordUnresolvedManualIntent(...)` in `loadMoreInternal`'s `catch` on active overlapping refresh/summary (`hasOverlappingRefresh`) and in `try` on `hasOverlappingRefresh || hasAnyUnreadDecrease(next.unreadSummary, latest.snapshotFirstPageUnreadSummary)`, and tagged overlapping-only latent intent (`overlappingOnly: true`) so it clears automatically once the overlapping refresh and summary settle without an arrival (while still surviving when bg fails before a held summary 43 commits). | `appStore.test.ts` (Part 5), `SupportPage.test.tsx` (`R23 R22-01` 4 sub-scenarios: `reject_500`, `resolve_200`, transient `overlappingOnly` cleanup, and reversed `R21-02` order control), Chromium E2E `Phase 2 PR 5 R23` (`reject_500` & `resolve_200`) |

### Round 23 Findings Closed (in `98806d4ef6590b491f95bae68bf0d1f57c44d77b` + `5a187f01799d968d556bd7464ded6b12468cb804`)

| Finding | Severity | Root Cause & Fix | Regression Coverage |
|---|---|---|---|
| R23-01 | P2 | `isSupportUnreadRefreshInFlight()` read non-reactive module variables without checking whether the in-flight summary's sequence was already superseded (`seq < supportUnreadAppliedSeq`), and `refreshSupportUnread()` cleared its in-flight scope without notifying `SupportPage` when a summary response was discarded or failed HTTP 500 — leaving transient `overlappingOnly` intent stranded to trigger retry on a later unrelated passive failure. Tracked `supportUnreadInFlightSeq` so `isSupportUnreadRefreshInFlight()` treats superseded pre-commit summaries as non-effective unless a trailing summary is queued, added reactive `supportUnreadRefreshSettledVersion` bumped in `refreshSupportUnread()` `finally` (and auth reset/cleanup) whenever no trailing summary starts, and ran `clearSettledOverlappingIntentIfIdle()` in `SupportPage`'s exhausted-snapshot `useEffect` across all non-reconciling return paths (including `commitVersion === activeInbox.snapshotCommitVersion`). Also stabilized `Phase 2 PR 5 R20` (`r1902_direct_500` & `r1903_empty_retry`) by explicitly ordering `unread-summary` before `trailing_500`/`fail_once` (`5a187f01`, verified 10/10 in Chromium). | `appStore.test.ts` (Part 5 superseded + 500 settle), `SupportPage.test.tsx` (`R24 R23-01` discarded manual-500/200 + overlapping-bg-500-then-summary-500), Chromium E2E `Phase 2 PR 5 R24` (all 3 variants) |

### Round 24 Findings Closed (in `a53d4f49a4ffaffc7e6d1af87dbf6d5d3dde59b2`)

| Finding | Severity | Root Cause & Fix | Regression Coverage |
|---|---|---|---|
| R24-01 | P2 | In the exhausted-snapshot `useEffect`, only authoritative summary increases (`unreadSummary > snapshotFirstPageUnreadSummary`) entered the deduplicated reconciliation path, while authoritative decreases (`42 -> 41`) returned early even when matching unresolved manual intent or retry ownership existed — leaving an unread-only 42-row snapshot stuck with `42/41/0/0` when an overlapping inbox failed 500 before the held summary committed `41`. Extended the `useEffect` trigger to `hasSummaryIncrease || (hasSummaryDecrease && (activeLoadMoreTokenRef.current !== null || matchesUnresolved || matchesRetry))` so late authoritative decreases with active manual/retry ownership reconcile through the exact same deduplicated path (preserving retry recovery on 500), while discarded, failed, unchanged, and passive-without-owner decreases remain silent. | `SupportPage.test.tsx` (`R25 R24-01` follow-up 500 + retry, direct follow-up success, and passive decrease control), Chromium E2E `Phase 2 PR 5 R25` (both follow-up 500 + retry and direct success) |

## Verification Ledger

### Bound to Round 25 Code SHA `a53d4f49a4ffaffc7e6d1af87dbf6d5d3dde59b2` (Node v22.23.1, npm 10.9.8, OpenSpec 2.1.0)

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check origin/develop..a53d4f49` | 0 | Clean |
| `git diff --exit-code origin/develop..a53d4f49 -- server/ src/components/support/supportLabels.ts src/utils/datetime.ts .github/` | 0 | Zero `server/` or forbidden file changes |
| `npm run check:migrations` | 0 | Migration safety passed (2/2) |
| `npm run test:architecture` | 0 | 23/23 passed (FE-01..FE-03 & static cycles) |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `eslint --max-warnings 0` on all 10 touched `src/` files + stdin check on `e2e/paid-customer-service.spec.ts` | 0 | 0 errors, 0 warnings |
| `npm run build` | 0 | `tsc -b` + `vite build` passed |
| `npm test -- --run --maxWorkers=3` (full frontend Vitest suite) | 0 | **322/322 files, 2,908/2,908 tests passed** |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 1 PR 3" --retries=0` | 0 | 1/1 passed (19.7s) |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 2 PR 5" --repeat-each=3 --retries=0` | 0 | **69/69 passed** (23 specs × 3 repeats, 0 flakes, 6.0m) |

### Bound to Round 24 Code SHA `5a187f01799d968d556bd7464ded6b12468cb804` (Historical)

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check origin/develop..5a187f01` | 0 | Clean |
| `git diff --exit-code origin/develop..5a187f01 -- server/ src/components/support/supportLabels.ts src/utils/datetime.ts .github/` | 0 | Zero `server/` or forbidden file changes |
| `npm run check:migrations` | 0 | Migration safety passed (2/2) |
| `npm run test:architecture` | 0 | 23/23 passed (FE-01..FE-03 & static cycles) |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `eslint --max-warnings 0` on all 10 touched `src/` files + stdin check on `e2e/paid-customer-service.spec.ts` | 0 | 0 errors, 0 warnings |
| `npm run build` | 0 | `tsc -b` + `vite build` passed |
| `npm test -- --run --maxWorkers=3` (full frontend Vitest suite) | 0 | **322/322 files, 2,907/2,907 tests passed** |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 1 PR 3" --retries=0` | 0 | 1/1 passed (20.4s) |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 2 PR 5" --repeat-each=3 --retries=0` | 0 | **66/66 passed** (22 specs × 3 repeats, 0 flakes, 5.9m) |

### Bound to Round 23 Code SHA `aaf5ac30ed995d85720e24736ff832f82d6f6742` (Historical)

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check origin/develop..aaf5ac30` | 0 | Clean |
| `git diff --exit-code origin/develop..aaf5ac30 -- server/ src/components/support/supportLabels.ts src/utils/datetime.ts .github/` | 0 | Zero `server/` or forbidden file changes |
| `npm run check:migrations` | 0 | Migration safety passed (2/2) |
| `npm run test:architecture` | 0 | 23/23 passed (FE-01..FE-03 & static cycles) |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `eslint --max-warnings 0` on all 10 touched `src/` files + stdin check on `e2e/paid-customer-service.spec.ts` | 0 | 0 errors, 0 warnings |
| `npm run build` | 0 | `tsc -b` + `vite build` passed |
| `npm test -- --run --maxWorkers=3` (full frontend Vitest suite) | 0 | **322/322 files, 2,906/2,906 tests passed** |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 1 PR 3" --retries=0` | 0 | 1/1 passed (19.7s) |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 2 PR 5" --repeat-each=3 --retries=0` | 0 | **63/63 passed** (21 specs × 3 repeats, 0 flakes, 5.5m) |

### Bound to Round 22 Code SHA `89e01ddda6f7dfb896986638351a310af28b1844` (Historical)

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check origin/develop..89e01ddd` | 0 | Clean |
| `git diff --exit-code origin/develop..89e01ddd -- server/ src/components/support/supportLabels.ts src/utils/datetime.ts .github/` | 0 | Zero `server/` or forbidden file changes |
| `npm run check:migrations` | 0 | Migration safety passed (2/2) |
| `npm run test:architecture` | 0 | 23/23 passed (FE-01..FE-03 & static cycles) |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `eslint --max-warnings 0` on all 10 touched `src/` files + stdin check on `e2e/paid-customer-service.spec.ts` | 0 | 0 errors, 0 warnings |
| `npm run build` | 0 | `tsc -b` + `vite build` passed |
| `npm test -- --run --maxWorkers=3` (full frontend Vitest suite) | 0 | **322/322 files, 2,905/2,905 tests passed** |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 1 PR 3" --retries=0` | 0 | 1/1 passed (19.2s) |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 2 PR 5" --repeat-each=3 --retries=0` | 0 | **60/60 passed** (20 specs × 3 repeats, 0 flakes, 5.4m) |

### Bound to Round 21 Code SHA `fbfb606da55a09fee2b8d9fa444b7a4024254865` (Historical)

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check origin/develop..fbfb606d` | 0 | Clean |
| `git diff --exit-code origin/develop..fbfb606d -- server/ src/components/support/supportLabels.ts src/utils/datetime.ts .github/` | 0 | Zero `server/` or forbidden file changes |
| `npm run check:migrations` | 0 | Migration safety passed (2/2) |
| `npm run test:architecture` | 0 | 23/23 passed (FE-01..FE-03 & static cycles) |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `eslint --max-warnings 0` on all 10 touched `src/` files + stdin check on `e2e/paid-customer-service.spec.ts` | 0 | 0 errors, 0 warnings |
| `npm run build` | 0 | `tsc -b` + `vite build` passed |
| `npm test -- --run --maxWorkers=3` (full frontend Vitest suite) | 0 | **322/322 files, 2,904/2,904 tests passed** |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 1 PR 3" --retries=0` | 0 | 1/1 passed (21.0s) |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 2 PR 5" --repeat-each=3 --retries=0` | 0 | **57/57 passed** (19 specs × 3 repeats, 0 flakes, 6.6m) |

### Bound to Round 20 Code SHA `92bf6ba9a28b8ff882b9ba18d1d6c121a5003b6a` (Historical)

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check origin/develop..92bf6ba9` | 0 | Clean |
| `git diff --exit-code origin/develop..92bf6ba9 -- server/ src/components/support/supportLabels.ts src/utils/datetime.ts .github/` | 0 | Zero `server/` or forbidden file changes |
| `npm run check:migrations` | 0 | Migration safety passed (2/2) |
| `npm run test:architecture` | 0 | 23/23 passed (FE-01..FE-03 & static cycles) |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `eslint --max-warnings 0` on all 10 touched `src/` files + stdin check on `e2e/paid-customer-service.spec.ts` | 0 | 0 errors, 0 warnings |
| `npm run build` | 0 | `tsc -b` + `vite build` passed |
| `npm test -- --run --maxWorkers=3` (full frontend Vitest suite) | 0 | **322/322 files, 2,903/2,903 tests passed** |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 1 PR 3" --retries=0` | 0 | 1/1 passed (19.9s) |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 2 PR 5" --repeat-each=3 --retries=0` | 0 | **54/54 passed** (18 specs × 3 repeats, 0 flakes, 6.0m) |

### Bound to Round 19 Code SHA `0ebe37824222dc217ecb526911ea8f0f35333bc9` (Historical)

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check origin/develop..0ebe3782` | 0 | Clean |
| `git diff --exit-code origin/develop..0ebe3782 -- server/ src/components/support/supportLabels.ts src/utils/datetime.ts .github/` | 0 | Zero `server/` or forbidden file changes |
| `npm run check:migrations` | 0 | Migration safety passed (2/2) |
| `npm run test:architecture` | 0 | 23/23 passed (FE-01..FE-03 & static cycles) |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `eslint --max-warnings 0` on all 10 touched `src/` files + stdin check on `e2e/paid-customer-service.spec.ts` | 0 | 0 errors, 0 warnings |
| `npm run build` | 0 | `tsc -b` + `vite build` passed |
| `npm test -- --run --maxWorkers=3` (full frontend Vitest suite) | 0 | **322/322 files, 2,902/2,902 tests passed** |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 1 PR 3" --retries=0` | 0 | 1/1 passed (19.8s) |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 2 PR 5" --repeat-each=3 --retries=0` | 0 | **51/51 passed** (17 specs × 3 repeats, 0 flakes, 4.7m) |

### Bound to Round 18 Code SHA `6b28b36f863fb2c6d2d753ffe82affea80245375` (Historical)

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check origin/develop..6b28b36f` | 0 | Clean |
| `git diff --exit-code origin/develop..6b28b36f -- server/ src/components/support/supportLabels.ts src/utils/datetime.ts .github/` | 0 | Zero `server/` or forbidden file changes |
| `npm run check:migrations` | 0 | Migration safety passed (2/2) |
| `npm run test:architecture` | 0 | 23/23 passed (FE-01..FE-03 & static cycles) |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `eslint --max-warnings 0` on all 10 touched `src/` files + stdin check on `e2e/paid-customer-service.spec.ts` | 0 | 0 errors, 0 warnings |
| `npm run build` | 0 | `tsc -b` + `vite build` passed |
| `npm test -- --run --maxWorkers=3` (full frontend Vitest suite) | 0 | **322/322 files, 2,901/2,901 tests passed** |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 1 PR 3" --retries=0` | 0 | 1/1 passed (19.7s) |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 2 PR 5" --repeat-each=3 --retries=0` | 0 | **48/48 passed** (16 specs × 3 repeats, 0 flakes, 4.4m) |

### Bound to Round 17 Code SHA `045f5a0cce5d5fdcbbbb1b725d2c54e0a247dddc` (Historical)

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check origin/develop..045f5a0c` | 0 | Clean |
| `git diff --exit-code origin/develop..045f5a0c -- server/ src/components/support/supportLabels.ts src/utils/datetime.ts` | 0 | Zero `server/` or forbidden file changes |
| `npm run check:migrations` | 0 | Migration safety passed (2/2) |
| `npm run test:architecture` | 0 | 23/23 passed (FE-01..FE-03 & static cycles) |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `eslint --max-warnings 0` on all 10 touched `src/` files + stdin check on `e2e/paid-customer-service.spec.ts` | 0 | 0 errors, 0 warnings |
| `npm run build` | 0 | `tsc -b` + `vite build` passed |
| `npm test -- --run --maxWorkers=3` (full frontend Vitest suite) | 0 | **322/322 files, 2,900/2,900 tests passed** |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 1 PR 3" --retries=0` | 0 | 1/1 passed (23.4s) |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 2 PR 5" --repeat-each=3 --retries=0` | 0 | **45/45 passed** (15 specs × 3 repeats, 0 flakes) |

### Bound to Round 16 Code SHA `60cf92e11f96a02acf3da0686fbaf4e275f1d6b2` (Historical)

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check origin/develop..60cf92e1` | 0 | Clean |
| `git diff --exit-code origin/develop..60cf92e1 -- server/ src/components/support/supportLabels.ts src/utils/datetime.ts` | 0 | Zero `server/` or forbidden file changes |
| `npm run check:migrations` | 0 | Migration safety passed (2/2) |
| `npm run test:architecture` | 0 | 23/23 passed (FE-01..FE-03 & static cycles) |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `eslint --max-warnings 0` on all 10 touched `src/` files + stdin check on `e2e/paid-customer-service.spec.ts` | 0 | 0 errors, 0 warnings |
| `npm run build` | 0 | `tsc -b` + `vite build` passed |
| `npm test -- --run --maxWorkers=3` (full frontend Vitest suite) | 0 | **322/322 files, 2,899/2,899 tests passed** |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 1 PR 3" --retries=0` | 0 | 1/1 passed (23.0s) |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 2 PR 5" --repeat-each=3 --retries=0` | 0 | **42/42 passed** (14 specs × 3 repeats, 0 flakes) |

### Bound to Round 15 Code SHA `be31188c2d58d3e1668b1ea2798c0c3580d6bce8` (Historical)

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check origin/develop..be31188c` | 0 | Clean |
| `git diff --exit-code origin/develop..be31188c -- server/ src/components/support/supportLabels.ts src/utils/datetime.ts` | 0 | Zero `server/` or forbidden file changes |
| `npm run check:migrations` | 0 | Migration safety passed (2/2) |
| `npm run test:architecture` | 0 | 23/23 passed (FE-01..FE-03 & static cycles) |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `eslint --max-warnings 0` on all 10 touched `src/` files + stdin check on `e2e/paid-customer-service.spec.ts` | 0 | 0 errors, 0 warnings |
| `npm run build` | 0 | `tsc -b` + `vite build` passed |
| `npm test -- --run --maxWorkers=3` (full frontend Vitest suite) | 0 | **322/322 files, 2,898/2,898 tests passed** |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 1 PR 3" --retries=0` | 0 | 1/1 passed (22.8s) |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 2 PR 5" --repeat-each=3 --retries=0` | 0 | **39/39 passed** (13 specs × 3 repeats, 0 flakes) |

### Bound to Round 14 Code SHA `c20cecf2c911a6bfba9e9560b9391d878f839af4` (Historical)

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check origin/develop..c20cecf2` | 0 | Clean |
| `git diff --exit-code origin/develop..c20cecf2 -- server/ src/components/support/supportLabels.ts src/utils/datetime.ts` | 0 | Zero `server/` or forbidden file changes |
| `npm run check:migrations` | 0 | Migration safety passed (2/2) |
| `npm run test:architecture` | 0 | 23/23 passed (FE-01..FE-03 & static cycles) |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `eslint --max-warnings 0` on all 10 touched `src/` files + stdin check on `e2e/paid-customer-service.spec.ts` | 0 | 0 errors, 0 warnings |
| `npm run build` | 0 | `tsc -b` + `vite build` passed |
| `npm test -- --run --maxWorkers=3` (full frontend Vitest suite) | 0 | **322/322 files, 2,897/2,897 tests passed** |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 1 PR 3" --retries=0` | 0 | 1/1 passed (23.4s) |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 2 PR 5" --repeat-each=3 --retries=0` | 0 | **36/36 passed** (12 specs × 3 repeats, 0 flakes) |

### Bound to Round 13 Code SHA `67a357c8f31d6e8eab733fd19f49db0e6c63a806` (Historical)

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check origin/develop..67a357c8` | 0 | Clean |
| `git diff --exit-code origin/develop..67a357c8 -- server/ src/components/support/supportLabels.ts src/utils/datetime.ts` | 0 | Zero `server/` or forbidden file changes |
| `npm run check:migrations` | 0 | Migration safety passed (2/2) |
| `npm run test:architecture` | 0 | 23/23 passed (FE-01..FE-03 & static cycles) |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `eslint --max-warnings 0` on all 10 touched `src/` files + stdin check on `e2e/paid-customer-service.spec.ts` | 0 | 0 errors, 0 warnings |
| `npm run build` | 0 | `tsc -b` + `vite build` passed |
| `npm test -- --run --maxWorkers=3` (full frontend Vitest suite) | 0 | **322/322 files, 2,896/2,896 tests passed** |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 1 PR 3" --retries=0` | 0 | 1/1 passed (23.4s) |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 2 PR 5" --repeat-each=3 --retries=0` | 0 | **33/33 passed** (11 specs × 3 repeats, 0 flakes) |

### Bound to Round 12 Code SHA `73294d36f234cd3ef5bd1296bc4e56b290b93689` (Historical)

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check origin/develop..73294d36` | 0 | Clean |
| `git diff --exit-code origin/develop..73294d36 -- server/ src/components/support/supportLabels.ts src/utils/datetime.ts` | 0 | Zero `server/` or forbidden file changes |
| `npm run check:migrations` | 0 | Migration safety passed (2/2) |
| `npm run test:architecture` | 0 | 23/23 passed (FE-01..FE-03 & static cycles) |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `eslint --max-warnings 0` on all 10 touched `src/` files + stdin check on `e2e/paid-customer-service.spec.ts` | 0 | 0 errors, 0 warnings |
| `npm run build` | 0 | `tsc -b` + `vite build` passed |
| `npm test -- --run --maxWorkers=3` (full frontend Vitest suite) | 0 | **322/322 files, 2,895/2,895 tests passed** |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 1 PR 3" --retries=0` | 0 | 1/1 passed (20.0s) |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 2 PR 5" --repeat-each=3 --retries=0` | 0 | **30/30 passed** (10 specs × 3 repeats, 0 flakes) |

### Bound to Round 11 Code SHA `46624873d0e854038b456507061feb7702a0854a` (Historical)

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check origin/develop..46624873` | 0 | Clean |
| `git diff --exit-code origin/develop..46624873 -- server/ src/components/support/supportLabels.ts src/utils/datetime.ts` | 0 | Zero `server/` or forbidden file changes |
| `npm run check:migrations` | 0 | Migration safety passed (2/2) |
| `npm run test:architecture` | 0 | 23/23 passed (FE-01..FE-03 & static cycles) |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `eslint --max-warnings 0` on all 10 touched `src/` files + stdin check on `e2e/paid-customer-service.spec.ts` | 0 | 0 errors, 0 warnings |
| `npm run build` | 0 | `tsc -b` + `vite build` passed |
| `npm test -- --run --maxWorkers=3` (full frontend Vitest suite) | 0 | **322/322 files, 2,893/2,893 tests passed** |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 1 PR 3" --retries=0` | 0 | 1/1 passed (18.5s) |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 2 PR 5 R11" --repeat-each=6 --retries=0` | 0 | **6/6 passed** (2.5–5.4s each, 0 flakes) |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 2 PR 5" --repeat-each=3 --retries=0` | 0 | **27/27 passed** (9 specs × 3 repeats, 0 flakes) |

### Bound to Round 10 Code SHA `8eefb0d2cd9eaea4b8965e239524855a09bb835b` (Historical)

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check origin/develop..8eefb0d2` | 0 | Clean |
| `git diff --exit-code origin/develop..8eefb0d2 -- server/ src/components/support/supportLabels.ts src/utils/datetime.ts` | 0 | Zero `server/` or forbidden file changes |
| `npm run check:migrations` | 0 | Migration safety passed (2/2) |
| `npm run test:architecture` | 0 | 23/23 passed (FE-01..FE-03 & static cycles) |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `eslint --max-warnings 0` on all 10 touched `src/` files + stdin check on `e2e/paid-customer-service.spec.ts` | 0 | 0 errors, 0 warnings |
| `npm run build` | 0 | `tsc -b` + `vite build` passed |
| `npm test -- --run --maxWorkers=3` (full frontend Vitest suite) | 0 | **322/322 files, 2,891/2,891 tests passed** |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 1 PR 3" --retries=0` | 0 | 1/1 passed (18.3s) |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 2 PR 5" --repeat-each=3 --retries=0` | 0 | **24/24 passed** (8 specs × 3 repeats, 0 flakes) |

### Bound to Round 9 Code SHA `d3aa01b9e68993965f09a08f6ec2b7b3c77306ff` (Historical)

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check origin/develop..d3aa01b9` | 0 | Clean |
| `git diff --exit-code origin/develop..d3aa01b9 -- server/ src/components/support/supportLabels.ts src/utils/datetime.ts` | 0 | Zero `server/` or forbidden file changes |
| `npm run check:migrations` | 0 | Migration safety passed (2/2) |
| `npm run test:architecture` | 0 | 23/23 passed (FE-01..FE-03 & static cycles) |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `eslint --max-warnings 0` on all 10 touched `src/` files + stdin check on `e2e/paid-customer-service.spec.ts` | 0 | 0 errors, 0 warnings |
| `npm run build` | 0 | `tsc -b` + `vite build` passed |
| `npm test -- --run --maxWorkers=3` (full frontend Vitest suite) | 0 | **322/322 files, 2,889/2,889 tests passed** |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 1 PR 3" --retries=0` | 0 | 1/1 passed (18.5s) |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 2 PR 5" --repeat-each=3 --retries=0` | 0 | **21/21 passed** (7 specs × 3 repeats, 0 flakes) |

### Bound to Round 8 Code SHA `719f797f9020f15018204e40cbfc84d081de262d` (Historical)

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check origin/develop..719f797f` | 0 | Clean |
| `git diff --exit-code origin/develop..719f797f -- server/ src/components/support/supportLabels.ts src/utils/datetime.ts` | 0 | Zero `server/` or forbidden file changes |
| `npm run check:migrations` | 0 | Migration safety passed (2/2) |
| `npm run test:architecture` | 0 | 23/23 passed (FE-01..FE-03 & static cycles) |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `eslint --max-warnings 0` on all 10 touched `src/` files + stdin check on `e2e/paid-customer-service.spec.ts` | 0 | 0 errors, 0 warnings |
| `npm run build` | 0 | `tsc -b` + `vite build` passed |
| `npm test -- --run --maxWorkers=3` (full frontend Vitest suite) | 0 | **322/322 files, 2,887/2,887 tests passed** |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 1 PR 3" --retries=0` | 0 | 1/1 passed (18.5s) |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 2 PR 5" --repeat-each=3 --retries=0` | 0 | **18/18 passed** (6 specs × 3 repeats, 0 flakes) |

### Bound to Round 7 Code SHA `b7f1f3837316e551c1e5d68f933899e8ce515486` (Historical)

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check origin/develop..b7f1f383` | 0 | Clean |
| `git diff --exit-code origin/develop..b7f1f383 -- server/ src/components/support/supportLabels.ts src/utils/datetime.ts` | 0 | Zero `server/` or forbidden file changes |
| `npm run check:migrations` | 0 | Migration safety passed (2/2) |
| `npm run test:architecture` | 0 | 23/23 passed (FE-01..FE-03 & static cycles) |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `eslint --max-warnings 0` on all 10 touched `src/` files + stdin check on `e2e/paid-customer-service.spec.ts` | 0 | 0 errors, 0 warnings |
| `npm run build` | 0 | `tsc -b` + `vite build` passed |
| `npm test -- --run` (full frontend Vitest suite) | 0 | **322/322 files, 2,885/2,885 tests passed** |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 1 PR 3" --retries=0` | 0 | 1/1 passed (13.2s) |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 2 PR 5" --repeat-each=3 --retries=0` | 0 | **15/15 passed** (5 specs × 3 repeats, 0 flakes) |

### Bound to Round 6 Code SHA `525d69e843cdf86dd3eeebe0160f78decae96b5a` (Historical)

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check origin/develop..525d69e8` | 0 | Clean |
| `git diff --exit-code origin/develop..525d69e8 -- server/ src/components/support/supportLabels.ts src/utils/datetime.ts` | 0 | Zero `server/` or forbidden file changes |
| `npm run check:migrations` | 0 | Migration safety passed (2/2) |
| `npm run test:architecture` | 0 | 23/23 passed (FE-01..FE-03 & static cycles) |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `eslint --max-warnings 0` on all 10 touched `src/` files + stdin check on `e2e/paid-customer-service.spec.ts` | 0 | 0 errors, 0 warnings |
| `npm run build` | 0 | `tsc -b` + `vite build` passed |
| `npm test -- --run` (full frontend Vitest suite) | 0 | **322/322 files, 2,884/2,884 tests passed** |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 1 PR 3" --retries=0` | 0 | 1/1 passed (13.1s) |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 2 PR 5" --repeat-each=3 --retries=0` | 0 | **12/12 passed** (4 specs × 3 repeats, 0 flakes) |

### Bound to Round 5 Code SHA `f2247f4a139f052361e0d1317c8eb205ad904789` (Historical)

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check origin/develop..f2247f4a` | 0 | Clean |
| `git diff --exit-code origin/develop..f2247f4a -- server/ src/components/support/supportLabels.ts src/utils/datetime.ts` | 0 | Zero `server/` or forbidden file changes |
| `npm run check:migrations` | 0 | Migration safety passed (2/2) |
| `npm run test:architecture` | 0 | 23/23 passed (FE-01..FE-03 & static cycles) |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `eslint --max-warnings 0` on all 10 touched `src/` files + stdin check on `e2e/paid-customer-service.spec.ts` | 0 | 0 errors, 0 warnings |
| `npm run build` | 0 | `tsc -b` + `vite build` passed |
| `npm test -- --run` (full frontend Vitest suite) | 0 | **322/322 files, 2,883/2,883 tests passed** |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 1 PR 3" --retries=0` | 0 | 1/1 passed (14.2s) |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 2 PR 5" --repeat-each=3 --retries=0` | 0 | **12/12 passed** (4 specs × 3 repeats, 0 flakes) |

### Bound to Round 4 Code SHA `8bf003a52c5da2831152742d80ab6971937d98d3` (Historical)

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check origin/develop..8bf003a5` | 0 | Clean |
| `git diff --exit-code origin/develop..8bf003a5 -- server/ src/components/support/supportLabels.ts src/utils/datetime.ts` | 0 | Zero `server/` or forbidden file changes |
| `npm run check:migrations` | 0 | Migration safety passed (2/2) |
| `npm run test:architecture` | 0 | 23/23 passed (FE-01..FE-03 & static cycles) |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `eslint --max-warnings 0` on all 10 touched `src/` files + stdin check on `e2e/paid-customer-service.spec.ts` | 0 | 0 errors, 0 warnings |
| `npm run build` | 0 | `tsc -b` + `vite build` passed |
| `npm test -- --run` (full frontend Vitest suite) | 0 | **322/322 files, 2,882/2,882 tests passed** |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 1 PR 3" --retries=0` | 0 | 1/1 passed (13.2s) |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 2 PR 5" --repeat-each=3 --retries=0` | 0 | **9/9 passed** (3 specs × 3 repeats, 0 flakes) |

### Bound to Round 3 Code SHA `3b7e44ab539565750957705d3ae6d05b71ff4cfe` (Historical)

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check origin/develop..3b7e44ab` | 0 | Clean |
| `git diff --exit-code origin/develop..3b7e44ab -- server/ src/components/support/supportLabels.ts src/utils/datetime.ts` | 0 | Zero `server/` or forbidden file changes |
| `npm run check:migrations` | 0 | Migration safety passed (2/2) |
| `npm run test:architecture` | 0 | 23/23 passed (FE-01..FE-03 & static cycles) |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `eslint --max-warnings 0` on all 10 touched `src/` files + stdin check on `e2e/paid-customer-service.spec.ts` | 0 | 0 errors, 0 warnings |
| `npm run build` | 0 | `tsc -b` + `vite build` passed |
| `npm test -- --run` (full frontend Vitest suite) | 0 | **322/322 files, 2,879/2,879 tests passed** |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 1 PR 3" --retries=0` | 0 | 1/1 passed (13.6s) |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 2 PR 5" --repeat-each=6 --retries=0` | 0 | **12/12 passed** (2 specs × 6 repeats, 0 flakes) |

### Bound to Round 2 Code SHA `55096941b3a9e55cf475ae27e7388e0e5a856a6a` (Historical)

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
