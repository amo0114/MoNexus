import type { SupportTicket } from '@prisma/client'
import { isAccountBanned } from '../accountGovernance/status.js'
import { emitSupportTicketCsSyncInTx, notifySupport, type Tx } from './core.js'

export interface PublishAfterSalesAiMessageInput {
  ticket: Pick<
    SupportTicket,
    'id' | 'ticketNo' | 'channel' | 'category' | 'orderId' | 'merchantId' | 'requesterUserId' | 'assigneeUserId' | 'escalatedAt'
  >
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
 *
 * HARD INVARIANTS (specs/support-after-sales-ai/spec.md):
 * - Writes ONLY `authorRole='merchant', authorUserId=null, senderType='ai', kind='message', visibility='public', aiTaskId`.
 * - NEVER writes or modifies `firstRespondedAt`, `firstResponseDueAt`, `platformRespondedAt`, `status`, `escalatedAt`, or `assigneeUserId`.
 */
export async function publishAfterSalesAiMessageInTx(tx: Tx, input: PublishAfterSalesAiMessageInput) {
  const { ticket } = input
  const message = await tx.supportTicketMessage.create({
    data: {
      ticketId: ticket.id,
      authorUserId: null,
      authorRole: 'merchant',
      senderType: 'ai',
      kind: 'message',
      visibility: 'public',
      body: input.body,
      aiTaskId: input.aiTaskId,
      knowledgeVersionId: input.knowledgeVersionId,
      citedKnowledgeItemIds: input.citedKnowledgeItemIds,
      aiGenerationId: input.aiGenerationId,
      createdAt: input.dbNow,
    },
  })

  await tx.supportTicket.update({
    where: { id: ticket.id },
    data: {
      receptionStatus: 'ai_replied',
      claimedByUserId: null,
      claimedAt: null,
      claimExpiresAt: null,
      clarifyConsecutive: input.action === 'reply' ? 0 : { increment: 1 },
      ...(input.action === 'clarify' ? { clarifyCountTotal: { increment: 1 } } : {}),
      lastActivityAt: input.dbNow,
      lastVisibleActivityAt: input.dbNow,
      version: { increment: 1 },
    },
  })

  if (!(await isAccountBanned(ticket.requesterUserId, tx))) {
    await notifySupport(
      tx,
      ticket,
      'support.ai_replied_requester',
      { userId: ticket.requesterUserId, role: 'user' },
      message.id,
    )
  }
  await emitSupportTicketCsSyncInTx(tx, ticket, 'support_ai_reply')
  return message
}
