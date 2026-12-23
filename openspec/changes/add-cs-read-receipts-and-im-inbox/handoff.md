# Handoff — Phase 1 · PR 2: Customer Service IM List Backend

- **Change**: `openspec/changes/add-cs-read-receipts-and-im-inbox`
- **Branch**: `feat/cs-im-list-backend`
- **Base (`origin/develop`)**: `19615daebb78c4b23ef6fe2dfbe58fd595ead298` (includes merged PR #512 — Phase 1 · PR 1)
- **Round 1 Snapshot**: `f1ee1e04eea50f28b82b76593fe0ebf20c781b1e` (code `969a0778072b32c5d088bf80ef7f0b360130184e`)
- **Verified Code Commit SHA**: `7b0a00dcce1f41220048b99a6d00fea93edd2231`
- **Status**: Ready for Round 2 independent review (`Astra`)

## Prior Milestone Terminal Record (PR 1 of 6)
- **PR #512 (`feat/cs-read-receipts-foundation`)**: Squash-merged to `develop` at `19615daebb78c4b23ef6fe2dfbe58fd595ead298` after Astra Round 3 APPROVE (`fb4c4e50`) and 21/21 GitHub Actions CI green.

## Scope Summary (PR 2 of 6)

Implements `tasks.md` items `2.1`–`2.3` (Phase 1 IM List Backend):

1. **Non-Blocking 5-Migration Sequence & Legacy Rolling-Deploy Compatibility**:
   - `20261224120000_add_support_ticket_last_visible_activity_at`: instant metadata-only `ALTER TABLE "SupportTicket" ADD COLUMN "lastVisibleActivityAt" TIMESTAMP(3) NOT NULL DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'::text)` (explicit UTC default immune to non-UTC PG sessions; matches `@default(dbgenerated("(CURRENT_TIMESTAMP AT TIME ZONE 'UTC'::text)"))` in `schema.prisma` with zero PR 2 drift) + `AFTER INSERT` trigger `SupportTicketMessage_sync_last_visible_activity_trg` advancing `lastVisibleActivityAt = GREATEST("lastVisibleActivityAt", NEW."createdAt")` strictly when `NEW."visibility" = 'public'`.
   - `20261224120100_support_ticket_message_visibility_id_idx`: standalone `CREATE INDEX CONCURRENTLY` on `SupportTicketMessage("ticketId", "visibility", "id" DESC)`.
   - `20261224120200_backfill_support_ticket_last_visible_activity_at`: standalone batched `UPDATE` backfill (1000-row ID ranges, `IS DISTINCT FROM` guard, zero `AccessExclusiveLock` — strictly `RowExclusiveLock`).
   - `20261224120300_support_ticket_requester_visible_activity_idx`: standalone `CREATE INDEX CONCURRENTLY` on `SupportTicket("requesterUserId", "lastVisibleActivityAt" DESC, "id" DESC)`.
   - `20261224120400_presales_buyer_activity_id_idx`: standalone `CREATE INDEX CONCURRENTLY` on `PreSalesConversation("buyerUserId", "lastActivityAt" DESC, "id" DESC)`.
2. **Complete Public vs. Internal Write-Path Isolation**:
   - Replaced ambiguous `touchData` in `server/src/modules/support/core.ts` with explicit `touchVisibleData` vs. `touchInternalData`.
   - Public support paths bump `lastVisibleActivityAt`; internal notes, triage (`assign`, `priority`), claims, releases, claim timeouts, and staff revocations never bump `lastVisibleActivityAt`.
   - `autoCloseCron.ts` explicitly casts `(${now}::timestamptz AT TIME ZONE 'UTC')` and `(${cutoff}::timestamptz AT TIME ZONE 'UTC')` so raw SQL writes/comparisons against `TIMESTAMP(3)` are immune to non-UTC PG sessions.
   - `preSales/merchantService.ts:claimPreSalesConversation`: ordinary claim writes no `PreSalesMessage` and no longer bumps `lastActivityAt` (`claimedAt` remains tracked independently); owner takeover (which appends public `owner_takeover` event) continues to advance `lastActivityAt`.
   - Buyer/requester views (`serializeRequesterListItem`, `serializeRequesterTicket`) project `lastVisibleActivityAt` onto both `lastVisibleActivityAt` and `lastActivityAt`, while merchant and admin endpoints retain raw `lastActivityAt`.
3. **Single-Snapshot Batch Previews & Defense-in-Depth `readByCounterparty`**:
   - Both `listMyTickets` (`server/src/modules/support/tickets.ts`) and `listBuyerConversations` (`server/src/modules/preSales/service.ts`) execute all list queries (main rows, total count, kill-switch config, logical states, service hours, unread counts, `LATERAL` previews, and verified `ConversationReceiptState` batch joins) inside a single `Prisma.TransactionIsolationLevel.RepeatableRead` transaction so concurrent replies never produce torn status/unread/preview state.
   - `server/src/lib/conversationListSummaries.ts`: zero imports from `server/src/modules/`, `CROSS JOIN LATERAL (... ORDER BY id DESC LIMIT 1)` over planned indexes, timezone-safe `AT TIME ZONE 'UTC'` on `SupportTicketMessage.createdAt`, Unicode code-point preview truncation (120 chars + `'…'`), and verified `ConversationReceiptState` batch join returning strictly `true | null`.

## Round 1 Findings Closed (`f1ee1e04..7b0a00dc`)

| ID | Level | Fix Summary | Regression Coverage |
|---|---|---|---|
| P1-01 | P1 | Added explicit UTC default `(CURRENT_TIMESTAMP AT TIME ZONE 'UTC'::text)` (matched in `schema.prisma` with zero PR 2 drift) and `AFTER INSERT` DB compatibility trigger `SupportTicketMessage_sync_last_visible_activity_trg` advancing `lastVisibleActivityAt` strictly on `NEW."visibility" = 'public'` so pre-promote or rolled-back legacy writes stay synchronized while internal notes stay isolated. | `server/src/__tests__/cs-im-list-backend.test.ts` (legacy `INSERT` under `Asia/Shanghai`, legacy public reply sync, legacy internal note isolation) + `server/src/__tests__/cs-m1-migrations-and-backup.test.ts` (trigger verified after backup restore + `migrate deploy`) |
| P1-02 | P1 | Wrapped `listMyTickets` and `listBuyerConversations` in single `Prisma.TransactionIsolationLevel.RepeatableRead` read transactions passing `tx` to every read helper (main query, count, config, logical states, service hours, unread counts, `LATERAL` previews, and receipt lookups). | `server/src/__tests__/cs-im-list-backend.test.ts` (controlled concurrent real merchant reply injected between `findMany` and `$queryRaw` summaries on BOTH `/api/support/tickets` and `/api/pre-sales`) |
| P2-01 | P2 | Updated `claimPreSalesConversation` in `server/src/modules/preSales/merchantService.ts` so ordinary claim (no public message) no longer bumps `lastActivityAt`, while owner takeover (which appends public `owner_takeover` event) continues advancing `lastActivityAt`. | `server/src/__tests__/cs-im-list-backend.test.ts` (ordinary claim keeps buyer list order & `lastVisibleActivityAt` frozen; owner takeover advances both) |
| P2-02 | P2 | Split DDL (`20261224120000`) and batched backfill (`20261224120200`) into separate migrations, placing `SupportTicketMessage(ticketId, visibility, id DESC)` concurrent index (`20261224120100`) before backfill so `AccessExclusiveLock` is never held during backfill. | `server/src/__tests__/cs-im-list-backend.test.ts` (`pg_locks` observation trigger during real `20261224120200` backfill proves `RowExclusiveLock` present and `AccessExclusiveLock` absent) |
| P2-03 | P2 | Enabled test-only Prisma query events (`process.env.VITEST === 'true'` in `server/src/lib/prisma.ts`) to count ALL real SQL statements (ORM + raw) across 1 vs 6 returned items, and upgraded `EXPLAIN` assertions to run `EXPLAIN (ANALYZE, FORMAT JSON)` against the full actual parameterized `LATERAL` + `EXISTS`/`LEFT JOIN` + verified `ConversationReceiptState` JOIN queries without forcing `enable_seqscan = off`. | `server/src/__tests__/cs-im-list-backend.test.ts` (Test 3) |
| P3-01 | P3 | Replaced self-referential `normalizePreviewText(...)` expectation with independent fixed boundary strings (emoji at code point 120 and crossing 121), asserting exact 121 code-point length and UTF-8 surrogate-pair validity. | `server/src/__tests__/cs-im-list-backend.test.ts` (Test 2) |

## Verification Ledger

### Bound to Round 2 Code SHA `7b0a00dcce1f41220048b99a6d00fea93edd2231` (Node v22.23.1, npm 10.9.8, PG 14)

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check` | 0 | Clean |
| `npm --prefix server run db:generate` | 0 | Generated |
| `npm --prefix server run db:migrate:deploy` + `prisma migrate diff` | 0 | 165 migrations applied; `ZERO_PR2_DRIFT` |
| `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build` | 0 | `tsc` + `check:build` passed |
| `npm run build` | 0 | `tsc -b` + `vite build` passed |
| `npm run test:architecture` | 0 | 23/23 passed |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `npm run check:migrations` | 0 | Migration safety passed |
| `cs-im-list-backend.test.ts` | 0 | 5/5 passed |
| `cs-m1-migrations-and-backup.test.ts` | 0 | 3/3 passed |
| `cs-read-receipts.test.ts` | 0 | 6/6 passed |
| `pre-sales-conversations.test.ts` | 0 | 4/4 passed |
| `support-tickets.test.ts` | 0 | 9/9 passed |
| `support-merchant-conversations.test.ts` | 0 | 10/10 passed |

### Previously Verified on Unchanged Modules (`969a0778`, untouched in `969a0778..7b0a00dc`)
- Frontend 2 suites (`SupportTicketPage.test.tsx`, `PreSalesAndBuyerSync.test.tsx`): 78/78 passed (exit 0).
- Backend 5 additional suites (`customer-service-ai-runtime.test.ts`, `support-after-sales-ai.test.ts`, `cs-m1-review-fixes.test.ts`, `cs-realtime-and-auth.test.ts`, `support-ban-appeals.test.ts`): 32/32 passed (exit 0).

### Not Run Locally (Deferred to GitHub Actions CI)
- PostgreSQL 16 verification (local PostgreSQL is 14.25; GitHub Actions runs PG 16).
- Full Playwright E2E suite and unrelated backend/frontend suites — covered by GitHub Actions CI (`CI OK`, PR 2 will carry `run-e2e` label).
