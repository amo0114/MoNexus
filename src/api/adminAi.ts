import api from './client'

export type AiProtocol = 'openai_responses' | 'openai_chat' | 'anthropic_messages'
export type AiOutputMode = 'json_schema' | 'json_object'
export type AiReasoningMode = 'none' | 'default'
export type AiModelSourceKind = 'channel_models' | 'builtin_ref' | 'manual'
export type AiModelRegistryStatus = 'pending' | 'enabled' | 'disabled'
export type AiModelProbeStatus = 'idle' | 'running' | 'passed' | 'failed'
export type AiModelProbeErrorCategory =
  | 'auth'
  | 'balance'
  | 'parameters'
  | 'model'
  | 'rate_limit'
  | 'output'
  | 'network'
  | 'policy'

export type AdminAiModelProbeError = {
  code: string
  category: AiModelProbeErrorCategory
  httpStatus: number | null
  upstreamCode: string | null
  upstreamSummary: string | null
}

export type AiModelCapabilityDeficit =
  | 'context_window_below_cs_minimum'
  | 'max_input_below_cs_minimum'
  | 'max_output_unverified'
  | 'max_output_below_reply_minimum'
  | 'max_output_below_draft_minimum'

export type AdminAiModelResolution = {
  status: 'trusted' | 'pending' | 'blocked' | 'unknown'
  source: 'registry' | 'builtin' | 'pending_registration' | 'disabled' | 'unregistered'
  channelKey: string
  protocol: AiProtocol
  baseUrlNormalized: string
  modelId: string
  registryId: number | null
  capabilityRevision: string
  catalogVersion: string
  contextWindowTokens: number | null
  maxInputTokens: number | null
  maxOutputTokens: number | null
  sourceKind: string | null
  verifiedAt: string | null
  hasPendingRevision: boolean
  replyEligible: boolean
  previewEligible: boolean
  draftEligible: boolean
  capabilityDeficits: AiModelCapabilityDeficit[]
}

export type AdminAiSettings = {
  version: number
  source: 'environment' | 'database'
  enabled: boolean
  productCopilotEnabled: boolean
  apiKeyConfigured: boolean
  apiKeyLast4: string | null
  credentialError: boolean
  encryptionReady: boolean
  model: string
  baseUrl: string
  chatTokenParameter: 'max_tokens' | 'max_completion_tokens'
  protocol: AiProtocol
  outputMode: AiOutputMode
  reasoningMode: AiReasoningMode
  merchantAgentEnabled: boolean
  merchantAgentReasoningMode: AiReasoningMode
  /** pilot = only merchants marked in merchant management; all = every active merchant. */
  merchantAgentAudience: 'pilot' | 'all'
  customerServiceAiEnabled?: boolean
  customerServiceAiReasoningMode?: AiReasoningMode
  customerServiceAiAudience?: 'pilot' | 'all'
  /** Process-local API env AI_OUTBOUND_HARD_DISABLED (read-only here; worker replicas configured independently). */
  aiOutboundHardDisabled?: boolean
  /** Server env MERCHANT_WORKBENCH_ENABLED; read-only here, changes need a backend restart. */
  merchantWorkbenchEnabled: boolean
  /** Current channel-isolated CS model capability resolution (read-only). */
  modelResolution?: AdminAiModelResolution
}

export type UpdateAdminAiSettings = {
  expectedVersion: number
  enabled: boolean
  productCopilotEnabled: boolean
  baseUrl: string
  chatTokenParameter: 'max_tokens' | 'max_completion_tokens'
  protocol: AiProtocol
  outputMode: AiOutputMode
  reasoningMode: AiReasoningMode
  merchantAgentEnabled: boolean
  merchantAgentReasoningMode: AiReasoningMode
  merchantAgentAudience: 'pilot' | 'all'
  customerServiceAiEnabled?: boolean
  customerServiceAiReasoningMode?: AiReasoningMode
  customerServiceAiAudience?: 'pilot' | 'all'
  model: string
  apiKey?: string | null
}

export type AdminAiTestResult = {
  ok: boolean
  code: string
  message: string
  httpStatus?: number | null
  category?: AiModelProbeErrorCategory | null
  testedVersion: number
  latencyMs: number
}

export type AdminAiModelRegistryItem = {
  id: number
  protocol: AiProtocol
  baseUrlNormalized: string
  modelId: string
  status: AiModelRegistryStatus
  contextWindowTokens: number | null
  maxInputTokens: number | null
  maxOutputTokens: number | null
  sourceKind: string | null
  evidenceNote: string | null
  verifiedAt: string | null
  pendingRevision: number
  pendingCapabilities: {
    contextWindowTokens: number
    maxInputTokens: number | null
    maxOutputTokens: number | null
  } | null
  pendingEvidence: {
    sourceKind: AiModelSourceKind
    evidenceNote: string
    discoveredAt: string | null
    declaredMinContextTokens: number | null
    truncationRule: 'conservative_tier_floor' | null
    discoveredRuntimeVersion?: number | null
  } | null
  probeStatus: AiModelProbeStatus
  probeRevision: number
  probeStartedAt: string | null
  probeFinishedAt: string | null
  probeErrorCode: string | null
  probeInputTokens: number | null
  probeOutputTokens: number | null
  version: number
  capabilityRevision: number
  hasBuiltinDefault: boolean
  builtinDefaultCapabilities: {
    vendor: string
    contextWindowTokens: number
    maxInputTokens: number | null
    maxOutputTokens: number
  } | null
  replyEligible: boolean
  previewEligible: boolean
  draftEligible: boolean
  capabilityDeficits: AiModelCapabilityDeficit[]
  createdBy: number
  updatedBy: number
  createdAt: string
  updatedAt: string
}

export type AdminAiModelRegistryListResponse = {
  currentRuntime: {
    version: number
    source: 'environment' | 'database'
    enabled: boolean
    customerServiceAiEnabled: boolean
    protocol: AiProtocol
    baseUrl: string
    model: string
    apiKeyConfigured: boolean
    credentialError: boolean
    aiOutboundHardDisabled: boolean
    csConfigReady: boolean
    csPreviewReady: boolean
    csDraftReady: boolean
  }
  currentResolution: AdminAiModelResolution
  currentRegistryItem: AdminAiModelRegistryItem | null
  activeSubscriptionCount: number
  items: AdminAiModelRegistryItem[]
  pagination: {
    page: number
    pageSize: number
    total: number
  }
}

export type AdminAiDiscoveryFieldEvidence = {
  field: string
  semantic: 'context_window' | 'max_input' | 'max_output' | 'ambiguous_max_tokens'
  value: number
  source: 'channel_models'
  trustedForPrefill: boolean
}

export type AdminAiDiscoveryReport = {
  status:
    | 'matched'
    | 'metadata_missing'
    | 'not_listed'
    | 'partial_catalog'
    | 'response_too_large'
    | 'unsupported'
    | 'rate_limited'
    | 'timeout'
    | 'unavailable'
    | 'hard_disabled'
  protocol: AiProtocol
  baseUrlNormalized: string
  modelId: string
  discoveredAt: string
  scannedCount: number
  matchedEntryCount: number
  aliasResolvedId: string | null
  hasConflict: boolean
  hasBelowMinimumDeclaration: boolean
  evidences: AdminAiDiscoveryFieldEvidence[]
  declaredMinContextTokens: number | null
  suggestedContextWindowTokens: number | null
  suggestedMaxInputTokens: number | null
  suggestedMaxOutputTokens: number | null
  truncationRule: 'conservative_tier_floor' | null
  officialReference: {
    vendor: string
    modelId: string
    contextWindowTokens: number
    maxInputTokens: number | null
    maxOutputTokens: number
    sameOfficialChannel: boolean
    referenceOnly: boolean
  } | null
}

export type CreateAdminAiModelRegistryInput = {
  expectedRuntimeVersion?: number
  protocol: AiProtocol
  baseUrl: string
  modelId: string
  contextWindowTokens: number
  maxInputTokens?: number | null
  maxOutputTokens?: number | null
  sourceKind: AiModelSourceKind
  evidenceNote: string
  manualConfirmed?: boolean
  discoveredAt?: string | null
  declaredMinContextTokens?: number | null
  truncationRule?: 'conservative_tier_floor' | null
}

export type UpdateAdminAiModelRegistryInput = {
  expectedVersion: number
  expectedRuntimeVersion?: number
  contextWindowTokens: number
  maxInputTokens?: number | null
  maxOutputTokens?: number | null
  sourceKind: AiModelSourceKind
  evidenceNote: string
  manualConfirmed?: boolean
  discoveredAt?: string | null
  declaredMinContextTokens?: number | null
  truncationRule?: 'conservative_tier_floor' | null
}

export type VerifyAdminAiModelRegistryResponse = {
  ok: boolean
  promoted: boolean
  probeErrorCode: string | null
  probeError?: AdminAiModelProbeError | null
  latencyMs: number
  item: AdminAiModelRegistryItem
  currentResolution: AdminAiModelResolution
  downgradedCsPaidPurchaseMode: { from: string; to: string } | null
  downgradedCsTrialMode: { from: string; to: string } | null
}

export async function getAdminAiSettings(): Promise<AdminAiSettings> {
  return (await api.get<AdminAiSettings>('/admin/ai/config')).data
}

export async function updateAdminAiSettings(input: UpdateAdminAiSettings): Promise<AdminAiSettings> {
  return (await api.put<AdminAiSettings>('/admin/ai/config', input)).data
}

export async function testAdminAiConnection(expectedVersion: number): Promise<AdminAiTestResult> {
  return (await api.post<AdminAiTestResult>('/admin/ai/test', { expectedVersion }, { timeout: 20_000 })).data
}

export async function listAdminAiModelRegistry(params?: {
  page?: number
  pageSize?: number
  status?: AiModelRegistryStatus
  protocol?: AiProtocol
  q?: string
}): Promise<AdminAiModelRegistryListResponse> {
  return (await api.get<AdminAiModelRegistryListResponse>('/admin/ai/model-registry', { params })).data
}

export async function discoverAdminAiModelMetadata(
  expectedRuntimeVersion: number,
): Promise<{ runtimeVersion: number; report: AdminAiDiscoveryReport }> {
  return (
    await api.post<{ runtimeVersion: number; report: AdminAiDiscoveryReport }>(
      '/admin/ai/model-registry/discover',
      { expectedRuntimeVersion },
      { timeout: 20_000 },
    )
  ).data
}

export async function createAdminAiModelRegistry(
  input: CreateAdminAiModelRegistryInput,
): Promise<{ item: AdminAiModelRegistryItem }> {
  return (await api.post<{ item: AdminAiModelRegistryItem }>('/admin/ai/model-registry', input)).data
}

export async function updateAdminAiModelRegistry(
  id: number,
  input: UpdateAdminAiModelRegistryInput,
): Promise<{ item: AdminAiModelRegistryItem }> {
  return (await api.put<{ item: AdminAiModelRegistryItem }>(`/admin/ai/model-registry/${id}`, input)).data
}

export async function verifyAdminAiModelRegistry(
  id: number,
  input: { expectedVersion: number; expectedRuntimeVersion: number },
): Promise<VerifyAdminAiModelRegistryResponse> {
  return (
    await api.post<VerifyAdminAiModelRegistryResponse>(
      `/admin/ai/model-registry/${id}/verify`,
      input,
      { timeout: 25_000 },
    )
  ).data
}

export async function disableAdminAiModelRegistry(
  id: number,
  input: { expectedVersion: number; expectedRuntimeVersion?: number },
): Promise<{
  item: AdminAiModelRegistryItem
  currentResolution: AdminAiModelResolution
  downgradedCsPaidPurchaseMode: { from: string; to: string } | null
  downgradedCsTrialMode: { from: string; to: string } | null
}> {
  return (await api.post(`/admin/ai/model-registry/${id}/disable`, input)).data
}

export async function restoreBuiltinAdminAiModelRegistry(
  id: number,
  input: { expectedVersion: number; expectedRuntimeVersion?: number; confirmRestoreBuiltin: true },
): Promise<{
  restoredId: number
  currentResolution: AdminAiModelResolution
  downgradedCsPaidPurchaseMode: { from: string; to: string } | null
  downgradedCsTrialMode: { from: string; to: string } | null
}> {
  return (await api.post(`/admin/ai/model-registry/${id}/restore-builtin`, input)).data
}
