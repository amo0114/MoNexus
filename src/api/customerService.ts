import api from './client'
import type { Page } from '../types/support'

const idem = (key: string) => ({ headers: { 'Idempotency-Key': key } })

export type CsRolloutMode = 'off' | 'pilot' | 'all'
export type CsPlanType = 'trial' | 'paid'
export type CsPlanStatus = 'active' | 'inactive'
export type CsAdjustmentReasonCategory =
  | 'outage_refund'
  | 'merchant_cancel'
  | 'billing_error'
  | 'goodwill_partial'
  | 'no_refund'
export type CsPreviewCaseId = 'faq_fact' | 'policy_boundary' | 'prompt_injection'

export interface MerchantConsumptionHealth {
  hasActiveEntitlement: boolean
  activeEntitlementId: number | null
  lowWatermarkPercent: number
  lowWatermarkThreshold: number
  totalReplies: number
  usedReplies: number
  remainingReplies: number
  isLowWatermark: boolean
  isExhausted: boolean
  burnCircuit: {
    state: 'closed' | 'open' | 'half_open'
    isOpen: boolean
    openedUntil: string | null
    updatedAt: string | null
  }
  trendWindowMin: number
  configuredBurnWindowMin: number
  recentConsumed10m: number
  recentConsumed24h: number
  aiOutboundHardDisabled: boolean
  aiOutboundHardDisabledScope: 'api_instance'
}

export interface CsPlan {
  id: number
  code: string
  label: string
  planType: CsPlanType
  durationDays: number
  includedReplies: number
  pricePoints: number
  version: number
  sortOrder: number
  status?: CsPlanStatus
  createdAt?: string
  updatedAt?: string
}

export interface MerchantCsPlansResponse {
  plans: CsPlan[]
  eligibility: {
    aiOutboundHardDisabled: boolean
    trialEligible: boolean
    paidPurchaseEligible: boolean
    hasActiveService: boolean
    activePlanType: CsPlanType | null
    hasScheduledEntitlement: boolean
    hasOrderHistory: boolean
  }
}

export interface CsEntitlementSummary {
  id: number
  merchantId: number
  periodGroupId: number
  purchaseOrderId: number
  planType: CsPlanType
  status: 'scheduled' | 'active' | 'expired' | 'superseded_by_paid' | 'revoked'
  startsAt: string
  originalEndsAt: string
  endsAt: string
  endedAt: string | null
  endReason: string | null
  includedReplies: number
  bonusReplies: number
  usedReplies: number
  revokedReplies?: number
  forfeitedReplies: number
  remainingReplies: number
  version?: number
  createdAt: string
  updatedAt?: string
  orderNo?: string
  planCode?: string
  orderStatus?: string
  periodGroupLogicalStatus?: 'active' | 'grace' | 'closed' | null
  merchant?: { id: number; name: string; status: string }
}

export interface CsPurchaseOrderSummary {
  id: number
  orderNo: string
  merchantId: number
  planId: number
  planCode: string
  planType: CsPlanType
  planVersion: number
  durationDays: number
  includedReplies: number
  pricePoints: number
  status: 'completed' | 'refunded_partial' | 'refunded_full'
  chargedPoints: number
  refundedPoints: number
  chargePointLogId: number | null
  refundPointLogId: number | null
  adjustmentDecidedAt: string | null
  adjustmentReasonCategory: CsAdjustmentReasonCategory | null
  adjustmentReason: string | null
  adjustmentOutageEventId: string | null
  adjustmentRevokedEntitlement: boolean | null
  createdAt: string
  updatedAt: string
  buyerUserId?: number
  adjustmentByUserId?: number | null
  entitlement: CsEntitlementSummary | null
  merchant?: { id: number; name: string; status: string }
}

export interface CsQuotaLedgerItem {
  id: number
  merchantId: number
  entitlementId: number
  kind: 'grant' | 'ai_reply_consume' | 'outage_grant' | 'refund_revoke' | 'expire_forfeit'
  delta: number
  remainingAfter: number
  aiTaskId: number | null
  outageCompensationId: number | null
  channel: string | null
  conversationRef: string | null
  createdAt: string
}

export interface CsFaqAssertion {
  subject: string
  polarity: 'supported' | 'unsupported' | 'conditional'
  value?: string | null
}

export interface CsFaqDraftItem {
  itemKey: string
  productId: number | null
  question: string
  keywords: string[]
  questionVariants: string[]
  approvedAnswer: string
  assertions: CsFaqAssertion[]
}

export interface CsDraftPayload {
  serviceOverview: string
  serviceHoursText: string | null
  policyBoundary: string
  handoffRule: string
  faqItems: CsFaqDraftItem[]
}

export interface CsPersistedPreviewCaseOutcome {
  caseId: CsPreviewCaseId
  passed: boolean
  action: 'reply' | 'clarify' | 'handoff' | null
  outcomeCode: string
  citedItemKeys: string[]
  retrievedCount: number
}

export interface CsEphemeralPreviewCaseView extends CsPersistedPreviewCaseOutcome {
  sampleReplyText: string | null
  handoffReason: string | null
}

export interface CsPreviewPassRecord {
  id: number
  draftHash: string
  promptVersion?: string
  validatorVersion?: string
  previewSuiteVersion?: string
  allPassed: boolean
  confirmedAt: string | null
  caseResults: CsPersistedPreviewCaseOutcome[]
  createdAt: string
}

export interface CsKnowledgeVersionSummary {
  id: number
  merchantId?: number
  versionNo: number
  snapshotHash: string
  serviceHoursTextSnapshot: string | null
  publishedAt: string
  publishedByUserId: number
  previewPassId: number
  legalConsentVersion: string
}

export interface MerchantCsConfigDetail {
  merchantId: number
  preSalesEnabled: boolean
  preSalesAiEnabled: boolean
  afterSalesAiEnabled: boolean
  aiPaused: boolean
  aiGraceDelaySec: number
  activeKnowledgeVersionId: number | null
  authEpoch: number
  draft: CsDraftPayload & {
    draftHash: string | null
    draftUpdatedAt: string | null
  }
  currentGateFingerprints: {
    promptVersion: string
    validatorVersion: string
    previewSuiteVersion: string
    requiredLegalConsentVersion: string
  }
  latestMatchingPreviewPass: CsPreviewPassRecord | null
  activeKnowledgeVersion: {
    knowledgeVersionId: number
    versionNo: number
    snapshotHash: string
    serviceOverview: string
    serviceHoursText: string | null
    policyBoundary: string
    handoffRule: string
    faqItems: Array<CsFaqDraftItem & { itemId: string; contentHash: string }>
    publishedAt: string
  } | null
  recentVersions: CsKnowledgeVersionSummary[]
  activeService: {
    periodGroupId: number
    logicalStatus: 'active' | 'grace' | 'closed'
    hasEffectiveActiveService: boolean
    activeEntitlementId: number | null
    planType: CsPlanType | null
    endsAt: string | null
    remainingReplies: number
  } | null
  consumptionHealth?: MerchantConsumptionHealth
}

// --- Merchant Owner Billing API (`/api/merchant/customer-service/*`) ---

export async function getMerchantCsPlans(): Promise<MerchantCsPlansResponse> {
  const { data } = await api.get<MerchantCsPlansResponse>('/merchant/customer-service/plans')
  return data
}

export async function purchaseMerchantCsPlan(
  input: {
    planId: number
    expectedPricePoints: number
    expectedPlanVersion: number
    confirmOverrideTrial?: boolean
  },
  key: string,
) {
  const { data } = await api.post('/merchant/customer-service/purchase', input, idem(key))
  return data
}

export async function claimMerchantCsTrial(
  input: { planId: number; expectedPlanVersion: number },
  key: string,
) {
  const { data } = await api.post('/merchant/customer-service/trial', input, idem(key))
  return data
}

export async function listMerchantCsOrders(params: {
  page?: number
  pageSize?: number
  status?: string
} = {}): Promise<Page<CsPurchaseOrderSummary>> {
  const { data } = await api.get<Page<CsPurchaseOrderSummary>>('/merchant/customer-service/orders', { params })
  return data
}

export async function listMerchantCsEntitlements(params: {
  page?: number
  pageSize?: number
  status?: string
} = {}): Promise<
  Page<CsEntitlementSummary> & {
    activePeriod: {
      periodGroupId: number
      logicalStatus: 'active' | 'grace' | 'closed'
      hasEffectiveActiveService: boolean
      activeEntitlementId: number | null
      evaluatedAt: string
    } | null
    consumptionHealth?: MerchantConsumptionHealth
  }
> {
  const { data } = await api.get('/merchant/customer-service/entitlements', { params })
  return data
}

export async function listMerchantCsQuotaLedger(params: {
  page?: number
  pageSize?: number
  entitlementId?: number
  kind?: string
} = {}): Promise<Page<CsQuotaLedgerItem>> {
  const { data } = await api.get<Page<CsQuotaLedgerItem>>('/merchant/customer-service/quota-ledger', { params })
  return data
}

// --- Merchant Owner Config API (`/api/merchant/customer-service/config/*`) ---

export async function getMerchantCsConfig(): Promise<MerchantCsConfigDetail> {
  const { data } = await api.get<MerchantCsConfigDetail>('/merchant/customer-service/config')
  return data
}

export async function saveMerchantCsDraft(input: CsDraftPayload): Promise<{
  merchantId: number
  draftHash: string
  draftUpdatedAt: string
  draft: CsDraftPayload
  authEpoch: number
}> {
  const { data } = await api.put('/merchant/customer-service/config/draft', input)
  return data
}

export async function requestMerchantCsDraftAssist(input: {
  templateKey?: 'general' | 'digital_code' | 'subscription' | 'manual_service'
  productIds?: number[]
  hint?: string
}): Promise<{
  generationId: number
  promptVersion: string
  validatorVersion: string
  suggestion: CsDraftPayload
  requiresManualReview: boolean
}> {
  const { data } = await api.post('/merchant/customer-service/config/draft-assist', input, { timeout: 35_000 })
  return data
}

export async function runMerchantCsPreview(input: {
  previewProductId?: number | null
} = {}): Promise<{
  generationId: number
  previewPass: CsPreviewPassRecord
  ephemeralCases: CsEphemeralPreviewCaseView[]
}> {
  const { data } = await api.post('/merchant/customer-service/config/preview', input, { timeout: 60_000 })
  return data
}

export async function confirmMerchantCsPreview(
  previewPassId: number,
  confirmedCaseIds: CsPreviewCaseId[],
): Promise<CsPreviewPassRecord> {
  const { data } = await api.post<CsPreviewPassRecord>(
    `/merchant/customer-service/config/preview/${previewPassId}/confirm`,
    { confirmedCaseIds },
  )
  return data
}

export async function publishMerchantCsKnowledge(input: {
  previewPassId: number
  expectedDraftHash: string
  legalConsentVersion: string
}) {
  const { data } = await api.post('/merchant/customer-service/config/publish', input)
  return data
}

export async function updateMerchantCsSwitches(input: {
  preSalesEnabled?: boolean
  preSalesAiEnabled?: boolean
  afterSalesAiEnabled?: boolean
  aiGraceDelaySec?: number
}) {
  const { data } = await api.put('/merchant/customer-service/config/switches', input)
  return data
}

export async function pauseMerchantCsAi(aiPaused: boolean) {
  const { data } = await api.post('/merchant/customer-service/config/pause', { aiPaused })
  return data
}

export async function rollbackMerchantCsKnowledge(targetVersionId: number) {
  const { data } = await api.post('/merchant/customer-service/config/rollback', { targetVersionId })
  return data
}

export async function listMerchantCsVersions(): Promise<{ items: CsKnowledgeVersionSummary[] }> {
  const { data } = await api.get<{ items: CsKnowledgeVersionSummary[] }>('/merchant/customer-service/config/versions')
  return data
}

// --- Admin Customer Service API (`/api/admin/customer-service/*`) ---

export interface AdminCsRolloutStatus {
  csPreSalesMode: CsRolloutMode
  csTrialMode: CsRolloutMode
  csPaidPurchaseMode: CsRolloutMode
  aiRuntime: {
    version: number
    enabled: boolean
    apiKeyConfigured: boolean
    credentialError: boolean
    customerServiceAiEnabled: boolean
    customerServiceAiReasoningMode: 'none' | 'default'
    customerServiceAiAudience: 'pilot' | 'all'
  }
  processRole: string
  aiOutboundHardDisabled: boolean
}

export interface AdminCsMerchantRow {
  merchantId: number
  ownerUserId: number
  shopName: string
  status: string
  customerServiceAiPilot: boolean
  config: {
    preSalesEnabled: boolean
    preSalesAiEnabled: boolean
    afterSalesAiEnabled: boolean
    aiPaused: boolean
    activeKnowledgeVersionId: number | null
    authEpoch: number
  } | null
  activeService: {
    periodGroupId: number
    logicalStatus: 'active' | 'grace' | 'closed'
    entitlementId: number | null
    planType: CsPlanType | null
    endsAt: string | null
    remainingReplies: number
  } | null
}

export interface AdminCsCircuitState {
  scope: string
  state: 'closed' | 'open' | 'half_open'
  windowStartedAt: string
  windowTotal: number
  windowFailures: number
  consecutiveFailures: number
  openedUntil: string | null
  lastErrorCode: string | null
  version: number
  updatedAt: string
}

export interface AdminCsObservability {
  window: {
    days: 1 | 7 | 30
    timeZone: 'Asia/Shanghai'
    startDate: string
    endDate: string
    startsAt: string
    endsAt: string
  }
  costAttribution: {
    totalCalls: number
    knownUsageCalls: number
    missingUsageCalls: number
    knownInputTokens: number
    knownOutputTokens: number
    outboundOutcomeUnknownTasks: number
    publishedBillableReplies: number
    freeClarifies: number
    preOutboundSuppressedTasks: number
    postGenerationInvalidatedOrRejectedTasks: number
    byFeature: Array<{
      feature: 'customer_service_reply' | 'customer_service_draft' | 'customer_service_preview'
      totalCalls: number
      knownUsageCalls: number
      missingUsageCalls: number
      knownInputTokens: number
      knownOutputTokens: number
    }>
  }
  topAnomalyBuyers: Array<{
    buyerUserId: number
    maskedEmail?: string | null
    preSalesTasks: number
    afterSalesTasks: number
    totalTasks: number
    suppressedCount: number
    dailyLimitHits: number
    rateLimitHits: number
    guardRejections: number
    anomalyScore: number
  }>
  anomalyRule: {
    formula: string
    requiresPositiveAnomalyScore: boolean
    maxItems: number
    coverageNote: string
  }
}

export async function getAdminCsRollout(): Promise<AdminCsRolloutStatus> {
  const { data } = await api.get<AdminCsRolloutStatus>('/admin/customer-service/rollout')
  return data
}

export async function updateAdminCsRollout(input: {
  csPreSalesMode?: CsRolloutMode
  csTrialMode?: CsRolloutMode
  csPaidPurchaseMode?: CsRolloutMode
}): Promise<AdminCsRolloutStatus> {
  const { data } = await api.put<AdminCsRolloutStatus>('/admin/customer-service/rollout', input)
  return data
}

export async function listAdminCsPlans(params?: { status?: CsPlanStatus; planType?: CsPlanType }): Promise<CsPlan[]> {
  const { data } = await api.get<{ items: CsPlan[] }>('/admin/customer-service/plans', { params })
  return data.items
}

export async function createAdminCsPlan(input: {
  code: string
  label: string
  planType: CsPlanType
  durationDays: number
  includedReplies: number
  pricePoints: number
  sortOrder?: number
  status?: CsPlanStatus
}): Promise<CsPlan> {
  const { data } = await api.post<CsPlan>('/admin/customer-service/plans', input)
  return data
}

export async function updateAdminCsPlan(
  planId: number,
  input: {
    expectedVersion?: number
    label?: string
    durationDays?: number
    includedReplies?: number
    pricePoints?: number
    sortOrder?: number
    status?: CsPlanStatus
  },
): Promise<CsPlan> {
  const { data } = await api.patch<CsPlan>(`/admin/customer-service/plans/${planId}`, input)
  return data
}

export async function activateAdminCsPlan(planId: number): Promise<CsPlan> {
  const { data } = await api.post<CsPlan>(`/admin/customer-service/plans/${planId}/activate`)
  return data
}

export async function deactivateAdminCsPlan(planId: number): Promise<CsPlan> {
  const { data } = await api.post<CsPlan>(`/admin/customer-service/plans/${planId}/deactivate`)
  return data
}

export async function listAdminCsOrders(params: {
  page?: number
  pageSize?: number
  merchantId?: number
  status?: string
  planType?: CsPlanType
} = {}): Promise<Page<CsPurchaseOrderSummary>> {
  const { data } = await api.get<Page<CsPurchaseOrderSummary>>('/admin/customer-service/orders', { params })
  return data
}

export async function applyAdminCsRefundAdjustment(
  orderNo: string,
  input: {
    refundPoints: number
    revokeEntitlement: boolean
    reasonCategory: CsAdjustmentReasonCategory
    reason: string
    outageEventId?: string
  },
  key: string,
) {
  const { data } = await api.post(
    `/admin/customer-service/orders/${encodeURIComponent(orderNo)}/refund-adjustment`,
    input,
    idem(key),
  )
  return data
}

export async function applyAdminCsOutageCompensation(
  orderNo: string,
  input: {
    outageEventId: string
    bonusDays: number
    bonusReplies: number
    reason: string
  },
  key: string,
) {
  const { data } = await api.post(
    `/admin/customer-service/orders/${encodeURIComponent(orderNo)}/outage-compensation`,
    input,
    idem(key),
  )
  return data
}

export async function listAdminCsEntitlements(params: {
  page?: number
  pageSize?: number
  merchantId?: number
  status?: string
  planType?: CsPlanType
} = {}): Promise<Page<CsEntitlementSummary>> {
  const { data } = await api.get<Page<CsEntitlementSummary>>('/admin/customer-service/entitlements', { params })
  return data
}

export async function listAdminCsQuotaLedger(params: {
  page?: number
  pageSize?: number
  merchantId?: number
  entitlementId?: number
  kind?: string
} = {}): Promise<Page<CsQuotaLedgerItem>> {
  const { data } = await api.get<Page<CsQuotaLedgerItem>>('/admin/customer-service/quota-ledger', { params })
  return data
}

export async function listAdminCsMerchants(params: {
  page?: number
  pageSize?: number
  pilot?: 'true' | 'false'
  search?: string
} = {}): Promise<Page<AdminCsMerchantRow>> {
  const { data } = await api.get<Page<AdminCsMerchantRow>>('/admin/customer-service/merchants', { params })
  return data
}

export async function setAdminCsMerchantPilot(merchantId: number, pilot: boolean) {
  const { data } = await api.put(`/admin/customer-service/merchants/${merchantId}/pilot`, { pilot })
  return data
}

export async function listAdminCsCircuitStates(): Promise<AdminCsCircuitState[]> {
  const { data } = await api.get<{ items: AdminCsCircuitState[] }>('/admin/customer-service/circuit-states')
  return data.items
}

export async function resetAdminCsCircuitState(scope: string, reason: string): Promise<AdminCsCircuitState> {
  const { data } = await api.post<AdminCsCircuitState>(
    `/admin/customer-service/circuit-states/${encodeURIComponent(scope)}/reset`,
    { reason },
  )
  return data
}

export async function getAdminCsObservability(params: {
  days?: 1 | 7 | 30
  includeMaskedEmail?: boolean
} = {}): Promise<AdminCsObservability> {
  const { data } = await api.get<AdminCsObservability>('/admin/customer-service/observability', {
    params: {
      days: params.days ?? 7,
      ...(params.includeMaskedEmail ? { includeMaskedEmail: 'true' } : {}),
    },
  })
  return data
}
