export interface MerchantThreadScopeSnapshot {
  sessionKey: string | null
  merchantId: number
  dutyTenureKey: string | null
}

export interface MerchantRowWatermark {
  targetNo: string
  lastMessageId: number | null
  lastActivityAt: string
  status: string
  receptionStatus: string
  canReadFullText: boolean
  /**
   * True when the parent workbench explicitly adjudicated that this unreadable list row predates
   * an accepted explicit claim/takeover (`claimAuthorityLayer`) and was exempted (`R8 P1-01`).
   */
  downgradeExemptedByClaim?: boolean
  snapshotStartSeq: number
}

export type MerchantThreadRevocationReason =
  | 'redacted_after_action'
  | 'claim_required'
  | 'not_found'
  | 'release_conflict'

export interface CrossChannelWaitingAlertInfo {
  targetChannel: 'after_sales' | 'pre_sales'
  targetLabel: string
  count: number
  onJump: () => void
}

export interface MerchantProjectionAuthGuard {
  bulkAuthGen?: number
  targetRevocationGen?: number
  strictPolicyConfirmGen?: number
}

export interface MerchantThreadUnreadableWatermark {
  /** Highest server `lastActivityAt` (ms) observed on a `canReadFullText: false` snapshot in the current scope. */
  activityMs: number
  /** `snapshotStartSeq` of the list snapshot that established/advanced this unreadable watermark. */
  snapshotStartSeq: number
}
