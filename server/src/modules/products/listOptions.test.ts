import { describe, it, expect } from 'vitest'
import { prisma } from '../../lib/prisma.js'
import {
  api,
  authHeader,
  configureDefaultOffer,
  createTestProduct,
  createTestUser,
  loginAs,
  makeManualService,
} from '../../__tests__/helpers.js'

type ListItem = {
  id: number
  name: string
  price: number
  instantDelivery: boolean
  offerCount?: number
  hasPriceRange?: boolean
  highlights?: string[]
}

async function collectAllPages(query: Record<string, string>, token?: string) {
  const names: string[] = []
  let cursor: string | null = null
  for (let guard = 0; guard < 10; guard += 1) {
    const req = api.get('/api/products').query({ ...query, pageSize: '2', ...(cursor ? { cursor } : {}) })
    const res = await (token ? req.set(authHeader(token)) : req).expect(200)
    names.push(...res.body.items.map((item: ListItem) => item.name))
    if (!res.body.hasMore) return names
    cursor = res.body.nextCursor
  }
  throw new Error('pagination did not terminate')
}

describe('GET /api/products list options', () => {
  it('sorts by price and sales across keyset pages', async () => {
    const mid = await createTestProduct('中价', 200)
    await createTestProduct('低价', 100)
    const high = await createTestProduct('高价', 300)
    await prisma.product.update({ where: { id: mid.id }, data: { sales: 50 } })
    await prisma.product.update({ where: { id: high.id }, data: { sales: 10 } })

    expect(await collectAllPages({ sort: 'price_asc' })).toEqual(['低价', '中价', '高价'])
    expect(await collectAllPages({ sort: 'price_desc' })).toEqual(['高价', '中价', '低价'])
    expect(await collectAllPages({ sort: 'sales' })).toEqual(['中价', '高价', '低价'])
  })

  it('rejects a cursor issued for another sort', async () => {
    await createTestProduct('甲', 100)
    await createTestProduct('乙', 200)
    await createTestProduct('丙', 300)
    const first = await api.get('/api/products').query({ pageSize: '2' }).expect(200)
    expect(first.body.hasMore).toBe(true)
    const res = await api.get('/api/products')
      .query({ pageSize: '2', sort: 'price_asc', cursor: first.body.nextCursor })
      .expect(409)
    expect(res.body.error.code).toBe('PRODUCT_CURSOR_EXPIRED')
  })

  it('derives instant delivery from every active offer', async () => {
    const instant = await createTestProduct('秒发', 100)
    const manual = await createTestProduct('人工', 100)
    await makeManualService(manual.id)
    const mixed = await createTestProduct('混合', 100)
    await prisma.offer.create({
      data: { productId: mixed.id, name: '人工规格', price: 100, stock: 0, stockMode: 'unlimited', deliveryMode: 'manual_service' },
    })

    const all = await api.get('/api/products').expect(200)
    const flags = Object.fromEntries(all.body.items.map((item: ListItem) => [item.id, item.instantDelivery]))
    expect(flags).toEqual({ [instant.id]: true, [manual.id]: false, [mixed.id]: false })

    const filtered = await api.get('/api/products').query({ instant: 'true' }).expect(200)
    expect(filtered.body.items.map((item: ListItem) => item.id)).toEqual([instant.id])
  })

  it('projects offerCount, hasPriceRange, and up to 2 highlights across offer/detail edge cases without leaking raw details', async () => {
    const multiDiff = await createTestProduct('多规格不同价', 100)
    await prisma.product.update({
      where: { id: multiDiff.id },
      data: {
        details: {
          highlights: ['独立节点', '低延迟专线', '第三条不展示'],
          usageInstructions: 'PRIVATE_LIST_DETAILS_SENTINEL',
        },
      },
    })
    await prisma.offer.create({
      data: { productId: multiDiff.id, name: '季付套餐', price: 280, stock: 5, deliveryMode: 'manual_service' },
    })
    await prisma.offer.create({
      data: { productId: multiDiff.id, name: '停用高价规格', price: 999, stock: 5, status: 'inactive' },
    })

    const multiSame = await createTestProduct('多规格同价', 100)
    await prisma.offer.create({
      data: { productId: multiSame.id, name: '同价备选', price: 100, stock: 5 },
    })
    await prisma.offer.create({
      data: { productId: multiSame.id, name: '停用异价', price: 500, stock: 5, status: 'inactive' },
    })

    const singleEmpty = await createTestProduct('单规格无详情', 150)

    const res = await api.get('/api/products').expect(200)
    const byId = new Map(res.body.items.map((entry: ListItem & { details?: unknown; offers?: unknown }) => [entry.id, entry]))

    const diffItem = byId.get(multiDiff.id)
    expect(diffItem).toMatchObject({
      offerCount: 2,
      hasPriceRange: true,
      highlights: ['独立节点', '低延迟专线'],
    })
    expect(diffItem).not.toHaveProperty('details')
    expect(diffItem).not.toHaveProperty('offers')

    const sameItem = byId.get(multiSame.id)
    expect(sameItem).toMatchObject({
      offerCount: 2,
      hasPriceRange: false,
      highlights: [],
    })
    expect(sameItem).not.toHaveProperty('details')

    const singleItem = byId.get(singleEmpty.id)
    expect(singleItem).toMatchObject({
      offerCount: 1,
      hasPriceRange: false,
      highlights: [],
    })
    expect(singleItem).not.toHaveProperty('details')

    expect(JSON.stringify(res.body)).not.toContain('PRIVATE_LIST_DETAILS_SENTINEL')
  })

  it('filters affordability by the caller balance, never a client value', async () => {
    const { user, password } = await createTestUser('afford@monexus.local', 'testpass123', 'user', 150)
    const cheap = await createTestProduct('可兑', 100)
    const pricey = await createTestProduct('不可兑', 300)
    // A cheaper active offer makes the product affordable even if its card price is not.
    const multi = await createTestProduct('多规格', 500)
    await prisma.offer.create({ data: { productId: multi.id, name: '小份', price: 120, stock: 5 } })
    const { accessToken } = await loginAs(user.email, password)

    const res = await api.get('/api/products')
      .query({ affordable: 'true', maxPrice: '999999' })
      .set(authHeader(accessToken))
      .expect(200)
    const ids = res.body.items.map((item: ListItem) => item.id)
    expect(ids).toContain(cheap.id)
    expect(ids).toContain(multi.id)
    expect(ids).not.toContain(pricey.id)

    // Guests have no balance: the flag is ignored rather than trusting anything client-side.
    const guest = await api.get('/api/products').query({ affordable: 'true' }).expect(200)
    expect(guest.body.items.map((item: ListItem) => item.id)).toContain(pricey.id)
  })

  it('drops cards whose public availability is unavailable', async () => {
    const available = await createTestProduct('有货', 100)
    const soldOut = await createTestProduct('售罄', 100, 0, [])
    const unlimited = await createTestProduct('不限', 100)
    await configureDefaultOffer(unlimited.id, { deliveryMode: 'manual_service', stock: 0, stockMode: 'unlimited' })

    const res = await api.get('/api/products').query({ inStock: 'true' }).expect(200)
    const ids = res.body.items.map((item: ListItem) => item.id)
    expect(ids).toEqual(expect.arrayContaining([available.id, unlimited.id]))
    expect(ids).not.toContain(soldOut.id)
  })

  it('filters by sellerScope (platform / partner / merchant) before pagination and binds cursors', async () => {
    const platformA = await createTestProduct('自营甲', 100)
    const platformB = await createTestProduct('自营乙', 200)
    const platformC = await createTestProduct('自营丙', 300)

    const { user: u1 } = await createTestUser('partner-m@monexus.local', 'testpass123', 'user', 0)
    const { user: u2 } = await createTestUser('expired-m@monexus.local', 'testpass123', 'user', 0)
    const { user: u3 } = await createTestUser('regular-m@monexus.local', 'testpass123', 'user', 0)
    const partnerMerchant = await prisma.merchant.create({ data: { userId: u1.id, name: '合作商铺', status: 'active' } })
    const expiredMerchant = await prisma.merchant.create({ data: { userId: u2.id, name: '过期商铺', status: 'active' } })
    const regularMerchant = await prisma.merchant.create({ data: { userId: u3.id, name: '普通商铺', status: 'active' } })

    const now = Date.now()
    await prisma.merchantEntitlement.create({
      data: {
        merchantId: partnerMerchant.id,
        code: 'partner',
        source: 'admin_grant',
        status: 'active',
        validFrom: new Date(now - 60_000),
        validUntil: new Date(now + 86_400_000),
        reason: '合作测试',
      },
    })
    await prisma.merchantEntitlement.create({
      data: {
        merchantId: expiredMerchant.id,
        code: 'partner',
        source: 'admin_grant',
        status: 'active',
        validFrom: new Date(now - 172_800_000),
        validUntil: new Date(now - 60_000),
        reason: '已过期测试',
      },
    })

    const partnerProd = await createTestProduct('合作商品', 150, 5, ['K1'], partnerMerchant.id)
    const expiredProd = await createTestProduct('过期合作商品', 160, 5, ['K2'], expiredMerchant.id)
    const regularProd = await createTestProduct('普通商家商品', 170, 5, ['K3'], regularMerchant.id)

    expect(await collectAllPages({ sellerScope: 'platform', sort: 'price_asc' }))
      .toEqual([platformA.name, platformB.name, platformC.name])

    const partnerRes = await api.get('/api/products').query({ sellerScope: 'partner' }).expect(200)
    expect(partnerRes.body.items.map((item: ListItem) => item.id)).toEqual([partnerProd.id])

    const merchantRes = await api.get('/api/products').query({ sellerScope: 'merchant', sort: 'price_asc' }).expect(200)
    expect(merchantRes.body.items.map((item: ListItem) => item.id)).toEqual([expiredProd.id, regularProd.id])

    // Cursor issued for sellerScope=platform must reject when replayed under another scope.
    const page1 = await api.get('/api/products').query({ sellerScope: 'platform', pageSize: '2' }).expect(200)
    expect(page1.body.hasMore).toBe(true)
    const mismatched = await api.get('/api/products')
      .query({ sellerScope: 'merchant', pageSize: '2', cursor: page1.body.nextCursor })
      .expect(409)
    expect(mismatched.body.error.code).toBe('PRODUCT_CURSOR_EXPIRED')
  })
})
