import api from './client'
import type { AssignableMember, MemberTicket, MemberTicketSummary, MerchantMemberSelf, Page, StaffOverview } from '../types/support'

const base = '/merchant-support'
const ticketUrl = (ticketNo: string, action = '') => `${base}/tickets/${encodeURIComponent(ticketNo)}${action ? `/${action}` : ''}`

export type MemberView = 'active' | 'mine' | 'unassigned' | 'escalated' | 'closed' | 'all'

export async function getMemberSelf() {
  const { data } = await api.get<MerchantMemberSelf>(`${base}/self`)
  return data
}

export async function listMemberTickets(params: { view: MemberView; page?: number; pageSize?: number }) {
  const { data } = await api.get<Page<MemberTicketSummary>>(`${base}/tickets`, { params })
  return data
}

export async function getMemberTicket(ticketNo: string) {
  const { data } = await api.get<MemberTicket>(ticketUrl(ticketNo))
  return data
}

export async function listAssignableMembers() {
  const { data } = await api.get<{ items: AssignableMember[] }>(`${base}/members`)
  return data.items
}

export async function memberReply(ticketNo: string, input: { body: string; internal: boolean }, files: File[], key: string) {
  const data = new FormData()
  data.append('body', input.body)
  data.append('internal', String(input.internal))
  for (const file of files) data.append('files', file)
  const res = await api.post<MemberTicket>(ticketUrl(ticketNo, 'messages'), data, { headers: { 'Idempotency-Key': key } })
  return res.data
}

export async function memberAssign(ticketNo: string, assigneeUserId: number | null) {
  const { data } = await api.post<MemberTicket>(ticketUrl(ticketNo, 'assign'), { assigneeUserId })
  return data
}

export async function memberResolve(ticketNo: string, note?: string) {
  const { data } = await api.post<MemberTicket>(ticketUrl(ticketNo, 'resolve'), note ? { note } : {})
  return data
}

export async function memberClose(ticketNo: string, reason: string) {
  const { data } = await api.post<MemberTicket>(ticketUrl(ticketNo, 'close'), { reason })
  return data
}

export async function memberEscalate(ticketNo: string) {
  const { data } = await api.post<MemberTicket>(ticketUrl(ticketNo, 'escalate'))
  return data
}

export async function fetchMemberAttachment(ticketNo: string, attachmentId: number) {
  const { data } = await api.get<Blob>(ticketUrl(ticketNo, `attachments/${attachmentId}`), { responseType: 'blob' })
  return data
}

export async function getStaffOverview() {
  const { data } = await api.get<StaffOverview>(`${base}/staff`)
  return data
}

export async function createStaffInvite() {
  const { data } = await api.post<{ id: number; token: string; expiresAt: string }>(`${base}/staff/invites`)
  return data
}

export async function revokeStaffInvite(inviteId: number) {
  await api.post(`${base}/staff/invites/${inviteId}/revoke`)
}

export async function removeStaff(staffId: number) {
  await api.post(`${base}/staff/${staffId}/remove`)
}

export async function leaveShop() {
  await api.post(`${base}/leave`)
}

export async function joinShop(token: string) {
  const { data } = await api.post<{ merchantId: number; merchantName: string }>(`${base}/join`, { token })
  return data
}
