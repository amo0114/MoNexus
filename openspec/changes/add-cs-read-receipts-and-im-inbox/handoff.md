# Handoff — Phase 2 · PR 4: Unified Multi-Channel Inbox Backend

- **Change**: `openspec/changes/add-cs-read-receipts-and-im-inbox`
- **Branch**: `feat/cs-unified-inbox-backend`
- **Base (`origin/develop`)**: `4090a860621a000b6ab14462e1001ddf8dc4de87` (includes merged PR #512, PR #514, PR #515)
- **Round 1 Code Commit SHA**: `cf91a36dd2af4b2163cc637bfd1cbb105a176528`
- **Status**: Ready for Round 1 independent review (`Astra`)

## Prior Milestone Terminal Records (PR 1–3 of 6)

- **PR #512 (`feat/cs-read-receipts-foundation`)**: Squash-merged to `develop` at `19615daebb78c4b23ef6fe2dfbe58fd595ead298` (Astra R3 APPROVE, CI 21/21 green).
- **PR #514 (`feat/cs-im-list-backend`)**: Squash-merged to `develop` at `ee06f674990bbae8df67f38e37f7461d789541b4` (Astra R3 APPROVE on PG 14 & PG 16, CI 22/22 green).
- **PR #515 (`feat/cs-read-receipts-and-im-list-ui`)**: Squash-merged to `develop` at `4090a860621a000b6ab14462e1001ddf8dc4de87` (Astra R7 APPROVE, CI 16/16 settled: 14 passed incl. all 4 Playwright E2E jobs + CodeQL + `CI OK`, 2 backend-only skipped).

## Scope Summary (PR 4 of 6)

Implements `tasks.md` items `4.1`–`4.2` (Phase 2 Unified Multi-Channel Inbox Backend — pure backend + DB indexes, zero `src/` frontend changes):

1. **Unified Multi-Channel Inbox Endpoint `GET /api/support/inbox` (`tasks.md` 4.1)**:
   - `server/src/modules/support/routes.ts` & `server/src/modules/support/controller.ts`: mounts `GET /api/support/inbox` behind `authenticate`, `requireActiveUser`, and `validate({ query: inboxQuerySchema })`.
   - `server/src/modules/support/schema.ts`: adds `inboxQuerySchema` validating:
     - `channel`: `'all' | 'pre_sales' | 'after_sales' | 'platform'` (default `'all'`)
     - `status`: `'all' | 'active' | 'closed'` (default `'all'`)
     - `unreadOnly`: strict boolean string (`'true' | 'false'`, default `false`; rejects invalid strings with 400)
     - `q`: string trimmed up to 100 chars (rejects >200 raw / >100 trimmed / repeated array params with 400; whitespace-only treated as empty)
     - `limit`: strict integer `1..50` (default `20`; rejects floats/scientific/non-digits/out-of-range with 400)
     - `cursor`: opaque base64url tuple cursor validated by `decodeInboxCursor` (`v: 1`, exact UTC ms ISO-8601 round-trip, `t: 'support' | 'pre_sales'`, `id: 1..2147483647`, canonical base64url round-trip, strict JSON keys; rejects malformed inputs with 400).
   - `server/src/modules/support/inbox.ts`:
     - Executes the entire read (clock, `csReadReceiptsEnabled` kill-switch, global cross-channel `unreadSummary`, logical period-group states for pre-sales `active`/`closed` parity, top-`(limit+1)` candidate queries, batch hydration, batch unread counts, batch public previews, and verified `readByCounterparty`) inside ONE `Prisma.TransactionIsolationLevel.RepeatableRead` transaction snapshot.
     - Cross-table top-K slice merge ordered strictly by `(lastVisibleActivityAt DESC, sourceType DESC, sourceId DESC)` (`'support' > 'pre_sales'`), keeping zero module import edge from `support` to `preSales` (zero circular dependencies).
     - `SupportTicket.lastVisibleActivityAt` is compared bare against `(${ts}::timestamptz AT TIME ZONE 'UTC')` and returned via `(t."lastVisibleActivityAt" AT TIME ZONE 'UTC')` so covering B-tree Index Only Scans apply AND non-UTC PostgreSQL session `TimeZone` cannot skew sorting or cursors.
     - `status=active|closed` evaluates real-time logical status (`readPeriodGroupLogicalStatesBatch`) of the buyer's open/grace pre-sales period groups before SQL candidate selection so expired-grace pre-sales threads never leak into `status=active` or disappear from `status=closed` prior to lifecycle cron.
     - `unreadOnly=true` filters inside SQL via `LEFT JOIN "ConversationReadState"` + `EXISTS (...)` matching AG-01 requester unread predicates, preventing short/empty pages when unread items sit below page 1 while excluding internal notes, system events, and own messages.
     - Business-field search `q` escapes `\`, `%`, `_` (`ILIKE ... ESCAPE '\'`) and matches strictly:
       - `PreSalesConversation`: `conversationNo`, `Merchant.name`, `sourceProduct.name`, `initialProduct.name` (never `PreSalesMessage.body`).
       - `SupportTicket`: `ticketNo`, `subject`, `channel = 'merchant' AND Merchant.name` (never hidden `merchantId` on `channel = 'platform'` merchant-requester tickets), `Order.orderNo`, `COALESCE(Order.productNameSnapshot, Product.name)` (never `SupportTicketMessage.body` or internal notes).
     - Exports the exact parameterized `Prisma.Sql` builders (`buildInboxSupportCandidatesQuery`, `buildInboxPreSalesCandidatesQuery`, `buildInboxUnreadSummaryPreSalesQuery`, `buildInboxUnreadSummarySupportQuery`) so `EXPLAIN (ANALYZE, FORMAT JSON)` tests validate actual production SQL with zero drift.

2. **Supporting Composite Indexes & Backend Integration Tests (`tasks.md` 4.2)**:
   - `server/prisma/schema.prisma` + two standalone single-statement `CREATE INDEX CONCURRENTLY` migrations with explicit `<63`-byte identifier names:
     - `20261224130000_support_ticket_requester_channel_visible_id_idx`: `SupportTicket_requester_channel_visible_id_idx` on `SupportTicket("requesterUserId", "channel", "lastVisibleActivityAt" DESC, "id" DESC)`
     - `20261224130100_presales_buyer_status_activity_id_idx`: `PreSalesConversation_buyer_status_activity_id_idx` on `PreSalesConversation("buyerUserId", "status", "lastActivityAt" DESC, "id" DESC)`
   - `server/src/__tests__/cs-unified-inbox.test.ts`: 7 comprehensive integration tests covering auth/ban/ownership isolation, 4-way exact millisecond tie-breaking across all page sizes & cross-channel cursors, strict parameter/cursor validation, channel/status (incl. logically-closed & grace pre-sales)/`unreadOnly` deep pagination, business-field search with LIKE escaping & frozen snapshot priority & zero body/internal/hidden-merchant leakage, internal-note isolation + read receipts + kill-switch + non-UTC TZ parity + `REPEATABLE READ` concurrent reply injection (both after-sales & pre-sales), O(1) Prisma query-event counting (zero N+1), and 6 production `EXPLAIN (ANALYZE, FORMAT JSON)` Index Only Scan checks inside a rolled-back transaction (zero `pg_statistic` pollution across test files).
   - `server/src/__tests__/cs-m1-migrations-and-backup.test.ts`: updated the synthetic M1 rollback helper to strip the two PR 4 indexes alongside PR 2 indexes and assert both are recreated by post-restore `prisma migrate deploy`.

## Verification Ledger

### Verified on Code SHA `cf91a36dd2af4b2163cc637bfd1cbb105a176528` (Node v22.23.1, npm 10.9.8)

Note: The PG 16 7-suite run and PG 16 Base-vs-HEAD schema drift check executed right before the final test-fixture-only edit to `cs-m1-migrations-and-backup.test.ts` (zero production/schema/migration/`cs-unified-inbox.test.ts` diff between that run and `cf91a36d`); `server run build`, `cs-m1-migrations-and-backup.test.ts` (PG 14), and `git diff --check` executed after that edit.

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check origin/develop..cf91a36d` | 0 | Clean |
| `git diff --exit-code origin/develop..cf91a36d -- src/` | 0 | Zero `src/` changes |
| `npm run check:migrations` | 0 | Migration safety passed (2/2 tests + history check) |
| `npm run test:architecture` | 0 | 23/23 passed (AG-01..AG-05, FE-01..FE-03, zero new cycles) |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build` | 0 | `tsc` + `check:build` passed |
| `npm run build` | 0 | Frontend `tsc -b` + `vite build` passed |
| PG 16 `db:migrate:deploy` (167 migrations) | 0 | Clean deploy including both `CREATE INDEX CONCURRENTLY` migrations |
| PG 16 `prisma migrate diff` Base vs HEAD (`diff -u`) | 0 | Zero new schema drift |
| PG 16 7 backend suites (`cs-unified-inbox`, `cs-im-list-backend`, `cs-read-receipts`, `cs-realtime-and-auth`, `pre-sales-conversations`, `support-merchant-conversations`, `support-tickets`) | 0 | 7/7 files, 44/44 tests passed (`cs-unified-inbox` ran immediately before `cs-im-list-backend`, proving zero `pg_statistic` pollution) |
| PG 14 `cs-m1-migrations-and-backup.test.ts` (matches host `pg_dump` v14) | 0 | 3/3 tests passed (direct + v3 restore + rollback + PR 4 index recreation) |

### Not Run Locally (Deferred to GitHub Actions CI)
- Full 6-shard backend test suite across unrelated modules, frontend Vitest suite (zero `src/` changes), Playwright E2E suite, CodeQL, and `CI OK` (PR 4 will carry the `run-e2e` label).
