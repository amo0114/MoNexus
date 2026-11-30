import { expect, it } from 'vitest'
import { api } from '../../__tests__/helpers.js'
import { prisma } from '../../lib/prisma.js'
import { NotificationDispatcher } from '../notifications/dispatcher.js'
import { getRealtimeEnvelope } from '../notifications/service.js'
import { reviewAccount, reviewFixture, reviewMerchant, seedReview } from './testFixtures.js'

const expected = [
  ['review.created_merchant', 'merchant', 'info', '收到新评价', '买家发布了一条评价，可前往评价管理查看。'],
  ['review.followup_merchant', 'merchant', 'info', '收到新追评', '买家追加了使用体验，可前往评价管理查看。'],
  ['review.replied_buyer', 'user', 'info', '商家回复了你的评价', '你可以在订单评价中查看商家回复。'],
  ['review.hidden_buyer', 'user', 'warning', '你的评价已被隐藏', '平台已处理这条评价，可在订单中查看原因。'],
  ['review.restored_buyer', 'user', 'info', '你的评价已恢复', '这条评价已恢复展示。'],
  ['review.followup_hidden_buyer', 'user', 'warning', '你的追评已被隐藏', '平台已处理这条追评，可在订单中查看原因。'],
  ['review.followup_restored_buyer', 'user', 'info', '你的追评已恢复', '平台已恢复这条追评，可在订单中查看原因。'],
  ['review.reply_hidden_merchant', 'merchant', 'warning', '你的回复已被隐藏', '平台已处理这条回复，可前往评价管理查看。'],
  ['review.reply_restored_merchant', 'merchant', 'info', '你的回复已恢复', '平台已恢复这条回复，可前往评价管理查看。'],
] as const

it('dispatches nine contract notifications and exposes only recipient-safe REST and SSE fields', async () => {
  const seller = await reviewMerchant('notification-seller')
  const f = await reviewFixture(seller.merchant.id)
  const admin = await reviewAccount('notification-admin', 'admin')
  await prisma.systemConfig.upsert({
    where: { key: 'notificationEnabled' }, update: { value: 1 }, create: { key: 'notificationEnabled', value: 1 },
  })
  const review = await seedReview(f, { comment: '评价正文哨兵' })
  await api.post(f.orderPath + '/review/follow-up').set(f.buyer.auth).send({ text: '追评正文哨兵' }).expect(201)
  await api.post(review.replyPath).set(seller.auth).send({ text: '回复正文哨兵' }).expect(201)

  const actionIds: number[] = []
  for (const target of ['review', 'follow_up', 'merchant_reply'] as const) {
    for (const action of ['hide', 'restore'] as const) {
      const res = await api.post(review.adminPath + '/moderation').set(admin.auth)
        .send({ target, action, reasonCode: 'policy_violation', note: '治理备注哨兵', expectedVersion: action === 'hide' ? 1 : 2 })
        .expect(200)
      actionIds.push(res.body.actionId)
    }
  }
  await prisma.$transaction(tx => NotificationDispatcher.emit({
    type: 'review.created_merchant', reviewId: review.id, recipientUserId: seller.user.id,
  }, tx))

  const dbRows = await prisma.notification.findMany({ where: { eventType: { startsWith: 'review.' } } })
  expect(dbRows).toHaveLength(expected.length)
  for (const [index, [eventType, role, level, title, body]] of expected.entries()) {
    const toMerchant = role === 'merchant'
    const recipient = toMerchant ? seller : f.buyer
    const wrongRecipient = toMerchant ? f.buyer : seller
    const row = dbRows.find(candidate => candidate.eventType === eventType)!
    const deeplink = toMerchant ? `/merchant/reviews?focus=${review.id}` : `/orders?focusReview=${review.id}`
    const safe = { eventType, category: 'order', level, title, body, deeplink, relatedOrderId: null }
    expect(row).toMatchObject({
      ...safe, relatedMerchantId: null, recipientRole: role, recipientUserId: recipient.user.id,
      dedupeKey: `review:${review.id}:${eventType}${index < 3 ? '' : ':' + actionIds[index - 3]}`,
    })
    expect(row.payload).toEqual({ reviewId: review.id })
    const sse = await getRealtimeEnvelope(row.id, recipient.user.id)
    expect(sse?.notification).toEqual({ ...safe, id: row.id, createdAt: row.createdAt.toISOString() })
    expect(await getRealtimeEnvelope(row.id, wrongRecipient.user.id)).toBeNull()
  }

  for (const [recipient, total] of [[seller, 4], [f.buyer, 5]] as const) {
    const inbox = await api.get('/api/notifications').set(recipient.auth).expect(200)
    expect(inbox.body.notifications).toHaveLength(total)
    for (const row of inbox.body.notifications) expect(row.payload).toEqual({ reviewId: review.id })
    expect(JSON.stringify(inbox.body)).not.toMatch(/orderNo|orderId|merchantId|哨兵/)
  }
})

it('creates no merchant notification for platform sales or notifications when disabled', async () => {
  const f = await reviewFixture()
  await prisma.systemConfig.upsert({
    where: { key: 'notificationEnabled' }, update: { value: 0 }, create: { key: 'notificationEnabled', value: 0 },
  })
  const admin = await reviewAccount('disabled-notification-admin', 'admin')
  const review = await seedReview(f)
  await api.post(f.orderPath + '/review/follow-up').set(f.buyer.auth).send({ text: '平台追评' }).expect(201)
  await api.delete(review.adminPath).set(admin.auth).expect(200)
  expect(await prisma.notification.count({ where: { eventType: { startsWith: 'review.' } } })).toBe(0)
})
