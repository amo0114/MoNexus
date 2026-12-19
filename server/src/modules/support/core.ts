import { createHash } from 'node:crypto'
import type { Prisma, SupportTicket } from '@prisma/client'
import { conflict, HttpError, notFound } from '../../lib/httpError.js'
import { NotificationDispatcher, type SupportNotificationType } from '../notifications/dispatcher.js'
import { AUTO_CLOSE_AFTER_MS, type TicketStatus } from './schema.js'

export type Tx = Prisma.TransactionClient

export function contentHash(input: unknown): string {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex')
}

export function idempotencyReused() {
  return new HttpError(409, 'IDEMPOTENCY_KEY_REUSED', '同一请求标识已用于不同内容，请刷新后重试')
}

/** Row lock first; every state check happens on the locked row. */
export async function lockTicket(tx: Tx, ticketId: number): Promise<SupportTicket> {
  await tx.$queryRaw`SELECT "id" FROM "SupportTicket" WHERE "id" = ${ticketId} FOR UPDATE`
  const ticket = await tx.supportTicket.findUnique({ where: { id: ticketId } })
  if (!ticket) throw notFound('工单不存在')
  return ticket
}

export function assertStatus(ticket: SupportTicket, allowed: readonly TicketStatus[], message: string) {
  if (ticket.status === 'closed') throw conflict('工单已关闭，如有新问题请新建工单')
  if (!allowed.includes(ticket.status as TicketStatus)) throw conflict(message)
}

export async function appendEvent(
  tx: Tx,
  ticketId: number,
  eventCode: string,
  body: string,
  visibility: 'public' | 'internal' | 'merchant_internal' = 'public',
) {
  return tx.supportTicketMessage.create({
    data: { ticketId, authorRole: 'system', senderType: 'system', kind: 'event', visibility, body, eventCode },
  })
}

/** Every write bumps the version and activity time on the already-locked row. */
export function touchData(now = new Date()) {
  return { version: { increment: 1 }, lastActivityAt: now }
}

export async function notifySupport(
  tx: Tx,
  ticket: Pick<SupportTicket, 'id' | 'ticketNo' | 'category' | 'orderId' | 'merchantId'>,
  type: SupportNotificationType,
  recipient: { userId: number; role: 'user' | 'merchant' | 'admin' },
  messageId: number,
) {
  await NotificationDispatcher.emitSupport(
    {
      type,
      recipientUserId: recipient.userId,
      recipientRole: recipient.role,
      ticket: { id: ticket.id, ticketNo: ticket.ticketNo, category: ticket.category, orderId: ticket.orderId, merchantId: ticket.merchantId },
      messageId,
    },
    tx,
  )
}

export function autoCloseAt(resolvedAt: Date | null): Date | null {
  return resolvedAt ? new Date(resolvedAt.getTime() + AUTO_CLOSE_AFTER_MS) : null
}

export const CATEGORY_LABELS: Record<string, string> = {
  account: '账号与登录',
  recharge: '充值与支付',
  points: '积分',
  order: '订单问题',
  settlement: '结算',
  catalog: '商品与类目',
  fulfillment: '开通与对接',
  merchant_account: '入驻与店铺状态',
  ban_appeal: '封禁申诉',
  delivery: '交付问题',
  usage: '使用问题',
  after_sales: '售后协商',
  other: '其他',
}
