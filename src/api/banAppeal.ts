import api from './client'
import type { BanAppealOverview, RequesterTicket } from '../types/support'

// The appeal token is the only credential here. A banned user has no session,
// so a 401 must not trigger a refresh attempt.
function opts(token: string, key?: string) {
  return {
    headers: { 'X-Ban-Appeal-Token': token, ...(key ? { 'Idempotency-Key': key } : {}) },
    skipAuthRefresh: true,
  }
}

function form(body: string, files: File[]) {
  const data = new FormData()
  data.append('body', body)
  for (const file of files) data.append('files', file)
  return data
}

export async function getBanAppeal(token: string) {
  const { data } = await api.get<BanAppealOverview>('/ban-appeal', opts(token))
  return data
}

export async function submitBanAppeal(token: string, body: string, files: File[], key: string) {
  const { data } = await api.post<RequesterTicket>('/ban-appeal', form(body, files), opts(token, key))
  return data
}

export async function supplementBanAppeal(token: string, body: string, files: File[], key: string) {
  const { data } = await api.post<RequesterTicket>('/ban-appeal/messages', form(body, files), opts(token, key))
  return data
}

export async function withdrawBanAppeal(token: string) {
  const { data } = await api.post<RequesterTicket>('/ban-appeal/withdraw', undefined, opts(token))
  return data
}

export async function fetchBanAppealAttachment(token: string, attachmentId: number) {
  const { data } = await api.get<Blob>(`/ban-appeal/attachments/${attachmentId}`, { ...opts(token), responseType: 'blob' })
  return data
}

/** The token travels in the ACCOUNT_BANNED error body; absent for legacy bans without a record. */
export function appealTokenFromError(error: unknown): { token: string; expiresAt: string } | null {
  const details = (error as { response?: { data?: { error?: { details?: unknown } } } } | undefined)
    ?.response?.data?.error?.details as { appealToken?: unknown; appealTokenExpiresAt?: unknown } | undefined
  if (typeof details?.appealToken !== 'string' || typeof details.appealTokenExpiresAt !== 'string') return null
  return { token: details.appealToken, expiresAt: details.appealTokenExpiresAt }
}
