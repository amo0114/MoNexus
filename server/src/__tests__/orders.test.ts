import { describe, it, expect } from 'vitest'
import { api, createTestUser, createTestMerchant, createTestProduct, makeManualService, loginAs, authHeader } from './helpers.js'
import { prisma } from '../lib/prisma.js'
import { transitionOrderStatus } from '../modules/orders/fulfillment.js'

describe('POST /api/orders (exchange)', () => {
  it('should create order and return delivery content', async () => {
    await createTestUser('exch@test.local', 'pass123', 'user', 1000)
    await createTestProduct('VPN订阅', 500, 3, ['node-abc', 'node-def', 'node-ghi'])
    const { accessToken } = await loginAs('exch@test.local', 'pass123')

    const res = await api
      .post('/api/orders')
      .set(authHeader(accessToken))
      .send({ productId: 1 })
      .expect(201)

    expect(res.body.orderId).toBeDefined()
    expect(res.body.productName).toBe('VPN订阅')
    expect(res.body.price).toBe(500)
    expect(res.body.status).toBe('delivered')
    expect(res.body.deliveryMode).toBe('instant_inventory')
    expect(res.body.deliveryContent).toBeDefined()
    expect(res.body.balanceAfter).toBe(500)

    const order = await prisma.order.findUniqueOrThrow({
      where: { id: res.body.orderId },
      include: { statusEvents: true },
    })
    expect(order.status).toBe('delivered')
    expect(order.statusEvents).toHaveLength(1)
    expect(order.statusEvents[0]).toMatchObject({
      actorRole: 'user',
      fromStatus: null,
      toStatus: 'delivered',
      action: 'order.created.instant_inventory',
    })
  })

  it('should fail when points are insufficient', async () => {
    await createTestUser('poor@test.local', 'pass123', 'user', 50)
    await createTestProduct('高价商品', 5000, 1, ['expensive-item'])
    const { accessToken } = await loginAs('poor@test.local', 'pass123')

    const res = await api
      .post('/api/orders')
      .set(authHeader(accessToken))
      .send({ productId: 1 })
      .expect(400)

    expect(res.body.error.code).toBe('POINT_INSUFFICIENT')
    expect(res.body.error.message).toContain('积分不足')
  })

  it('should fail when product is inactive', async () => {
    await createTestUser('inactive@test.local', 'pass123', 'user', 5000)
    await createTestProduct('下架商品', 100, 1, ['item-x'])
    // Manually set product inactive via prisma
    const { prisma } = await import('../lib/prisma.js')
    await prisma.product.update({ where: { id: 1 }, data: { status: 'inactive' } })

    const { accessToken } = await loginAs('inactive@test.local', 'pass123')

    const res = await api
      .post('/api/orders')
      .set(authHeader(accessToken))
      .send({ productId: 1 })
      .expect(400)

    expect(res.body.error.message).toContain('下架')
  })

  it('should create settlement for merchant product with commission snapshot', async () => {
    const { merchant } = await createTestMerchant('order-merchant@test.local', 'pass123', {
      role: 'merchant',
      status: 'active',
      name: '佣金商家',
      commissionRate: 0.2,
    })
    await createTestUser('merchant-order-user@test.local', 'pass123', 'user', 2000)
    const product = await createTestProduct('商家节点', 500, 2, ['m-1', 'm-2'], merchant.id)
    const { accessToken } = await loginAs('merchant-order-user@test.local', 'pass123')

    const res = await api
      .post('/api/orders')
      .set(authHeader(accessToken))
      .send({ productId: product.id })
      .expect(201)

    expect(res.body.merchantId).toBe(merchant.id)
    expect(res.body.merchantName).toBe('佣金商家')

    const orders = await api
      .get('/api/orders')
      .set(authHeader(accessToken))
      .expect(200)

    expect(orders.body[0].merchant.id).toBe(merchant.id)
    expect(Number(orders.body[0].commissionRate)).toBe(0.2)
    expect(orders.body[0].commissionAmount).toBe(100)
  })

  it('records an immediate inventory sale with its order reference but never the delivery content', async () => {
    const { user } = await createTestUser('inventory-sale-log@test.local', 'pass123', 'user', 1000)
    const product = await createTestProduct('可审计卡密', 100, 1, ['never-in-the-log'])
    const { accessToken } = await loginAs('inventory-sale-log@test.local', 'pass123')

    const created = await api
      .post('/api/orders')
      .set(authHeader(accessToken))
      .send({ productId: product.id })
      .expect(201)

    const saleLog = await prisma.inventoryLog.findFirstOrThrow({
      where: { productId: product.id, action: 'sale' },
    })
    expect(saleLog).toMatchObject({
      productId: product.id,
      merchantId: null,
      actorUserId: user.id,
      action: 'sale',
      delta: -1,
      orderId: created.body.orderId,
      batchId: null,
    })
    expect(JSON.stringify(saleLog)).not.toContain('never-in-the-log')
  })

  it('preserves product display snapshots when the product is edited after purchase', async () => {
    await createTestUser('order-display-snapshot@test.local', 'pass123', 'user', 1000)
    const product = await createTestProduct('购买时商品名', 100, 1, ['snapshot-delivery'])
    await prisma.product.update({
      where: { id: product.id },
      data: {
        type: '邀请码',
        icon: 'key-round',
        imageUrl: 'https://cdn.test.local/purchased-cover.png',
      },
    })
    const { accessToken } = await loginAs('order-display-snapshot@test.local', 'pass123')

    const created = await api
      .post('/api/orders')
      .set(authHeader(accessToken))
      .send({ productId: product.id })
      .expect(201)

    const stored = await prisma.order.findUniqueOrThrow({ where: { id: created.body.orderId } })
    expect(stored).toMatchObject({
      productNameSnapshot: '购买时商品名',
      productTypeSnapshot: '邀请码',
      productIconSnapshot: 'key-round',
      productImageUrlSnapshot: 'https://cdn.test.local/purchased-cover.png',
    })

    await prisma.product.update({
      where: { id: product.id },
      data: {
        name: '后来改名商品',
        type: '网络节点',
        icon: 'server',
        imageUrl: 'https://cdn.test.local/current-cover.png',
      },
    })

    const [list, detail] = await Promise.all([
      api.get('/api/orders').set(authHeader(accessToken)).expect(200),
      api.get(`/api/orders/${created.body.orderId}`).set(authHeader(accessToken)).expect(200),
    ])

    for (const body of [list.body[0], detail.body]) {
      expect(body.product).toMatchObject({
        name: '购买时商品名',
        type: '邀请码',
        icon: 'key-round',
        imageUrl: 'https://cdn.test.local/purchased-cover.png',
      })
      expect(body).not.toHaveProperty('productNameSnapshot')
      expect(body).not.toHaveProperty('productImageUrlSnapshot')
    }
  })

  it('should create manual service order as pending without consuming inventory', async () => {
    const { user } = await createTestUser('manual@test.local', 'pass123', 'user', 1000)
    const product = await createTestProduct('人工履约服务', 300, 0, [])
    await makeManualService(product.id)
    const { accessToken } = await loginAs('manual@test.local', 'pass123')

    const res = await api
      .post('/api/orders')
      .set(authHeader(accessToken))
      .send({ productId: product.id })
      .expect(201)

    expect(res.body.status).toBe('pending')
    expect(res.body.deliveryMode).toBe('manual_service')
    expect(res.body.deliveryContent).toBeUndefined()
    expect(res.body.balanceAfter).toBe(700)

    const order = await prisma.order.findUniqueOrThrow({
      where: { id: res.body.orderId },
      include: { delivery: true, statusEvents: true },
    })
    expect(order.userId).toBe(user.id)
    expect(order.status).toBe('pending')
    expect(order.holdingPoints).toBe(300)
    expect(order.fundsHeld).toBe(true)
    expect(order.fulfillmentDeadline).not.toBeNull()
    expect(order.delivery).toBeNull()
    expect(order.statusEvents).toHaveLength(1)
    expect(order.statusEvents[0]).toMatchObject({
      actorRole: 'user',
      fromStatus: null,
      toStatus: 'pending',
      action: 'order.created.manual_service',
    })
    await expect(prisma.inventoryItem.count({ where: { productId: product.id } })).resolves.toBe(0)
  })
})

describe('fulfillment state machine', () => {
  it('should reject illegal transitions', async () => {
    await createTestUser('illegal-transition@test.local', 'pass123', 'user', 1000)
    const product = await createTestProduct('非法流转服务', 200, 0, [])
    await makeManualService(product.id)
    const { accessToken } = await loginAs('illegal-transition@test.local', 'pass123')
    const created = await api
      .post('/api/orders')
      .set(authHeader(accessToken))
      .send({ productId: product.id })
      .expect(201)

    await expect(
      transitionOrderStatus({
        orderId: created.body.orderId,
        toStatus: 'closed',
        actorRole: 'merchant',
        action: 'merchant.close',
      })
    ).rejects.toMatchObject({
      status: 400,
      code: 'BAD_REQUEST',
    })

    const order = await prisma.order.findUniqueOrThrow({ where: { id: created.body.orderId } })
    expect(order.status).toBe('pending')
  })

  it('should write an event for legal transitions', async () => {
    const { user } = await createTestUser('legal-transition@test.local', 'pass123', 'user', 1000)
    const product = await createTestProduct('合法流转服务', 200, 0, [])
    await makeManualService(product.id)
    const { accessToken } = await loginAs('legal-transition@test.local', 'pass123')
    const created = await api
      .post('/api/orders')
      .set(authHeader(accessToken))
      .send({ productId: product.id })
      .expect(201)

    const updated = await transitionOrderStatus({
      orderId: created.body.orderId,
      toStatus: 'processing',
      actorRole: 'merchant',
      actorUserId: user.id,
      action: 'merchant.start_processing',
      publicNote: '已开始处理',
    })

    expect(updated.status).toBe('processing')
    const events = await prisma.orderStatusEvent.findMany({
      where: { orderId: created.body.orderId },
      orderBy: { id: 'asc' },
    })
    expect(events).toHaveLength(2)
    expect(events[1]).toMatchObject({
      actorUserId: user.id,
      actorRole: 'merchant',
      fromStatus: 'pending',
      toStatus: 'processing',
      action: 'merchant.start_processing',
      publicNote: '已开始处理',
    })
  })

  it('should normalize legacy completed orders in user detail', async () => {
    const { user } = await createTestUser('legacy-completed@test.local', 'pass123', 'user', 1000)
    const product = await createTestProduct('历史订单商品', 100, 1, ['legacy-content'])
    const order = await prisma.order.create({
      data: {
        userId: user.id,
        productId: product.id,
        price: 100,
        status: 'completed',
      },
    })
    await prisma.deliveryRecord.create({
      data: {
        orderId: order.id,
        userId: user.id,
        productId: product.id,
        content: 'legacy-content',
        status: 'delivered',
      },
    })
    const { accessToken } = await loginAs('legacy-completed@test.local', 'pass123')

    const res = await api
      .get(`/api/orders/${order.id}`)
      .set(authHeader(accessToken))
      .expect(200)

    expect(res.body.status).toBe('delivered')
    expect(res.body.delivery.content).toBe('legacy-content')
    expect(res.body.deliveryMode).toBe('instant_inventory')
    expect(res.body.timeline).toEqual([
      expect.objectContaining({
        actorRole: 'system',
        fromStatus: null,
        toStatus: 'delivered',
        action: 'order.legacy.completed',
      }),
    ])
  })
})

describe('GET /api/orders', () => {
  it('searches and pages beyond 100 orders without exposing another buyer', async () => {
    const { user } = await createTestUser('order-pages@test.local', 'pass123')
    const other = await createTestUser('other-pages@test.local', 'pass123')
    const product = await createTestProduct('分页商品', 100, 0, [])
    await prisma.order.createMany({ data: Array.from({ length: 250 }, (_, index) => ({
      userId: user.id, productId: product.id, price: 100,
      status: index === 0 ? 'pending' : 'closed',
      productNameSnapshot: index === 0 ? '旧订单可检索' : '分页商品',
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, index)),
    })) })
    await prisma.order.create({ data: { userId: other.user.id, productId: product.id, price: 100, status: 'pending', productNameSnapshot: '旧订单可检索' } })
    const headers = authHeader((await loginAs(user.email, 'pass123')).accessToken)
    const last = await api.get('/api/orders/page').set(headers).query({ page: 3, pageSize: 100 }).expect(200)
    expect(last.body.total).toBe(250)
    expect(last.body.items).toHaveLength(50)
    expect(last.body.counts).toEqual({ all: 250, active: 1, delivered: 0, done: 249, pendingReview: 249 })
    const found = await api.get('/api/orders/page').set(headers).query({ q: '旧订单', tab: 'active' }).expect(200)
    expect(found.body.total).toBe(1)
    expect(found.body.items[0].id).toBe(last.body.items.at(-1).id)
    expect(found.body.items[0].delivery?.content).toBeUndefined()
  })

  it('should list user orders', async () => {
    await createTestUser('orderlist@test.local', 'pass123', 'user', 5000)
    await createTestProduct('测试商品A', 100, 3, ['a1', 'a2', 'a3'])
    const { accessToken } = await loginAs('orderlist@test.local', 'pass123')

    // Create an order
    await api
      .post('/api/orders')
      .set(authHeader(accessToken))
      .send({ productId: 1 })
      .expect(201)

    const res = await api
      .get('/api/orders')
      .set(authHeader(accessToken))
      .expect(200)

    expect(Array.isArray(res.body)).toBe(true)
    expect(res.body.length).toBe(1)
    expect(res.body[0].product.id).toBeDefined()
    expect(res.body[0].product.name).toBe('测试商品A')
    expect(res.body[0].product.imageUrl).toBeNull()
    expect(res.body[0].delivery.status).toBe('delivered')
    expect(res.body[0].delivery.content).toBeUndefined()
    expect(res.body[0].deliveryMode).toBe('instant_inventory')
  })

  it('should filter delivered orders across legacy completed and new delivered statuses', async () => {
    const { user } = await createTestUser('order-filter@test.local', 'pass123', 'user', 5000)
    const product = await createTestProduct('筛选商品', 100, 2, ['filter-1', 'filter-2'])
    const { accessToken } = await loginAs('order-filter@test.local', 'pass123')

    await api
      .post('/api/orders')
      .set(authHeader(accessToken))
      .send({ productId: product.id })
      .expect(201)

    await prisma.order.create({
      data: {
        userId: user.id,
        productId: product.id,
        price: 100,
        status: 'completed',
      },
    })
    await prisma.order.create({
      data: {
        userId: user.id,
        productId: product.id,
        price: 100,
        status: 'pending',
      },
    })

    const res = await api
      .get('/api/orders?status=delivered')
      .set(authHeader(accessToken))
      .expect(200)

    expect(res.body).toHaveLength(2)
    expect(res.body.map((order: { status: string }) => order.status)).toEqual(['delivered', 'delivered'])
  })
})

describe('GET /api/orders/:id', () => {
  it('should return order detail with delivery content', async () => {
    await createTestUser('detail@test.local', 'pass123', 'user', 5000)
    await createTestProduct('详细商品', 200, 3, ['det-1', 'det-2', 'det-3'])
    const { accessToken } = await loginAs('detail@test.local', 'pass123')

    const created = await api
      .post('/api/orders')
      .set(authHeader(accessToken))
      .send({ productId: 1 })
      .expect(201)

    const res = await api
      .get(`/api/orders/${created.body.orderId}`)
      .set(authHeader(accessToken))
      .expect(200)

    expect(res.body.product.id).toBeDefined()
    expect(res.body.product.name).toBe('详细商品')
    expect(res.body.product.imageUrl).toBeNull()
    expect(res.body.delivery.status).toBe('delivered')
    expect(res.body.delivery.content).toBe('det-1')
    expect(res.body.merchant).toBeNull()
    expect(res.body.deliveryMode).toBe('instant_inventory')
    expect(res.body.timeline).toEqual([
      expect.objectContaining({
        actorRole: 'user',
        fromStatus: null,
        toStatus: 'delivered',
        action: 'order.created.instant_inventory',
      }),
    ])
  })

  it('should include merchant commission detail for merchant order', async () => {
    const { merchant } = await createTestMerchant('detail-merchant@test.local', 'pass123', {
      role: 'merchant',
      status: 'active',
      name: '详情商家',
      commissionRate: 0.1,
    })
    await createTestUser('detail-buyer@test.local', 'pass123', 'user', 3000)
    const product = await createTestProduct('详情商家商品', 600, 1, ['detail-order-1'], merchant.id)
    const buyer = await loginAs('detail-buyer@test.local', 'pass123')

    const created = await api
      .post('/api/orders')
      .set(authHeader(buyer.accessToken))
      .send({ productId: product.id })
      .expect(201)

    const res = await api
      .get(`/api/orders/${created.body.orderId}`)
      .set(authHeader(buyer.accessToken))
      .expect(200)

    expect(res.body.merchant.id).toBe(merchant.id)
    expect(res.body.merchant.name).toBe('详情商家')
    expect(res.body.delivery.content).toBe('detail-order-1')
    expect(Number(res.body.commissionRate)).toBe(0.1)
    expect(res.body.commissionAmount).toBe(60)
  })

  it.each([
    [100, 0.29, 29],
    [200, 0.57, 114],
  ])('should compute commission exactly for price %i at rate %f', async (price, commissionRate, expected) => {
    const { merchant } = await createTestMerchant('exact-commission@test.local', 'pass123', {
      role: 'merchant',
      status: 'active',
      name: '精确抽成商家',
      commissionRate,
    })
    await createTestUser('exact-commission-buyer@test.local', 'pass123', 'user', 1000)
    const product = await createTestProduct('精确抽成商品', price, 1, ['exact-commission-1'], merchant.id)
    const buyer = await loginAs('exact-commission-buyer@test.local', 'pass123')

    const created = await api
      .post('/api/orders')
      .set(authHeader(buyer.accessToken))
      .send({ productId: product.id })
      .expect(201)

    const order = await prisma.order.findUniqueOrThrow({
      where: { id: created.body.orderId },
      include: { settlement: true },
    })
    expect(order.commissionAmount).toBe(expected)
    expect(order.settlement?.commissionAmount).toBe(expected)
    expect(order.settlement?.settlementAmount).toBe(price - expected)
  })

  it('should return 404 for non-existent order', async () => {
    await createTestUser('noorder@test.local', 'pass123')
    const { accessToken } = await loginAs('noorder@test.local', 'pass123')

    const res = await api
      .get('/api/orders/99999')
      .set(authHeader(accessToken))
      .expect(404)

    expect(res.body.error.code).toBe('NOT_FOUND')
  })

  it('should not expose another user order', async () => {
    // User A
    await createTestUser('usera@test.local', 'passaaa', 'user', 5000)
    await createTestProduct('A的商品', 100, 2, ['a-item1', 'a-item2'])
    const a = await loginAs('usera@test.local', 'passaaa')

    const created = await api
      .post('/api/orders')
      .set(authHeader(a.accessToken))
      .send({ productId: 1 })
      .expect(201)

    // User B
    await createTestUser('userb@test.local', 'passbbb', 'user', 5000)
    const b = await loginAs('userb@test.local', 'passbbb')

    await api
      .get(`/api/orders/${created.body.orderId}`)
      .set(authHeader(b.accessToken))
      .expect(404)
  })
})

describe('POST /api/orders/:id fulfillment actions', () => {
  it('should allow user to dispute and close own delivered orders with events', async () => {
    await createTestUser('order-action@test.local', 'pass123', 'user', 5000)
    await createTestProduct('操作商品', 100, 2, ['action-1', 'action-2'])
    const { accessToken } = await loginAs('order-action@test.local', 'pass123')

    const disputedOrder = await api
      .post('/api/orders')
      .set(authHeader(accessToken))
      .send({ productId: 1 })
      .expect(201)

    const disputed = await api
      .post(`/api/orders/${disputedOrder.body.orderId}/dispute`)
      .set(authHeader(accessToken))
      .expect(200)

    expect(disputed.body.status).toBe('disputed')
    expect(disputed.body.timeline.at(-1)).toMatchObject({
      actorRole: 'user',
      fromStatus: 'delivered',
      toStatus: 'disputed',
      action: 'user.dispute',
    })

    const closedOrder = await api
      .post('/api/orders')
      .set(authHeader(accessToken))
      .send({ productId: 1 })
      .expect(201)

    const closed = await api
      .post(`/api/orders/${closedOrder.body.orderId}/close`)
      .set(authHeader(accessToken))
      .expect(200)

    expect(closed.body.status).toBe('closed')
    expect(closed.body.timeline.at(-1)).toMatchObject({
      actorRole: 'user',
      fromStatus: 'delivered',
      toStatus: 'closed',
      action: 'user.close',
    })

    const events = await prisma.orderStatusEvent.findMany({
      where: { orderId: { in: [disputedOrder.body.orderId, closedOrder.body.orderId] } },
      orderBy: { id: 'asc' },
    })
    expect(events.filter(event => event.action === 'user.dispute')).toHaveLength(1)
    expect(events.filter(event => event.action === 'user.close')).toHaveLength(1)
  })

  it('should return 404 when user disputes another user order', async () => {
    await createTestUser('order-action-owner@test.local', 'pass123', 'user', 5000)
    await createTestProduct('隔离操作商品', 100, 1, ['isolated-action'])
    const owner = await loginAs('order-action-owner@test.local', 'pass123')
    const created = await api
      .post('/api/orders')
      .set(authHeader(owner.accessToken))
      .send({ productId: 1 })
      .expect(201)

    await createTestUser('order-action-foreign@test.local', 'pass123', 'user', 5000)
    const foreign = await loginAs('order-action-foreign@test.local', 'pass123')

    await api
      .post(`/api/orders/${created.body.orderId}/dispute`)
      .set(authHeader(foreign.accessToken))
      .expect(404)
  })
})
