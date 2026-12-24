# Handoff — Phase 1 · PR 3: Customer Service Read Receipts & IM List UI

- **Change**: `openspec/changes/add-cs-read-receipts-and-im-inbox`
- **Branch**: `feat/cs-read-receipts-and-im-list-ui`
- **Base (`origin/develop`)**: `ee06f674990bbae8df67f38e37f7461d789541b4` (includes merged PR #512 & PR #514)
- **Round 1 Snapshot**: `88e51a31c5fdc1a995797525c1919b1988e5852e` (code `a4734fad057706075af46a6ceb4b6c2b473f5c53`)
- **Round 2 Snapshot**: `e9295bb5cdac28deabbb5bf480351e7c66b147fc` (code `3ad247aa556e6d6bac27b9e0b2c15e972c6d140c`)
- **Round 3 Snapshot**: `85e1ceee2e0bfff9fd521c9af895352c63772326` (code `283338a684b1ba96b58650b6f821ae3c673506a4`)
- **Round 4 Snapshot**: `c7112e4c17ea38f4bbe10261fe290f563daaa479` (code `1245a2a280fbec47a7e5cc6a8cefc992bb48fc13`)
- **Verified Round 5 Code Commit SHA**: `b9623154354aeadd13265b6294d4badccdf866a9`
- **Status**: Ready for Round 5 independent review (`Astra`)

## Prior Milestone Terminal Records (PR 1–2 of 6)
- **PR #512 (`feat/cs-read-receipts-foundation`)**: Squash-merged to `develop` at `19615daebb78c4b23ef6fe2dfbe58fd595ead298` (Astra R3 APPROVE, CI 21/21 green).
- **PR #514 (`feat/cs-im-list-backend`)**: Squash-merged to `develop` at `ee06f674990bbae8df67f38e37f7461d789541b4` (Astra R3 APPROVE on PG 14 & PG 16, CI 22/22 green including all Playwright E2E suites).

## Scope Summary (PR 3 of 6)

Implements `tasks.md` items `3.1`–`3.3` (Phase 1 Read Receipts & IM List UI — pure frontend + E2E, zero `server/` or DB migration changes):

1. **Shared 2D Real-Visibility + ~800ms Dwell Gate (`tasks.md` 3.1)**:
   - `src/utils/viewportVisibility.ts`: 3-state `getElement2DVisibilityState` (`'visible' | 'occluded' | 'outside'`) + `isElementActuallyVisibleIn2D`, enforcing CSS visibility, `visualViewport` + CSS Positioned Layout containing-block-aware dual-axis overflow/`contain: paint` clipping (`getContainingBlockAncestor` + `establishesFixedContainingBlock`), minimum visible area threshold, interactive top-layer hit-test (`document.elementsFromPoint` / `elementFromPoint`), AND CSS 2.2 Appendix E stacking-order detection for visually opaque `pointer-events: none` overlays painted above the message bubble (without falsely flagging transparent wrappers or backdrops painted below the sheet). Reused by `PreSalesChatPanel.tsx`.
   - `src/hooks/useMerchantReadReceiptDwell.ts`: per-message continuous visibility tracking (~800ms dwell, 200ms mid-dwell occlusion re-verify, 250ms bounded recovery polling strictly while an uncommitted geometrically visible candidate is `'occluded'`), immediate cancellation on tab hide, scroll-away, dialog/overlay occlusion, `receiptEffectiveAt === null` kill-switch off, or conversation/account/shop switch; monotonic highest-ID commit, retryable backoff (`3000ms`), and persistent `haltedRef` stop on `401`/`403`/`404` for the active `scopeKey`.
   - `src/api/preSales.ts` (`markMerchantPreSalesRead`) & `src/api/merchantSupport.ts` (`markMemberTicketRead`): additive optional `{ publicReceiptMessageId?: number }` third parameter; buyer and admin `/read` APIs remain strictly unchanged.
   - `src/components/merchant/MerchantPreSalesSheet.tsx` & `src/pages/MerchantSupportPage.tsx` (`ConversationSheet` + workbench):
     - Personal `/read` stays decoupled (`lastReadMessageId` only on open/sync) and shares `handleTerminalAccessError` with public receipt commits and detail loaders/mutations so `401`/`403`/`404` on personal `/read` immediately evicts the sheet and halts dwell before any `publicReceiptMessageId` can fire.
     - Re-authorization boundary after `404`: once evicted to `notFound`, `detail` is cleared (stopping degraded polling and dwell completely); only if a subsequent explicit sync/retry GET returns `200` (server re-authorizing access) does the fresh detail snapshot re-mount and resume read tracking.
     - Workbench lists, errors, unread badges, CS status summary, assignable members (`membersState` with dedicated `membersRequestRef`), and both sheets enforce render-time `sessionKey` + `merchantId` isolation; switching shops within the same login session atomically deletes both `ticket` and `preSales` query params in a single `setParams` update, applies a synchronous `staleSheetGuard` so zero extra Shop-1 detail GET fires during router transition, keys `<ConversationSheet>` / `<MerchantPreSalesSheet>` / `<StaffSheet>` distinctly per `(prefix, sessionKey, merchantId)`, and clears all Shop-1 state.
     - Both sheets separate config-level `receiptEffectiveAt` sequence gating (`lastReceiptConfigSeqRef`) from business header freshness (`isMutation` + `maxMessageId` / `lastActivityAt`) so delayed earlier `claim` responses cannot re-enable a turned-off `receiptEffectiveAt: null` gate while still applying successful `claimedBy` / `receptionStatus` updates.
2. **Buyer Single Latest `商家已读` Watermark (`tasks.md` 3.2)**:
   - `src/components/support/readReceipt.ts`: `findLatestReadWatermarkMessageId` selects strictly the single latest eligible buyer human message with `id <= peerReadReceipt.lastReadMessageId`.
   - `src/components/preSales/PreSalesChatPanel.tsx` & `src/pages/SupportTicketPage.tsx` (`src/components/support/TicketThread.tsx`): render at most ONE `商家已读` label (`data-testid="cs-read-receipt-watermark"`), never rendering `未读`, `✓✓`, read timestamps, or staff identities; platform tickets (`channel === 'platform'`) never render watermarks. `SupportTicketPage.tsx` evaluates actual business progress (`maxMessageId` / `lastVisibleActivityAt`) before request-start order ties and writes all snapshots via synchronous `latestSnapshotRef` + functional `commitTicketSnapshot`.
3. **Compact 2-Line IM Message List Rows on `/support` (`tasks.md` 3.3)**:
   - `src/components/support/imListFormatters.ts`: Asia/Shanghai relative timestamp formatter (`HH:mm` / `昨天` / `周X` / `M月D日` / `YYYY/M/D`, separate from untouched global `formatTime`), unread pill clamp (`1–99`/`99+`), and single priority status prefix (`已关闭` > `已介入` > `待确认` > `等待人工`).
   - `src/components/support/ConversationAvatar.tsx`: deterministic shop-initial brand avatar (Unicode-safe, theme-verified tokens, zero Tailwind `var()/opacity` modifiers) with optional `merchantAvatarUrl` image slot + `onError` fallback, plus platform `Headset` icon variant.
   - `src/components/support/ImConversationRow.tsx` & `src/pages/SupportPage.tsx`: default status filter `'all'` (`全部` / `进行中` / `已关闭`), compact 2-line rows using `lastVisibleActivityAt ?? lastActivityAt`, single-line `lastMessage` preview with max 1 status prefix, mutually exclusive unread pill vs subtle `已读` cue (merchant channels only when `unreadCount === 0 && readByCounterparty === true`), and render-time `sessionKey` gating.

## Review Finding Closure History

### Round 1–3 Findings Verified Closed (`88e51a31..c7112e4c`)
- R1 same-page account switch, post-404 scroll re-submit, delayed reply watermark rollback, E2E dialog timing race.
- R2 `P1-01` (buyer `/support` Commit #1 `Profiler` isolation), `P1-02` (personal `/read` 401/403/404 immediate eviction & dwell stop), `P1-03` (after-sales business-progress priority), `P1-04` (same-batch `act()` merge), `P2-01` (delayed claim cannot re-enable turned-off `receiptEffectiveAt`), `P2-02` (plain DOM overlay removal auto-recovery).
- R3 `R3-P0` (atomic `clearOpenSheets` + `staleSheetGuard` + unique keys + scoped `membersState`), `R3-P2` (delayed claim updates reception status on both channels while keeping `receiptEffectiveAt: null`), `R3-P3` (handoff ledger alignment) — verified closed by Astra Round 4 (`c7112e4c`).

### Round 4 Findings Closed (`c7112e4c..b9623154`)

| Finding | Severity | Fix Summary | Regression Coverage |
|---|---|---|---|
| `R4-P1-01`: `position: fixed` opaque `pointer-events: none` cover nested inside a non-transformed `height: 0; overflow: hidden` wrapper was erroneously clipped to `null` by `getClipped2DVisibleBounds` and bypassed occlusion checks | P1 | Updated `getClipped2DVisibleBounds` in `src/utils/viewportVisibility.ts` to walk the true CSS Positioned Layout Level 3 containing-block chain (`getContainingBlockAncestor` + `establishesFixedContainingBlock`, plus `contain: paint/strict/content` and `overflow` shorthand support): `position: fixed` only clips against ancestors that establish a fixed containing block (`transform`/`perspective`/`filter`/`backdrop-filter`/`contain`/`will-change`/`container-type`), and `position: absolute` only clips against its nearest positioned or fixed-CB ancestor. | `src/hooks/useMerchantReadReceiptDwell.test.tsx` (`R4-P1` unit test covering non-transformed 0-height `overflow: hidden` blocking AND `transform: translateZ(0)` fixed-CB clipping positive control) + `e2e/paid-customer-service.spec.ts` (real Chromium control-variable test covering direct `pointer-events: auto`, direct `pointer-events: none`, AND `height:0;overflow:hidden` nested fixed `pointer-events: none` followed by removal without scroll) |
| `R4-P2-01`: `listAssignableMembers()` shared `detailRequestRef` in `stillCurrent()`, so a `cs.merchant` background incremental detail sync invalidated an in-flight assignable-members response and left the assignee dropdown stuck on `未分派` | P2 | Added dedicated `membersRequestRef` in `ConversationSheet` (`src/pages/MerchantSupportPage.tsx`), bumped on scope change, unmount, terminal 401/403/404, `!ticketNo`, and foreground detail load — NOT on background incremental detail syncs — while keeping `accessGenRef`, `openGenRef`, `activeTicketNoRef`, `activeMerchantIdRef`, and `sessionKey` checks intact. | `src/pages/MerchantSupportPage.test.tsx` (`R4-P2` test reproducing same-shop Ticket A -> Ticket B switch with `cs.merchant` `afterMessageId: 702` background sync while Ticket B's `listAssignableMembers` is pending, confirming `SHOP1-MEMBER` populates cleanly) |

## Verification Ledger

### Bound to Round 5 Code SHA `b9623154354aeadd13265b6294d4badccdf866a9` (Node v22.23.1, npm 10.9.8)

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check ee06f674..b9623154` | 0 | Clean |
| `git diff --exit-code ee06f674..b9623154 -- server/` | 0 | Zero `server/` changes |
| `npm run test:architecture` | 0 | 23/23 passed (FE-01..FE-03 & static cycles) |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `npm run check:migrations` | 0 | Migration safety passed |
| `npx eslint --max-warnings 0 <all 21 touched src/ files>` | 0 | 0 errors, 0 warnings |
| `npm run build` | 0 | `tsc -b` + `vite build` passed |
| `npm test -- --run` (full frontend test suite) | 0 | 321/321 files, 2,857/2,857 tests passed |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 1 PR 3" --repeat-each=3 --retries=0` | 0 | 3/3 passed (47.9s; covers `pointer-events: auto`, `pointer-events: none`, and `height:0;overflow:hidden` nested fixed `pointer-events: none` + removal without scroll) |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "mobile full-screen pre-sales chat\|mobile chat composer" --retries=0` | 0 | 2/2 passed (50.1s) |

### Not Run Locally (Deferred to GitHub Actions CI)
- Backend integration test shards (zero `server/` files modified in PR 3).
- Full Playwright E2E suite across unrelated specs, Firefox/WebKit, and GitHub Actions `CI OK` / CodeQL (PR 3 will carry the `run-e2e` label).
