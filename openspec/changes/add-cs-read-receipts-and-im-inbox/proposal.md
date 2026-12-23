# Change: Customer Service Read Receipts and IM-Style Unified Message Center

## Why

Buyers in MoNexus customer service currently face two intertwined UX gaps:

1. **No read feedback in merchant chats**: After sending a pre-sales or after-sales message, buyers cannot tell whether any human staff member at the shop has actually viewed their message, increasing repeat follow-ups and wait anxiety.
2. **Card-heavy message list**: `/support` currently renders large separated cards split across two tabs ("售后与工单" / "售前咨询") with no avatars, no latest message preview, no relative timestamps, and no per-conversation unread badge density comparable to familiar IM lists (WeChat / Telegram / QQ), nor a unified multi-channel inbox or desktop multi-column workspace.

Read receipts and IM-style list summaries share the exact same underlying truth: public vs. internal message boundaries, monotonic cursor advancement, and targeted realtime synchronization (`cs.sync`). Designing and shipping them together across Phase 1 (PR 1–3) and Phase 2 (PR 4–6) keeps privacy, authorization, and data contracts coherent from the ground up.

## What Changes

Approved by Owner on 2026-12-23 (D1–D10 all approved as recommended, executed sequentially across 6 PRs):

### Phase 1 — Read Receipts & IM List Upgrade (PR 1–3)
- **PR 1 (`feat/cs-read-receipts-foundation`)**:
  - Publish this OpenSpec change (`add-cs-read-receipts-and-im-inbox`).
  - Bump Privacy Policy to `v1.3` disclosing shop-level read receipts while keeping `CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION = '1.2'` and `privacy` `v1.0`/`v1.1`/`v1.2` byte-for-byte unchanged (D6).
  - Add immutable history cutoff `CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT = 2026-12-23T00:00:00+08:00` (D7) and runtime kill-switch `SystemConfig.csReadReceiptsEnabled` (boolean `0/1`, default `1`).
  - Add independent table `ConversationReceiptState` (`UNIQUE(conversationType, readerSide, conversationId)`) + Prisma migration + portable backup target-only drop registration (D4).
  - Extend merchant `POST .../read` endpoints with optional `publicReceiptMessageId`, atomic monotonic advancement for both `ConversationReadState` and `ConversationReceiptState`, strict server-side message eligibility validation, and no-op `cs.sync` suppression.
  - Project `peerReadReceipt: { lastReadMessageId: number } | null` on buyer pre-sales and after-sales detail responses (including `?afterMessageId` incremental responses) and `receiptEffectiveAt: string | null` on merchant detail responses.
- **PR 2 (`feat/cs-im-list-backend`)**:
  - Add `merchantName`, public-only `lastVisibleActivityAt` (isolating internal notes and admin-only triage metadata from buyer sorting/timestamps, D5), batch `LATERAL` / `DISTINCT ON` public `lastMessage` previews, and derived `readByCounterparty: boolean | null` on buyer pre-sales & ticket list endpoints.
- **PR 3 (`feat/cs-read-receipts-and-im-list-ui`)**:
  - Wire shared 2D real-visibility + ~800ms dwell gate into merchant pre-sales & after-sales chat panels to submit `publicReceiptMessageId`.
  - Render single latest watermark `「商家已读」` on buyer pre-sales & after-sales chats (no `「未读」`, no `✓✓`, no read time, no staff identity, D8).
  - Upgrade `/support` to compact 2-line IM rows (deterministic shop-initial brand avatar with `merchantAvatarUrl` slot, Asia/Shanghai relative timestamps without modifying global `formatTime`, single-line message preview, unread pill `1–99`/`99+`, at most 1 priority status prefix, subtle `已读` indicator on own last message when `unreadCount === 0`, default status filter `all`, D8/D9/D10).

### Phase 2 — Unified Inbox & Desktop Workspace (PR 4–6)
- **PR 4 (`feat/cs-unified-inbox-backend`)**:
  - Add `GET /api/support/inbox?channel=all&status=all&unreadOnly=false&q=...&limit=20&cursor=...` with cross-table top-K merge across `PreSalesConversation` and `SupportTicket`, stable tuple cursor `(lastVisibleActivityAt DESC, sourceType DESC, sourceId DESC)`, business-field search (shop name / product name / order no / ticket no / subject), and channel/unread filters.
- **PR 5 (`feat/cs-unified-inbox-ui`)**:
  - Upgrade `/support` to unified inbox (`全部 / 售前 / 售后 / 平台` + search + filter sheet `全部/进行中/已关闭` & `只看未读` + scroll anchor preservation + "有新消息" pill + realtime `cs.sync`).
- **PR 6 (`feat/cs-desktop-workspace`)**:
  - Desktop Telegram-Desktop-style shared workspace (`>=1280px` 3-column list + chat + order/product context rail; `1024–1279px` 2-column + context drawer; deep-link routes `/pre-sales/:conversationNo` and `/support/:ticketNo` preserved; blank desktop open NEVER auto-selects the first conversation).

## Capabilities

### New Capabilities
- `cs-read-receipts`: Unidirectional shop-level read receipt storage, strict server-side validation, monotonic advancement, targeted `cs.sync` delivery, privacy disclosure `v1.3`, kill-switch, and buyer watermark rendering.
- `cs-im-inbox`: Public-only conversation activity tracking, IM-style list summaries & compact rows, unified cross-channel inbox pagination/search, and desktop multi-column workspace.

### Modified Capabilities
- Legal document registry (`privacy` bumped to `v1.3` without altering `CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION = '1.2'`).
- Customer-service read cursor APIs (`POST /api/pre-sales/:conversationNo/read`, `POST /api/merchant-support/pre-sales/:conversationNo/read`, `POST /api/support/tickets/:ticketNo/read`, `POST /api/merchant-support/tickets/:ticketNo/read`, `POST /api/admin/support-tickets/:ticketNo/read`) with monotonic `advanced` detection and no-op `cs.sync` suppression.

## Impact

- **Database**: One new table `ConversationReceiptState` in PR 1; one new column `SupportTicket.lastVisibleActivityAt` + supporting indexes in PR 2 / PR 4. Zero destructive migrations; portable backup legacy restore drops new target-only tables cleanly.
- **Backend**: `server/src/lib/conversationReadState.ts`, `server/src/lib/systemConfig.ts`, `server/src/modules/legal/documents.ts`, `server/src/modules/preSales/`, `server/src/modules/support/`, `server/src/modules/portable-backups/service.ts`.
- **Frontend**: `src/api/adminConfig.ts`, `src/components/admin/adminConfigMeta.ts` (PR 1); buyer & merchant chat components and `/support` pages (PR 3, PR 5, PR 6).
- **Zero Impact**: `CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION = '1.2'`, active AI disclosure consent checks, merchant AI knowledge publishing, wallet/order/settlement flows, Docker/CI workflows.
