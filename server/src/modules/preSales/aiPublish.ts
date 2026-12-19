import { isAccountBanned } from '../accountGovernance/status.js'
import { NotificationDispatcher } from '../notifications/dispatcher.js'
import { emitPreSalesCsSyncInTx, type Tx } from './core.js'

export interface PublishPreSalesAiMessageInput {
  conversationId: number
  conversationNo: string
  merchantId: number
  buyerUserId: number
  sourceProductId: number | null
  aiTaskId: number
  knowledgeVersionId: number
  citedKnowledgeItemIds: string[]
  aiGenerationId: number | null
  action: 'reply' | 'clarify'
  body: string
  dbNow: Date
}

/**
 * Narrow public-message publish interface strictly for `customerServiceAi` (M3).
 * Caller MUST already hold global locks (2->3->4->5->6->7->8) and have verified
 * all checkpoint #3 predicates and deducted quota (when action='reply') in the same tx.
 */
export async function publishPreSalesAiMessageInTx(tx: Tx, input: PublishPreSalesAiMessageInput) {
  const message = await tx.preSalesMessage.create({
    data: {
      conversationId: input.conversationId,
      authorUserId: null,
      authorRole: 'merchant',
      senderType: 'ai',
      kind: 'message',
      body: input.body,
      contextProductIdSnapshot: input.sourceProductId,
      aiTaskId: input.aiTaskId,
      knowledgeVersionId: input.knowledgeVersionId,
      citedKnowledgeItemIds: input.citedKnowledgeItemIds,
      aiGenerationId: input.aiGenerationId,
      createdAt: input.dbNow,
    },
  })

  await tx.preSalesConversation.update({
    where: { id: input.conversationId },
    data: {
      receptionStatus: 'ai_replied',
      claimedByUserId: null,
      claimedAt: null,
      claimExpiresAt: null,
      clarifyConsecutive: input.action === 'reply' ? 0 : { increment: 1 },
      ...(input.action === 'clarify' ? { clarifyCountTotal: { increment: 1 } } : {}),
      lastActivityAt: input.dbNow,
      version: { increment: 1 },
    },
  })

  if (!(await isAccountBanned(input.buyerUserId, tx))) {
    await NotificationDispatcher.emitPreSales(
      {
        type: 'presales.ai_replied_buyer',
        recipientUserId: input.buyerUserId,
        recipientRole: 'user',
        conversation: {
          id: input.conversationId,
          conversationNo: input.conversationNo,
          merchantId: input.merchantId,
        },
        occurrenceId: message.id,
      },
      tx,
    )
  }
  await emitPreSalesCsSyncInTx(
    tx,
    { merchantId: input.merchantId, buyerUserId: input.buyerUserId },
    'presales_ai_reply',
  )
  return message
}
