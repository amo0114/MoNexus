import { describe, expect, it, vi } from 'vitest'
import { api, createTestProduct } from '../../__tests__/helpers.js'
import { prisma } from '../../lib/prisma.js'
import { FOLLOW_UP_WINDOW_MS } from '../../lib/reviews/eligibility.js'
import { reviewAccount, reviewFixture, reviewMerchant, seedReview } from './testFixtures.js'

const policyReason = 'policy_violation'
const secretText = () => ['-----BEGIN', 'PRIVATE', 'KEY-----'].join(' ')

describe('buyer evaluation lifecycle', () => {
  it('shares eligibility across page, detail and writes, including refunds and self-purchases', async () => {
    const seller = await reviewMerchant('seller')
    const f = await reviewFixture(seller.merchant.id)
    const order = (data: { status: string; userId?: number; productNameSnapshot: string }) =>
      prisma.order.create({ data: {
        productId: f.product.id, merchantId: seller.merchant.id, price: 100, userId: f.buyer.user.id, ...data,
      } })
    const executed = await order({ status: 'closed', productNameSnapshot: '可评搜索' })
    const open = await order({ status: 'completed', productNameSnapshot: '可评搜索' })
    const self = await order({ status: 'closed', userId: seller.user.id, productNameSnapshot: '商家自购' })
    const pending = await order({ status: 'pending', productNameSnapshot: '处理中' })
    const afterSales = (orderId: number, status: string) => prisma.orderAfterSalesCase.create({
      data: { orderId, status, reason: '测试售后', createdByUserId: seller.user.id },
    })
    await afterSales(executed.id, 'executed')
    await afterSales(open.id, 'open')
    const page = await api.get('/api/orders/page').set(f.buyer.auth).query({ tab: 'pendingReview', q: '可评搜索' }).expect(200)
    expect(page.body.counts).toEqual({ all: 2, active: 0, delivered: 1, done: 1, pendingReview: 1 })
    expect(page.body.items).toMatchObject([{ id: open.id, canReview: true, reviewStatus: 'none', reviewSummary: null }])
    for (const [id, auth] of [[executed.id, f.buyer.auth], [self.id, seller.auth], [pending.id, f.buyer.auth]] as const) {
      expect((await api.get(`/api/orders/${id}`).set(auth).expect(200)).body).toMatchObject({
        canReview: false, reviewStatus: 'none', review: null,
      })
      await api.post(`/api/orders/${id}/review`).set(auth).send({ rating: 4 }).expect(400)
    }
    expect((await api.get('/api/orders/page').set(seller.auth).query({ tab: 'pendingReview' }).expect(200)).body.total).toBe(0)

    const started = await seedReview(f)
    await afterSales(f.order.id, 'executed')
    const detail = await api.get(f.orderPath).set(f.buyer.auth).expect(200)
    expect(detail.body).toMatchObject({ canReview: false, reviewStatus: 'visible', review: {
      id: started.id, refunded: true, canEdit: true, canFollowUp: true,
    } })
    const afterEdit = await api.put(`${f.orderPath}/review`).set(f.buyer.auth).send({ rating: 4 }).expect(200)
    expect(afterEdit.body).toMatchObject({ refunded: true, rating: 4, canEdit: false, canFollowUp: true })
    await api.post(`${f.orderPath}/review/follow-up`).set(f.buyer.auth).send({ text: '已退款后的追评' }).expect(201)
    const all = await api.get('/api/orders/page').set(f.buyer.auth).expect(200)
    expect(all.body.items.find((row: { id: number }) => row.id === f.order.id)).toMatchObject({
      reviewStatus: 'visible', reviewSummary: { rating: 4, canEdit: false, canFollowUp: false, hasFollowUp: true, hasMerchantReply: false },
    })
    expect((await api.get(f.publicPath).expect(200)).body.items[0].refunded).toBe(true)
  })

  it('normalizes text, preserves settings on omitted edits, and keeps anonymity irreversible', async () => {
    const f = await reviewFixture()
    const secondOrder = await prisma.order.create({
      data: { userId: f.buyer.user.id, productId: f.product.id, price: 100, status: 'delivered' },
    })
    const secondPath = `/api/orders/${secondOrder.id}/review`
    await api.post(`${f.orderPath}/review`).set(f.buyer.auth).send({
      rating: 5, tagCodes: ['fast_delivery', 'stable_use', 'good_value', 'slow_response'],
    }).expect(400)
    await api.post(`${f.orderPath}/review`).set(f.buyer.auth).send({ rating: 5, comment: '坏\u0000字符' }).expect(400)
    const blocked = await api.post(`${f.orderPath}/review`).set(f.buyer.auth)
      .send({ rating: 5, comment: secretText() }).expect(400)
    expect(blocked.body.error).toMatchObject({ code: 'REVIEW_SENSITIVE_CONTENT', details: [{ field: 'comment' }] })
    expect(JSON.stringify(blocked.body)).not.toContain(secretText())
    expect(await prisma.review.count()).toBe(0)

    const created = await seedReview(f, {
      comment: '  好\r\n用\r\t！ ', isAnonymous: true, tagCodes: ['fast_delivery', 'stable_use', 'fast_delivery'],
    })
    expect(created.body).toMatchObject({ isAnonymous: true, comment: '好\n用\n\t！', tagCodes: ['fast_delivery', 'stable_use'] })
    const undo = await api.put(`${f.orderPath}/review`).set(f.buyer.auth).send({ rating: 4, isAnonymous: false }).expect(400)
    expect(undo.body.error.code).toBe('REVIEW_ANONYMITY_LOCKED')
    const edited = await api.put(`${f.orderPath}/review`).set(f.buyer.auth).send({ rating: 4 }).expect(200)
    expect(edited.body).toMatchObject({ comment: null, isAnonymous: true, tagCodes: ['fast_delivery', 'stable_use'], contentVersion: 2 })

    await api.post(secondPath).set(f.buyer.auth).send({ rating: 2, tagCodes: ['slow_response'] }).expect(201)
    const madeAnonymous = await api.put(secondPath).set(f.buyer.auth).send({ rating: 4, isAnonymous: true, tagCodes: [] }).expect(200)
    expect(madeAnonymous.body).toMatchObject({ isAnonymous: true, tagCodes: [] })
    const list = await api.get(f.publicPath).expect(200)
    expect(list.body.items).toHaveLength(2)
    for (const row of list.body.items) {
      expect(row).toMatchObject({ displayName: '匿名用户', offerLabel: null, daysAfterDelivery: null })
      expect(row).not.toHaveProperty('userId')
      expect(row).not.toHaveProperty('orderId')
      expect(row).not.toHaveProperty('email')
    }
    await api.get(created.path + '/own-order').expect(401)
    const stranger = await reviewAccount('anonymous-stranger')
    await api.get(created.path + '/own-order').set(stranger.auth).expect(404)
    expect((await api.get(created.path + '/own-order').set(f.buyer.auth).expect(200)).body).toEqual({ orderId: f.order.id })
  })

  it('keeps purchase windows exact and allows one concurrent follow-up without using the edit', async () => {
    const f = await reviewFixture()
    const review = await seedReview(f)
    const path = `${f.orderPath}/review/follow-up`
    const createdAt = new Date()
    await prisma.review.update({ where: { id: review.id }, data: { createdAt: new Date(createdAt.getTime() - FOLLOW_UP_WINDOW_MS) } })
    const expired = await api.post(path).set(f.buyer.auth).send({ text: '过期' }).expect(400)
    expect(expired.body.error.code).toBe('REVIEW_FOLLOW_UP_EXPIRED')
    await prisma.review.update({ where: { id: review.id }, data: { createdAt } })
    const blocked = await api.post(path).set(f.buyer.auth).send({ text: 'https://user:synthetic@example.invalid/a' }).expect(400)
    expect(blocked.body.error.code).toBe('REVIEW_SENSITIVE_CONTENT')
    const results = await Promise.all(['一次', '同时提交'].map(text => api.post(path).set(f.buyer.auth).send({ text })))
    expect(results.map(result => result.status).sort()).toEqual([201, 409])
    expect(results.find(result => result.status === 409)?.body.error.code).toBe('REVIEW_FOLLOW_UP_EXISTS')
    expect(results.find(result => result.status === 201)?.body).toMatchObject({
      canEdit: true, canFollowUp: false, rating: 5, contentVersion: 1, followUp: { status: 'visible', version: 1 },
    })
  })
})

describe('public review and community projections', () => {
  it('uses unfiltered aggregates, Shanghai day differences, and the same live offer gate for data and filters', async () => {
    const seller = await reviewMerchant('public-seller')
    const f = await reviewFixture(seller.merchant.id)
    const review = await seedReview(f, { comment: '公开正文' })
    const deliveredAt = new Date('2025-12-31T15:59:00Z')
    const createdAt = new Date('2025-12-31T16:01:00Z')
    await prisma.deliveryRecord.create({
      data: { orderId: f.order.id, userId: f.buyer.user.id, productId: f.product.id, deliveredAt },
    })
    await prisma.review.update({ where: { id: review.id }, data: { createdAt } })
    const secondOrder = await prisma.order.create({
      data: { userId: f.buyer.user.id, productId: f.product.id, price: 100, status: 'delivered', offerId: f.offer.id, offerNameSnapshot: f.offer.name },
    })
    await api.post(`/api/orders/${secondOrder.id}/review`).set(f.buyer.auth).send({ rating: 2, isAnonymous: true }).expect(201)
    await api.post(review.replyPath).set(seller.auth).send({ text: '公开回复' }).expect(201)
    await prisma.reviewFollowUp.create({ data: { reviewId: review.id, text: '公开追评', createdAt } })

    const summary = {
      ratingAvg: 3.5, ratingCount: 2, positiveRate: 0.5,
      starCounts: { 1: 0, 2: 1, 3: 0, 4: 0, 5: 1 }, withCommentCount: 1, withFollowUpCount: 1, withReplyCount: 1,
    }
    const filtered = await api.get(f.publicPath).query({ offerId: f.offer.id, hasFollowUp: 'true', hasReply: 'true', hasComment: 'true' }).expect(200)
    expect(filtered.headers['cache-control']).toBe('private, no-store')
    expect(filtered.body).toMatchObject({ total: 1, items: [{
      id: review.id, offerLabel: f.offer.name, daysAfterDelivery: 1, followUp: { daysAfterDelivery: 1 },
    }], summary })
    const negative = await api.get(f.publicPath).query({ sentiment: 'negative', hasFollowUp: 'false', hasReply: 'false', hasComment: 'false' }).expect(200)
    expect(negative.body).toMatchObject({ total: 1, items: [{ rating: 2, isAnonymous: true }], summary })
    const sorted = await api.get(f.publicPath).query({ sort: 'rating_asc', pageSize: 1, page: 2 }).expect(200)
    expect(sorted.body).toMatchObject({ total: 2, items: [{ rating: 5 }], summary })
    const bad = await api.get(f.publicPath).query({ rating: 5, sentiment: 'positive' }).expect(400)
    expect(bad.body.error.code).toBe('VALIDATION_ERROR')

    await prisma.offer.update({ where: { id: f.offer.id }, data: { name: '改名规格' } })
    expect((await api.get(f.publicPath).query({ offerId: f.offer.id }).expect(200)).body).toMatchObject({ total: 0, summary })
    expect((await api.get(f.publicPath).query({ rating: 5 }).expect(200)).body.items[0].offerLabel).toBeNull()
    await prisma.product.update({ where: { id: f.product.id }, data: { visibility: 'members_only' } })
    await api.get(f.publicPath).expect(404)
    await api.get(f.publicPath).set(f.buyer.auth).expect(200)
  })

  it('counts concurrent idempotent votes once and limits personalization to the current viewer', async () => {
    const seller = await reviewMerchant('vote-seller')
    const f = await reviewFixture(seller.merchant.id)
    const review = await seedReview(f)
    const voter = await reviewAccount('voter')
    const path = review.path + '/helpful'
    await api.put(path).set(f.buyer.auth).expect(403)
    await api.delete(path).set(seller.auth).expect(403)
    await api.put(path).set(voter.auth).send({ helpful: true }).expect(400)
    for (const result of await Promise.all([0, 1, 2, 3].map(() => api.put(path).set(voter.auth).expect(200)))) {
      expect(result.body).toEqual({ helpfulByMe: true, helpfulCount: 1 })
    }
    expect(await prisma.reviewHelpfulVote.count()).toBe(1)
    const member = await api.get(f.publicPath).set(voter.auth).query({ sort: 'helpful' }).expect(200)
    expect(member.body.items[0]).toMatchObject({ helpfulCount: 1, helpfulByMe: true })
    expect((await api.get(f.publicPath).expect(200)).body.items[0]).toMatchObject({ helpfulCount: 1, helpfulByMe: false })
    for (const result of await Promise.all([0, 1].map(() => api.delete(path).set(voter.auth).expect(200)))) {
      expect(result.body).toEqual({ helpfulByMe: false, helpfulCount: 0 })
    }

    await prisma.product.update({ where: { id: f.product.id }, data: { status: 'inactive' } })
    await api.put(path).set(voter.auth).expect(404)
    await api.post(review.path + '/reports').set(voter.auth).send({
      target: 'review', contentVersion: 1, reasonCode: 'other',
    }).expect(404)
  })

  it('ranks the catalog by integer score, binds cursors to that sort, and scopes live reputation to audience', async () => {
    const seller = await reviewMerchant('reputation-seller')
    const f = await reviewFixture(seller.merchant.id)
    const other = await createTestProduct('隐私商品', 100, 0, [], seller.merchant.id)
    const unrated = await createTestProduct('未评价商品', 100, 0, [])
    const visible = await seedReview(f, { rating: 5 })
    await prisma.product.update({ where: { id: other.id }, data: { visibility: 'members_only' } })
    const memberOrder = await prisma.order.create({
      data: { userId: f.buyer.user.id, merchantId: seller.merchant.id, productId: other.id, price: 100, status: 'closed' },
    })
    await api.post(`/api/orders/${memberOrder.id}/review`).set(f.buyer.auth).send({ rating: 1 }).expect(201)
    const list = (cursor?: string, sort = 'rating_desc') => api.get('/api/products').set(f.buyer.auth)
      .query({ sort, pageSize: 1, ...(cursor ? { cursor } : {}) })
    const first = await list().expect(200)
    expect(first.body.items.map((x: { id: number }) => x.id)).toEqual([f.product.id])
    const second = await list(first.body.nextCursor).expect(200)
    expect(second.body.items[0].id).toBe(other.id)
    expect((await list(second.body.nextCursor).expect(200)).body.items[0].id).toBe(unrated.id)
    expect((await list(first.body.nextCursor, 'sales').expect(409)).body.error.code).toBe('PRODUCT_CURSOR_EXPIRED')

    const shops = `/api/shops/${seller.merchant.id}/products`
    const detail = `/api/products/${f.product.id}`
    const guestReputation = { ratingCount: 1, ratingAvg: 5, positiveRate: 1 }
    const memberReputation = { ratingCount: 2, ratingAvg: 3, positiveRate: 0.5 }
    const guestDetail = await api.get(detail).expect(200)
    expect(guestDetail.body.merchant.reputation).toEqual(guestReputation)
    expect(guestDetail.body).not.toHaveProperty('ratingSum')
    expect((await api.get(detail).set(f.buyer.auth).expect(200)).body.merchant.reputation).toEqual(memberReputation)
    expect((await api.get(shops).expect(200)).body.shop.reputation).toEqual(guestReputation)
    expect((await api.get(shops).set(f.buyer.auth).expect(200)).body.shop.reputation).toEqual(memberReputation)
    const admin = await reviewAccount('rating-admin', 'admin')
    await api.delete(visible.adminPath).set(admin.auth).expect(200)
    expect((await api.get(detail).expect(200)).body.merchant.reputation).toEqual({ ratingCount: 0, ratingAvg: 0, positiveRate: null })
  })
})

describe('review account quota', () => {
  it('shares PostgreSQL text quota across buyer and seller actions, isolates scopes, and fails closed', async () => {
    const seller = await reviewMerchant('quota-seller')
    const f = await reviewFixture(seller.merchant.id)
    const review = await seedReview(f)
    const sellerOrder = await prisma.order.create({
      data: { userId: seller.user.id, productId: f.product.id, price: 100, status: 'closed' },
    })
    const reviewPath = `/api/orders/${sellerOrder.id}/review`
    const before = await prisma.reviewRateLimitBucket.count({ where: { userId: seller.user.id } })
    await api.post(reviewPath).set(seller.auth).send({ rating: 1.5 }).expect(400)
    expect(await prisma.reviewRateLimitBucket.count({ where: { userId: seller.user.id } })).toBe(before)

    await api.post(reviewPath).set(seller.auth).send({ rating: 5 }).expect(201)
    await prisma.$executeRaw`
      UPDATE "ReviewRateLimitBucket" SET used = 19,
        "windowStart" = to_timestamp(floor(extract(epoch FROM statement_timestamp()) / 600) * 600) AT TIME ZONE 'UTC'
      WHERE "userId" = ${seller.user.id} AND scope = 'text'
    `
    const [edit, reply] = await Promise.all([
      api.put(reviewPath).set(seller.auth).send({ rating: 3 }),
      api.post(review.replyPath).set(seller.auth).send({ text: '测试共享额度' }),
    ])
    expect([edit.status, reply.status].filter(status => status === 429)).toHaveLength(1)
    const limited = [edit, reply].find(result => result.status === 429)!
    expect(limited.body.error.code).toBe('RATE_LIMITED')
    expect(Number(limited.headers['retry-after'])).toBeGreaterThanOrEqual(1)
    expect(Number(limited.headers['retry-after'])).toBeLessThanOrEqual(600)

    await api.post(review.path + '/reports').set(seller.auth)
      .send({ target: 'review', contentVersion: 1, reasonCode: 'other' }).expect(201)
    await prisma.reviewRateLimitBucket.update({
      where: { userId_scope: { userId: seller.user.id, scope: 'text' } },
      data: { windowStart: new Date(0) },
    })
    const renewed = await api.post(`/api/orders/${sellerOrder.id}/review/follow-up`).set(seller.auth)
      .send({ text: '旧窗已过' }).expect(201)
    expect(renewed.body.followUp.text).toBe('旧窗已过')
    expect(await prisma.reviewRateLimitBucket.findUnique({
      where: { userId_scope: { userId: seller.user.id, scope: 'text' } },
    })).toMatchObject({ used: 1 })

    const fault = vi.spyOn(prisma, '$queryRaw').mockRejectedValueOnce(new Error('fixture bucket unavailable'))
    try {
      const denied = await api.post(`${f.orderPath}/review/follow-up`).set(f.buyer.auth)
        .send({ text: '无法写入' }).expect(503)
      expect(denied.body.error.code).toBe('ABUSE_PROTECTION_UNAVAILABLE')
      expect(await prisma.reviewFollowUp.count({ where: { reviewId: review.id } })).toBe(0)
    } finally { fault.mockRestore() }

    await prisma.systemConfig.upsert({
      where: { key: 'emailVerificationRequiredForValue' }, update: { value: 1 },
      create: { key: 'emailVerificationRequiredForValue', value: 1 },
    })
    const unverified = await api.post(`${f.orderPath}/review/follow-up`).set(f.buyer.auth).send({ text: '需要验邮' }).expect(403)
    expect(unverified.body.error.code).toBe('EMAIL_VERIFICATION_REQUIRED')
    expect((await prisma.reviewRateLimitBucket.findUniqueOrThrow({
      where: { userId_scope: { userId: f.buyer.user.id, scope: 'text' } },
    })).used).toBe(1)
  })

  it('caps report and mixed PUT/DELETE vote buckets under concurrent calls', async () => {
    const f = await reviewFixture()
    const review = await seedReview(f)
    const voter = await reviewAccount('quota-voter')
    for (const { scope, limit, interval } of [
      { scope: 'vote', limit: 60, interval: 60 }, { scope: 'report', limit: 10, interval: 3600 },
    ] as const) {
      await prisma.$executeRaw`
        INSERT INTO "ReviewRateLimitBucket" ("userId", scope, "windowStart", used)
        VALUES (${voter.user.id}, ${scope}::"ReviewRateLimitScope",
          to_timestamp(floor(extract(epoch FROM statement_timestamp()) / ${interval}::int) * ${interval}::int) AT TIME ZONE 'UTC',
          ${limit - 2})
      `
      const requests = Array.from({ length: 8 }, (_, index) => scope === 'vote'
        ? api[index % 2 === 0 ? 'put' : 'delete'](review.path + '/helpful').set(voter.auth)
        : api.post(review.path + '/reports').set(voter.auth).send({ target: 'review', contentVersion: 1, reasonCode: 'spam' }))
      const results = await Promise.all(requests)
      expect(results.filter(result => result.status === 429)).toHaveLength(6)
      for (const result of results.filter(result => result.status === 429)) {
        expect(result.body.error.code).toBe('RATE_LIMITED')
        expect(Number(result.headers['retry-after'])).toBeGreaterThan(0)
      }
      const bucket = await prisma.reviewRateLimitBucket.findUniqueOrThrow({
        where: { userId_scope: { userId: voter.user.id, scope } },
      })
      expect(bucket.used).toBe(limit)
    }
    expect(await prisma.reviewReport.count()).toBe(1)
    expect((await prisma.review.findUniqueOrThrow({ where: { id: review.id } })).helpfulCount)
      .toBe(await prisma.reviewHelpfulVote.count())
  })
})

describe('merchant review workbench', () => {
  it('enforces ownership and lifecycle, updates KPIs, and locks editing and replacement', async () => {
    const seller = await reviewMerchant('workbench-seller')
    const other = await reviewMerchant('workbench-other')
    const f = await reviewFixture(seller.merchant.id)
    const review = await seedReview(f, { rating: 2, isAnonymous: true })
    const list = '/api/merchant/reviews'
    const summary = list + '/summary'
    await api.get(list).set(other.auth).query({ reviewId: review.id }).expect(404)
    await api.post(review.replyPath).set(other.auth).send({ text: '跨店内容' }).expect(404)
    const before = await api.get(summary).set(seller.auth).expect(200)
    expect(before.body).toEqual({ ratingCount: 1, ratingAvg: 2, positiveRate: 0, pendingReplyCount: 1, lowRatingCount30d: 1 })
    const listBefore = await api.get(list).set(seller.auth).query({ reviewId: review.id, replyStatus: 'unreplied' }).expect(200)
    expect(listBefore.body.items[0]).toMatchObject({
      isAnonymous: true, displayName: '匿名用户', offerLabel: null, daysAfterDelivery: null, canReply: true, merchantReply: null,
    })
    expect(JSON.stringify(listBefore.body)).not.toMatch(/orderId|orderNo|userId|email/)
    const blocked = await api.post(review.replyPath).set(seller.auth).send({ text: secretText() }).expect(400)
    expect(blocked.body.error.code).toBe('REVIEW_SENSITIVE_CONTENT')
    const replies = await Promise.all(['回复', '并发回复'].map(text => api.post(review.replyPath).set(seller.auth).send({ text })))
    expect(replies.map(r => r.status).sort()).toEqual([201, 409])
    const edits = await Promise.all(['编辑回复', '并发编辑'].map(text => api.put(review.replyPath).set(seller.auth).send({ text })))
    expect(edits.map(r => r.status).sort()).toEqual([200, 400])
    expect(edits.find(r => r.status === 400)?.body.error.code).toBe('REVIEW_REPLY_EDIT_UNAVAILABLE')
    expect((await api.get(summary).set(seller.auth).expect(200)).body.pendingReplyCount).toBe(0)

    await prisma.merchant.update({ where: { id: seller.merchant.id }, data: { status: 'suspended' } })
    const suspended = await api.get(list).set(seller.auth).expect(200)
    expect(suspended.body.items[0]).toMatchObject({ canReply: false, merchantReply: { canEdit: false } })
    await api.get(summary).set(seller.auth).expect(200)
    await api.get('/api/merchant/me').set(seller.auth).expect(200)
    await api.get('/api/merchant/orders').set(seller.auth).expect(200)
    await api.get('/api/merchant/settlements').set(seller.auth).expect(200)
    await api.put(review.replyPath).set(seller.auth).send({ text: '暂停时尝试写入' }).expect(403)
    for (const status of ['pending', 'rejected']) {
      await prisma.merchant.update({ where: { id: seller.merchant.id }, data: { status } })
      // Review endpoints strictly reject pending/rejected merchants
      await api.get(list).set(seller.auth).expect(403)
      await api.get(summary).set(seller.auth).expect(403)
      await api.post(review.replyPath).set(seller.auth).send({ text: '未批准时尝试写入' }).expect(403)
      // Historical merchant read endpoints remain available per governance-v1 contract
      await api.get('/api/merchant/me').set(seller.auth).expect(200)
      await api.get('/api/merchant/orders').set(seller.auth).expect(200)
      await api.get('/api/merchant/settlements').set(seller.auth).expect(200)
    }
    const nonMerchant = await reviewAccount('non-merchant-matrix')
    await api.get(list).set(nonMerchant.auth).expect(403)
    await api.get(summary).set(nonMerchant.auth).expect(403)
    await api.get('/api/merchant/me').set(nonMerchant.auth).expect(403)
    await api.get('/api/merchant/orders').set(nonMerchant.auth).expect(403)
  })
})

describe('review moderation and report versions', () => {
  it('processes independent content statuses, rejects stale actions, and restores ratings only with the main review', async () => {
    const seller = await reviewMerchant('moderation-seller')
    const f = await reviewFixture(seller.merchant.id)
    const admin = await reviewAccount('moderator', 'admin')
    const review = await seedReview(f, { tagCodes: ['good_value'], comment: '仅审核员可查历史主评' })
    await api.post(`${f.orderPath}/review/follow-up`).set(f.buyer.auth).send({ text: '仅审核员可查历史追评' }).expect(201)
    await api.post(review.replyPath).set(seller.auth).send({ text: '仅审核员可查历史回复' }).expect(201)
    const moderate = (target: string, action: string, expectedVersion: number) => api.post(review.adminPath + '/moderation')
      .set(admin.auth).send({ target, action, expectedVersion, reasonCode: policyReason })

    await moderate('merchant_reply', 'hide', 1).expect(200)
    await moderate('follow_up', 'hide', 1).expect(200)
    const product = await prisma.product.findUniqueOrThrow({ where: { id: f.product.id } })
    expect(product).toMatchObject({ ratingCount: 1, ratingSum: 5n })
    expect((await api.get(f.publicPath).expect(200)).body.items[0]).toMatchObject({ followUp: null, merchantReply: null })
    const buyer = await api.get(f.orderPath).set(f.buyer.auth).expect(200)
    expect(buyer.body.review).toMatchObject({
      canFollowUp: false, followUp: { status: 'removed', text: null, moderationReasonCode: policyReason }, merchantReply: null,
    })
    const list = await api.get('/api/merchant/reviews').set(seller.auth).query({ replyStatus: 'removed' }).expect(200)
    expect(list.body.items[0]).toMatchObject({ canReply: false, merchantReply: { status: 'removed', text: null, canEdit: false } })
    expect((await api.post(review.replyPath).set(seller.auth).send({ text: '不能替换隐藏回复' }).expect(409)).body.error.code)
      .toBe('REVIEW_REPLY_EXISTS')
    expect((await api.put(review.replyPath).set(seller.auth).send({ text: '不能改隐藏回复' }).expect(400)).body.error.code)
      .toBe('REVIEW_REPLY_EDIT_UNAVAILABLE')

    const race = await Promise.all([moderate('review', 'hide', 1), moderate('review', 'hide', 1)])
    expect(race.map(r => r.status).sort()).toEqual([200, 409])
    expect(race.find(r => r.status === 409)?.body.error.code).toBe('STATE_CONFLICT')
    expect((await api.get(f.publicPath).expect(200)).body.summary).toMatchObject({ ratingCount: 0, ratingAvg: 0, positiveRate: null })
    const removed = await api.get(f.orderPath).set(f.buyer.auth).expect(200)
    expect(removed.body.review).toMatchObject({
      rating: 5, status: 'removed', tagCodes: [], comment: null, followUp: null, merchantReply: null, moderationReasonCode: policyReason,
    })
    await api.get(review.path + '/own-order').set(f.buyer.auth).expect(200)
    await api.get('/api/merchant/reviews').set(seller.auth).query({ reviewId: review.id }).expect(404)
    const audited = await api.get('/api/admin/reviews').set(admin.auth).query({ status: 'removed', merchantId: seller.merchant.id }).expect(200)
    expect(audited.body.items[0]).toMatchObject({
      comment: '仅审核员可查历史主评', followUp: { text: '仅审核员可查历史追评' },
      merchantReply: { text: '仅审核员可查历史回复', canEdit: false },
    })
    await moderate('review', 'restore', 1).expect(409)
    await moderate('review', 'restore', 2).expect(200)
    expect((await api.get(f.publicPath).expect(200)).body.items[0]).toMatchObject({ followUp: null, merchantReply: null, contentVersion: 1 })
    await moderate('follow_up', 'restore', 2).expect(200)
    await moderate('merchant_reply', 'restore', 2).expect(200)
    expect((await api.get(f.publicPath).expect(200)).body.items[0]).toMatchObject({
      followUp: { contentVersion: 1 }, merchantReply: { contentVersion: 1 },
    })
    await api.delete(review.adminPath).set(admin.auth).expect(200)
    await api.delete(review.adminPath).set(admin.auth).expect(400)
    expect(await prisma.reviewModerationAction.count({ where: { reviewId: review.id } })).toBe(7)
    expect(await prisma.review.findUniqueOrThrow({ where: { id: review.id } })).toMatchObject({
      version: 4, contentVersion: 1, moderationReasonCode: 'legacy_unspecified',
    })
  })

  it('anchors reports and validates batch resolution across targets, versions, and pending status', async () => {
    const f = await reviewFixture()
    const review = await seedReview(f)
    const first = await reviewAccount('reporter-one')
    const second = await reviewAccount('reporter-two')
    const admin = await reviewAccount('report-admin', 'admin')
    const report = (auth: typeof first.auth, contentVersion: number, reasonCode: string, note?: string) =>
      api.post(review.path + '/reports').set(auth).send({ target: 'review', contentVersion, reasonCode, note })
    const blocked = await report(first.auth, 1, 'other', secretText()).expect(400)
    expect(blocked.body.error.code).toBe('REVIEW_SENSITIVE_CONTENT')
    const r1 = await report(first.auth, 1, 'secret_or_privacy').expect(201)
    const r2 = await report(second.auth, 1, 'spam').expect(201)
    const queue = () => api.get(review.adminPath + '/reports').set(admin.auth).expect(200)
    expect((await queue()).body.items.map((item: { id: number }) => item.id)).toEqual([r1.body.id, r2.body.id])

    await api.put(f.orderPath + '/review').set(f.buyer.auth).send({ rating: 4 }).expect(200)
    expect((await report(first.auth, 1, 'other').expect(200)).body).toEqual(r1.body)
    expect((await report(f.buyer.auth, 1, 'other').expect(409)).body.error.code).toBe('STATE_CONFLICT')
    const r3 = await report(first.auth, 2, 'other').expect(201)
    const r4 = await report(second.auth, 2, 'spam').expect(201)
    expect((await queue()).body.items[0]).toMatchObject({ id: r1.body.id, contentChanged: true, currentContentVersion: 2 })
    const moderation = (reportIds: number[], note?: string) => api.post(review.adminPath + '/moderation').set(admin.auth).send({
      target: 'review', expectedVersion: 2, action: 'hide', reasonCode: policyReason, reportIds, note,
    })
    await moderation([r1.body.id, r3.body.id]).expect(409)
    expect((await moderation([r4.body.id], secretText()).expect(400)).body.error.code).toBe('REVIEW_SENSITIVE_CONTENT')
    const action = await moderation([r4.body.id], '仅供审核备注').expect(200)
    expect(action.body).toMatchObject({ status: 'removed', contentVersion: 2, version: 3, resolvedIds: [r4.body.id] })
    await report(first.auth, 2, 'other').expect(404)

    // Reports queue exposes linkable hide actions for cross-page / reopened workbench resolution
    const queueAfterHide = await queue()
    expect(queueAfterHide.body.moderationActions).toEqual([
      expect.objectContaining({
        id: action.body.actionId,
        target: 'review',
        targetContentVersion: 2,
        action: 'hide',
        reasonCode: policyReason,
      }),
    ])

    // Restore with non-empty reportIds MUST fail 409 without mutating content or reports
    const restoreWithReports = await api.post(review.adminPath + '/moderation').set(admin.auth).send({
      target: 'review', expectedVersion: 3, action: 'restore', reasonCode: 'mistake_or_appeal', reportIds: [r3.body.id],
    }).expect(409)
    expect(restoreWithReports.body.error.code).toBe('STATE_CONFLICT')
    expect(await prisma.review.findUniqueOrThrow({ where: { id: review.id } })).toMatchObject({ status: 'removed', version: 3 })
    expect(await prisma.reviewReport.findUniqueOrThrow({ where: { id: r3.body.id } })).toMatchObject({ status: 'pending', moderationActionId: null })

    // Restoring without reportIds succeeds and must NOT appear as a linkable hide action or be accepted for actioned resolution
    const restored = await api.post(review.adminPath + '/moderation').set(admin.auth).send({
      target: 'review', expectedVersion: 3, action: 'restore', reasonCode: 'mistake_or_appeal',
    }).expect(200)
    expect((await queue()).body.moderationActions.map((a: { id: number }) => a.id)).toEqual([action.body.actionId])

    const resolve = (props: Record<string, unknown>) => api.post(review.adminPath + '/reports/resolve').set(admin.auth)
      .send({ target: 'review', targetContentVersion: 1, decision: 'dismissed', reasonCode: policyReason, ...props })
    await resolve({ ids: [r1.body.id, r3.body.id] }).expect(409)
    await resolve({ ids: [r1.body.id], decision: 'actioned', moderationActionId: action.body.actionId }).expect(409)
    await resolve({ ids: [r3.body.id], targetContentVersion: 2, decision: 'actioned', moderationActionId: restored.body.actionId }).expect(409)
    expect((await resolve({ ids: [r2.body.id, r1.body.id] }).expect(200)).body.resolvedIds).toEqual([r1.body.id, r2.body.id])
    await resolve({ ids: [r1.body.id] }).expect(409)
    await resolve({
      ids: [r3.body.id], targetContentVersion: 2, decision: 'actioned', moderationActionId: action.body.actionId,
    }).expect(200)
    const items = (await queue()).body.items
    expect(items.filter((row: { status: string }) => row.status === 'actioned')).toHaveLength(2)
    expect(items.filter((row: { status: string }) => row.status === 'dismissed')).toHaveLength(2)
    const logs = await prisma.adminLog.findMany({ where: { targetType: 'review', targetId: review.id } })
    expect(JSON.stringify(logs)).not.toContain('仅供审核备注')
    expect(JSON.stringify(logs)).not.toContain('reporterUserId')
  })

  it('guarantees linkable hide actions per (target, targetContentVersion) even when newer versions exceed 100 hides', async () => {
    const f = await reviewFixture()
    const review = await seedReview(f)
    const reporter = await reviewAccount('v1-reporter')
    const admin = await reviewAccount('v1-report-admin', 'admin')
    const v1Report = await api.post(review.path + '/reports').set(reporter.auth).send({
      target: 'review', contentVersion: 1, reasonCode: 'spam',
    }).expect(201)
    const v1Hide = await api.post(review.adminPath + '/moderation').set(admin.auth).send({
      target: 'review', expectedVersion: 1, action: 'hide', reasonCode: policyReason,
    }).expect(200)
    await api.post(review.adminPath + '/moderation').set(admin.auth).send({
      target: 'review', expectedVersion: 2, action: 'restore', reasonCode: 'mistake_or_appeal',
    }).expect(200)
    await api.put(f.orderPath + '/review').set(f.buyer.auth).send({ rating: 5, comment: '修改为 v2' }).expect(200)

    // Seed 105 newer v2 hide moderation actions directly to simulate heavy v2 moderation history
    const baseTime = Date.now()
    await prisma.reviewModerationAction.createMany({
      data: Array.from({ length: 105 }, (_, i) => ({
        reviewId: review.id,
        target: 'review' as const,
        targetContentVersion: 2,
        fromVersion: 10 + i,
        toVersion: 11 + i,
        action: 'hide' as const,
        reasonCode: 'policy_violation' as const,
        actorUserId: admin.user.id,
        createdAt: new Date(baseTime + (i + 1) * 1000),
      })),
    })

    // Querying reports with the v1 pending report MUST still include v1Hide
    const res = await api.get(review.adminPath + '/reports').set(admin.auth).query({ status: 'pending' }).expect(200)
    expect(res.body.items.map((row: { id: number }) => row.id)).toEqual([v1Report.body.id])
    expect(res.body.moderationActions).toEqual([
      expect.objectContaining({ id: v1Hide.body.actionId, target: 'review', targetContentVersion: 1, action: 'hide' }),
    ])
    // And resolving the v1 report using that returned hide action succeeds
    await api.post(review.adminPath + '/reports/resolve').set(admin.auth).send({
      ids: [v1Report.body.id], target: 'review', targetContentVersion: 1, decision: 'actioned',
      reasonCode: policyReason, moderationActionId: v1Hide.body.actionId,
    }).expect(200)
  })
})
