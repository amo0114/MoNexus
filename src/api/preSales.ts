import api from './client'
import type {
  MerchantPreSalesActionResponse,
  Page,
  PreSalesBuyerDetail,
  PreSalesBuyerListItem,
  PreSalesEntry,
  PreSalesMerchantDetail,
  PreSalesMerchantListItem,
} from '../types/support'

const idem = (key: string) => ({ headers: { 'Idempotency-Key': key } })

export type MerchantPreSalesView = 'active' | 'waiting_human' | 'mine' | 'closed' | 'all'

// --- Buyer Pre-Sales API (`/api/pre-sales`) ---

export async function getPreSalesEntry(params: { merchantId?: number; productId?: number }): Promise<PreSalesEntry> {
  const { data } = await api.get<PreSalesEntry>('/pre-sales/entry', { params })
  return data
}

export async function listBuyerPreSales(params: {
  status?: 'active' | 'closed' | 'all'
  page?: number
  pageSize?: number
} = {}): Promise<Page<PreSalesBuyerListItem>> {
  const { data } = await api.get<Page<PreSalesBuyerListItem>>('/pre-sales', { params })
  return data
}

/**
 * NOTE: NEVER default-inject `aiDisclosureVersion` here. Only send the value
 * explicitly rendered and supported by the active UI banner.
 */
export async function createPreSalesConversation(
  input: {
    sourceType: 'shop' | 'product'
    merchantId?: number
    productId?: number
    body: string
    aiDisclosureVersion?: string
  },
  key: string,
): Promise<PreSalesBuyerDetail> {
  const payload = {
    sourceType: input.sourceType,
    ...(input.merchantId !== undefined ? { merchantId: input.merchantId } : {}),
    ...(input.productId !== undefined ? { productId: input.productId } : {}),
    body: input.body,
    ...(input.aiDisclosureVersion !== undefined ? { aiDisclosureVersion: input.aiDisclosureVersion } : {}),
  }
  const { data } = await api.post<PreSalesBuyerDetail>('/pre-sales', payload, idem(key))
  return data
}

export async function getBuyerPreSales(
  conversationNo: string,
  options?: { afterMessageId?: number },
): Promise<PreSalesBuyerDetail> {
  const { data } = await api.get<PreSalesBuyerDetail>(`/pre-sales/${encodeURIComponent(conversationNo)}`, {
    params: options?.afterMessageId != null ? { afterMessageId: options.afterMessageId } : undefined,
  })
  return data
}

/**
 * NOTE: NEVER default-inject `aiDisclosureVersion` here.
 */
export async function sendBuyerPreSalesMessage(
  conversationNo: string,
  input: { body: string; aiDisclosureVersion?: string },
  key: string,
): Promise<PreSalesBuyerDetail> {
  const payload = {
    body: input.body,
    ...(input.aiDisclosureVersion !== undefined ? { aiDisclosureVersion: input.aiDisclosureVersion } : {}),
  }
  const { data } = await api.post<PreSalesBuyerDetail>(
    `/pre-sales/${encodeURIComponent(conversationNo)}/messages`,
    payload,
    idem(key),
  )
  return data
}

export async function switchPreSalesContextProduct(
  conversationNo: string,
  productId: number,
  key: string,
): Promise<PreSalesBuyerDetail & { switched?: boolean }> {
  const { data } = await api.post<PreSalesBuyerDetail & { switched?: boolean }>(
    `/pre-sales/${encodeURIComponent(conversationNo)}/context-product`,
    { productId },
    idem(key),
  )
  return data
}

export async function handoffBuyerPreSales(
  conversationNo: string,
): Promise<PreSalesBuyerDetail & { handoffApplied?: boolean }> {
  const { data } = await api.post<PreSalesBuyerDetail & { handoffApplied?: boolean }>(
    `/pre-sales/${encodeURIComponent(conversationNo)}/handoff`,
  )
  return data
}

export async function closeBuyerPreSales(conversationNo: string): Promise<PreSalesBuyerDetail> {
  const { data } = await api.post<PreSalesBuyerDetail>(`/pre-sales/${encodeURIComponent(conversationNo)}/close`)
  return data
}

export async function markBuyerPreSalesRead(
  conversationNo: string,
  lastReadMessageId: number,
): Promise<{ conversationNo: string; lastReadMessageId: number; lastReadAt: string }> {
  const { data } = await api.post<{ conversationNo: string; lastReadMessageId: number; lastReadAt: string }>(
    `/pre-sales/${encodeURIComponent(conversationNo)}/read`,
    { lastReadMessageId },
  )
  return data
}

// --- Merchant Pre-Sales Workbench API (`/api/merchant-support/pre-sales`) ---

const merchantBase = '/merchant-support/pre-sales'

export async function listMerchantPreSales(params: {
  view?: MerchantPreSalesView
  page?: number
  pageSize?: number
} = {}): Promise<Page<PreSalesMerchantListItem>> {
  const { data } = await api.get<Page<PreSalesMerchantListItem>>(merchantBase, { params })
  return data
}

export async function getMerchantPreSales(
  conversationNo: string,
  options?: { afterMessageId?: number },
): Promise<PreSalesMerchantDetail> {
  const { data } = await api.get<PreSalesMerchantDetail>(
    `${merchantBase}/${encodeURIComponent(conversationNo)}`,
    { params: options?.afterMessageId != null ? { afterMessageId: options.afterMessageId } : undefined },
  )
  return data
}

export async function claimMerchantPreSales(
  conversationNo: string,
  options?: { takeover?: boolean },
): Promise<MerchantPreSalesActionResponse> {
  const { data } = await api.post<MerchantPreSalesActionResponse>(
    `${merchantBase}/${encodeURIComponent(conversationNo)}/claim`,
    options?.takeover ? { takeover: true } : {},
  )
  return data
}

export async function releaseMerchantPreSales(conversationNo: string): Promise<MerchantPreSalesActionResponse> {
  const { data } = await api.post<MerchantPreSalesActionResponse>(
    `${merchantBase}/${encodeURIComponent(conversationNo)}/release`,
  )
  return data
}

export async function replyMerchantPreSales(
  conversationNo: string,
  input: { body: string; takeover?: boolean },
  key: string,
): Promise<MerchantPreSalesActionResponse> {
  const { data } = await api.post<MerchantPreSalesActionResponse>(
    `${merchantBase}/${encodeURIComponent(conversationNo)}/messages`,
    { body: input.body, ...(input.takeover ? { takeover: true } : {}) },
    idem(key),
  )
  return data
}

export async function closeMerchantPreSales(conversationNo: string): Promise<MerchantPreSalesActionResponse> {
  const { data } = await api.post<MerchantPreSalesActionResponse>(
    `${merchantBase}/${encodeURIComponent(conversationNo)}/close`,
  )
  return data
}

export async function markMerchantPreSalesRead(
  conversationNo: string,
  lastReadMessageId: number,
  options?: { publicReceiptMessageId?: number; publicReceiptEpoch?: string },
): Promise<{
  conversationNo: string
  lastReadMessageId: number
  lastReadAt: string
  publicReceiptMessageId?: number | null
}> {
  const payload: {
    lastReadMessageId: number
    publicReceiptMessageId?: number
    publicReceiptEpoch?: string
  } = { lastReadMessageId }
  if (options?.publicReceiptMessageId !== undefined) {
    payload.publicReceiptMessageId = options.publicReceiptMessageId
    if (options.publicReceiptEpoch !== undefined) {
      payload.publicReceiptEpoch = options.publicReceiptEpoch
    }
  }
  const { data } = await api.post<{
    conversationNo: string
    lastReadMessageId: number
    lastReadAt: string
    publicReceiptMessageId?: number | null
  }>(
    `${merchantBase}/${encodeURIComponent(conversationNo)}/read`,
    payload,
  )
  return data
}
