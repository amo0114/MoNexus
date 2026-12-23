# cs-read-receipts Specification

## Purpose

Define unidirectional, shop-level customer-service read receipts across merchant pre-sales and after-sales conversations, including storage isolation, eligibility validation, monotonic advancement, targeted sync suppression, privacy disclosure decoupling, runtime kill-switch, and UI contracts.

## ADDED Requirements

### Requirement: Independent Shop-Level Read Receipt Storage
The system SHALL persist shop-level public read receipts in a dedicated `ConversationReceiptState` table keyed uniquely by `(conversationType, readerSide, conversationId)`, decoupled from per-user `ConversationReadState` unread cursors. Database CHECK constraints MUST restrict `conversationType` to `('pre_sales', 'support')`, `readerSide` to `('merchant')`, and `lastViewedPublicMessageId >= 0`.

#### Scenario: Personal unread cursor and shop-level public receipt remain decoupled
- **WHEN** a merchant member calls merchant `/read` with `lastReadMessageId` only (omitting `publicReceiptMessageId`)
- **THEN** personal `ConversationReadState` advances to clear unread counts, while `ConversationReceiptState` is not written and zero buyer `cs.sync` signals are emitted.

#### Scenario: Legacy portable backup restore remains compatible
- **WHEN** a pre-M1 or pre-PR1 portable backup archive is restored onto a database migrated past `ConversationReceiptState`
- **THEN** `legacyTargetOnlyDropPrefix` drops target-only `ConversationReceiptState` before `pg_restore --clean`, and post-restore `prisma migrate deploy` recreates it cleanly.

### Requirement: Strict Unidirectional Merchant Receipt Eligibility
Only an authorized live human merchant member (`owner` or active `staff` with `history.read`, not the conversation's buyer/requester) calling merchant `/read` with `publicReceiptMessageId` (`<= lastReadMessageId`) SHALL advance `ConversationReceiptState`. The server MUST verify the exact target message row (never clamping an arbitrary ID) is an eligible post-cutoff buyer human public message in the same merchant conversation.

#### Scenario: Eligible buyer human message in pre-sales or merchant after-sales advances receipt
- **WHEN** an authorized shop owner or active staff member posts `{ lastReadMessageId: M, publicReceiptMessageId: M }` for a buyer human public `kind='message'` created at or after `CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT`
- **THEN** `ConversationReceiptState.lastViewedPublicMessageId` atomically advances to `M` and the response returns `publicReceiptMessageId: M`.

#### Scenario: Ineligible targets never advance receipt while preserving personal unread clearing
- **WHEN** `publicReceiptMessageId` targets a merchant/AI/admin reply, `merchant_internal` or `internal` note, system `event`, `product_card`, nonexistent ID, another conversation's message, or a pre-cutoff message (`createdAt < CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT`)
- **THEN** `ConversationReceiptState` is unchanged, zero buyer `cs.sync` signals are emitted, no cross-conversation existence leaks, and personal `ConversationReadState` still updates for `lastReadMessageId`.

#### Scenario: Unauthorized, cross-shop, revoked, buyer, and admin callers cannot advance receipt
- **WHEN** another shop's member calls merchant `/read`
- **THEN** the server returns `404` without touching `ConversationReceiptState`.
- **WHEN** a revoked staff or banned member calls merchant `/read` (including concurrently with `removeStaff` or `leaveShop`)
- **THEN** the server returns `403` without advancing `ConversationReceiptState`, while previously committed receipts remain intact.
- **WHEN** a buyer or admin includes `publicReceiptMessageId` on buyer `/read` or admin `/read`
- **THEN** schema validation rejects the request with `400`, and `ConversationReceiptState` is never written.

### Requirement: Atomic Monotonic Cursors and No-Op `cs.sync` Suppression
Both `ConversationReadState` and `ConversationReceiptState` MUST advance via atomic conditional upserts (`ON CONFLICT DO UPDATE ... WHERE existing < EXCLUDED RETURNING`) so concurrent or out-of-order requests never regress cursors. Self `cs.sync` (`trigger = 'read_cursor'`) and buyer `cs.sync` (`scope = 'buyer'`, `trigger = 'read_receipt'`) MUST be emitted ONLY when the respective state strictly advances (`advanced === true`).

#### Scenario: Concurrent multi-staff views emit strictly one buyer sync
- **WHEN** multiple shop members concurrently submit `publicReceiptMessageId: M` for the same eligible buyer message `M`
- **THEN** `ConversationReceiptState.lastViewedPublicMessageId` settles at `M` and strictly ONE buyer `cs.sync` signal (`trigger = 'read_receipt'`) is emitted inside the committing transaction.

#### Scenario: Duplicate or lower ID replays emit zero sync signals
- **WHEN** a caller replays the same `publicReceiptMessageId: M` or submits a lower ID `M' < M`
- **THEN** `ConversationReceiptState.lastViewedPublicMessageId` remains `M` and zero buyer `cs.sync` signals are emitted.

### Requirement: Minimal Buyer Projection and Merchant Cutoff Disclosure
Buyer detail endpoints (`GET /api/pre-sales/:conversationNo`, `GET /api/support/tickets/:ticketNo`, full and `?afterMessageId=X`) SHALL return `peerReadReceipt: { lastReadMessageId: number } | null` with no staff identity, reader count, or read timestamp. Merchant detail endpoints SHALL return `receiptEffectiveAt: string | null`.

#### Scenario: Incremental buyer sync surfaces advanced receipt without new messages
- **WHEN** a merchant advances `ConversationReceiptState` to `M` and the buyer requests `?afterMessageId=M`
- **THEN** `messages` is `[]` and `peerReadReceipt` is `{ lastReadMessageId: M }` with strictly one key (`lastReadMessageId`).

#### Scenario: Platform tickets and ineligible stored pointers project null
- **WHEN** a requester fetches a `channel = 'platform'` ticket, or `csReadReceiptsEnabled !== 1`, or a stored receipt fails defense-in-depth message/cutoff validation
- **THEN** `peerReadReceipt` is `null`.

### Requirement: Privacy Policy v1.3, AI v1.2 Decoupling, and Runtime Kill-Switch
The legal registry SHALL publish Privacy Policy `v1.3` (`updatedAt: '2026-12-23'`, `currentVersion: '1.3'`) disclosing unidirectional shop-level read receipts and historical cutoff `2026-12-23 00:00 Asia/Shanghai`, while keeping `CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION = '1.2'` and historical `privacy` `v1.0`/`v1.1`/`v1.2` hashes unchanged. `SystemConfig.csReadReceiptsEnabled` (`0/1`, default `1`) MUST allow immediate runtime toggling without Docker or env changes.

#### Scenario: Disabling kill-switch halts advancement and hides projection
- **WHEN** an admin sets `SystemConfig.csReadReceiptsEnabled = 0`
- **THEN** merchant `/read` skips `ConversationReceiptState` writes, emits zero `read_receipt` `cs.sync`, and returns `publicReceiptMessageId: null`; buyer detail returns `peerReadReceipt: null`; merchant detail returns `receiptEffectiveAt: null`; personal unread counts remain unaffected.

#### Scenario: Privacy v1.3 leaves AI disclosure v1.2 intact
- **WHEN** `privacy.currentVersion` is `'1.3'`
- **THEN** `CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION` remains `'1.2'`, `privacy` `v1.0`/`v1.1`/`v1.2` keep identical `contentHash` values, and AI disclosure / knowledge publishing flows continue working with `'1.2'`.

### Requirement: Merchant Real-Visibility Dwell Gate and Buyer Single Watermark (Phase 1 PR 3)
Merchant pre-sales and after-sales chat panels SHALL submit `publicReceiptMessageId` only when the tab is active, `receiptEffectiveAt` is non-null, and an eligible buyer message has remained unoccluded in the 2D viewport for at least ~800ms. Buyer chat panels SHALL display at most ONE `「商家已读」` label below the latest eligible buyer message with `id <= peerReadReceipt.lastReadMessageId`, never showing `「未读」`, `✓✓`, read times, or staff identities.

#### Scenario: Single latest watermark advances cleanly without unread labels
- **WHEN** a buyer sends messages #1 and #2 and `peerReadReceipt.lastReadMessageId` advances from #1 to #2, then sends unread #3
- **THEN** only message #2 displays `「商家已读」`, while #1 and #3 display no read or unread indicator.
