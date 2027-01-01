import api from './client'

export type WebNewYearResetState =
  | 'disabled'
  | 'not_eligible'
  | 'consumed'
  | 'in_progress'
  | 'expired'
  | 'revoked'
  | 'subscription_expired'
  | 'zero_usage'
  | 'subscription_changed'
  | 'ready'
  | 'service_unavailable'

export interface NewYear2027ResetGrantDto {
  benefitCode: string
  granted: number
  reserved: number
  consumed: number
  available: number
  status: string
  expiresAt: string
  expired: boolean
}

export interface NewYear2027ResetSubscriptionDto {
  planId: string | null
  planName: string | null
  active: boolean
  usedBytes: string
  totalBytes: string
  uploadBytes: string
  downloadBytes: string
  expiresAtUnix: number | null
  nextResetAtUnix: number | null
  blockReason: string | null
}

export interface NewYear2027ResetOperationDto {
  operationId: string
  status: string
  errorCode: string | null
  completedAt: string | null
  createdAt: string
}

export interface NewYear2027ResetStatusResponse {
  enabled: boolean
  eligible: boolean
  campaignCode: string
  state: WebNewYearResetState
  grant: NewYear2027ResetGrantDto | null
  account: { id: string; maskedEmail: string; status: string } | null
  subscription: NewYear2027ResetSubscriptionDto | null
  latestOperation: NewYear2027ResetOperationDto | null
}

export interface NewYear2027ResetIntentResponse {
  intentId: string
  accountLinkId: string
  confirmationToken: string
  expiresAt: string
  expired: boolean
  consumes: 1
}

export interface NewYear2027ResetConfirmResponse {
  operationId: string
  status: string
  replayed: boolean
}

export async function getNewYear2027ResetStatus(): Promise<NewYear2027ResetStatusResponse> {
  const { data } = await api.get<NewYear2027ResetStatusResponse>('/faka-bridge/newyear-2027/traffic-reset')
  return data
}

export async function createNewYear2027ResetIntent(requestId: string): Promise<NewYear2027ResetIntentResponse> {
  const { data } = await api.post<NewYear2027ResetIntentResponse>('/faka-bridge/newyear-2027/traffic-reset/intents', {
    requestId,
  })
  return data
}

export async function confirmNewYear2027Reset(payload: {
  intentId: string
  confirmationToken: string
  requestId: string
}): Promise<NewYear2027ResetConfirmResponse> {
  const { data } = await api.post<NewYear2027ResetConfirmResponse>('/faka-bridge/newyear-2027/traffic-reset/confirm', payload)
  return data
}

export interface NewYear2027ResetIntentStatusResponse {
  intentId: string
  operation: NewYear2027ResetOperationDto | null
}

export async function getNewYear2027ResetOperation(operationId: string): Promise<NewYear2027ResetOperationDto> {
  const { data } = await api.get<NewYear2027ResetOperationDto>(`/faka-bridge/newyear-2027/traffic-reset/operations/${operationId}`)
  return data
}

export async function getNewYear2027ResetIntentStatus(intentId: string): Promise<NewYear2027ResetIntentStatusResponse> {
  const { data } = await api.get<NewYear2027ResetIntentStatusResponse>(`/faka-bridge/newyear-2027/traffic-reset/intents/${intentId}`)
  return data
}
