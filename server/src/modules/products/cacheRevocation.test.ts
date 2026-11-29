import { readLivePublicState } from './livePublicState.js'
import { computeOfferCheckoutVersion } from '../../lib/offers.js'
import { resolveCursorForRequest } from '../merchandising/publicProjection.js'
import { patchAdminOffer } from '../admin/offerAdmin.js'
import { randomBytes, randomUUID } from 'node:crypto'
import { encryptIntegrationCredentials } from '../../lib/runtimeSettings/credentials.js'
import { runHttpFulfillmentCommand } from '../admin/httpFulfillmentAdmin.js'
import * as publicCache from '../../lib/productCatalog/publicCache.js'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { api, createTestProduct, createTestUser, loginAs, authHeader } from '../../__tests__/helpers.js'
import { prisma } from '../../lib/prisma.js'
import { config } from '../../config/index.js'
import { __resetCacheForTests, type CacheEnvelope } from '../../lib/cache.js'
import { buildProductDetailCacheKey, buildProductListCacheKey } from '../../lib/productCatalog/publicCache.js'
import { runRedisCommandWithTimeout } from '../../lib/redis.js'

/**
 * SPEC-CATALOG-VIS-001 §3.4 / §8.1（P1-B）— 真实 Redis 下「缓存不是权限真相源」。
 *
 * 方案要求：分类收紧后即使 Redis 失效通知失败，返回前的数据库访问复核
 * 也必须拒绝；数据库无法确认权限时不得用旧缓存回退为公开。
 *
 * 这组用例**必须有 Redis**才能跑。没有 Redis 时 `isCacheEnabled()` 直接返回
 * false（lib/cache.ts:53-59），wrapCache 全部走 fallback 查库——那种情况下
 * 测试通过只能说明「直查库是对的」，完全没碰到缓存路径。
 *
 * 因此本文件在 Redis 不可用时**整组跳过并显式标注**，不静默通过。
 * 本地运行方式见 PR 描述（docker run redis）。
 */

const redisUp = config.redisEnabled === true
if (process.env.REQUIRE_REAL_REDIS_TESTS === 'true' && !redisUp) throw new Error('Real Redis checks must not be skipped')

;(redisUp ? describe : describe.skip)(
  'SPEC-CATALOG-VIS-001 §3.4 真实 Redis 下的缓存与分类收紧',
  () => {
    afterAll(async () => {
      await __resetCacheForTests()
    })

    it('does not serve the previous public projection from Redis after deployment', async () => {
      const product = await createTestProduct('缓存投影版本商品')
      const ranking = await resolveCursorForRequest(null)
      const listKey = await buildProductListCacheKey({
        pageSize: 20, rankingRunId: ranking.mode === 'run' ? ranking.run.id : null,
      })
      const detailKey = await buildProductDetailCacheKey(product.id)
      if (!listKey || !detailKey) throw new Error('Public product cache keys are required')

      const oldItem = {
        id: product.id,
        name: product.name,
        contentVersion: product.contentVersion,
        publicContentRevision: product.publicContentRevision,
        guestEligibility: { decision: 'approved', reviewedRevision: product.publicContentRevision },
      }
      const previousEntries = [
        [listKey, { data: { items: [{ ...oldItem, archivedAt: null }], nextCursor: null, hasMore: false } }],
        [detailKey, oldItem],
      ] as const
      const previousVersion = config.xboardAccounts.paidResetEnabled
        ? 'public-availability-video-v6-http-paid-reset'
        : 'public-availability-video-v6-http'
      for (const [key, data] of previousEntries) {
        const previousKey = key.replace(
          /(:product-(?:list|detail):)[^:]+:/u,
          `$1${previousVersion}:`,
        )
        const envelope: CacheEnvelope<typeof data> = { schemaVersion: 1, cachedAt: Date.now(), data }
        await runRedisCommandWithTimeout('set', client =>
          client.set(previousKey, JSON.stringify(envelope), 'EX', 60),
        )
      }

      const detail = await api.get(`/api/products/${product.id}`).expect(200)
      const list = await api.get('/api/products').query({ pageSize: 20 }).expect(200)
      const listed = list.body.items.find((item: { id: number }) => item.id === product.id)

      for (const body of [detail.body, listed]) {
        expect(body?.name).toBe(product.name)
        expect(body).not.toHaveProperty('guestEligibility')
        expect(body).not.toHaveProperty('publicContentRevision')
        expect(body).not.toHaveProperty('archivedAt')
      }
      for (const key of [listKey, detailKey]) {
        expect(await runRedisCommandWithTimeout('get', client => client.get(key))).not.toBeNull()
      }
    })

    it.each([false, true])('paginates after warming Redis with inStock=%s and switching the filter', async warmInStock => {
      const olderAvailable = await createTestProduct('较早有货')
      const olderSoldOut = await createTestProduct('较早售罄', 100, 0, [])
      const newerAvailable = await createTestProduct('较新有货')
      const newerSoldOut = await createTestProduct('较新售罄', 100, 0, [])
      const pageSize = 2

      const warmPage = await api.get('/api/products').query({ pageSize, inStock: warmInStock }).expect(200)
      expect(warmPage.body.items.map((item: { id: number }) => item.id))
        .toEqual(warmInStock ? [newerAvailable.id] : [newerSoldOut.id, newerAvailable.id])
      const warmKey = await buildProductListCacheKey({ pageSize, inStock: warmInStock })
      if (!warmKey) throw new Error('Product list cache key is required')
      expect(await runRedisCommandWithTimeout('get', client => client.get(warmKey))).not.toBeNull()

      const inStock = !warmInStock
      const first = await api.get('/api/products').query({ pageSize, inStock }).expect(200)
      expect(first.body.items.map((item: { id: number }) => item.id))
        .toEqual(inStock ? [newerAvailable.id] : [newerSoldOut.id, newerAvailable.id])
      expect(first.body.hasMore).toBe(true)
      expect(first.body.nextCursor).toEqual(expect.any(String))

      const query = { pageSize, inStock, cursor: first.body.nextCursor as string }
      const second = await api.get('/api/products').query(query).expect(200)
      expect(second.body.items.map((item: { id: number }) => item.id))
        .toEqual(inStock ? [olderAvailable.id] : [olderSoldOut.id, olderAvailable.id])
      expect(second.body).toMatchObject({ hasMore: false, nextCursor: null })
      const secondKey = await buildProductListCacheKey(query)
      if (!secondKey) throw new Error('Product list cursor cache key is required')
      expect(await runRedisCommandWithTimeout('get', client => client.get(secondKey))).not.toBeNull()
    })

    it('预热详情缓存后收紧分类，游客请求仍被拒绝（不依赖缓存失效）', async () => {
      // 1) 造一件 public 商品 + 分类 public。
      const { user } = await createTestUser('cache-vis-actor@test.local', 'x', 'admin')
      const category = await prisma.productCategory.create({
        data: {
          code: 'cache-vis-cat',
          label: '缓存测试分类',
          normalizedLabel: '缓存测试分类',
          guestVisibility: 'public',
          status: 'active',
          createdByUserId: user.id,
          updatedByUserId: user.id,
        },
      })
      const product = await prisma.product.create({
        data: {
          name: '缓存预热商品',
          type: '网络节点',
          categoryId: category.id,
          price: 10,
          stock: 1,
          status: 'active',
          visibility: 'public',
          // P1.5 requires approval of the current revision before warming a
          // guest cache; classification alone no longer grants public access.
          guestEligibility: { create: { decision: 'approved', reviewedRevision: 1 } },
        },
      })

      // 2) 预热：游客详情 + 列表都读一次，让缓存条目落库。
      //    cacheProductDetail / cacheProductList 默认 true，redisEnabled 为真时生效。
      const warmDetail = await api.get(`/api/products/${product.id}`).expect(200)
      expect(warmDetail.body.name).toBe('缓存预热商品')
      await api.get('/api/products').expect(200)
      const cached = await runRedisCommandWithTimeout('keys', client => client.keys!('*'))
      const values = await Promise.all(cached.map(key => runRedisCommandWithTimeout('get', client => client.get(key))))
      expect(values.some(value => value?.includes('缓存预热商品'))).toBe(true)

      // 3) 收紧分类（模拟“Redis 失效通知失败”：这里不做任何 cache bump，
      //    直接改库。若实现依赖缓存失效才生效，本用例就会失败）。
      await prisma.productCategory.update({
        where: { id: category.id },
        data: { guestVisibility: 'members_only' },
      })

      // 4) 游客详情：缓存里仍躺着旧的 200 内容，但返回前必须实时复核并拒绝。
      const afterDetail = await api.get(`/api/products/${product.id}`)
      expect(afterDetail.status).toBe(404)
      expect(afterDetail.body.error.code).toBe('NOT_FOUND')
      expect(JSON.stringify(afterDetail.body)).not.toContain('缓存预热商品')

      // 5) 游客列表：不得含该商品。
      const afterList = await api.get('/api/products').expect(200)
      const ids = (afterList.body.items as Array<{ id: number }>).map(i => i.id)
      expect(ids).not.toContain(product.id)
      expect(JSON.stringify(afterList.body)).not.toContain('缓存预热商品')

      // 6) member 不受影响（同一件商品，登录后可见）。
      await createTestUser('cache-vis-member@test.local', 'pass123', 'user', 1000)
      const { accessToken } = await loginAs('cache-vis-member@test.local', 'pass123')
      const memberDetail = await api
        .get(`/api/products/${product.id}`)
        .set(authHeader(accessToken))
        .expect(200)
      expect(memberDetail.body.name).toBe('缓存预热商品')
    })

    it('revalidates the warmed HTTP dependencies when Redis invalidation is lost', async () => {
      const root = config.integrationCredentialsEncKey
      config.integrationCredentialsEncKey = randomBytes(32).toString('hex')
      const invalidate = vi.spyOn(publicCache, 'invalidateProductPublicCache')
        .mockResolvedValue(undefined)
      try {
        const { user: admin } = await createTestUser('cache-http-admin@test.local', 'pass123', 'admin')
        const product = await createTestProduct('HTTP 缓存混合商品', 100, 1, ['still-available'])
        const pureHttp = await createTestProduct('HTTP 缓存单独商品', 100, 0, [])
        const providerId = 'http_cache'
        const key = 'fulfillment:http:cache'
        const snapshot = {
          protocolVersion: 1, label: '缓存测试供应商', baseUrl: 'https://provider.example/a',
          keyId: 'v1', supportsCancel: true, allowedInputKeys: ['account'],
        }
        const credentials = { secret: randomBytes(32).toString('hex') }
        const original = randomUUID()
        const draft = randomUUID()
        const narrowed = { ...snapshot, allowedInputKeys: [] }
        await prisma.integrationConfigRevision.create({ data: {
          key, id: original, settings: snapshot,
          credentialsCiphertext: encryptIntegrationCredentials(key, original, snapshot, credentials),
        } })
        await prisma.integrationConfig.create({ data: {
          key, version: 1, enabled: true, activeRevisionId: original, draft: narrowed, draftRevisionId: draft, testedVersion: 1,
          draftCredentialsCiphertext: encryptIntegrationCredentials(key, draft, narrowed, credentials),
        } })
        const configure = async (id: number) => prisma.product.update({ where: { id }, data: {
          templateKey: 'subscription', templateVersion: 1,
          purchaseForm: [{ key: 'account', label: '标识', type: 'text', required: false }],
        } })
        await configure(product.id)
        await configure(pureHttp.id)
        const httpOffer = {
          name: '外部规格', price: 200, status: 'active', stockMode: 'unlimited', deliveryMode: 'manual_service',
          externalIntegration: providerId, externalInputKeys: ['account'],
        }
        const mixed = await prisma.offer.create({ data: { ...httpOffer, productId: product.id, externalSku: 'mixed' } })
        await prisma.offer.updateMany({ where: { productId: pureHttp.id }, data: { ...httpOffer, externalSku: 'pure' } })
        const other = await createTestProduct('HTTP 缓存普通商品', 100, 1, ['ordinary'])
        const getList = () => api.get('/api/products').query({ inStock: 'true', pageSize: '2' }).expect(200)
        const pureDetailUrl = `/api/products/${pureHttp.id}`
        const mixedDetailUrl = `/api/products/${product.id}`
        const warmList = await getList()
        expect(warmList.body.items.map((item: { id: number }) => item.id)).toContain(pureHttp.id)
        const warm = await api.get(pureDetailUrl).expect(200)
        expect(warm.body.availability.status).toBe('available')
        expect((await api.get(mixedDetailUrl).expect(200)).body.availability.status).toBe('available')
        const detailKey = (await buildProductDetailCacheKey(pureHttp.id))!
        const cached = await runRedisCommandWithTimeout('get', client => client.get(detailKey))
        expect(cached).toContain(original)

        const raw = vi.spyOn(prisma, '$queryRaw')
        try {
          const live = await readLivePublicState([pureHttp.id, product.id], [providerId, providerId], true)
          expect(live.http).toEqual({ [providerId]: { activeRevisionId: original, enabled: true } })
          expect(live.products.map(row => row.id)).toEqual(expect.arrayContaining([pureHttp.id, product.id]))
          expect(raw).toHaveBeenCalledTimes(1)
        } finally {
          raw.mockRestore()
        }

        const activate = await runHttpFulfillmentCommand(admin.id, randomUUID(), providerId, { action: 'activate', input: { expectedVersion: 1 } })
        expect(activate).toMatchObject({ invalidOfferCount: 2 })
        expect(invalidate).toHaveBeenCalledWith(0, { list: true })
        expect(await runRedisCommandWithTimeout('get', client => client.get(detailKey))).toBe(cached)
        const refreshed = await api.get(pureDetailUrl).expect(200)
        expect(refreshed.body.availability.status).toBe('unavailable')
        expect(refreshed.body).not.toHaveProperty('dependencies')
        const mixedDetail = await api.get(mixedDetailUrl).expect(200)
        expect(mixedDetail.body.offers.find((offer: { id: number }) => offer.id === mixed.id).availability.status).toBe('unavailable')
        expect(mixedDetail.body.availability.status).toBe('available')
        const list = await getList()
        expect(list.body.items.map((item: { id: number }) => item.id)).toContain(other.id)
        expect(list.body.items.map((item: { id: number }) => item.id)).not.toContain(pureHttp.id)
        expect(list.body.nextCursor).toBe(warmList.body.nextCursor)
        expect(list.body.hasMore).toBe(warmList.body.hasMore)
        expect(list.body).not.toHaveProperty('dependencies')

        const oldOffer = await prisma.offer.findFirstOrThrow({ where: { productId: pureHttp.id } })
        await patchAdminOffer(admin.id, pureHttp.id, oldOffer.id, { expectedCheckoutVersion: computeOfferCheckoutVersion(oldOffer), externalInputKeys: [] })
        expect((await api.get(pureDetailUrl).expect(200)).body.availability.status).toBe('available')
        invalidate.mockClear()
        await runHttpFulfillmentCommand(admin.id, randomUUID(), providerId, { action: 'intake', input: { expectedVersion: 2, enabled: false } })
        expect(invalidate).toHaveBeenCalledWith(0, { list: true })
        expect((await api.get(pureDetailUrl).expect(200)).body.availability.status).toBe('unavailable')
        invalidate.mockClear()
        await runHttpFulfillmentCommand(admin.id, randomUUID(), providerId, { action: 'intake', input: { expectedVersion: 3, enabled: false } })
        expect(invalidate).not.toHaveBeenCalled()
      } finally {
        invalidate.mockRestore()
        config.integrationCredentialsEncKey = root
      }
    })

    it('registry 缓存按 audience 隔离：游客预热后不污染 member 结果', async () => {
      const { user } = await createTestUser('cache-reg-actor@test.local', 'x', 'admin')
      const locked = await prisma.productCategory.create({
        data: {
          code: 'cache-reg-locked',
          label: '缓存受限分类',
          normalizedLabel: '缓存受限分类',
          guestVisibility: 'members_only',
          status: 'active',
          createdByUserId: user.id,
          updatedByUserId: user.id,
        },
      })

      // 先让游客读一次（缓存 guest 视角）。
      const guest = await api.get('/api/config/registry').expect(200)
      expect((guest.body.productCategories as Array<{ code: string }>).map(c => c.code))
        .not.toContain(locked.code)

      // 再让 member 读：必须拿到受限分类，说明两个 audience 的缓存条目是分开的。
      await createTestUser('cache-reg-member@test.local', 'pass123', 'user', 1000)
      const { accessToken } = await loginAs('cache-reg-member@test.local', 'pass123')
      const member = await api
        .get('/api/config/registry')
        .set(authHeader(accessToken))
        .expect(200)
      expect((member.body.productCategories as Array<{ code: string }>).map(c => c.code))
        .toContain(locked.code)

      // 反向：member 预热后再让游客读，游客仍看不到（不能被 member 的条目污染）。
      const guestAgain = await api.get('/api/config/registry').expect(200)
      expect((guestAgain.body.productCategories as Array<{ code: string }>).map(c => c.code))
        .not.toContain(locked.code)
    })
  },
)

// 明确记录跳过原因，避免「跑了 0 例也算绿」被误读为已验证缓存路径。
if (!redisUp) {
  describe('SPEC-CATALOG-VIS-001 §3.4 缓存用例（未启用 Redis）', () => {
    it.skip('需要 REDIS_ENABLED=true + 可用 Redis 才能验证缓存路径（见 PR 描述运行方式）', () => {})
  })
}
