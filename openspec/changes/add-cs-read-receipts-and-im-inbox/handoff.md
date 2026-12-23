# Handoff — Phase 1 · PR 2: Customer Service IM List Backend

- **Change**: `openspec/changes/add-cs-read-receipts-and-im-inbox`
- **Branch**: `feat/cs-im-list-backend`
- **Base (`origin/develop`)**: `19615daebb78c4b23ef6fe2dfbe58fd595ead298` (includes merged PR #512 — Phase 1 · PR 1)
- **Verified Code Commit SHA**: `969a0778072b32c5d088bf80ef7f0b360130184e`
- **Status**: Ready for Round 1 independent review (`Astra`)

## Prior Milestone Terminal Record (PR 1 of 6)
- **PR #512 (`feat/cs-read-receipts-foundation`)**: Squash-merged to `develop` at `19615daebb78c4b23ef6fe2dfbe58fd595ead298` after Astra Round 3 APPROVE (`fb4c4e50`) and 21/21 GitHub Actions CI green.

## Scope Summary (PR 2 of 6)

Implements `tasks.md` items `2.1`–`2.3` (Phase 1 IM List Backend):

1. **`SupportTicket.lastVisibleActivityAt` Schema, Backfill Migration & Concurrent Indexes**:
   - `server/prisma/schema.prisma`: added `SupportTicket.lastVisibleActivityAt DateTime @default(now())` (`TIMESTAMP(3)`, matching `SupportTicket.lastActivityAt`/`createdAt`) and 3 composite indexes:
     - `SupportTicket_requesterUserId_lastVisibleActivityAt_id_idx` (`("requesterUserId", "lastVisibleActivityAt" DESC, "id" DESC)`)
     - `SupportTicketMessage_ticketId_visibility_id_idx` (`("ticketId", "visibility", "id" DESC)`)
     - `PreSalesConversation_buyerUserId_lastActivityAt_id_idx` (`("buyerUserId", "lastActivityAt" DESC, "id" DESC)`)
   - Forward migration `server/prisma/migrations/20261224120000_add_support_ticket_last_visible_activity_at/migration.sql`: adds `lastVisibleActivityAt` and backfills exclusively from `MAX(m."createdAt") WHERE m."visibility" = 'public'`, falling back to `t."createdAt"`.
   - 3 standalone single-statement `CREATE INDEX CONCURRENTLY` migrations (`20261224120100`–`20261224120300`), compliant with `scripts/check-migration-safety.mjs` and verified for zero PR 2 schema drift.
2. **Complete Public vs. Internal Write-Path Isolation**:
   - Replaced ambiguous `touchData` in `server/src/modules/support/core.ts` with explicit `touchVisibleData` (bumps `version`, `lastActivityAt`, `lastVisibleActivityAt`) vs. `touchInternalData` (bumps `version`, `lastActivityAt` ONLY).
   - **Public paths bumping `lastVisibleActivityAt`**: `createTicket`, `replyAsRequester`, `closeByRequester`, `createConversation`, `escalateInTx`, `handoffAsRequester`, `createAppeal`, `merchantTickets.replyAsMember(internal=false)`, `resolveAsMember`, `closeAsMember` (public `closed_by_merchant`), `adminTickets.reply(internal=false)`, `adminTickets.resolve`, `adminTickets.close` (public `closed_by_platform`), `autoCloseCron` (fixed raw SQL UTC conversion via `(${now}::timestamptz AT TIME ZONE 'UTC')` so non-UTC PG sessions never shift timestamps by +8h), `orderConversations/events`, `support/aiPublish`, `support/core` attachment handoff, `customerServiceAi/publish` & `reaperCron` after-sales handoff, and `customerServiceAi/suppression` public events.
   - **Internal/triage paths NEVER bumping `lastVisibleActivityAt`**: `merchantTickets.replyAsMember(internal=true)`, `claimAsMember`, `releaseAsMember`, `assignAsMember`, `adminTickets.reply(internal=true)`, `adminTickets.assign`, `adminTickets.setPriority`, `claimTimeoutCron` (after-sales `merchant_internal`), and `merchantMembers.revokeStaff` (after-sales `merchant_internal`).
   - Buyer/requester list (`GET /api/support/tickets`) now orders by `[{ lastVisibleActivityAt: 'desc' }, { id: 'desc' }]`, and requester serializers (`serializeRequesterListItem` & `serializeRequesterTicket`) project `lastVisibleActivityAt` to BOTH `lastVisibleActivityAt` and `lastActivityAt` so buyer views never leak internal timestamps, while merchant and admin endpoints continue to see raw `lastActivityAt`.
3. **Single-Batch Public `lastMessage` Previews & Defense-in-Depth `readByCounterparty`**:
   - Added `server/src/lib/conversationListSummaries.ts` (zero imports from `server/src/modules/`, respecting infrastructure layering):
     - `normalizePreviewText`: collapses whitespace/newlines to single line and truncates cleanly by Unicode code points (120 chars + `'…'`, surrogate-pair safe); formats `[商品] <name>` for `product_card`, `[图片]` / `[图片] <text>` for support attachments.
     - `loadPreSalesBuyerListSummariesBatch` & `loadSupportRequesterListSummariesBatch`: use `unnest($1::int[]) CROSS JOIN LATERAL (... ORDER BY id DESC LIMIT 1)` for O(1) index probes per page row (strictly `visibility = 'public'` on `SupportTicketMessage`), plus an optional single verified batch JOIN against `ConversationReceiptState` (skipped completely when `csReadReceiptsEnabled !== 1` or no row has an eligible post-cutoff buyer latest message).
     - Explicit `AT TIME ZONE 'UTC'` on `SupportTicketMessage.createdAt` (`TIMESTAMP(3)`) guarantees cutoff & timestamp invariance under any PG session `TimeZone`.
     - `readByCounterparty` returns `true` ONLY when `csReadReceiptsEnabled === 1`, channel is merchant (`pre_sales` or `support` with `channel='merchant'`), latest public row is an eligible post-cutoff buyer human public message, and a verified `ConversationReceiptState` row points to an eligible post-cutoff buyer message `>= latest.id`; otherwise strictly `null`.
   - Wired into `GET /api/support/tickets` (`merchantName`, `lastVisibleActivityAt`, `lastMessage`, `readByCounterparty`) and `GET /api/pre-sales` (`lastVisibleActivityAt`, `lastMessage`, `readByCounterparty`), and added additive optional TS types in `src/types/support.ts`.
4. **Integration Tests & Backup Fixture Alignment**:
   - Added `server/src/__tests__/cs-im-list-backend.test.ts` (4 comprehensive tests: internal-note/triage isolation across all internal write paths, mixed pre-sales/support preview + `readByCounterparty` + kill-switch + cutoff + rogue DB pointers, constant query count / zero N+1 + multi-timezone PG session invariance + `EXPLAIN` index plan checks, and exact migration backfill SQL + order events + auto-close cron).
   - Updated historical snapshot fixtures in `server/src/__tests__/cs-m1-migrations-and-backup.test.ts` to strip PR 2's new column/indexes when constructing pre-M1 and pre-PR1/PR2 backup archives and assert clean post-restore recreation.

## Verification Ledger (Bound to Code SHA `969a0778072b32c5d088bf80ef7f0b360130184e`, Node v22.23.1, npm 10.9.8, PG 14)

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check` | 0 | Clean |
| `npm --prefix server run db:migrate:deploy` + `prisma migrate diff` | 0 | 164 migrations applied; `ZERO_PR2_DRIFT` |
| `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build` | 0 | `tsc` + `check:build` passed |
| `npm run build` | 0 | `tsc -b` + `vite build` passed |
| `npm run test:architecture` | 0 | 23/23 passed |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `npm run check:migrations` | 0 | Migration safety passed |
| `npm test -- --run src/pages/SupportTicketPage.test.tsx src/components/preSales/PreSalesAndBuyerSync.test.tsx` | 0 | 78/78 passed (9 + 69) |
| `cs-im-list-backend.test.ts` | 0 | 4/4 passed |
| `cs-read-receipts.test.ts` | 0 | 6/6 passed |
| `support-tickets.test.ts` | 0 | 9/9 passed |
| `pre-sales-conversations.test.ts` | 0 | 4/4 passed |
| `support-after-sales-ai.test.ts` | 0 | 3/3 passed |
| `customer-service-ai-runtime.test.ts` | 0 | 14/14 passed |
| `cs-m1-migrations-and-backup.test.ts` | 0 | 3/3 passed |
| `cs-m1-review-fixes.test.ts` | 0 | 6/6 passed |
| `support-merchant-conversations.test.ts` | 0 | 10/10 passed |
| `cs-realtime-and-auth.test.ts` | 0 | 3/3 passed |
| `support-ban-appeals.test.ts` | 0 | 6/6 passed |

### Not Run Locally (Deferred to GitHub Actions CI)
- PostgreSQL 16 verification (local PostgreSQL is 14.25; GitHub Actions runs PG 16).
- Full Playwright E2E suite and unrelated backend/frontend suites outside customer service / support / backup — covered by GitHub Actions CI (`CI OK`, PR 2 will carry `run-e2e` label).
