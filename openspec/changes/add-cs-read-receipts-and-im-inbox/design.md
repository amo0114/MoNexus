# Design: Customer Service Read Receipts & IM-Style Unified Message Center

## Context

MoNexus currently splits buyer customer service across two Prisma models:
- `PreSalesConversation` / `PreSalesMessage` (pre-sales inquiries with a shop; no visibility column; `authorRole IN ('buyer','merchant','system')`, `senderType IN ('human','ai','system')`, `kind IN ('message','event','product_card')`).
- `SupportTicket` / `SupportTicketMessage` (merchant after-sales order conversations with `channel='merchant'`, plus platform tickets and ban appeals with `channel='platform'`; `visibility IN ('public','merchant_internal','internal')`, `authorRole IN ('user','merchant','admin','system')`, `senderType IN ('human','ai','system')`, `kind IN ('message','event')`).

Per-user unread cursors are stored in `ConversationReadState(principalUserId, participantRole, conversationType, conversationId, lastReadMessageId, lastReadAt)`. Realtime updates use PostgreSQL `LISTEN/NOTIFY` over `monexus_notification_created_v1` carrying strictly a 4-key zero-body JSON payload `{ v: 1, kind: 'cs_sync', recipientUserId, scope }`.

## Goals / Non-Goals

### Goals
- Provide trustworthy, unidirectional **shop-level** read receipts so buyers know when any authorized human merchant member has genuinely viewed their public message, without pressuring buyers or leaking staff identity/timestamps.
- Keep `ConversationReadState` (per-user unread counters) completely independent from `ConversationReceiptState` (shop-level public receipt watermark).
- Prevent notification/SSE storms via atomic PostgreSQL conditional upserts (`WHERE existing < EXCLUDED RETURNING`) that emit `cs.sync` ONLY when a cursor or receipt strictly advances.
- Isolate buyer-facing timestamps and message previews from internal merchant/admin notes (`lastVisibleActivityAt` in PR 2).
- Upgrade `/support` into a compact IM-style message list (Phase 1) and unified cross-channel inbox + desktop workspace (Phase 2) without breaking deep links or triggering unwanted auto-reads.

### Non-Goals
- No buyer-to-merchant read receipts (D2: unidirectional only; never pressure buyers or expose buyer read status to shops).
- No read receipts for platform tickets (`channel='platform'`), AI replies, admin/platform reads, internal notes, system events, or product context cards (D2, D3).
- No backfilling of historical messages created before `CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT` (D7).
- No per-staff attribution, reader counts, or read timestamps exposed to buyers (D6, D8).
- No modification to `CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION = '1.2'`, global `formatTime`, Dockerfiles, or CI workflows.

## Decisions

### D1–D3: Unidirectional Shop-Level Receipt Semantics
- Only `readerSide = 'merchant'` is persisted in `ConversationReceiptState`.
- Only live authorized human shop members (`owner` or active `staff` with `history.read` capability, excluding a member viewing their own buyer conversation) can advance `ConversationReceiptState`.
- Eligible target message rules (server-authoritative, exact PK match — NEVER clamped to latest message):
  - **Pre-sales (`pre_sales`)**: `PreSalesMessage` with `id = publicReceiptMessageId`, `conversationId = conv.id`, `kind = 'message'`, `authorRole = 'buyer'`, `senderType = 'human'`, `authorUserId = conv.buyerUserId`, `createdAt >= CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT`.
  - **After-sales (`support`)**: `SupportTicket` MUST have `channel = 'merchant'`; `SupportTicketMessage` with `id = publicReceiptMessageId`, `ticketId = ticket.id`, `kind = 'message'`, `visibility = 'public'`, `authorRole = 'user'`, `senderType = 'human'`, `authorUserId = ticket.requesterUserId`, `createdAt >= CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT`.
- Staff removal/revocation NEVER revokes an already-committed shop-level receipt. Concurrent kill-switch toggles and staff revocation are serialized via canonical shared locks: Slot 2 (`lockCsReadReceiptsConfigShared`) → Slot 3 (`lockAccountGovernanceSharedAsc`) → Slot 3.5 (`lockMerchantStaffShared`) → Slot 4 (`lockMerchantRowShared`) → `assertActiveMerchantMemberReadInTx`. Admin `csReadReceiptsEnabled` updates acquire Slot 2 (`lockCsReadReceiptsConfigExclusive`).

### D4: Independent `ConversationReceiptState` Storage & Atomic Monotonic Upsert
```prisma
model ConversationReceiptState {
  id                        Int      @id @default(autoincrement())
  conversationType          String // pre_sales | support
  conversationId            Int
  readerSide                String // merchant
  lastViewedPublicMessageId Int      @default(0)
  updatedAt                 DateTime @updatedAt @db.Timestamptz(3)

  @@unique([conversationType, readerSide, conversationId])
}
```
- Database CHECK constraints enforce `conversationType IN ('pre_sales', 'support')`, `readerSide IN ('merchant')`, and `lastViewedPublicMessageId >= 0`.
- The unique index on `(conversationType, readerSide, conversationId)` serves both `ON CONFLICT` upserts and PR 2's batch `WHERE conversationType = $1 AND readerSide = $2 AND conversationId = ANY($3)` lookup without needing a redundant secondary index.
- Both `upsertReadCursorMonotonic` and `upsertPublicReceiptMonotonic` use:
  ```sql
  INSERT INTO ... VALUES (...)
  ON CONFLICT (...) DO UPDATE SET ...
  WHERE existing < EXCLUDED
  RETURNING ...
  ```
  - Returns 1 row (`advanced = true`) ONLY when the stored ID strictly increases (`> 0` on initial insert, or `> previous` on update).
  - Returns 0 rows (`advanced = false`, zero heap write) on duplicate or lower IDs; caller reads existing row if needed and suppresses `cs.sync`.
- When merchant `/read` strictly advances `ConversationReceiptState` (`advanced === true`), emit a single zero-body `cs.sync` to the buyer (`scope = 'buyer'`, `trigger = 'read_receipt'`) inside the same transaction via `emitCsSyncInTx(..., { deferMetrics })` so `pg_notify` commits atomically with the receipt row while `monexus_cs_sync_signals_total` increments only after commit succeeds (preventing rollback overcounting).
- Self `cs.sync` (`trigger = 'read_cursor'`) is emitted ONLY when personal `ConversationReadState` strictly advances (`advanced === true`).

### D5: Public-Only Activity Isolation (`lastVisibleActivityAt`, PR 2)
- Internal notes (`visibility IN ('merchant_internal', 'internal')`) and admin-only triage actions (`assign`, `priority`) currently bump `SupportTicket.lastActivityAt`, which leaks internal activity into buyer list ordering and timestamps.
- PR 2 introduces `SupportTicket.lastVisibleActivityAt` updated exclusively on public messages/events, backfilled from the latest public message/event (falling back to `createdAt`), and used for buyer list sorting, relative timestamps, and Phase 2 unified inbox ordering.

### D6 & D7: Legal `privacy` v1.3 Decoupling, Cutoff & Runtime Kill-Switch
- `server/src/modules/legal/documents.ts`:
  - `CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION` remains `'1.2'` and `privacy` versions `1.0`, `1.1`, `1.2` remain byte-for-byte unchanged so existing AI consent hashes, buyer AI disclosure checks, and merchant knowledge publishing experience zero disruption. AI disclosure links (`AiDisclosureBanner`, `MerchantCsKnowledgeTab`) explicitly target `/privacy?version=1.2`, and `LegalDocumentPage` parses and isolates the `version` query parameter so pinned disclosures always display the exact consented text while `/privacy` shows the latest `v1.3`.
  - Append `privacy` `v1.3` (`updatedAt: '2026-12-23'`, `currentVersion: '1.3'`) clearly disclosing unidirectional shop-level read receipts, lack of staff identity/timestamp exposure, exclusion of platform tickets/AI/internal notes, historical cutoff, and platform kill-switch.
  - Export `CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT = new Date('2026-12-23T00:00:00+08:00')`.
- Runtime kill-switch: `SystemConfig.csReadReceiptsEnabled` (`0/1` boolean switch, default `1`, group `'AI 辅助'`, exposed in `src/api/adminConfig.ts` and `src/components/admin/adminConfigMeta.ts` with `settingsManageAccessible: true` so `settings.manage`-only admins can toggle it without exposing `ai.manage`-gated panels/keys, and requiring zero Docker or `.env` modifications).
  - When `csReadReceiptsEnabled !== 1`: merchant `/read` does NOT write `ConversationReceiptState`, emits zero `read_receipt` `cs.sync`, returns `publicReceiptMessageId: null`; buyer detail returns `peerReadReceipt: null`; merchant detail returns `receiptEffectiveAt: null`; unread counts remain completely unaffected.

### D8–D10: Buyer Detail Projection, Merchant Dwell Gate, IM Rows & Unified Desktop Workspace (PR 1–PR 6)
- **PR 1 API shapes**:
  - Merchant `/read` body: `{ lastReadMessageId: number, publicReceiptMessageId?: number }` (strict; `publicReceiptMessageId <= lastReadMessageId` enforced). Buyer & admin `/read` schemas remain strictly `{ lastReadMessageId }` and reject unexpected `publicReceiptMessageId` with 400.
  - Merchant `/read` response: `{ conversationNo|ticketNo, lastReadMessageId, lastReadAt, publicReceiptMessageId: number | null }`.
  - Buyer detail (`GET /api/pre-sales/:conversationNo`, `GET /api/support/tickets/:ticketNo`, both full and `?afterMessageId=X`): adds `peerReadReceipt: { lastReadMessageId: number } | null` (validated against the same eligibility + cutoff predicate on read for defense-in-depth; NEVER exposes `updatedAt`, reader identity, or reader count; ALWAYS `null` for `channel='platform'` or when kill-switch is `0`).
  - Merchant detail (`GET /api/merchant-support/pre-sales/:conversationNo`, `GET /api/merchant-support/tickets/:ticketNo`): adds `receiptEffectiveAt: string | null`.
- **PR 3 Merchant dwell gate & Buyer watermark**:
  - Merchant panels use shared 2D real-visibility + ~800ms dwell gate (reusing the R4 occlusion-aware visibility model) to send `publicReceiptMessageId` only after a human merchant member keeps an eligible buyer message genuinely visible in an active foreground tab.
  - Buyer renders at most ONE `「商家已读」` label below the latest buyer human public message with `id <= peerReadReceipt.lastReadMessageId` (no `「未读」`, no `✓✓`, no read time, no staff identity).
- **PR 3 / PR 5 / PR 6 IM List & Unified Workspace**:
  - Deterministic shop-initial brand avatar (with optional `merchantAvatarUrl` slot), Asia/Shanghai relative timestamps (`HH:mm` / `昨天` / `周X` / `M月D日` / `YYYY/M/D`, separate helper leaving global `formatTime` untouched), single-line public preview, unread pill (`1–99` / `99+`), max 1 priority status prefix, subtle `已读` text when own last message has `readByCounterparty === true` and `unreadCount === 0`, default status filter `all`.
  - Phase 2 `GET /api/support/inbox` uses keyset tuple cursor `(lastVisibleActivityAt DESC, sourceType DESC, sourceId DESC)` over top-K slices from `PreSalesConversation` and `SupportTicket`, with business-field search (merchant name, product name, order no, ticket no, subject).
  - Phase 2 desktop workspace (`>=1280px` 3-column, `1024–1279px` 2-column + context drawer) keeps existing deep links working and displays a clean empty placeholder on bare `/support` (never auto-opening the first thread).

## Risks / Trade-offs

- **Risk: Pre-M1 / M1 portable backup restore onto post-PR1 DB** → Mitigated by registering `ConversationReceiptState` in `TARGET_ONLY_LEGACY_TABLES` (`server/src/modules/portable-backups/service.ts`) and covering it in `cs-m1-migrations-and-backup.test.ts`.
- **Risk: Concurrent staff revocation vs. merchant `/read` advancing receipt** → Mitigated by acquiring canonical shared locks (Slot 3 → Slot 3.5 → Slot 4) and calling `assertActiveMerchantMemberReadInTx` inside the merchant `/read` transaction before advancing `ConversationReceiptState`.
- **Risk: Duplicate `/read` or multi-staff simultaneous viewing causing buyer `cs.sync` floods** → Mitigated by PostgreSQL `ON CONFLICT DO UPDATE ... WHERE existing < EXCLUDED RETURNING`, guaranteeing at most 1 `cs.sync` per strictly advancing watermark.
- **Risk: `privacy` version bump affecting AI disclosure checks** → Mitigated by keeping `CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION = '1.2'` strictly decoupled from `privacy.currentVersion = '1.3'` and preserving `v1.0`/`v1.1`/`v1.2` verbatim with hash regression tests.

## Migration Plan

1. Deploy PR 1 migration `20261223120000_add_conversation_receipt_state` via `npm --prefix server run db:migrate:deploy` (pure `CREATE TABLE` + `CHECK` + `CREATE UNIQUE INDEX`, zero locks on existing tables).
2. Rollback / incident mitigation: set `SystemConfig.csReadReceiptsEnabled = 0` via Admin System Config UI or `PUT /api/admin/config/csReadReceiptsEnabled` to immediately disable receipt advancement, `read_receipt` `cs.sync`, and buyer `peerReadReceipt` projection with zero downtime.
