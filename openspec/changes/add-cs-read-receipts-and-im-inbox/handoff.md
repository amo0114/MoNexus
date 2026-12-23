# Handoff — Phase 1 · PR 1: Customer Service Read Receipts Foundation

- **Change**: `openspec/changes/add-cs-read-receipts-and-im-inbox`
- **Branch**: `feat/cs-read-receipts-foundation`
- **Base (`origin/develop`)**: `497d4463cdd3be5d3bddacce04cb26b176a5807c`
- **Round 1 Snapshot**: `c752f6f3c282cbda03a910c2c93a19dabe11a79d`
- **Verified Code Commit SHA**: `552ddf64830c60b7f61a904231a09121b911c320`
- **Status**: Ready for Round 2 independent review (`Astra`)

## Scope Summary (PR 1 of 6)

Owner approved D1–D10 as recommended (2026-12-23 20:36 CST), executed sequentially across Phase 1 (PR 1–3) + Phase 2 (PR 4–6). PR 1 delivers the read-receipt foundation:

1. **OpenSpec (`openspec/changes/add-cs-read-receipts-and-im-inbox/`)**: Complete `proposal.md`, `design.md`, `specs/cs-read-receipts/spec.md`, `specs/cs-im-inbox/spec.md`, and `tasks.md` (validated cleanly with `openspec validate --strict`).
2. **Privacy Policy `v1.3` + Cutoff + Versioned AI Disclosure Links + Kill-Switch**:
   - `server/src/modules/legal/documents.ts`: added `CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT = new Date('2026-12-23T00:00:00+08:00')` and Privacy Policy `v1.3` (`updatedAt: '2026-12-23'`, `currentVersion: '1.3'`). Strictly preserved `CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION = '1.2'`, `CUSTOMER_SERVICE_AI_DISCLOSURE_EFFECTIVE_AT`, and `privacy` `v1.0`/`v1.1`/`v1.2` byte-for-byte.
   - `src/components/support/AiDisclosureBanner.tsx`, `src/components/merchant/MerchantCsKnowledgeTab.tsx`, `src/pages/legal/LegalDocumentPage.tsx`: pinned AI disclosure and merchant publish links to `/privacy?version=1.2`; `LegalDocumentPage` parses & validates `?version=`, isolates `(slug, version)` at render time, drops stale responses, and passes `version` to `getLegalDocument`.
   - `server/src/lib/systemConfig.ts`, `src/api/adminConfig.ts`, `src/components/admin/adminConfigMeta.ts`, `src/components/admin/AdminConfigPanel.tsx`: added boolean `0/1` runtime kill-switch `csReadReceiptsEnabled` (default `1`, group `'AI 辅助'`, `settingsManageAccessible: true` so `settings.manage`-only admins can toggle it without exposing `ai.manage`-gated panels/keys). Zero Docker/env modifications.
3. **Database Schema, Migration & Portable Backup Compatibility**:
   - `server/prisma/schema.prisma` + `server/prisma/migrations/20261223120000_add_conversation_receipt_state/migration.sql`: added independent table `ConversationReceiptState` with `CHECK` constraints and `UNIQUE("conversationType", "readerSide", "conversationId")`.
   - Registered `ConversationReceiptState` in `server/src/modules/portable-backups/service.ts` (`TARGET_ONLY_LEGACY_TABLES`), `server/src/__tests__/setup.ts`, and `server/src/__tests__/cs-m1-migrations-and-backup.test.ts` (covering both pre-M1 and M1-only-missing-receipt backups).
4. **Atomic Monotonic `/read` + Strict Eligibility + Kill-Switch Serialization + Post-Commit Metrics**:
   - `server/src/lib/csLocks.ts`: added Slot 2 `lockCsReadReceiptsConfigShared` / `lockCsReadReceiptsConfigExclusive` (`CS_PLATFORM_CONFIG_LOCK_CLASS, 2`).
   - `server/src/lib/conversationReadState.ts`: conditional `ON CONFLICT DO UPDATE ... WHERE existing < EXCLUDED RETURNING` returning `advanced: boolean` for both `ConversationReadState` and `ConversationReceiptState`.
   - `server/src/lib/realtimeCsSync.ts`: added `PendingCsSyncMetric`, `recordCsSyncMetrics`, and `options.deferMetrics` on `emitCsSyncInTx` so `pg_notify` stays transactional while `monexus_cs_sync_signals_total` increments only after commit succeeds.
   - `server/src/modules/preSales/*` & `server/src/modules/support/*`: Slot 2 → 3 → 3.5 → 4 shared locks + live membership check (`assertActiveMerchantMemberReadInTx`), exact message eligibility & cutoff checks, and minimal buyer `peerReadReceipt` / merchant `receiptEffectiveAt` projections.

## Round 1 Findings Closed (`c752f6f3..552ddf64`)

| ID | Level | Fix Summary | Regression Coverage |
|---|---|---|---|
| P1-01 | P1 | Added Slot 2 advisory lock (`lockCsReadReceiptsConfigShared` on merchant `/read` before Slot 3→3.5→4; `lockCsReadReceiptsConfigExclusive` in `updateSystemConfig` for `csReadReceiptsEnabled`), covering missing-row default `1` and real `FOR UPDATE` row-lock contention. | `server/src/__tests__/cs-read-receipts.test.ts` (both directions, pre-sales + after-sales) |
| P1-02 | P1 | Updated `AiDisclosureBanner` & `MerchantCsKnowledgeTab` to link `/privacy?version=1.2`; updated `LegalDocumentPage` to read/validate `?version=`, isolate `(slug, version)` render state, ignore stale responses, and pass `version` to `getLegalDocument`. | `src/pages/legal/LegalDocumentPage.test.tsx`, `src/components/support/TicketThread.test.tsx`, `src/pages/merchant/MerchantCustomerServicePage.test.tsx`, `e2e/paid-customer-service.spec.ts` |
| P2-01 | P2 | Added `deferMetrics` option to `emitCsSyncInTx` + `recordCsSyncMetrics` called strictly after `prisma.$transaction` commits in both merchant `/read` services. | `server/src/__tests__/cs-read-receipts.test.ts` (deferred constraint trigger failing at COMMIT on pre-sales & after-sales; 0 metric delta) |
| P2-02 | P2 | Added `settingsManageAccessible: true` on `csReadReceiptsEnabled` in `adminConfigMeta.ts`; `AdminConfigPanel` shows `AI 辅助` tab for `settings.manage`-only admins with strictly `settingsManageAccessible` items while keeping `AdminAiSettingsPanel` & AI-exclusive keys gated by `ai.manage`. | `src/components/admin/AdminConfigPanel.test.tsx` (`['settings.manage']` vs `['settings.manage', 'ai.manage']`) |
| P3-01 | P3 | Pinned exact SHA-256 baseline hashes for historical `privacy` `v1.0`, `v1.1`, and `v1.2`. | `server/src/__tests__/legal-pages.test.ts` |
| P3-02 | P3 | Added dedicated restore/migrate/rollback test for an M1-migrated backup missing only `ConversationReceiptState` (verifying `legacyTargetOnlyDropPrefix` contains strictly that one table drop with zero pre-M1 preamble). Raised backup test timeouts (`240_000`/`180_000`) to avoid 120s edge flakiness across 160 migrations. | `server/src/__tests__/cs-m1-migrations-and-backup.test.ts` |

## Verification Ledger (Bound to Code SHA `552ddf64830c60b7f61a904231a09121b911c320`)

| Check / Command | Exit Code | Result |
|---|---|---|
| `openspec validate add-cs-read-receipts-and-im-inbox --strict` | 0 | Valid |
| `git diff --check` | 0 | Clean |
| `NODE_OPTIONS="--max-old-space-size=4096" npm --prefix server run build` | 0 | `tsc` + `check:build` passed |
| `npm run build` | 0 | `tsc -b` + `vite build` passed |
| `npm run test:architecture` | 0 | 23/23 passed |
| `npm run check:architecture` | 0 | Compose env, boundaries, OpenAPI passed |
| `npm run check:migrations` | 0 | Migration safety passed |
| `npm test -- --run src/components/admin/AdminConfigPanel.test.tsx src/components/support/TicketThread.test.tsx src/pages/legal/LegalDocumentPage.test.tsx src/pages/merchant/MerchantCustomerServicePage.test.tsx` | 0 | 24/24 passed |
| `REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- src/__tests__/cs-read-receipts.test.ts` | 0 | 6/6 passed |
| `REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- src/__tests__/cs-m1-migrations-and-backup.test.ts` | 0 | 3/3 passed |
| `REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- src/__tests__/legal-pages.test.ts src/__tests__/system-config.test.ts src/__tests__/pre-sales-conversations.test.ts src/__tests__/support-after-sales-ai.test.ts` | 0 | 58/58 passed |

### Not Run Locally (Deferred to GitHub Actions CI)
- Full Playwright E2E suite (including `e2e/legal-pages.spec.ts` and `e2e/paid-customer-service.spec.ts`) — PR 1 will carry `run-e2e` label so full CI + CodeQL + E2E run on GitHub Actions.
- Unrelated backend/frontend suites outside customer service / legal / admin config / backup — covered by GitHub Actions CI (`CI OK`).
