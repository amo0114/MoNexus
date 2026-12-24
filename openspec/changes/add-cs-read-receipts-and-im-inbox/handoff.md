# Handoff — Phase 1 · PR 3: Customer Service Read Receipts & IM List UI

- **Change**: `openspec/changes/add-cs-read-receipts-and-im-inbox`
- **Branch**: `feat/cs-read-receipts-and-im-list-ui`
- **Base (`origin/develop`)**: `ee06f674990bbae8df67f38e37f7461d789541b4` (includes merged PR #512 & PR #514)
- **Round 1 Snapshot**: `88e51a31c5fdc1a995797525c1919b1988e5852e` (code `a4734fad057706075af46a6ceb4b6c2b473f5c53`)
- **Round 2 Snapshot**: `e9295bb5cdac28deabbb5bf480351e7c66b147fc` (code `3ad247aa556e6d6bac27b9e0b2c15e972c6d140c`)
- **Verified Round 3 Code Commit SHA**: `283338a684b1ba96b58650b6f821ae3c673506a4`
- **Status**: Ready for Round 3 independent review (`Astra`)

## Prior Milestone Terminal Records (PR 1–2 of 6)
- **PR #512 (`feat/cs-read-receipts-foundation`)**: Squash-merged to `develop` at `19615daebb78c4b23ef6fe2dfbe58fd595ead298` (Astra R3 APPROVE, CI 21/21 green).
- **PR #514 (`feat/cs-im-list-backend`)**: Squash-merged to `develop` at `ee06f674990bbae8df67f38e37f7461d789541b4` (Astra R3 APPROVE on PG 14 & PG 16, CI 22/22 green including all Playwright E2E suites).

## Scope Summary (PR 3 of 6)

Implements `tasks.md` items `3.1`–`3.3` (Phase 1 Read Receipts & IM List UI — pure frontend + E2E, zero `server/` or DB migration changes):

1. **Shared 2D Real-Visibility + ~800ms Dwell Gate (`tasks.md` 3.1)**:
   - `src/utils/viewportVisibility.ts`: 3-state `getElement2DVisibilityState` (`'visible' | 'occluded' | 'outside'`) + `isElementActuallyVisibleIn2D`, enforcing CSS visibility, `visualViewport` + CSS Overflow Module Level 3 dual-axis clipping, minimum visible area threshold, and top-layer hit-test (`document.elementsFromPoint` / `elementFromPoint`). Reused by `PreSalesChatPanel.tsx`.
   - `src/hooks/useMerchantReadReceiptDwell.ts`: per-message continuous visibility tracking (~800ms dwell, 200ms mid-dwell occlusion re-verify, 250ms bounded recovery polling ONLY while a geometrically visible candidate is occluded by a plain DOM overlay), immediate cancellation on tab hide, scroll-away, dialog/overlay occlusion, `receiptEffectiveAt === null` kill-switch off, or conversation/account/shop switch; monotonic highest-ID commit, retryable backoff (`3000ms`), and persistent `haltedRef` stop on `401`/`403`/`404` for the active `scopeKey`.
   - `src/api/preSales.ts` (`markMerchantPreSalesRead`) & `src/api/merchantSupport.ts` (`markMemberTicketRead`): additive optional `{ publicReceiptMessageId?: number }` third parameter; buyer and admin `/read` APIs remain strictly unchanged.
   - `src/components/merchant/MerchantPreSalesSheet.tsx` & `src/pages/MerchantSupportPage.tsx` (`ConversationSheet` + workbench):
     - Personal `/read` stays decoupled (`lastReadMessageId` only on open/sync), and shares `handleTerminalAccessError` with public receipt commits and detail fetches/mutations so `401`/`403`/`404` on personal `/read` immediately evicts the sheet and halts dwell before any `publicReceiptMessageId` can fire.
     - Re-authorization boundary after `404`: once evicted to `notFound`, `detail` is cleared (stopping degraded polling and dwell completely); only if a subsequent explicit sync/retry GET returns `200` (server re-authorizing access) does the fresh detail snapshot re-mount and resume read tracking.
     - Both workbench lists/errors/unread/CS summary and both sheets enforce render-time `sessionKey` + `merchantId` isolation, synchronously bumping generation counters and clearing prior shop data if `/self` changes `merchantId` within the same login session.
     - Both sheets use unified `fetchSeqRef` + `lastReceiptConfigSeqRef` + `latestSnapshotRef` + functional `commitDetailSnapshot`/`commitTicketSnapshot` so delayed earlier mutation responses cannot re-enable a turned-off `receiptEffectiveAt: null` gate.
2. **Buyer Single Latest `商家已读` Watermark (`tasks.md` 3.2)**:
   - `src/components/support/readReceipt.ts`: `findLatestReadWatermarkMessageId` selects strictly the single latest eligible buyer human message with `id <= peerReadReceipt.lastReadMessageId`.
   - `src/components/preSales/PreSalesChatPanel.tsx` & `src/pages/SupportTicketPage.tsx` (`src/components/support/TicketThread.tsx`): render at most ONE `商家已读` label (`data-testid="cs-read-receipt-watermark"`), never rendering `未读`, `✓✓`, read timestamps, or staff identities; platform tickets (`channel === 'platform'`) never render watermarks. `SupportTicketPage.tsx` evaluates actual business progress (`maxMessageId` / `lastVisibleActivityAt`) before request-start order ties and writes all snapshots via synchronous `latestSnapshotRef` + functional `commitTicketSnapshot` so same-batch `load` + `reply` never drops messages or rolls watermarks backwards.
3. **Compact 2-Line IM Message List Rows on `/support` (`tasks.md` 3.3)**:
   - `src/components/support/imListFormatters.ts`: Asia/Shanghai relative timestamp formatter (`HH:mm` / `昨天` / `周X` / `M月D日` / `YYYY/M/D`, separate from untouched global `formatTime`), unread pill clamp (`1–99`/`99+`), and single priority status prefix (`已关闭` > `已介入` > `待确认` > `等待人工`).
   - `src/components/support/ConversationAvatar.tsx`: deterministic shop-initial brand avatar (Unicode-safe, theme-verified tokens, zero Tailwind `var()/opacity` modifiers) with optional `merchantAvatarUrl` image slot + `onError` fallback, plus platform `Headset` icon variant.
   - `src/components/support/ImConversationRow.tsx` & `src/pages/SupportPage.tsx`: default status filter `'all'` (`全部` / `进行中` / `已关闭`), compact 2-line rows using `lastVisibleActivityAt ?? lastActivityAt`, single-line `lastMessage` preview with max 1 status prefix, mutually exclusive unread pill vs subtle `已读` cue (merchant channels only when `unreadCount === 0 && readByCounterparty === true`), and render-time `sessionKey` gating so even React Commit #1 on account switch leaks zero prior-account titles or message previews.

## Review Finding Closure History

### Round 1 Findings Closed (`88e51a31..3ad247aa`)
- Same-page different-session account switch on `/merchant-support` kept prior ticket visible and sent receipt -> tagged state with `sessionKey` + synchronous wipe (`MerchantSupportPage.test.tsx`).
- Post-404 scrolling/re-rendering re-submitted `/read` -> added `haltedRef` per `scopeKey` + 404 eviction (`useMerchantReadReceiptDwell.test.tsx`, `MerchantSupportPage.test.tsx`).
- Late earlier-started after-sales reply rolled watermark backwards (`#202 -> #201`) -> monotonic `mergeRequesterTicket` + unified `fetchSeqRef` (`SupportTicketPage.test.tsx`).
- E2E dialog occlusion timing race -> positioned eligible buyer message off-screen at thread top before opening `ConfirmDialog` (`e2e/paid-customer-service.spec.ts`).

### Round 2 Findings Closed (`e9295bb5..283338a6`)

| Finding | Severity | Fix Summary | Regression Coverage |
|---|---|---|---|
| `P0-01` Same-session shop switch (`merchantId` 1 -> 2 via `cs.merchant` `/self`) kept Shop 1 rows, unread badges, and CS summary visible on Shop 2 workbench while Shop 2 fetches were pending | P0 | Tagged `dataState`, `errorState`, `preSalesDataState`, `preSalesErrorState`, `unreadState`, and `csSummaryState` with both `sessionKey` and `merchantId`; added render-time `state.merchantId === self.merchantId` gates, keyed `<StaffSheet>` by session+merchant, checked `selfRef.current?.merchantId === reqMerchantId` in all list/summary loaders, and synchronously bumped all generation refs + cleared all shop state/drawers when `loadSelf` detects `merchantId` change (`src/pages/MerchantSupportPage.tsx`). | `src/pages/MerchantSupportPage.test.tsx` (`P0-01` test verifying heading switches to `SHOP-2` while `SHOP1-SECRET-BUYER`, unread, CS summary vanish immediately and late Shop 1 list response is discarded) |
| `P1-01` Buyer `/support` Commit #1 on account switch still rendered prior account's `lastMessage.preview` before `useEffect` cleared state | P1 | Tagged `ticketState`, `preSalesState`, and `errorState` with `sessionKey` and added render-time `sessionKey === currentSessionKey` gating (`src/pages/SupportPage.tsx`). | `src/pages/SupportPage.test.tsx` (`P1-01` `React.Profiler` test asserting every commit from Commit #1 onward contains zero prior-account titles/previews on both tabs) |
| `P1-02` Personal `/read` returning `404` (or `403`/`401`) on pre-sales/after-sales sheets kept sheet open and allowed `publicReceiptMessageId` to fire after 800ms | P1 | Extracted shared `handleTerminalAccessError` called by both personal `reportReadIfVisible` and `commitPublicReceipt` (as well as detail loaders/mutations) in `MerchantSupportPage.tsx` and `MerchantPreSalesSheet.tsx`; `404` immediately evicts to `notFound` and clears `detail`, cancelling dwell; `403` evicts via `onAccessDenied`. | `src/pages/MerchantSupportPage.test.tsx` (`P1-02` test on both after-sales & pre-sales sheets confirming 0 `publicReceiptMessageId` calls after personal `/read` 404) |
| `P1-03` After-sales `headerSupersededByOrder` overrode a fresher reply (`status: open`, `#202`, `peerReadReceipt: null`) when a later-started stale incremental GET returned `status: resolved` first | P1 | Updated `mergeRequesterTicket` in `src/pages/SupportTicketPage.tsx` to evaluate actual business progress (`incomingMaxId > prevMaxId || incomingActivityMs > prevActivityMs`) before falling back to `headerSupersededByOrder` on equal-progress ties. | `src/pages/SupportTicketPage.test.tsx` (`P1-03` test verifying `#202` appears, `"问题已解决"` disappears, and `"商家已读"` disappears) |
| `P1-04` After-sales `reply()` and earlier empty incremental `load()` settling inside the same React `act()` batch dropped `#203` and reverted watermark `#202 -> #201` | P1 | Unified all snapshot writes (`load`, `reply`, `act`) in `src/pages/SupportTicketPage.tsx` through synchronous `latestSnapshotRef` + functional `commitTicketSnapshot`. | `src/pages/SupportTicketPage.test.tsx` (`P1-04` same-`act()` batch test asserting all 3 messages `#201..#203` survive and watermark remains on `#202`) |
| `P2-01` Delayed merchant `claim`/mutation response carrying stale non-null `receiptEffectiveAt` re-enabled dwell after a newer `cs.merchant` sync observed `receiptEffectiveAt: null` | P2 | Added unified `fetchSeqRef`, `lastCommittedFetchSeqRef`, `lastReceiptConfigSeqRef`, `latestSnapshotRef`, and functional `commitDetailSnapshot`/`commitTicketSnapshot` (`mergeMerchantPreSalesDetail` & `mergeMemberTicket`) in `MerchantPreSalesSheet.tsx` and `MerchantSupportPage.tsx` so earlier-started responses never overwrite a newer `receiptEffectiveAt`. | `src/pages/MerchantSupportPage.test.tsx` (`P2-01` test covering delayed `claim` on both after-sales & pre-sales sheets) |
| `P2-02` Removing a plain DOM overlay without scrolling left geometrically visible candidates stalled with no dwell re-check scheduled | P2 | Split `src/utils/viewportVisibility.ts` into 3-state `getElement2DVisibilityState` (`'visible' | 'occluded' | 'outside'`) and scheduled bounded `250ms` recovery polling in `src/hooks/useMerchantReadReceiptDwell.ts` strictly while an uncommitted geometrically visible candidate is `'occluded'`. | `src/hooks/useMerchantReadReceiptDwell.test.tsx` (`P2-02` unit test) + `e2e/paid-customer-service.spec.ts` (real Chromium injected fixed opaque `<div>` overlay removed without scroll) |

## Verification Ledger

### Bound to Round 3 Code SHA `283338a684b1ba96b58650b6f821ae3c673506a4` (Node v22.23.1, npm 10.9.8)

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check ee06f674..283338a6` | 0 | Clean |
| `git diff --exit-code ee06f674..283338a6 -- server/` | 0 | Zero `server/` changes |
| `npm run test:architecture` | 0 | 23/23 passed (FE-01..FE-03 & static cycles) |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `npm run check:migrations` | 0 | Migration safety passed |
| `npx eslint --max-warnings 0 <all 21 touched src/ files>` | 0 | 0 errors, 0 warnings |
| `npm run build` | 0 | `tsc -b` + `vite build` passed |
| `npm test -- --run` (full frontend test suite) | 0 | 321/321 files, 2854/2854 tests passed |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 1 PR 3" --repeat-each=3 --retries=0` | 0 | 3/3 passed (41.7s, includes real Chromium plain DOM overlay recovery) |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "mobile full-screen pre-sales chat\|mobile chat composer" --retries=0` | 0 | 2/2 passed (49.7s) |

### Not Run Locally (Deferred to GitHub Actions CI)
- Backend integration test shards (zero `server/` files modified in PR 3).
- Full Playwright E2E suite across unrelated specs and GitHub Actions `CI OK` / CodeQL (PR 3 will carry the `run-e2e` label).
