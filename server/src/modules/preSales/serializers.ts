import type { Prisma } from '@prisma/client'
import type {
  ConversationListSummary,
  MerchantPreSalesLastMessagePreview,
  PreSalesLastMessagePreview,
} from '../../lib/conversationListSummaries.js'
import type { PeerReadReceipt } from '../../lib/conversationReadState.js'
import type { ViewerAccess } from '../../lib/csAccessPolicy.js'
import type { BuyerShopCsStatus } from '../../lib/csPresenceSync.js'
import { maskEmail } from '../../lib/email.js'
import type { LogicalPeriodGroupState } from '../customerServiceBilling/index.js'
import { CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION } from '../legal/documents.js'

export const PRODUCT_SUMMARY_SELECT = {
  id: true,
  name: true,
  imageUrl: true,
  price: true,
  status: true,
  archivedAt: true,
} as const

export const PRE_SALES_CONVERSATION_INCLUDE = {
  merchant: { select: { id: true, name: true, status: true } },
  buyer: { select: { id: true, email: true, nickname: true } },
  initialProduct: { select: PRODUCT_SUMMARY_SELECT },
  sourceProduct: { select: PRODUCT_SUMMARY_SELECT },
  claimedBy: { select: { id: true, nickname: true } },
} satisfies Prisma.PreSalesConversationInclude

export const PRE_SALES_MESSAGE_INCLUDE = {
  author: { select: { id: true, nickname: true } },
  contextProduct: { select: { id: true, name: true, imageUrl: true, price: true } },
} satisfies Prisma.PreSalesMessageInclude

export type PreSalesConversationRow = Prisma.PreSalesConversationGetPayload<{
  include: typeof PRE_SALES_CONVERSATION_INCLUDE
}>

export type PreSalesMessageRow = Prisma.PreSalesMessageGetPayload<{
  include: typeof PRE_SALES_MESSAGE_INCLUDE
}>

function resolveEffectiveStatus(
  conv: Pick<PreSalesConversationRow, 'status' | 'graceCloseAt'>,
  logicalState?: LogicalPeriodGroupState | null,
): { effectiveStatus: 'open' | 'grace' | 'closed'; effectiveGraceCloseAt: Date | null } {
  if (conv.status === 'closed') {
    return { effectiveStatus: 'closed', effectiveGraceCloseAt: conv.graceCloseAt }
  }
  if (!logicalState) {
    return {
      effectiveStatus: conv.status === 'grace' ? 'grace' : 'open',
      effectiveGraceCloseAt: conv.graceCloseAt,
    }
  }
  if (logicalState.logicalStatus === 'closed') {
    return {
      effectiveStatus: 'closed',
      effectiveGraceCloseAt: logicalState.effectiveGraceCloseAt ?? conv.graceCloseAt,
    }
  }
  if (logicalState.logicalStatus === 'grace' || conv.status === 'grace') {
    return {
      effectiveStatus: 'grace',
      effectiveGraceCloseAt: logicalState.effectiveGraceCloseAt ?? conv.graceCloseAt,
    }
  }
  return { effectiveStatus: 'open', effectiveGraceCloseAt: null }
}

function serializeProductBrief(
  product: { id: number; name: string; imageUrl: string | null; price: number } | null,
) {
  if (!product) return null
  return {
    id: product.id,
    name: product.name,
    imageUrl: product.imageUrl,
    price: product.price,
  }
}

export function serializeBuyerListItem(
  conv: PreSalesConversationRow,
  logicalState: LogicalPeriodGroupState | null | undefined,
  serviceHoursText: string | null,
  unreadCount: number,
  summary?: ConversationListSummary<PreSalesLastMessagePreview>,
) {
  const { effectiveStatus, effectiveGraceCloseAt } = resolveEffectiveStatus(conv, logicalState)
  return {
    conversationNo: conv.conversationNo,
    merchantId: conv.merchantId,
    merchantName: conv.merchant.name,
    merchantStatus: conv.merchant.status,
    sourceType: conv.sourceType,
    initialProduct: serializeProductBrief(conv.initialProduct),
    sourceProduct: serializeProductBrief(conv.sourceProduct),
    status: effectiveStatus,
    storedStatus: conv.status,
    closeReason: conv.closeReason,
    closedAt: conv.closedAt,
    graceCloseAt: effectiveGraceCloseAt,
    receptionStatus: conv.receptionStatus,
    serviceHoursText,
    unreadCount,
    lastActivityAt: conv.lastActivityAt,
    lastVisibleActivityAt: conv.lastActivityAt,
    createdAt: conv.createdAt,
    ...(summary !== undefined
      ? {
          lastMessage: summary.lastMessage,
          readByCounterparty: summary.readByCounterparty,
        }
      : {}),
  }
}

export function serializeBuyerMessage(conv: Pick<PreSalesConversationRow, 'merchant'>, m: PreSalesMessageRow) {
  const merchantName = conv.merchant.name
  const authorDisplayName = m.authorRole === 'merchant'
    ? m.senderType === 'ai'
      ? `${merchantName} · AI 客服`
      : `${merchantName} · 客服`
    : m.authorRole === 'system'
      ? '系统'
      : null
  return {
    id: m.id,
    kind: m.kind,
    author: m.authorRole,
    senderType: m.senderType,
    authorDisplayName,
    body: m.body,
    eventCode: m.eventCode,
    contextProductIdSnapshot: m.contextProductIdSnapshot,
    contextProduct: serializeProductBrief(m.contextProduct),
    aiDisclosureVersion: m.aiDisclosureVersion,
    knowledgeVersionId: m.knowledgeVersionId,
    createdAt: m.createdAt,
  }
}

export function serializeBuyerDetail(
  conv: PreSalesConversationRow,
  messages: PreSalesMessageRow[],
  logicalState: LogicalPeriodGroupState | null | undefined,
  serviceHoursText: string | null,
  unreadCount: number,
  aiEnabled: boolean,
  peerReadReceipt: PeerReadReceipt | null = null,
  shopCsStatus?: BuyerShopCsStatus,
) {
  return {
    ...serializeBuyerListItem(conv, logicalState, serviceHoursText, unreadCount),
    aiEnabled,
    aiDisclosureVersion: aiEnabled ? CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION : null,
    buyerMessageEpoch: conv.buyerMessageEpoch,
    peerReadReceipt,
    ...(shopCsStatus !== undefined ? { shopCsStatus } : {}),
    messages: messages.map((m) => serializeBuyerMessage(conv, m)),
  }
}

export function serializeMerchantListItem(
  conv: PreSalesConversationRow,
  logicalState: LogicalPeriodGroupState | null | undefined,
  serviceHoursText: string | null,
  unreadCount: number,
  viewerAccess?: ViewerAccess,
  lastMessage?: MerchantPreSalesLastMessagePreview | null,
) {
  const { effectiveStatus, effectiveGraceCloseAt } = resolveEffectiveStatus(conv, logicalState)
  return {
    conversationNo: conv.conversationNo,
    merchantId: conv.merchantId,
    merchantName: conv.merchant.name,
    buyer: {
      email: maskEmail(conv.buyer.email),
      nickname: conv.buyer.nickname,
    },
    sourceType: conv.sourceType,
    initialProduct: serializeProductBrief(conv.initialProduct),
    sourceProduct: serializeProductBrief(conv.sourceProduct),
    status: effectiveStatus,
    storedStatus: conv.status,
    closeReason: conv.closeReason,
    closedAt: conv.closedAt,
    graceCloseAt: effectiveGraceCloseAt,
    receptionStatus: conv.receptionStatus,
    claimedBy: conv.claimedBy,
    claimedAt: conv.claimedAt,
    claimExpiresAt: conv.claimExpiresAt,
    serviceHoursText,
    unreadCount,
    lastActivityAt: conv.lastActivityAt,
    createdAt: conv.createdAt,
    ...(viewerAccess !== undefined ? { viewerAccess } : {}),
    ...(lastMessage !== undefined ? { lastMessage } : {}),
  }
}

export function serializeMerchantMessage(m: PreSalesMessageRow) {
  const authorName = m.authorRole === 'merchant'
    ? m.senderType === 'ai'
      ? 'AI 客服'
      : m.author?.nickname ?? (m.authorUserId ? `成员 #${m.authorUserId}` : '客服')
    : null
  return {
    id: m.id,
    kind: m.kind,
    author: m.authorRole,
    senderType: m.senderType,
    authorName,
    body: m.body,
    eventCode: m.eventCode,
    contextProductIdSnapshot: m.contextProductIdSnapshot,
    contextProduct: serializeProductBrief(m.contextProduct),
    aiDisclosureVersion: m.aiDisclosureVersion,
    knowledgeVersionId: m.knowledgeVersionId,
    citedKnowledgeItemIds: m.citedKnowledgeItemIds,
    createdAt: m.createdAt,
  }
}

export function serializeMerchantDetail(
  conv: PreSalesConversationRow,
  messages: PreSalesMessageRow[],
  logicalState: LogicalPeriodGroupState | null | undefined,
  serviceHoursText: string | null,
  unreadCount: number,
  receiptEffectiveAt: string | null = null,
  viewerAccess?: ViewerAccess,
) {
  return {
    accessState: 'full' as const,
    ...serializeMerchantListItem(conv, logicalState, serviceHoursText, unreadCount, viewerAccess),
    buyerMessageEpoch: conv.buyerMessageEpoch,
    receiptEffectiveAt,
    messages: messages.map(serializeMerchantMessage),
  }
}
