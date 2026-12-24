# Handoff — Phase 1 · PR 3: Customer Service Read Receipts & IM List UI

- **Change**: `openspec/changes/add-cs-read-receipts-and-im-inbox`
- **Branch**: `feat/cs-read-receipts-and-im-list-ui`
- **Base (`origin/develop`)**: `ee06f674990bbae8df67f38e37f7461d789541b4` (includes merged PR #512 & PR #514)
- **Round 1 Snapshot**: `88e51a31c5fdc1a995797525c1919b1988e5852e` (code `a4734fad057706075af46a6ceb4b6c2b473f5c53`)
- **Verified Round 2 Code Commit SHA**: `3ad247aa556e6d6bac27b9e0b2c15e972c6d140c`
- **Status**: Ready for Round 2 independent review (`Astra`)

## Prior Milestone Terminal Records (PR 1–2 of 6)
- **PR #512 (`feat/cs-read-receipts-foundation`)**: Squash-merged to `develop` at `19615daebb78c4b23ef6fe2dfbe58fd595ead298` (Astra R3 APPROVE, CI 21/21 green).
- **PR #514 (`feat/cs-im-list-backend`)**: Squash-merged to `develop` at `ee06f674990bbae8df67f38e37f7461d789541b4` (Astra R3 APPROVE on PG 14 & PG 16, CI 22/22 green including all Playwright E2E suites).

## Scope Summary (PR 3 of 6)

Implements `tasks.md` items `3.1`–`3.3` (Phase 1 Read Receipts & IM List UI — pure frontend + E2E, zero backend or DB migration changes):

1. **Shared 2D Real-Visibility + ~800ms Dwell Gate (`tasks.md` 3.1)**:
   - `src/utils/viewportVisibility.ts`: shared CSS visibility, `visualViewport` + CSS Overflow Module Level 3 dual-axis clipping (`auto/scroll/hidden` clip both axes; `clip` per axis), minimum visible area threshold (prevents 1px edge slivers), and real top-layer hit-test (`document.elementsFromPoint` / `elementFromPoint`). Reused by `PreSalesChatPanel.tsx`.
   - `src/hooks/useMerchantReadReceiptDwell.ts`: per-message continuous visibility tracking (~800ms dwell, 200ms mid-dwell occlusion re-verify, `IntersectionObserver` + `ResizeObserver` + `animationend`/`transitionend` + `scroll` capture + `visualViewport` + `visibilitychange`), immediate cancellation on tab hide, scroll-away, dialog/overlay occlusion, `receiptEffectiveAt === null` kill-switch off, or conversation/account switch; monotonic highest-ID commit, retryable backoff (`3000ms`), and persistent `haltedRef` stop on `401`/`403`/`404` for the active `scopeKey`.
   - `src/api/preSales.ts` (`markMerchantPreSalesRead`) & `src/api/merchantSupport.ts` (`markMemberTicketRead`): additive optional `{ publicReceiptMessageId?: number }` third parameter; buyer and admin `/read` APIs remain strictly unchanged.
   - `src/components/merchant/MerchantPreSalesSheet.tsx` & `src/pages/MerchantSupportPage.tsx` (`ConversationSheet`): personal `/read` stays decoupled (`lastReadMessageId` only on open/sync); render-time `sessionKey` / `merchantId` gating prevents stale shop/account views or receipts across same-page account switches; dwell gate commits `publicReceiptMessageId` (`<= lastReadMessageId`) only for eligible post-cutoff public buyer human messages (`isEligibleBuyerMessageForMerchantReceipt`), pauses when `ConfirmDialog` / `StaffSheet` / `leaveDialog` occludes the panel, evicts on `403`/`404`, and preserves `receiptEffectiveAt` when mutation responses omit it.
2. **Buyer Single Latest `商家已读` Watermark (`tasks.md` 3.2)**:
   - `src/components/support/readReceipt.ts`: `findLatestReadWatermarkMessageId` selects strictly the single latest eligible buyer human message with `id <= peerReadReceipt.lastReadMessageId`.
   - `src/components/preSales/PreSalesChatPanel.tsx` & `src/pages/SupportTicketPage.tsx` (`src/components/support/TicketThread.tsx`): render at most ONE `商家已读` label (`data-testid="cs-read-receipt-watermark"`), never rendering `未读`, `✓✓`, read timestamps, or staff identities; platform tickets (`channel === 'platform'`) never render watermarks; both pages apply unified `fetchSeqRef` + monotonic `peerReadReceipt` merging so late earlier-started reply/action responses never roll a newer watermark backwards while fresh non-stale `peerReadReceipt: null` still hides the watermark immediately when the kill-switch turns off.
3. **Compact 2-Line IM Message List Rows on `/support` (`tasks.md` 3.3)**:
   - `src/components/support/imListFormatters.ts`: Asia/Shanghai relative timestamp formatter (`HH:mm` / `昨天` / `周X` / `M月D日` / `YYYY/M/D`, separate from untouched global `formatTime`), unread pill clamp (`1–99`/`99+`), and single priority status prefix (`已关闭` > `已介入` > `待确认` > `等待人工`).
   - `src/components/support/ConversationAvatar.tsx`: deterministic shop-initial brand avatar (Unicode-safe, theme-verified tokens, zero Tailwind `var()/opacity` modifiers) with optional `merchantAvatarUrl` image slot + `onError` fallback, plus platform `Headset` icon variant.
   - `src/components/support/ImConversationRow.tsx` & `src/pages/SupportPage.tsx`: default status filter changed to `'all'` (`全部` / `进行中` / `已关闭`), compact 2-line rows using `lastVisibleActivityAt ?? lastActivityAt`, single-line `lastMessage` preview with max 1 status prefix, mutually exclusive unread pill vs subtle `已读` cue (merchant channels only when `unreadCount === 0 && readByCounterparty === true`), preserving `P0-15` synchronous account-switch clear.

## Round 1 Findings Closed (`88e51a31..3ad247aa`)

| Finding | Fix Summary | Regression Coverage |
|---|---|---|
| Same-page account/shop switch on `/merchant-support` kept prior ticket visible and sent prior ticket receipt under the new account | Tagged `self`, lists, unread, CS summary, fatal error, `ConversationSheet` state, and `MerchantPreSalesSheet` state with `sessionKey` (and `merchantId` inside sheets) for render-time Frame-0 eviction, plus synchronous wipe in `currentSessionKey` effect and session-verified `reportReadIfVisible`. | `src/pages/MerchantSupportPage.test.tsx` (same-page Shop A -> Shop B switch test) |
| After `404` on receipt commit, subsequent scrolling/re-rendering re-submitted `/read` | Added persistent `haltedRef` in `useMerchantReadReceiptDwell.ts` set on `'fatal'` (`401`/`403`/`404`) and cleared only on `scopeKey` change; evicted sheets to `notFound` state on `404` in both `MerchantPreSalesSheet` and `ConversationSheet`. | `src/hooks/useMerchantReadReceiptDwell.test.tsx` + `src/pages/MerchantSupportPage.test.tsx` |
| Late earlier-started after-sales reply response rolled `peerReadReceipt` watermark backwards (`#202 -> #201`) | Added unified `fetchSeqRef` / `lastCommittedFetchSeqRef` and `mergeRequesterTicket` in `SupportTicketPage.tsx` (and matching non-null monotonic `Math.max` guard in `PreSalesChatPanel.tsx` while preserving non-stale `null` kill-switch clearing). | `src/pages/SupportTicketPage.test.tsx` (delayed reply after `cs.buyer` `#202` sync) |
| PR 3 E2E dialog occlusion timing race when opening `ConfirmDialog` after sheet mount | Placed the eligible buyer message at the top of the overflowing thread (scrolled off-screen on initial bottom landing) in both pre-sales & after-sales E2E scenarios so `ConfirmDialog` opens before scrolling the message into view. | `e2e/paid-customer-service.spec.ts` (`--repeat-each=3 --retries=0`, 3/3 passed) |

## Verification Ledger

### Bound to Round 2 Code SHA `3ad247aa556e6d6bac27b9e0b2c15e972c6d140c` (Node v22.23.1, npm 10.9.8)

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check ee06f674..3ad247aa` | 0 | Clean |
| `npm run test:architecture` | 0 | 23/23 passed (including FE-01..FE-03 & no static cycles) |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `npm run check:migrations` | 0 | Migration safety passed |
| `npx eslint --max-warnings 0 <all 21 touched src/ files>` | 0 | 0 errors, 0 warnings |
| `npm run build` | 0 | `tsc -b` + `vite build` passed |
| `npm test -- --run` (full frontend test suite) | 0 | 321/321 files, 2847/2847 tests passed |
| Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "Phase 1 PR 3" --repeat-each=3 --retries=0` | 0 | 3/3 passed (35.1s) |

### Previously Verified on Unchanged Mobile E2E (`a4734fad`)
- Chromium Playwright E2E `e2e/paid-customer-service.spec.ts -g "mobile full-screen pre-sales chat"` passed 1/1 (38.2s).

### Not Run Locally (Deferred to GitHub Actions CI)
- Full backend test shards (zero `server/` files modified in PR 3).
- Full Playwright E2E suite across all unrelated specs (PR 3 will carry `run-e2e` label so GitHub Actions runs all E2E jobs + CodeQL + `CI OK`).
