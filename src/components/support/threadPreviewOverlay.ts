/**
 * Pure display-only preview overlay with 3-domain freshness arbitration (P1-02 / P1-03).
 *
 * Never reorders list arrays, never inserts missing rows, and never mutates pagination
 * cursors, unread baselines, or R1–R25 reconciliation state. Instead, list components
 * apply overlays purely at render time onto matching existing rows, respecting three
 * independent freshness domains:
 *
 * 1. `messageLayer`: arbitrated by message ID (with in-flight optimistic priority;
 *    optimistic or newer message strictly clears stale `readByCounterparty = true`).
 * 2. `businessMetaLayer` (`status`, `receptionStatus`, `claimedBy`, `assignee`, `closedAt`,
 *    `graceCloseAt`): ordinary GETs record `requestStartSeq`; authoritatively accepted
 *    mutations allocate a commit-time `commitSeq` so a list GET started after mutation
 *    start but before mutation commit cannot overwrite the accepted business state.
 * 3. `receiptMetaLayer` (`readByCounterparty`): strictly uses `requestStartSeq` (never a
 *    late mutation's `commitSeq`) so a newer authoritative `null` (e.g. kill-switch off)
 *    always overrides a stale `true` even on the exact same message ID.
 *
 * Overlays expire ONLY once all active domains are superseded by a newer server list
 * snapshot, and are unconditionally purged immediately on access revocation / session change.
 */

export interface OverlayMessageLayer<TLastMessage> {
  messageId: number | null
  optimistic: boolean
  /** Unique send attempt ID so out-of-order/post-switch completions only clear their own optimistic preview (`P1-02`). */
  clientId?: string
  lastMessage: TLastMessage
  activityAt: string
  seq: number
}

export interface OverlayBusinessMetaLayer {
  seq: number
  isMutationCommit: boolean
  /**
   * True ONLY for mutations that explicitly acquire claim/takeover authority
   * (e.g. `claimMemberTicket`, `claimMerchantPreSales`, or `takeover: true`).
   * Ordinary replies, notes, resolves, or assignments MUST keep this `false` so
   * a delayed reply 200 can never suppress a subsequent strict-mode revocation (`R4 P0-01`).
   */
  grantsClaimAuthority?: boolean
  /** Target revocation generation under which an explicit claim/takeover was accepted (`R7 P1-02`). */
  claimTargetRevocationGen?: number
  /** Server `lastActivityAt` observed on the mutation snapshot, used to ensure strictly newer list revocations win. */
  activityAt?: string
  status?: string
  receptionStatus?: string
  claimedBy?: { id: number; nickname: string | null } | null
  assignee?: { id: number; nickname: string | null } | null
  closedAt?: string | null
  graceCloseAt?: string | null
  canReadFullText?: boolean
}

/**
 * Independent explicit claim/takeover credential preserved across subsequent ordinary detail GETs
 * and replies (`R7 P1-02`). Ordinary GETs/replies update `messageLayer`/`businessMetaLayer` without
 * either granting OR erasing `claimAuthorityLayer`; real downgrades/revocations/scope resets purge it.
 */
export interface OverlayClaimAuthorityLayer {
  seq: number
  activityAt?: string
  targetRevocationGen?: number
}

export interface OverlayReceiptMetaLayer {
  seq: number
  readByCounterparty: boolean | null
  forMessageId: number | null
}

export interface ThreadPreviewOverlay<TLastMessage> {
  sessionKey: string | null
  /** Last authoritative (non-optimistic) message layer, preserved if an optimistic send fails. */
  authoritativeMessageLayer?: OverlayMessageLayer<TLastMessage> | null
  /** Active in-flight optimistic message layer (takes visual precedence while present). */
  optimisticMessageLayer?: OverlayMessageLayer<TLastMessage> | null
  businessMetaLayer?: OverlayBusinessMetaLayer | null
  claimAuthorityLayer?: OverlayClaimAuthorityLayer | null
  receiptMetaLayer?: OverlayReceiptMetaLayer | null
}

export interface ThreadPreviewProjectionUpdate<TLastMessage> {
  /** Authoritative message from detail GET or POST 2xx. */
  authoritativeMessage?: {
    messageId: number
    lastMessage: TLastMessage
    activityAt: string
    seq: number
  } | null
  /** Set or clear (`null`) the active optimistic outgoing message preview. */
  optimisticMessage?: {
    clientId?: string
    lastMessage: TLastMessage
    activityAt: string
    seq: number
  } | null
  /** Clear the active optimistic preview ONLY when its `clientId` matches (`P1-02` post-switch safe cleanup). */
  clearOptimisticClientId?: string
  businessMeta?: OverlayBusinessMetaLayer | null
  receiptMeta?: OverlayReceiptMetaLayer | null
}

export function mergeThreadPreviewOverlay<TLastMessage>(
  prev: ThreadPreviewOverlay<TLastMessage> | undefined,
  sessionKey: string | null,
  update: ThreadPreviewProjectionUpdate<TLastMessage>,
): ThreadPreviewOverlay<TLastMessage> {
  const base: ThreadPreviewOverlay<TLastMessage> =
    prev && prev.sessionKey === sessionKey
      ? { ...prev }
      : { sessionKey }

  if (update.authoritativeMessage !== undefined) {
    if (update.authoritativeMessage === null) {
      base.authoritativeMessageLayer = null
    } else {
      const incoming = update.authoritativeMessage
      const current = base.authoritativeMessageLayer
      const currentId = current?.messageId ?? 0
      if (!current || incoming.messageId > currentId || (incoming.messageId === currentId && incoming.seq >= current.seq)) {
        base.authoritativeMessageLayer = {
          messageId: incoming.messageId,
          optimistic: false,
          lastMessage: incoming.lastMessage,
          activityAt: incoming.activityAt,
          seq: incoming.seq,
        }
      }
    }
  }

  if (update.optimisticMessage !== undefined) {
    if (update.optimisticMessage === null) {
      base.optimisticMessageLayer = null
    } else {
      base.optimisticMessageLayer = {
        messageId: null,
        optimistic: true,
        ...(update.optimisticMessage.clientId !== undefined ? { clientId: update.optimisticMessage.clientId } : {}),
        lastMessage: update.optimisticMessage.lastMessage,
        activityAt: update.optimisticMessage.activityAt,
        seq: update.optimisticMessage.seq,
      }
    }
  } else if (
    update.clearOptimisticClientId !== undefined
    && base.optimisticMessageLayer?.clientId === update.clearOptimisticClientId
  ) {
    base.optimisticMessageLayer = null
  }

  if (update.businessMeta !== undefined && update.businessMeta !== null) {
    const current = base.businessMetaLayer
    if (!current || update.businessMeta.seq >= current.seq) {
      base.businessMetaLayer = update.businessMeta
    }
    if (update.businessMeta.canReadFullText === false) {
      base.claimAuthorityLayer = null
    } else if (
      update.businessMeta.grantsClaimAuthority === true
      && update.businessMeta.canReadFullText === true
    ) {
      const currentClaim = base.claimAuthorityLayer
      if (!currentClaim || update.businessMeta.seq >= currentClaim.seq) {
        base.claimAuthorityLayer = {
          seq: update.businessMeta.seq,
          ...(update.businessMeta.activityAt !== undefined ? { activityAt: update.businessMeta.activityAt } : {}),
          ...(update.businessMeta.claimTargetRevocationGen !== undefined
            ? { targetRevocationGen: update.businessMeta.claimTargetRevocationGen }
            : {}),
        }
      }
    }
  }

  if (update.receiptMeta !== undefined && update.receiptMeta !== null) {
    const current = base.receiptMetaLayer
    if (!current || update.receiptMeta.seq >= current.seq) {
      base.receiptMetaLayer = update.receiptMeta
    }
  }

  return base
}

export interface AppliedRowPreview<TLastMessage> {
  lastMessage: TLastMessage | null
  activityAt: string
  status?: string
  receptionStatus?: string
  claimedBy?: { id: number; nickname: string | null } | null
  assignee?: { id: number; nickname: string | null } | null
  closedAt?: string | null
  graceCloseAt?: string | null
  canReadFullText?: boolean
  readByCounterparty: boolean | null
  /** True when at least one overlay domain is still actively overriding the row snapshot. */
  hasActiveOverlay: boolean
}

export function applyThreadPreviewOverlay<TLastMessage extends { id: number }>(
  row: {
    lastMessage: TLastMessage | null
    activityAt: string
    status?: string
    receptionStatus?: string
    claimedBy?: { id: number; nickname: string | null } | null
    assignee?: { id: number; nickname: string | null } | null
    closedAt?: string | null
    graceCloseAt?: string | null
    readByCounterparty?: boolean | null
  },
  overlay: ThreadPreviewOverlay<TLastMessage> | undefined,
  rowSnapshotStartSeq: number,
  currentSessionKey: string | null,
): AppliedRowPreview<TLastMessage> {
  const baseResult: AppliedRowPreview<TLastMessage> = {
    lastMessage: row.lastMessage,
    activityAt: row.activityAt,
    status: row.status,
    receptionStatus: row.receptionStatus,
    claimedBy: row.claimedBy,
    assignee: row.assignee,
    closedAt: row.closedAt,
    graceCloseAt: row.graceCloseAt,
    readByCounterparty: row.readByCounterparty ?? null,
    hasActiveOverlay: false,
  }

  if (!overlay || overlay.sessionKey !== currentSessionKey) {
    return baseResult
  }

  const rowMessageId = row.lastMessage?.id ?? 0
  let effectiveMessageId = rowMessageId
  let messageApplied = false
  let optimisticApplied = false
  let businessApplied = false
  let receiptApplied = false

  // 1. Message layer: optimistic takes immediate visual priority; otherwise strictly newer message ID wins.
  if (overlay.optimisticMessageLayer) {
    baseResult.lastMessage = overlay.optimisticMessageLayer.lastMessage
    baseResult.activityAt = overlay.optimisticMessageLayer.activityAt
    messageApplied = true
    optimisticApplied = true
  } else if (
    overlay.authoritativeMessageLayer
    && overlay.authoritativeMessageLayer.messageId !== null
    && overlay.authoritativeMessageLayer.messageId > rowMessageId
  ) {
    baseResult.lastMessage = overlay.authoritativeMessageLayer.lastMessage
    baseResult.activityAt = overlay.authoritativeMessageLayer.activityAt
    effectiveMessageId = overlay.authoritativeMessageLayer.messageId
    messageApplied = true
  }

  // 2. Business status layer: arbitrated by `businessMetaLayer.seq > rowSnapshotStartSeq`
  //    (accepted mutations allocate commit-time seq so pre-commit list snapshots cannot clobber them).
  if (overlay.businessMetaLayer && overlay.businessMetaLayer.seq > rowSnapshotStartSeq) {
    const bm = overlay.businessMetaLayer
    if (bm.status !== undefined) baseResult.status = bm.status
    if (bm.receptionStatus !== undefined) baseResult.receptionStatus = bm.receptionStatus
    if (bm.claimedBy !== undefined) baseResult.claimedBy = bm.claimedBy
    if (bm.assignee !== undefined) baseResult.assignee = bm.assignee
    if (bm.closedAt !== undefined) baseResult.closedAt = bm.closedAt
    if (bm.graceCloseAt !== undefined) baseResult.graceCloseAt = bm.graceCloseAt
    if (bm.canReadFullText !== undefined) baseResult.canReadFullText = bm.canReadFullText
    businessApplied = true
  }

  // 3. Receipt layer: strictly request-start freshness (`receiptMetaLayer.seq > rowSnapshotStartSeq`).
  //    Optimistic unsent bubbles NEVER display `readByCounterparty = true`.
  if (optimisticApplied) {
    baseResult.readByCounterparty = null
  } else if (overlay.receiptMetaLayer && overlay.receiptMetaLayer.seq > rowSnapshotStartSeq) {
    const rm = overlay.receiptMetaLayer
    if (rm.readByCounterparty === null) {
      baseResult.readByCounterparty = null
      receiptApplied = true
    } else if (rm.readByCounterparty === true) {
      if (rm.forMessageId === null || rm.forMessageId === effectiveMessageId) {
        baseResult.readByCounterparty = true
        receiptApplied = true
      } else {
        baseResult.readByCounterparty = null
      }
    } else {
      baseResult.readByCounterparty = false
      receiptApplied = true
    }
  } else if (messageApplied) {
    // Message layer advanced past the row's older message ID without a newer receipt for the new message:
    // clear stale `readByCounterparty = true` from the older message.
    baseResult.readByCounterparty = null
  }

  baseResult.hasActiveOverlay = messageApplied || businessApplied || receiptApplied
  return baseResult
}
