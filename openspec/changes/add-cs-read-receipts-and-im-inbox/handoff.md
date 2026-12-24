# Handoff — Phase 1 · PR 3: Customer Service Read Receipts & IM List UI

- **Change**: `openspec/changes/add-cs-read-receipts-and-im-inbox`
- **Branch**: `feat/cs-read-receipts-and-im-list-ui`
- **Base (`origin/develop`)**: `ee06f674990bbae8df67f38e37f7461d789541b4` (includes merged PR #512 & PR #514)
- **Round 1 Snapshot**: `88e51a31c5fdc1a995797525c1919b1988e5852e` (code `a4734fad057706075af46a6ceb4b6c2b473f5c53`)
- **Round 2 Snapshot**: `e9295bb5cdac28deabbb5bf480351e7c66b147fc` (code `3ad247aa556e6d6bac27b9e0b2c15e972c6d140c`)
- **Round 3 Snapshot**: `85e1ceee2e0bfff9fd521c9af895352c63772326` (code `283338a684b1ba96b58650b6f821ae3c673506a4`)
- **Round 4 Snapshot**: `c7112e4c17ea38f4bbe10261fe290f563daaa479` (code `1245a2a280fbec47a7e5cc6a8cefc992bb48fc13`)
- **Round 5 Snapshot**: `449daf3ac611b9111ec4d369e5e23609d4f9fdad` (code `b9623154354aeadd13265b6294d4badccdf866a9`)
- **Round 6 Snapshot**: `e36c0a11e6c3996d866d06c43e880a9142c9aa7a` (code `0a4bca04ff04cba8c25ac1c3d93bcee81b9cfcf1`)
- **Verified Round 7 Code Commit SHA**: `f936276e65bcb64960d5a42988f5b2735aac1f69`
- **Status**: Ready for Round 7 independent review (`Astra`)

## Prior Milestone Terminal Records (PR 1–2 of 6)
- **PR #512 (`feat/cs-read-receipts-foundation`)**: Squash-merged to `develop` at `19615daebb78c4b23ef6fe2dfbe58fd595ead298` (Astra R3 APPROVE, CI 21/21 green).
- **PR #514 (`feat/cs-im-list-backend`)**: Squash-merged to `develop` at `ee06f674990bbae8df67f38e37f7461d789541b4` (Astra R3 APPROVE on PG 14 & PG 16, CI 22/22 green including all Playwright E2E suites).

## Scope Summary (PR 3 of 6)

Implements `tasks.md` items `3.1`–`3.3` (Phase 1 Read Receipts & IM List UI — pure frontend + E2E, zero `server/` or DB migration changes):

1. **Shared 2D Real-Visibility + ~800ms Dwell Gate (`tasks.md` 3.1)**:
   - `src/utils/viewportVisibility.ts`: 3-state `getElement2DVisibilityState` (`'visible' | 'occluded' | 'outside'`) + `isElementActuallyVisibleIn2D`, enforcing CSS visibility, `visualViewport` + CSS Positioned Layout containing-block-aware dual-axis overflow/`contain: paint` clipping (`getContainingBlockAncestor` + `establishesFixedContainingBlock`), minimum visible area threshold, interactive top-layer hit-test (`document.elementsFromPoint` / `elementFromPoint`), AND CSS 2.2 Appendix E stacking-order detection for visually opaque `pointer-events: none` overlays painted above the message bubble. Reused by `PreSalesChatPanel.tsx`.
   - `src/hooks/useMerchantReadReceiptDwell.ts`: per-message continuous visibility tracking (~800ms dwell, 200ms mid-dwell occlusion re-verify, 250ms bounded recovery polling strictly while an uncommitted geometrically visible candidate is `'occluded'`), immediate cancellation on tab hide, scroll-away, dialog/overlay occlusion, `receiptEffectiveAt === null` kill-switch off, or conversation/account/shop switch; monotonic highest-ID commit, retryable backoff (`3000ms`), and persistent `haltedRef` stop on `401`/`403`/`404` for the active `scopeKey`.
   - `src/api/preSales.ts` (`markMerchantPreSalesRead`) & `src/api/merchantSupport.ts` (`markMemberTicketRead`): additive optional `{ publicReceiptMessageId?: number }` third parameter; buyer and admin `/read` APIs remain strictly unchanged.
   - `src/components/merchant/MerchantPreSalesSheet.tsx` & `src/pages/MerchantSupportPage.tsx` (`ConversationSheet` + workbench):
     - Personal `/read` stays decoupled (`lastReadMessageId` only on open/sync) and shares `handleTerminalAccessError` with public receipt commits and detail loaders/mutations so `401`/`403`/`404` on personal `/read` immediately evicts the sheet, resets `lastReadSentRef.current = 0`, and halts dwell before any `publicReceiptMessageId` can fire.
     - Re-authorization boundary after `404`: once evicted to `notFound`, `detail` is cleared (stopping degraded polling, visibility retries, and dwell completely); if a subsequent explicit sync/retry GET returns `200`, the fresh detail snapshot re-mounts, triggers one-time `listAssignableMembers()` loading via `membersLoadedScopeRef`, resumes personal `/read` cleanly even for the same latest message ID, and does not duplicate personal `/read` on subsequent syncs.
     - Workbench lists, errors, unread badges, CS status summary, assignable members (`membersState` with dedicated `membersRequestRef` + `membersLoadedScopeRef`), and both sheets enforce render-time `sessionKey` + `merchantId` isolation; switching shops within the same login session atomically deletes both `ticket` and `preSales` query params in a single `setParams` update, applies a synchronous `staleSheetGuard`, keys `<ConversationSheet>` / `<MerchantPreSalesSheet>` / `<StaffSheet>` distinctly per `(prefix, sessionKey, merchantId)`, and clears all Shop-1 state.
     - Both sheets separate config-level `receiptEffectiveAt` sequence gating (`lastReceiptConfigSeqRef`) from business header freshness (`isMutation` + `maxMessageId` / `lastActivityAt`) so delayed earlier `claim` responses cannot re-enable a turned-off `receiptEffectiveAt: null` gate while still applying successful `claimedBy` / `receptionStatus` updates.
2. **Buyer Single Latest `商家已读` Watermark (`tasks.md` 3.2)**:
   - `src/components/support/readReceipt.ts`: `findLatestReadWatermarkMessageId` selects strictly the single latest eligible buyer human message with `id <= peerReadReceipt.lastReadMessageId`.
   - `src/components/preSales/PreSalesChatPanel.tsx` & `src/pages/SupportTicketPage.tsx` (`src/components/support/TicketThread.tsx`): render at most ONE `商家已读` label (`data-testid="cs-read-receipt-watermark"`), never rendering `未读`, `✓✓`, read timestamps, or staff identities; platform tickets (`channel === 'platform'`) never render watermarks. `SupportTicketPage.tsx` evaluates actual business progress (`maxMessageId` / `lastVisibleActivityAt`) before request-start order ties and writes all snapshots via synchronous `latestSnapshotRef` + functional `commitTicketSnapshot`.
3. **Compact 2-Line IM Message List Rows on `/support` (`tasks.md` 3.3)**:
   - `src/components/support/imListFormatters.ts`: Asia/Shanghai relative timestamp formatter (`HH:mm` / `昨天` / `周X` / `M月D日` / `YYYY/M/D`, separate from untouched global `formatTime`), unread pill clamp (`1–99`/`99+`), and single priority status prefix (`已关闭` > `已介入` > `待确认` > `等待人工`).
   - `src/components/support/ConversationAvatar.tsx`: deterministic shop-initial brand avatar (Unicode-safe, theme-verified tokens, zero Tailwind `var()/opacity` modifiers) with optional `merchantAvatarUrl` image slot + `onError` fallback, plus platform `Headset` icon variant.
   - `src/components/support/ImConversationRow.tsx` & `src/pages/SupportPage.tsx`: default status filter `'all'` (`全部` / `进行中` / `已关闭`), compact 2-line rows using `lastVisibleActivityAt ?? lastActivityAt`, single-line `lastMessage` preview with max 1 status prefix, mutually exclusive unread pill vs subtle `已读` cue (merchant channels only when `unreadCount === 0 && readByCounterparty === true`), and render-time `sessionKey` gating.

## Review Finding Closure History

### Round 1–5 Findings Verified Closed (`88e51a31..e36c0a11`)
- R1–R4 findings (`P0-01` / `R3-P0`, `P1-01..04`, `P2-01..02`, `R3-P2`, `R3-P3`, `R4-P1-01`, `R4-P2-01`) verified closed across Astra Rounds 3–5.
- R5 findings (`R5-P1-01` `container-type: inline-size | size` fixed-CB removal, `R5-P2-01` `membersLoadedScopeRef` early-sync & 404-recovery member loading) verified closed by Astra Round 6 (`e36c0a11`), with 0 P0 / 0 P1 / 0 P3 remaining.

### Round 6 Finding Closed (`e36c0a11..f936276e`)

| Finding | Severity | Fix Summary | Regression Coverage |
|---|---|---|---|
| `R6-P2-01`: Personal `/read(601)` returning `404` left `lastReadSentRef.current = 601`, preventing personal `/read` from resuming when the same conversation re-authorized with the same latest message ID `601` | P2 | Synchronously reset `lastReadSentRef.current = 0` inside all terminal `401`/`403`/`404` branches of `handleTerminalAccessError` in both `src/pages/MerchantSupportPage.tsx` (`ConversationSheet`) and `src/components/merchant/MerchantPreSalesSheet.tsx`. While evicted (`detail === null`), visibilitychange/scroll/dwell remain strictly halted with zero retries or public receipts; upon re-authorization (`200` GET), personal `/read(601)` submits once and subsequent syncs do not duplicate it. | `src/pages/MerchantSupportPage.test.tsx` (`R6-P2` test covering BOTH after-sales & pre-sales: 404 eviction -> zero visibilitychange retry -> `cs.merchant` re-auth 200 resumes `/read(601)` once -> subsequent incremental sync + `visibilitychange` produces zero duplicates) |

## Verification Ledger

### Bound to Round 7 Code SHA `f936276e65bcb64960d5a42988f5b2735aac1f69` (Node v22.23.1, npm 10.9.8)

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check ee06f674..f936276e` | 0 | Clean |
| `git diff --exit-code ee06f674..f936276e -- server/` | 0 | Zero `server/` changes |
| `npm run test:architecture` | 0 | 23/23 passed (FE-01..FE-03 & static cycles) |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `npm run check:migrations` | 0 | Migration safety passed |
| `npx eslint --max-warnings 0 <all 21 touched src/ files>` | 0 | 0 errors, 0 warnings |
| `npm run build` | 0 | `tsc -b` + `vite build` passed |
| `npm test -- --run` (full frontend test suite) | 0 | 321/321 files, 2,859/2,859 tests passed |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 1 PR 3" --repeat-each=3 --retries=0` | 0 | 3/3 passed (51.3s) |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "mobile full-screen pre-sales chat\|mobile chat composer" --retries=0` | 0 | 2/2 passed (48.1s) |

### Not Run Locally (Deferred to GitHub Actions CI)
- Backend integration test shards (zero `server/` files modified in PR 3).
- Full Playwright E2E suite across unrelated specs, Firefox/WebKit, and GitHub Actions `CI OK` / CodeQL (PR 3 will carry the `run-e2e` label).
