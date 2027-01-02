import api from './client'

export interface MediaQuotaPack {
  sku: string
  quotaBytes: string
  endsAt: string | null
}

export interface MediaShopOffer {
  productId: number
  offerId: number
  sku: string | null
  name: string
  price: number
  validityDays: number | null
}

export interface MediaMeResponse {
  configured: boolean
  embyPublicUrl: string
  tgBotUsername: string
  telegramBound: boolean
  telegramId: string | null
  pass: {
    hasPass: boolean
    lifecycleState: string
    provisioningState?: string
    embyUsername?: string | null
    readyAt?: string | null
    provisioningErrorCode?: string | null
    allowed: boolean
    expiresAt: string | null
    graceUntil: string | null
    baseQuotaBytes: string
    effectiveQuotaBytes: string
    activeQuotaPacks: MediaQuotaPack[]
  }
  principal: {
    available: boolean
    provisioned: boolean
    embyUsername: string | null
    usedBytes: string | null
    reservedBytes: string | null
    observedDisabled: boolean | null
  }
  shopOffers: MediaShopOffer[]
}

export async function getMediaMe(): Promise<MediaMeResponse> {
  const { data } = await api.get<MediaMeResponse>('/media/me')
  return data
}

export async function setMediaEmbyPassword(input: {
  currentPassword: string
  newPassword: string
}): Promise<{ ok: true; embyUsername: string | null; sessionsRevoked?: boolean }> {
  const { data } = await api.post<{ ok: true; embyUsername: string | null; sessionsRevoked?: boolean }>(
    '/media/password',
    input,
    // Business 401 from wrong current MoNexus password must never trigger token refresh/replay.
    { skipAuthRefresh: true },
  )
  return data
}
