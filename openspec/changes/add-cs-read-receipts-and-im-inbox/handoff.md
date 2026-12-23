# Handoff — Phase 1 · PR 1: Customer Service Read Receipts Foundation

- **Change**: `openspec/changes/add-cs-read-receipts-and-im-inbox`
- **Branch**: `feat/cs-read-receipts-foundation`
- **Base (`origin/develop`)**: `497d4463cdd3be5d3bddacce04cb26b176a5807c`
- **Verified Code Commit SHA**: `658001a7db7ef187bb89e31765d2438bf82f50b8`
- **Status**: Ready for Round 1 independent review (`Astra`)

## Scope Summary (PR 1 of 6)

Owner approved D1–D10 as recommended (2026-12-23 20:36 CST), executed sequentially across Phase 1 (PR 1–3) + Phase 2 (PR 4–6). PR 1 delivers the read-receipt foundation:

1. **OpenSpec (`openspec/changes/add-cs-read-receipts-and-im-inbox/`)**: Complete `proposal.md`, `design.md`, `specs/cs-read-receipts/spec.md`, `specs/cs-im-inbox/spec.md`, and `tasks.md` (validated cleanly with `openspec validate --strict`).
2. **Privacy Policy `v1.3` + Cutoff + Kill-Switch**:
   - `server/src/modules/legal/documents.ts`: added `CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT = new Date('2026-12-23T00:00:00+08:00')` and Privacy Policy `v1.3` (`updatedAt: '2026-12-23'`, `currentVersion: '1.3'`). Strictly preserved `CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION = '1.2'`, `CUSTOMER_SERVICE_AI_DISCLOSURE_EFFECTIVE_AT`, and `privacy` `v1.0`/`v1.1`/`v1.2` byte-for-byte.
   - `server/src/lib/systemConfig.ts`, `src/api/adminConfig.ts`, `src/components/admin/adminConfigMeta.ts`: added boolean `0/1` runtime kill-switch `csReadReceiptsEnabled` (default `1`, group `'AI 辅助'`), requiring zero Docker/env modifications.
3. **Database Schema, Migration & Portable Backup Compatibility**:
   - `server/prisma/schema.prisma` + `server/prisma/migrations/20261223120000_add_conversation_receipt_state/migration.sql`: added independent table `ConversationReceiptState(id, conversationType, conversationId, readerSide, lastViewedPublicMessageId, updatedAt)` with `CHECK` constraints (`conversationType IN ('pre_sales','support')`, `readerSide IN ('merchant')`, `lastViewedPublicMessageId >= 0`) and `UNIQUE("conversationType", "readerSide", "conversationId")`.
   - Registered `ConversationReceiptState` in `server/src/modules/portable-backups/service.ts` (`TARGET_ONLY_LEGACY_TABLES`), `server/src/__tests__/setup.ts` (`TRUNCATE TABLE`), and `server/src/__tests__/cs-m1-migrations-and-backup.test.ts`.
4. **Atomic Monotonic `/read` + Strict Eligibility + Targeted `cs.sync` Suppression**:
   - `server/src/lib/conversationReadState.ts`: upgraded `upsertReadCursorMonotonic` to conditional `ON CONFLICT DO UPDATE ... WHERE existing < EXCLUDED RETURNING` returning `{ lastReadMessageId, lastReadAt, advanced }`; added `upsertPublicReceiptMonotonic`, `getPublicReceiptMessageId`, and `getPublicReceiptMessageIdsBatch`.
   - `server/src/modules/support/merchantMembers.ts`: added `assertActiveMerchantMemberReadInTx` for live membership + `history.read` verification inside shared-locked transactions (`Slot 3 -> 3.5 -> 4`), serializing merchant `/read` against concurrent `removeStaff` / `leaveShop` / `createBan`.
   - `server/src/modules/preSales/*` & `server/src/modules/support/*`:
     - Merchant `/read` schemas (`merchantMarkReadSchema`) accept optional `publicReceiptMessageId` (`int positive`, `<= lastReadMessageId`); buyer & admin `/read` schemas remain strict and reject `publicReceiptMessageId` with `400`.
     - Exact target message verification (never clamping arbitrary IDs): only post-cutoff buyer/requester human public `kind='message'` rows in the same merchant conversation advance `ConversationReceiptState`.
     - Atomic `emitCsSyncInTx` emits self `read_cursor` ONLY when personal cursor advances and buyer `read_receipt` (`scope='buyer'`) ONLY when public receipt advances.
5. **Detail Projections**:
   - Buyer pre-sales & after-sales detail (`GET /api/pre-sales/:conversationNo`, `GET /api/support/tickets/:ticketNo`, both full and `?afterMessageId=X`): exposes minimal `peerReadReceipt: { lastReadMessageId: number } | null` (no staff identity, reader count, or read timestamp; defense-in-depth read validation; `null` for platform tickets or when `csReadReceiptsEnabled !== 1`).
   - Merchant pre-sales & after-sales detail: exposes `receiptEffectiveAt: string | null`.

## Verification Ledger (Bound to Code SHA `658001a7db7ef187bb89e31765d2438bf82f50b8`)

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check` | 0 | Clean |
| `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build` | 0 | `tsc` + `check:build` passed |
| `npm run build` | 0 | `tsc -b` + `vite build` passed |
| `npm run test:architecture` | 0 | 23/23 passed |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `npm run check:migrations` | 0 | Migration safety passed |
| `DATABASE_URL="$TEST_DATABASE_URL" npm --prefix server run db:migrate:deploy` + `prisma migrate diff` check on `ConversationReceiptState` | 0 | 160 migrations applied; zero drift on `ConversationReceiptState` |
| `npm test -- --run src/components/admin/AdminConfigPanel.test.tsx` | 0 | 10/10 passed |
| `REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- src/__tests__/cs-read-receipts.test.ts` | 0 | 4/4 passed |
| `REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- src/__tests__/pre-sales-conversations.test.ts` | 0 | 4/4 passed |
| `REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- src/__tests__/support-after-sales-ai.test.ts` | 0 | 3/3 passed |
| `REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- src/__tests__/legal-pages.test.ts` | 0 | Passed |
| `REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- src/__tests__/system-config.test.ts` | 0 | Passed |
| `REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- src/modules/admin/admin-query.test.ts` | 0 | Passed |
| `REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- src/__tests__/cs-realtime-and-auth.test.ts` | 0 | 3/3 passed |
| `REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- src/__tests__/cs-m1-migrations-and-backup.test.ts` | 0 | 2/2 passed |
| `REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- src/__tests__/cs-m1-review-fixes.test.ts` | 0 | 6/6 passed |
| `REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- src/__tests__/support-tickets.test.ts` | 0 | 9/9 passed |

### Not Run Locally (Deferred to GitHub Actions CI)
- Full repository Playwright E2E suite (including `e2e/legal-pages.spec.ts` and `e2e/paid-customer-service.spec.ts`) — PR 1 will carry `run-e2e` label so full CI + CodeQL + E2E run on GitHub Actions.
- Full unrelated backend test suite (~80+ files outside customer service / legal / admin config / backup) — covered by GitHub Actions backend CI job.
