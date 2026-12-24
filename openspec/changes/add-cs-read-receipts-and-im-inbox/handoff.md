# Handoff — Phase 2 · PR 4: Unified Multi-Channel Inbox Backend

- **Change**: `openspec/changes/add-cs-read-receipts-and-im-inbox`
- **Branch**: `feat/cs-unified-inbox-backend`
- **Base (`origin/develop`)**: `4090a860621a000b6ab14462e1001ddf8dc4de87` (includes merged PR #512, PR #514, PR #515)
- **Round 1 Snapshot**: `27ce2de4d87c51a4a9b45e74f669d697fd155e7c` (code `cf91a36dd2af4b2163cc637bfd1cbb105a176528`)
- **Round 2 Snapshot**: `190ce1776775cc3e761d8f13a7738d9a9b39d21f` (code `4ffde2b71d195033f26c5bc568a0539e90f0f6f9`)
- **Verified Round 3 Code Commit SHA**: `18c0657b4f87dd51b40c8b0e525db22407bb240e` (test-only delta from `190ce177`; zero production-code diff from `4ffde2b7`)
- **Status**: Ready for Round 3 independent review (`Astra`)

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
     - `q`: string trimmed up to 100 chars, rejecting NUL (`\u0000`) characters before SQL execution as well as >200 raw / >100 trimmed / repeated array params with 400 (whitespace-only treated as empty)
     - `limit`: strict integer `1..50` (default `20`; rejects floats/scientific/non-digits/out-of-range with 400)
     - `cursor`: opaque base64url tuple cursor validated by `decodeInboxCursor` (`v: 1`, exact UTC ms ISO-8601 round-trip, `t: 'support' | 'pre_sales'`, `id: 1..2147483647`, canonical base64url round-trip, strict JSON keys; rejects malformed inputs with 400).
   - `server/src/modules/support/inbox.ts`:
     - Executes the entire read (clock, `csReadReceiptsEnabled` kill-switch, global cross-channel `unreadSummary`, logical period-group states for pre-sales `active`/`closed` parity, top-`(limit+1)` candidate queries, batch hydration, batch unread counts, batch public previews, and verified `readByCounterparty`) inside ONE `Prisma.TransactionIsolationLevel.RepeatableRead` transaction snapshot.
     - Cross-table top-K slice merge ordered strictly by `(lastVisibleActivityAt DESC, sourceType DESC, sourceId DESC)` (`'support' > 'pre_sales'`), keeping zero module import edge from `support` to `preSales` (zero circular dependencies).
     - `SupportTicket.lastVisibleActivityAt` is compared bare against `(${ts}::timestamptz AT TIME ZONE 'UTC')` and returned via `(t."lastVisibleActivityAt" AT TIME ZONE 'UTC')` so index-backed B-tree scans apply with zero explicit `Sort` AND non-UTC PostgreSQL session `TimeZone` cannot skew sorting or cursors.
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
   - `server/src/__tests__/cs-unified-inbox.test.ts`: 7 comprehensive integration tests covering auth/ban/ownership isolation, 4-way exact millisecond tie-breaking across all page sizes & cross-channel cursors, strict parameter/cursor validation (including NUL bytes in `q`), channel/status (incl. logically-closed & grace pre-sales)/`unreadOnly` deep pagination with dynamic relative timestamps & unfiltered page-1 precondition proof, business-field search with LIKE escaping & frozen snapshot priority & zero body/internal/hidden-merchant leakage, internal-note isolation + read receipts + kill-switch + non-UTC TZ parity + `REPEATABLE READ` concurrent reply injection (both after-sales & pre-sales), O(1) Prisma query-event counting (zero N+1), and 6 index-backed production `EXPLAIN (ANALYZE, FORMAT JSON)` candidate plans with zero explicit `Sort` inside a rolled-back transaction (zero `pg_statistic` pollution across test files).
   - `server/src/__tests__/cs-m1-migrations-and-backup.test.ts`: updated the synthetic M1 rollback helper to strip the two PR 4 indexes alongside PR 2 indexes and assert both are recreated by post-restore `prisma migrate deploy`.

## Review Finding Closure History

### Round 1 Findings Closed (`27ce2de4..4ffde2b7`)

| Finding | Severity | Fix Summary | Regression Coverage |
|---|---|---|---|
| `P2-01`: `q` containing NUL (`\u0000`) passed Zod and hit PostgreSQL `22021` (HTTP 500) | P2 | Added `.refine((s) => !s.includes('\u0000'), '搜索关键词包含无效字符')` to `inboxQuerySchema.q` in `server/src/modules/support/schema.ts` before trimming so raw, embedded, or whitespace-wrapped NUL inputs cleanly return HTTP 400 before SQL execution. | `server/src/__tests__/cs-unified-inbox.test.ts`: added `q=%00`, `q=probe%00one`, and `q=%20%00%20` to invalid-query 400 assertions. |
| `P2-02`: Deep `unreadOnly` pagination test used hardcoded `2026-12-25T10:00:00.000Z`, expiring after that date | P2 | Derived `tAheadOfUnread = new Date(Math.max(maxActualUnreadMs, Date.now()) + 60_000)` dynamically from the actual timestamps of the three unread items and added an explicit precondition assertion that unfiltered `GET /api/support/inbox?limit=2` returns two read items (`[0, 0]`) before exercising `unreadOnly=true`. | `server/src/__tests__/cs-unified-inbox.test.ts`: dynamic relative ordering + unfiltered page-1 precondition proof. |
| `P3-01`: Handoff overstated all six candidate EXPLAIN assertions as `Index Only Scan` (5 are `Index Only Scan`, `pre_sales status=active` is `Index Scan`) | P3 | Updated `handoff.md` and the test comment in `cs-unified-inbox.test.ts` to accurately describe the checks as six index-backed candidate plans with zero explicit `Sort`. | Verified in `handoff.md` and `cs-unified-inbox.test.ts`. |

### Round 2 Finding Closed (`190ce177..18c0657b`)

| Finding | Severity | Fix Summary | Regression Coverage |
|---|---|---|---|
| `P2-03`: Total HTTP request SQL count in `cs-unified-inbox.test.ts` intermittently differed by 1 (`28` vs `27`) when global 1s-TTL middleware `refreshOptionalFulfillment()` refreshed `IntegrationConfig` between the small and large requests | P2 | Added `extractRepeatableReadTxQueries(queries)` in `server/src/__tests__/cs-unified-inbox.test.ts` to extract the single `REPEATABLE READ` .. `COMMIT` transaction slice, assert strictly one `REPEATABLE READ` transaction with valid `COMMIT` boundary, assert zero `SupportTicket` / `PreSalesConversation` / `PreSalesMessage` / `ConversationReadState` / `ConversationReceiptState` queries escape outside the transaction, and enforce strict equality `largeInboxTxQueries.length === smallInboxTxQueries.length` (`> 0`). | `server/src/__tests__/cs-unified-inbox.test.ts` (`keeps constant O(1) SQL query count (zero N+1)...`) |

## Verification Ledger

### Bound to Round 3 Code SHA `18c0657b4f87dd51b40c8b0e525db22407bb240e` (Node v22.23.1, npm 10.9.8)

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check origin/develop..18c0657b` | 0 | Clean |
| `git diff --exit-code origin/develop..18c0657b -- src/` | 0 | Zero `src/` changes |
| `npm run check:migrations` | 0 | Migration safety passed (2/2 tests + history check) |
| `npm run test:architecture` | 0 | 23/23 passed (AG-01..AG-05, FE-01..FE-03, zero new cycles) |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build` | 0 | `tsc` + `check:build` passed |
| PG 16 `cs-unified-inbox.test.ts` + `cs-im-list-backend.test.ts` | 0 | 2/2 files, 12/12 tests passed (zero `pg_statistic` pollution) |

### Prior Round 1–2 Full Checks (Zero Production-Code / Schema / Migration / Frontend Diff Since `4ffde2b7`)
- `npm run build` (frontend `tsc -b` + `vite build`): exit 0 on `4ffde2b7` (zero `src/` changes).
- PG 16 `db:migrate:deploy` (167 migrations) & PG 16 `prisma migrate diff` Base vs HEAD (`diff -u`): exit 0, zero new schema drift (zero migration/schema diff since `cf91a36d`).
- PG 16 7-suite run (`cs-unified-inbox`, `cs-im-list-backend`, `cs-read-receipts`, `cs-realtime-and-auth`, `pre-sales-conversations`, `support-merchant-conversations`, `support-tickets`): exit 0, 7/7 files, 44/44 tests passed.
- PG 14 `cs-m1-migrations-and-backup.test.ts`: exit 0, 3/3 tests passed.

### Not Run Locally (Deferred to GitHub Actions CI)
- Full 6-shard backend test suite across unrelated modules, frontend Vitest suite (zero `src/` changes), Playwright E2E suite, CodeQL, and `CI OK` (PR 4 will carry the `run-e2e` label).
