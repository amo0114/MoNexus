# Handoff — Phase 1 · PR 2: Customer Service IM List Backend

- **Change**: `openspec/changes/add-cs-read-receipts-and-im-inbox`
- **Branch**: `feat/cs-im-list-backend`
- **Base (`origin/develop`)**: `19615daebb78c4b23ef6fe2dfbe58fd595ead298` (includes merged PR #512 — Phase 1 · PR 1)
- **Round 1 Snapshot**: `f1ee1e04eea50f28b82b76593fe0ebf20c781b1e` (code `969a0778072b32c5d088bf80ef7f0b360130184e`)
- **Round 2 Snapshot**: `d0903a4bd91f8785447503c8148c16967a2b79f5` (code `7b0a00dcce1f41220048b99a6d00fea93edd2231`)
- **Verified Round 3 Code Commit SHA**: `ec3b924998d1acb80524889bc41381fd181e0ca8`
- **Status**: Ready for Round 3 independent review (`Astra`)

## Prior Milestone Terminal Record (PR 1 of 6)
- **PR #512 (`feat/cs-read-receipts-foundation`)**: Squash-merged to `develop` at `19615daebb78c4b23ef6fe2dfbe58fd595ead298` after Astra Round 3 APPROVE (`fb4c4e50`) and 21/21 GitHub Actions CI green.

## Scope Summary (PR 2 of 6)

Implements `tasks.md` items `2.1`–`2.3` (Phase 1 IM List Backend):

1. **Non-Blocking 5-Migration Sequence & Legacy Rolling-Deploy Compatibility**:
   - `20261224120000_add_support_ticket_last_visible_activity_at`: instant metadata-only `ALTER TABLE "SupportTicket" ADD COLUMN "lastVisibleActivityAt" TIMESTAMP(3) NOT NULL DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'::text)` (explicit UTC default immune to non-UTC PG sessions; matches `@default(dbgenerated("(CURRENT_TIMESTAMP AT TIME ZONE 'UTC'::text)"))` in `schema.prisma` with zero PR 2 drift) + `AFTER INSERT` trigger `SupportTicketMessage_sync_last_visible_activity_trg` that acquires `FOR NO KEY UPDATE` on the parent `SupportTicket` row before comparing and advancing `lastVisibleActivityAt` strictly when `NEW."visibility" = 'public'`.
   - `20261224120100_support_ticket_message_visibility_id_idx`: standalone `CREATE INDEX CONCURRENTLY` on `SupportTicketMessage("ticketId", "visibility", "id" DESC)`.
   - `20261224120200_backfill_support_ticket_last_visible_activity_at`: standalone single-statement `DO $$` backfill committing every 1000-ID batch independently (`COMMIT` per batch, bounded retry on `lock_not_available` / `deadlock_detected`, zero `AccessExclusiveLock`, zero cross-batch row locks), locking each batch in deterministic `id ASC` order (`FOR NO KEY UPDATE`) BEFORE executing a separate `READ COMMITTED` `UPDATE` statement with a fresh post-lock MVCC snapshot over `SupportTicketMessage`.
   - `20261224120300_support_ticket_requester_visible_activity_idx`: standalone `CREATE INDEX CONCURRENTLY` on `SupportTicket("requesterUserId", "lastVisibleActivityAt" DESC, "id" DESC)`.
   - `20261224120400_presales_buyer_activity_id_idx`: standalone `CREATE INDEX CONCURRENTLY` on `PreSalesConversation("buyerUserId", "lastActivityAt" DESC, "id" DESC)`.
2. **Complete Public vs. Internal Write-Path Isolation**:
   - Replaced ambiguous `touchData` in `server/src/modules/support/core.ts` with explicit `touchVisibleData` vs. `touchInternalData`.
   - Public support paths bump `lastVisibleActivityAt`; internal notes, triage (`assign`, `priority`), claims, releases, claim timeouts, and staff revocations never bump `lastVisibleActivityAt`.
   - `autoCloseCron.ts` explicitly casts `(${now}::timestamptz AT TIME ZONE 'UTC')` and `(${cutoff}::timestamptz AT TIME ZONE 'UTC')` so raw SQL writes/comparisons against `TIMESTAMP(3)` are immune to non-UTC PG sessions.
   - `preSales/merchantService.ts:claimPreSalesConversation`: ordinary claim writes no `PreSalesMessage` and no longer bumps `lastActivityAt` (`claimedAt` remains tracked independently); owner takeover (which appends public `owner_takeover` event) continues to advance `lastActivityAt`.
   - Buyer/requester views (`serializeRequesterListItem`, `serializeRequesterTicket`) project `lastVisibleActivityAt` onto both `lastVisibleActivityAt` and `lastActivityAt`, while merchant and admin endpoints retain raw `lastActivityAt`.
3. **Single-Snapshot Batch Previews & Defense-in-Depth `readByCounterparty`**:
   - Both `listMyTickets` (`server/src/modules/support/tickets.ts`) and `listBuyerConversations` (`server/src/modules/preSales/service.ts`) execute all list queries inside a single `Prisma.TransactionIsolationLevel.RepeatableRead` transaction so concurrent replies never produce torn status/unread/preview state.
   - `server/src/lib/conversationListSummaries.ts`: zero imports from `server/src/modules/`, exports 4 parameterized `Prisma.Sql` builders (`buildPreSalesLatestMessagesQuery`, `buildPreSalesVerifiedReceiptsQuery`, `buildSupportLatestPublicMessagesQuery`, `buildSupportVerifiedReceiptsQuery`) shared identically between production batch queries and `EXPLAIN (ANALYZE, FORMAT JSON)` regression tests.

## Round 1 Findings Closed (`f1ee1e04..7b0a00dc`)

| ID | Level | Status |
|---|---|---|
| P1-02 | P1 | Closed in R2 (`RepeatableRead` single-snapshot list transactions on both endpoints) |
| P2-01 | P2 | Closed in R2 (ordinary pre-sales claim no longer bumps `lastActivityAt`) |
| P2-02 (table lock) | P2 | Closed in R2 (split instant DDL and backfill; zero `AccessExclusiveLock`) |
| P3-01 | P3 | Closed in R2 (fixed emoji boundary assertions independent of implementation) |

## Round 2 Findings Closed (`d0903a4b..ec3b9249`)

| ID | Level | Fix Summary | Regression Coverage |
|---|---|---|---|
| R2-P1-01 (completing P1-01) | P1 | Rewrote `20261224120200` backfill to run Step 1 (`SELECT ... ORDER BY st."id" ASC FOR NO KEY UPDATE`) BEFORE a separate `READ COMMITTED` Step 2 `UPDATE` so the message aggregation takes a brand-new post-lock MVCC snapshot after any in-flight legacy/new writer commits; updated `20261224120000` trigger to acquire `FOR NO KEY UPDATE` on the parent `SupportTicket` before comparing `lastVisibleActivityAt < NEW."createdAt"` so clock skew cannot bypass backfill locking. | `server/src/__tests__/cs-im-list-backend.test.ts` (Test 4: real 4-connection `pg.Client` race verifying `pg_blocking_pids()` wait on in-flight legacy public reply, commit, and preservation of `tConcurrentPublic` without reverting to `tHist`) |
| R2-P2-01 | P2 | Made `20261224120200` a single-statement `DO $$` committing every 1000-ID batch (`COMMIT` per batch, `ROLLBACK` + bounded retry on `lock_not_available` / `deadlock_detected`), verified under `npm --prefix server run db:migrate:deploy` (Prisma 6 executes single-statement `DO $$` in autocommit mode). | `server/src/__tests__/cs-im-list-backend.test.ts` (Test 4: sparse IDs `100101` in Batch 1 and `101101` in Batch 2; while Batch 2 is blocked via `pg_blocking_pids()`, `FOR UPDATE NOWAIT` on Batch 1 ticket `100101` succeeds immediately with zero `55P03`) |
| R2-P2-02 | P2 | Exported the 4 parameterized `Prisma.Sql` builders from `server/src/lib/conversationListSummaries.ts` and called them directly inside `EXPLAIN (ANALYZE, FORMAT JSON)` assertions in `cs-im-list-backend.test.ts` (zero duplicated SQL). | `server/src/__tests__/cs-im-list-backend.test.ts` (Test 3) + independent mutation check (`ORDER BY pm."id" DESC` -> `ORDER BY (pm."id" + 0) DESC` exited `1` at `cs-im-list-backend.test.ts:973` detecting `Sort`) |

## Verification Ledger

### Bound to Round 3 Code SHA `ec3b924998d1acb80524889bc41381fd181e0ca8` (Node v22.23.1, npm 10.9.8, PG 14.25)

| Check / Command | Exit Code | Result |
|---|---|---|
| `npm --prefix server run db:migrate:deploy` | 0 | All 165 migrations applied cleanly (including per-batch `COMMIT` `DO $$` backfill) |
| Mutation probe (`ORDER BY (pm."id" + 0) DESC` in `conversationListSummaries.ts`) | 1 (expected) | Caught at `cs-im-list-backend.test.ts:973` (`Sort` detected), then cleanly restored |
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check` | 0 | Clean |
| `npm run test:architecture` | 0 | 23/23 passed |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `npm run check:migrations` | 0 | Migration safety passed |
| `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build` | 0 | `tsc` + `check:build` passed |
| `npm run build` | 0 | `tsc -b` + `vite build` passed |
| Backend 8 suites (`cs-im-list-backend`, `cs-m1-migrations-and-backup`, `cs-read-receipts`, `pre-sales-conversations`, `support-tickets`, `support-merchant-conversations`, `support-after-sales-ai`, `support-ban-appeals`) | 0 | 8/8 files, 46/46 tests passed |
| Frontend 2 suites (`SupportTicketPage.test.tsx`, `PreSalesAndBuyerSync.test.tsx`) | 0 | 2/2 files, 78/78 tests passed |

### Previously Verified on Unchanged Modules (`969a0778` / `7b0a00dc`, untouched in `d0903a4b..ec3b9249`)
- Prisma `migrate diff` vs. Base (`7b0a00dc`): zero PR 2 schema drift (`schema.prisma` unchanged in `7b0a00dc..ec3b9249`).
- Backend 3 additional suites (`customer-service-ai-runtime.test.ts`, `cs-m1-review-fixes.test.ts`, `cs-realtime-and-auth.test.ts`): passed at `969a0778`.

### Not Run Locally (Deferred to GitHub Actions CI)
- PostgreSQL 16 verification (local host runs PG 14.25; Astra verifies PG 16 independently and GitHub Actions CI runs PG 16).
- Full Playwright E2E suite and unrelated backend/frontend suites — covered by GitHub Actions CI (`CI OK`, PR 2 will carry `run-e2e` label).
