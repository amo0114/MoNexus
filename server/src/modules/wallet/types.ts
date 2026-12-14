import type { PointBucket, PointLogBucket } from '../../lib/pointBuckets.js'

export type { PointBucket, PointLogBucket }

/** Where a lot's points originally came from. Not a withdrawal entitlement. */
export type WalletOriginKind =
  | 'recharge'
  | 'reward'
  | 'merchant_settlement'
  | 'admin_adjustment'
  | 'legacy_unknown'

export type WalletOperationKind =
  | 'credit'
  | 'spend'
  | 'reserve'
  | 'capture'
  | 'release'
  | 'refund'
  | 'reversal'
  | 'note'
  | 'sandbox_credit'
  | 'legacy_init'
  | 'legacy_refund'
  | 'expire'
  | 'bucket_reclassify'

export type WalletLog = {
  /** PointLog.type kept for display compatibility; defaults from the operation kind. */
  type?: string
  reason: string
  orderId?: number | null
  /** Reward-like credits only; recharge/settlement/refund/expire never count toward growth. */
  growthEligible?: boolean
  /** Optional explicit bucket tag for PointLog display/audit; derived from movements if omitted. */
  bucket?: PointLogBucket | null
}

/**
 * Every mutation is identified by a business-derived key. The same key with the
 * same parameters replays the stored result; different parameters are rejected.
 */
export type WalletContext = {
  operationKey: string
  userId: number
  source: { kind: string; id: string | number }
  reasonCode: string
  actorUserId?: number | null
  log: WalletLog
}

export type LotFilter = {
  /** Restrict to these buckets (e.g. ['general'] for recharge refunds, disputes, promotions). */
  buckets?: PointBucket[]
  /** Restrict to these origins (e.g. merchant clawback only touches merchant_settlement). */
  origins?: WalletOriginKind[]
  /** Use lots created by these operations first, then the rest in policy/entry order. */
  preferSourceOperationIds?: number[]
  /** Only lots created by these operations (e.g. a recharge refund reverses its own lot). */
  onlySourceOperationIds?: number[]
  /**
   * Within the general bucket (when no explicit origin/source filter is set), consume
   * non-recharge origins before recharge to preserve cash-refund eligibility. Defaults to true.
   */
  preferGeneralNonRecharge?: boolean
}

export type BucketSplit = {
  general: number
  checkin: number
}

export type WalletResult = {
  operationId: number
  pointLogId: number | null
  amount: number
  balance: number
  frozenBalance: number
  generalBalance?: number
  generalFrozen?: number
  checkinBalance?: number
  checkinFrozen?: number
  /** Actual points touched per bucket (populated on spend/reserve/refund/release). */
  checkinPoints?: number
  generalPoints?: number
  /** Graced points that re-expired immediately during refund/release (E = R - N). */
  expiredPoints?: number
  replayed: boolean
  /** Set when a conditional stock reclassification skips a changed/frozen lot without writing. */
  skipped?: boolean
  skipReason?: string
}
