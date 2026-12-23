## 1. Phase 1 · PR 1 — Read Receipts Foundation (`feat/cs-read-receipts-foundation`)

- [x] 1.1 Create OpenSpec change `add-cs-read-receipts-and-im-inbox` (`proposal.md`, `design.md`, `specs/cs-read-receipts/spec.md`, `specs/cs-im-inbox/spec.md`, `tasks.md`) and validate strictly
- [x] 1.2 Add `CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT` (`2026-12-23T00:00:00+08:00`) and Privacy Policy `v1.3` in `server/src/modules/legal/documents.ts` while keeping `CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION = '1.2'` and `v1.0`/`v1.1`/`v1.2` unchanged
- [x] 1.3 Add `SystemConfig.csReadReceiptsEnabled` (`0/1`, default `1`) in `server/src/lib/systemConfig.ts`, `src/api/adminConfig.ts`, `src/components/admin/adminConfigMeta.ts`, and update `system-config.test.ts` & `legal-pages.test.ts`
- [x] 1.4 Add Prisma model `ConversationReceiptState` + forward migration `20261223120000_add_conversation_receipt_state` with CHECK constraints and unique index, register in `portable-backups/service.ts`, `setup.ts`, and `cs-m1-migrations-and-backup.test.ts`
- [x] 1.5 Upgrade `upsertReadCursorMonotonic` and add `upsertPublicReceiptMonotonic` / read-receipt helpers in `server/src/lib/conversationReadState.ts` with atomic conditional upsert `advanced` detection
- [x] 1.6 Extend merchant pre-sales & after-sales `/read` endpoints with optional `publicReceiptMessageId` (`<= lastReadMessageId`), live membership shared-lock verification (`assertActiveMerchantMemberReadInTx`), exact message eligibility & cutoff checks, and atomic no-op-suppressed `cs.sync`
- [x] 1.7 Project `peerReadReceipt: { lastReadMessageId } | null` on buyer pre-sales & after-sales detail responses (including `?afterMessageId` incremental sync) and `receiptEffectiveAt: string | null` on merchant detail responses
- [x] 1.8 Add comprehensive backend integration tests (`server/src/__tests__/cs-read-receipts.test.ts`) and verify build, architecture, migrations, and all affected test suites

## 2. Phase 1 · PR 2 — IM List Backend (`feat/cs-im-list-backend`)

- [ ] 2.1 Add `SupportTicket.lastVisibleActivityAt` column, backfill migration, and update public vs. internal write paths so internal notes/admin triage never bump buyer-visible activity
- [ ] 2.2 Extend `GET /api/pre-sales` and `GET /api/support/tickets` with `merchantName`, `lastVisibleActivityAt`, single-batch public `lastMessage` previews, and batch `readByCounterparty` derivation
- [ ] 2.3 Add backend integration tests for internal-note isolation, batch preview summaries, `readByCounterparty`, permissions, and `EXPLAIN` query plans

## 3. Phase 1 · PR 3 — Read Receipts & IM List UI (`feat/cs-read-receipts-and-im-list-ui`)

- [ ] 3.1 Implement shared 2D real-visibility + ~800ms dwell gate and wire `publicReceiptMessageId` into `MerchantPreSalesSheet` and `MerchantSupportPage`
- [ ] 3.2 Render single latest `「商家已读」` watermark on buyer pre-sales and after-sales chats (no `「未读」`, no `✓✓`, no timestamp/staff identity)
- [ ] 3.3 Upgrade `/support` list to compact 2-line IM rows (deterministic shop-initial avatar + `merchantAvatarUrl` slot, Shanghai relative time helper, public preview, unread pill, max 1 status prefix, subtle `已读`, default `all`) with unit & Playwright E2E tests

## 4. Phase 2 · PR 4 — Unified Inbox Backend (`feat/cs-unified-inbox-backend`)

- [ ] 4.1 Implement `GET /api/support/inbox` cross-table top-K merge with opaque tuple cursor `(lastVisibleActivityAt DESC, sourceType DESC, sourceId DESC)`, channel/status/unreadOnly filters, and business-field search `q`
- [ ] 4.2 Add supporting DB indexes (CONCURRENTLY where applicable) and backend integration tests for tie-breaking, pagination stability, search, and isolation

## 5. Phase 2 · PR 5 — Unified Inbox Frontend (`feat/cs-unified-inbox-ui`)

- [ ] 5.1 Switch `/support` to `GET /api/support/inbox` with channel tabs (`全部 / 售前 / 售后 / 平台`), search bar, compact filter sheet, scroll anchor preservation, "有新消息" pill, and realtime `cs.sync`
- [ ] 5.2 Add frontend unit tests and Playwright E2E coverage for unified inbox filtering, search, scroll anchoring, and realtime updates

## 6. Phase 2 · PR 6 — Desktop Multi-Column Workspace (`feat/cs-desktop-workspace`)

- [ ] 6.1 Build Telegram-Desktop-style responsive 3-column (`>=1280px`) / 2-column + drawer (`1024–1279px`) shared workspace across `/support`, `/support/:ticketNo`, and `/pre-sales/:conversationNo` with zero auto-selection on blank open
- [ ] 6.2 Add unit and desktop/mobile Playwright E2E tests verifying deep links, keyboard/read safety, and zero auto-read on blank desktop `/support`
