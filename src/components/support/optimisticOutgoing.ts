/**
 * Shared local-optimistic outgoing message helpers for buyer & merchant CS threads.
 *
 * Three-path send confirmation contract (P1-01):
 * 1. Passive sync (SSE / polling / ordinary detail GET): may ONLY visually collapse an
 *    item whose `status === 'sending'` when an echoing server message appears strictly
 *    after `priorMaxMessageId` with identical body and sender scope — NEVER confirms the
 *    POST, NEVER clears `idempotencyKey` or pending intent, NEVER suppresses 4xx errors.
 * 2. Authoritative POST 2xx: confirms submission, removes optimistic item, resets intent.
 * 3. Active reconciliation (`PreSalesChatPanel.reconcilePendingSend`): preserves its
 *    independent confirmation authority under strict context/disclosure/idempotency rules.
 *    Items in `status === 'uncertain'` NEVER visually collapse on passive sync.
 */

export type OptimisticSendStatus = 'sending' | 'uncertain'

export interface OptimisticOutgoingMessage {
  clientId: string
  idempotencyKey: string
  body: string
  createdAt: string
  status: OptimisticSendStatus
  /** Highest server message ID present in the thread immediately before POST started. */
  priorMaxMessageId: number
  /** Merchant after-sales internal note flag. */
  internal?: boolean
  /** Number of attached images included in this outgoing send. */
  attachmentCount?: number
  /** Pre-sales product context snapshot (if any). */
  contextProductId?: number | null
}

/**
 * Returns true ONLY when a `status === 'sending'` optimistic item has a passive server
 * echo strictly after `priorMaxMessageId`, allowing UI to hide the temporary bubble
 * without discarding the underlying in-flight send state or idempotency key.
 */
export function shouldVisuallyHideOptimisticMessage<T extends { id: number; body: string }>(
  optimistic: OptimisticOutgoingMessage,
  serverMessages: readonly T[],
  matchesAuthorAndScope: (serverMsg: T, optimistic: OptimisticOutgoingMessage) => boolean,
): boolean {
  if (optimistic.status !== 'sending') return false
  return serverMessages.some(
    (msg) =>
      msg.id > optimistic.priorMaxMessageId
      && msg.body === optimistic.body
      && matchesAuthorAndScope(msg, optimistic),
  )
}

/** Format a list preview string matching server-side whitespace collapsing & attachment fallback. */
export function formatOptimisticPreviewText(body: string, attachmentCount = 0): string {
  const collapsed = body.replace(/\s+/g, ' ').trim()
  if (collapsed) {
    return collapsed.length > 60 ? `${collapsed.slice(0, 60)}…` : collapsed
  }
  return attachmentCount > 0 ? '[图片]' : ''
}
