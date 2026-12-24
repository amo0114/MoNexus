import type { PeerReadReceipt } from '../../types/support'

export interface BuyerWatermarkCandidate {
  id: number
  kind: string
  author: string
  senderType?: string
}

/**
 * Returns the single latest eligible buyer human message ID with `id <= peerReadReceipt.lastReadMessageId`.
 * Guarantees at most ONE `「商家已读」` watermark is rendered across the entire buyer chat thread:
 * - Excludes system events, product cards, AI replies, and merchant/platform messages.
 * - Returns `null` when `peerReadReceipt` is null/missing or no eligible message qualifies.
 */
export function findLatestReadWatermarkMessageId<T extends BuyerWatermarkCandidate>(
  messages: readonly T[],
  peerReadReceipt: PeerReadReceipt | null | undefined,
  buyerAuthor: 'buyer' | 'requester',
): number | null {
  const lastReadId = peerReadReceipt?.lastReadMessageId
  if (typeof lastReadId !== 'number' || !Number.isSafeInteger(lastReadId) || lastReadId <= 0) {
    return null
  }
  let latestEligibleId: number | null = null
  for (const m of messages) {
    if (
      m.kind === 'message'
      && m.author === buyerAuthor
      && (m.senderType ?? 'human') === 'human'
      && m.id <= lastReadId
      && (latestEligibleId === null || m.id > latestEligibleId)
    ) {
      latestEligibleId = m.id
    }
  }
  return latestEligibleId
}

/**
 * Mirrors server-side merchant read-receipt eligibility (D1–D3, D7):
 * - Pre-sales: `kind === 'message' && author === 'buyer' && senderType === 'human'`
 * - After-sales: `kind === 'message' && visibility === 'public' && author === 'buyer' && senderType === 'human'`
 * - Always requires `createdAt >= receiptEffectiveAt`.
 */
export function isEligibleBuyerMessageForMerchantReceipt(
  message: {
    id: number
    kind: string
    author: string
    senderType?: string
    visibility?: string
    createdAt: string
  },
  receiptEffectiveAtMs: number | null,
  requirePublicVisibility: boolean,
): boolean {
  if (receiptEffectiveAtMs === null) return false
  if (!Number.isSafeInteger(message.id) || message.id <= 0) return false
  if (message.kind !== 'message') return false
  if (message.author !== 'buyer') return false
  if ((message.senderType ?? 'human') !== 'human') return false
  if (requirePublicVisibility && message.visibility !== 'public') return false
  const createdMs = Date.parse(message.createdAt)
  if (Number.isNaN(createdMs)) return false
  return createdMs >= receiptEffectiveAtMs
}
