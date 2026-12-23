# cs-im-inbox Specification

## Purpose

Define the IM-style customer service message list upgrade (Phase 1 PR 2–3) and the unified multi-channel inbox plus desktop multi-column workspace (Phase 2 PR 4–6), including public activity isolation, list previews, derived counterparty read state, stable cross-table pagination, business-field search, and workspace ergonomics.

## ADDED Requirements

### Requirement: Public-Only Activity Isolation on Support Tickets (Phase 1 PR 2)
`SupportTicket` SHALL maintain `lastVisibleActivityAt` updated exclusively on buyer-visible public messages or public events (never on `merchant_internal` notes, `internal` notes, or admin triage mutations), backfilled from each ticket's latest public row or `createdAt`. Buyer ticket lists and the unified inbox MUST sort and display timestamps using `lastVisibleActivityAt`.

#### Scenario: Internal note does not reorder buyer list or update buyer timestamp
- **WHEN** a merchant posts a `merchant_internal` note or an admin changes ticket assignee or priority
- **THEN** `SupportTicket.lastVisibleActivityAt` stays unchanged, and buyer list ordering, relative time, and `lastMessage` preview remain unaffected.

### Requirement: Batch IM List Summaries on Buyer Endpoints (Phase 1 PR 2)
`GET /api/pre-sales` and `GET /api/support/tickets` SHALL expose `merchantName` (on merchant tickets), `lastVisibleActivityAt`, batch-queried public-only `lastMessage` previews, and batch-derived `readByCounterparty: boolean | null` computed from `ConversationReceiptState` without N+1 queries.

#### Scenario: Buyer list row includes public preview and counterparty read indicator
- **WHEN** a buyer fetches a page of pre-sales conversations or support tickets
- **THEN** `lastMessage` reflects only public messages/events (never internal notes), and `readByCounterparty` is `true` only when the latest public message is an eligible post-cutoff buyer message with `id <= lastViewedPublicMessageId` and `csReadReceiptsEnabled === 1`, otherwise `null`.

### Requirement: Compact IM-Style Message List Rows on `/support` (Phase 1 PR 3)
The `/support` list SHALL render compact 2-line IM rows with a deterministic shop-initial avatar (plus `merchantAvatarUrl` slot) or platform icon, Asia/Shanghai relative timestamp (leaving global `formatTime` unchanged), single-line `lastMessage` preview with at most one priority status prefix, unread pill (`1–99`/`99+`) or subtle `已读` cue, and default status filter `all`.

#### Scenario: IM list row stays clean without badge overload
- **WHEN** a buyer opens `/support`
- **THEN** status defaults to `all`, each row displays compact 2-line density with avatar, relative time, at most one priority status prefix (`已介入`/`等待人工`/`待确认`/`已关闭`), single-line public preview, and either unread count pill or subtle `已读` when `unreadCount === 0` and `readByCounterparty === true`.

### Requirement: Unified Multi-Channel Inbox API (Phase 2 PR 4)
The system SHALL expose `GET /api/support/inbox` merging owned `PreSalesConversation` and `SupportTicket` rows via top-K slice merge ordered by `(lastVisibleActivityAt DESC, sourceType DESC, sourceId DESC)` with an opaque base64url tuple cursor, channel/status/unread filters, and business-field search `q`.

#### Scenario: Keyset pagination and business-field search remain deterministic
- **WHEN** a buyer paginates `GET /api/support/inbox` across rows sharing identical `lastVisibleActivityAt` timestamps or filters by `q` (shop name, product name, order no, ticket/conversation no, or subject)
- **THEN** every matching row appears strictly once in deterministic order without scanning full message bodies.

### Requirement: Unified Inbox Frontend with Scroll Anchor Preservation (Phase 2 PR 5)
`/support` SHALL consume `GET /api/support/inbox` with channel pills (`全部 / 售前 / 售后 / 平台`), search bar, compact filter sheet (`全部/进行中/已关闭` and `只看未读`), and realtime `cs.sync` reconciliation that preserves scroll position when scrolled down.

#### Scenario: Realtime arrival while scrolled down preserves reading position
- **WHEN** a buyer is scrolled below the top of `/support` and a `cs.sync` refresh surfaces a newly updated conversation at the top
- **THEN** the buyer's viewport stays anchored and a clickable "有新消息" pill allows returning to the top on demand.

### Requirement: Desktop Multi-Column Workspace Without Auto-Read (Phase 2 PR 6)
On desktop viewports (`>=1280px` 3-column; `1024–1279px` 2-column + context drawer), `/support`, `/support/:ticketNo`, and `/pre-sales/:conversationNo` SHALL share a responsive workspace while keeping deep links and mobile full-screen navigation intact. Bare `/support` on desktop MUST show an empty placeholder and MUST NEVER auto-select a thread.

#### Scenario: Opening bare desktop `/support` triggers zero auto-read requests
- **WHEN** a buyer opens `/support` at desktop width (`>=1024px`) without a thread parameter
- **THEN** the left inbox list renders, the right pane displays a neutral empty state, and zero detail or `/read` requests are sent until the buyer selects a conversation.
