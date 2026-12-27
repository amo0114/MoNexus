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
  snapshotStartSeq: number
}

export type MerchantThreadRevocationReason =
  | 'redacted_after_action'
  | 'claim_required'
  | 'not_found'
  | 'release_conflict'
