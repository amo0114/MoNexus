import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import pathMod from 'node:path'
import { promisify } from 'node:util'
import Redis from 'ioredis'
import { config } from '../config/index.js'
import { __resetActiveDayMemoForTests } from '../lib/activeDay.js'
import { refreshTokenCookieName } from '../lib/cookies.js'
import { prisma } from '../lib/prisma.js'
import { api, authHeader, createTestMerchant, createTestProduct, createTestUser, loginAs } from './helpers.js'
import { expectOpenApiRequest, expectOpenApiResponse } from './openapiContract.js'
import {
  HISTORY_CONSUME_OUTCOMES,
  HISTORY_ENQUEUE_OUTCOMES,
  historyConsume,
  historyEnqueue,
  historyWorkerExpected,
  initHistoryMetrics,
  isHistoryWorkerExpected,
} from '../modules/browsingHistory/metrics.js'
import { listHistory, persistActorBatch, purgeExpiredHistory, removeHistory } from '../modules/browsingHistory/persistence.js'
import { HistoryQueue } from '../modules/browsingHistory/queue.js'
import { getHistoryQueue, processHistoryMessages, stopHistoryWorker } from '../modules/browsingHistory/worker.js'
import { verifyContext } from '../modules/browsingHistory/tokens.js'
import {
  archiveIncludesBrowsingHistoryTables,
  legacyTargetOnlyDropPrefix,
  restoreDatabase,
} from '../modules/portable-backups/service.js'

const execFileAsync = promisify(execFile)

const path = '/api/me/browsing-history'
const validTestKey = 'b7'.repeat(32)
const redisUrl = process.env.TEST_HISTORY_REDIS_URL
if (process.env.REQUIRE_REAL_HISTORY_STREAMS === 'true' && !redisUrl) {
  throw new Error('The dedicated CI lane requires TEST_HISTORY_REDIS_URL; it may not silently skip Streams tests')
}
if (redisUrl && !['127.0.0.1', 'localhost', '[::1]'].includes(new URL(redisUrl).hostname)) {
  throw new Error('TEST_HISTORY_REDIS_URL must be a disposable loopback Redis instance')
}
const defaultConfiguration = { ...config.browsingHistory }
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

beforeEach(() => {
  Object.assign(config.browsingHistory, {
    mode: 'read-only', tokenKey: validTestKey, queueUrl: undefined, queuePrefix: 'test:views:' + randomUUID(),
  })
})
afterEach(async () => {
  await stopHistoryWorker()
  Object.assign(config.browsingHistory, defaultConfiguration)
})

async function buyer(name: string) {
  const email = name + '@history.test.local'
  const password = 'test-only-123'
  const { user } = await createTestUser(email, password)
  const { accessToken, cookies } = await loginAs(email, password)
  return { user, email, password, auth: authHeader(accessToken), cookies }
}

function view(userId: number, productId: number, generation = 0n, msAgo = 60_000) {
  return { userId, productId, generation, viewedAt: new Date(Date.now() - msAgo) }
}

async function seedProducts(template: Awaited<ReturnType<typeof createTestProduct>>, count: number) {
  return prisma.product.createManyAndReturn({
    data: Array.from({ length: count }, (_, i) => ({
      name: '历史-夹具-' + i, type: template.type, price: template.price,
      status: 'active', categoryId: template.categoryId, deliveryMode: 'manual_service', stock: 2,
    })),
    select: { id: true },
  })
}

describe('账号历史 / PostgreSQL', () => {
  it('keeps storefront detail, summaries and account history consistent when an offer can no longer be browsed', async () => {
    const { merchant } = await createTestMerchant('browse-shop@test.local', 'test-only-123', { role: 'merchant', status: 'active' })
    const viewer = await buyer('visibility-matrix')
    const p = await createTestProduct('审核版本与店铺状态合成商品', 100, 5, undefined, merchant.id)
    await prisma.productCategory.update({ where: { id: p.categoryId }, data: { guestVisibility: 'public' } })
    await persistActorBatch(viewer.user.id, [view(viewer.user.id, p.id)])
    const summaries = '/api/products/summaries?ids=' + p.id
    const detail = '/api/products/' + p.id
    expect((await api.get(summaries).expect(200)).body.items.map((item: { id: number }) => item.id)).toEqual([p.id])
    await api.get(detail).expect(200)
    expect((await api.get(path).set(viewer.auth).expect(200)).body.items).toHaveLength(1)

    await prisma.product.update({ where: { id: p.id }, data: { publicContentRevision: { increment: 1 } } })
    expect((await api.get(summaries).expect(200)).body.items).toHaveLength(0)
    await api.get(detail).expect(404)
    await api.get(detail).set(viewer.auth).expect(200)
    expect((await api.get(path).set(viewer.auth).expect(200)).body.items).toHaveLength(1)

    await prisma.merchant.update({ where: { id: merchant.id }, data: { status: 'suspended' } })
    expect((await api.get(summaries).set(viewer.auth).expect(200)).body.items).toHaveLength(0)
    await api.get(detail).set(viewer.auth).expect(404)
    expect((await api.get(path).set(viewer.auth).expect(200)).body.items).toHaveLength(0)
  })

  it('guest/off cannot read or write, with non-cacheable headers even on rejected requests', async () => {
    __resetActiveDayMemoForTests()
    await api.get(path).expect('Cache-Control', 'private, no-store').expect(401)
    await api.post(path).send({ payload: 'x'.repeat(2500) }).expect('Cache-Control', 'private, no-store').expect(413)
    await api.post(path).send({ productId: 1, context: 'x'.repeat(50) }).expect(401)
    const actor = await buyer('off')
    // Real session refreshToken cookie without Authorization Bearer cannot read or mutate history.
    expect(actor.cookies.some(cookie => cookie.startsWith(`${refreshTokenCookieName}=`))).toBe(true)
    await api.get(path).set('Cookie', actor.cookies).expect(401)
    await api.post(path).set('Cookie', actor.cookies).send({ productId: 1, context: 'x'.repeat(50) }).expect(401)
    await api.delete(path).set('Cookie', actor.cookies).send({ context: 'x'.repeat(50) }).expect(401)
    expect((await api.get('/api/config/registry').set(actor.auth).expect(200)).body.capabilities.browsingHistory).toBe(true)
    expect((await api.get('/api/config/registry').expect(200)).body.capabilities.browsingHistory).toBe(false)
    config.browsingHistory.mode = 'off'
    expect((await api.get('/api/config/registry').set(actor.auth).expect(200)).body.capabilities.browsingHistory).toBe(false)
    config.browsingHistory.queueUrl = 'redis://127.0.0.1:1'
    expect(getHistoryQueue()).toBeNull()
    // Off-mode short-circuits before rate limiting, body parsing, JWT auth, and active-day DB writes (P1-04).
    // Wait for prior authenticated requests' fire-and-forget active-day insert, then clear both DB and in-process memo.
    await expect.poll(() => prisma.userActiveDay.count({ where: { userId: actor.user.id } })).toBe(1)
    await prisma.userActiveDay.deleteMany({ where: { userId: actor.user.id } })
    __resetActiveDayMemoForTests()
    const budgetBefore = await api.get('/api/products').expect(200)
    await api.get(path).expect(404).expect('Cache-Control', 'private, no-store')
    await api.post(path).send({ payload: 'x'.repeat(2500) }).expect(404).expect('Cache-Control', 'private, no-store')
    await api.delete(path).send({ bad: true }).expect(404).expect('Cache-Control', 'private, no-store')
    await api.get(path + '/context').set(actor.auth).expect(404).expect('Cache-Control', 'private, no-store')
    await api.get(path).set(actor.auth).expect(404).expect('Cache-Control', 'private, no-store')
    await api.post(path).set(actor.auth).send({ productId: 1, context: 'x'.repeat(50) }).expect(404).expect('Cache-Control', 'private, no-store')
    await api.delete(path).set(actor.auth).send({ context: 'x'.repeat(50) }).expect(404).expect('Cache-Control', 'private, no-store')
    const budgetAfter = await api.get('/api/products').expect(200)
    expect(Number(budgetAfter.headers['ratelimit-remaining'])).toBe(Number(budgetBefore.headers['ratelimit-remaining']) - 1)
    expect(await prisma.userActiveDay.count({ where: { userId: actor.user.id } })).toBe(0)
    // Positive control: a non-history authenticated request writes UserActiveDay now that the memo was reset.
    await api.get('/api/products').set(actor.auth).expect(200)
    await expect.poll(() => prisma.userActiveDay.count({ where: { userId: actor.user.id } })).toBe(1)
  })

  it('same account in separate sessions sees only real current card data; another account sees none', async () => {
    const first = await buyer('phone')
    const other = await buyer('unrelated')
    const desktop = authHeader((await loginAs(first.email, first.password)).accessToken)
    const product = await createTestProduct('仅登录会员商品签名', 200)
    await prisma.product.update({ where: { id: product.id }, data: { visibility: 'members_only' } })
    await persistActorBatch(first.user.id, [view(first.user.id, product.id)])
    // The established storefront summary reads the Product projection; a
    // normal pricing edit updates both it and the Offer in the same transaction.
    await prisma.$transaction([
      prisma.product.update({ where: { id: product.id }, data: { price: 330 } }),
      prisma.offer.updateMany({ where: { productId: product.id }, data: { price: 330 } }),
    ])
    const context = await api.get(path + '/context').set(first.auth).expect(200)
    expectOpenApiResponse(context, 'GET', path + '/context')
    const sameUser = await api.get(path).set(desktop).expect(200).expect('Cache-Control', 'private, no-store')
    expectOpenApiResponse(sameUser, 'GET', path)
    expect(sameUser.body.items).toMatchObject([{ product: { id: product.id, price: 330 } }])
    expect(sameUser.body.items[0].product).not.toHaveProperty('description')
    expect(await api.get(path).set(other.auth).expect(200).then(r => r.body.items)).toEqual([])
    const stolen = { productId: product.id, context: sameUser.body.context }
    expectOpenApiRequest(stolen, 'DELETE', path)
    await api.delete(path).set(other.auth).send(stolen).expect(409)
    await api.delete(path).set(first.auth).send({
      context: 'notanumber.1999999999999.' + 's'.repeat(43),
    }).expect(409)
    expect(await prisma.browsingHistoryItem.count()).toBe(1)
    await prisma.product.update({ where: { id: product.id }, data: { status: 'inactive' } })
    expect(await api.get(path).set(desktop).expect(200).then(r => r.body.items)).toEqual([])
    expect((await api.get(path).set(desktop).expect(200)).text).not.toContain('仅登录会员商品签名')
    await api.post(path).set(desktop).send(stolen).expect(503)
  })

  it('delayed PostgreSQL writes cannot resurrect single deletions or a clear in either order', async () => {
    const actor = await buyer('race')
    const one = await createTestProduct('甲', 100)
    const two = await createTestProduct('乙', 100)
    const uid = actor.user.id
    const events = [view(uid, one.id), view(uid, two.id)]
    const old = await api.get(path + '/context').set(actor.auth).expect(200)
    await persistActorBatch(uid, events)
    const gone = await api.delete(path).set(actor.auth).send({ productId: one.id, context: old.body.context }).expect(200)
    expectOpenApiResponse(gone, 'DELETE', path)
    expect(verifyContext(uid, gone.body.context)).toBe(1n)
    await persistActorBatch(uid, events)
    expect((await listHistory(uid, { limit: 12 })).items.map(row => row.product.id)).toEqual([two.id])
    // These race independently, with real PG row locks and commit boundaries.
    await Promise.all([
      removeHistory(uid, 1n),
      persistActorBatch(uid, [view(uid, one.id, 1n), view(uid, two.id, 1n)]),
    ])
    expect(await prisma.browsingHistoryItem.count({ where: { userId: uid } })).toBe(0)
    expect((await prisma.browsingHistoryState.findUniqueOrThrow({ where: { userId: uid } })).generation).toBe(2n)
    await persistActorBatch(uid, [view(uid, one.id, 2n)])
    expect((await listHistory(uid, { limit: 12 })).items.map(row => row.product.id)).toEqual([one.id])
    await api.delete(path).set(actor.auth).send({ context: old.body.context }).expect(409)
  })

  it('stable equal-time keyset is opaque, filtered before serialization, bound to actor and version', async () => {
    const actor = await buyer('cursor')
    const other = await buyer('cursor-other')
    const template = await createTestProduct('base', 100)
    const records = await seedProducts(template, 6)
    const at = new Date(Date.now() - 2000)
    await persistActorBatch(actor.user.id, records.map(({ id }) => ({ ...view(actor.user.id, id), viewedAt: at })))
    const newest = records.sort((a, b) => b.id - a.id)[0]
    await prisma.product.update({ where: { id: newest.id }, data: { archivedAt: new Date() } })
    const page1 = (await api.get(path).set(actor.auth).query({ limit: 1 }).expect(200)).body
    expect(page1.items).toEqual([])
    expect(page1.nextCursor).toEqual(expect.any(String))
    expect(Buffer.from(page1.nextCursor, 'base64url').toString()).not.toContain('lastViewedAt')
    const same = await api.get(path).set(actor.auth).query({ limit: 2, cursor: page1.nextCursor }).expect(200)
    expect(same.body.items.map((r: { product: {id: number} }) => r.product.id))
      .toEqual(records.slice(1, 3).map(x => x.id))
    await api.get(path).set(other.auth).query({ cursor: page1.nextCursor }).expect(400)
    await api.get(path).set(actor.auth).query({ cursor: page1.nextCursor + 'r' }).expect(400)
    await api.delete(path).set(actor.auth).send({ context: page1.context }).expect(200)
    await api.get(path).set(actor.auth).query({ cursor: page1.nextCursor }).expect(409)
  })

  it('caps physical rows, exposes at most 50 over all pages, and ages out without relying on cleanup', async () => {
    const actor = await buyer('cap')
    const template = await createTestProduct('base', 100)
    const ids = await seedProducts(template, 103)
    for (let offset = 0; offset < ids.length; offset += 16) {
      await persistActorBatch(actor.user.id, ids.slice(offset, offset + 16).map(record => view(actor.user.id, record.id)))
    }
    expect(await prisma.browsingHistoryItem.count()).toBe(100)
    let cursor: string | undefined
    let total = 0
    do {
      const page = await listHistory(actor.user.id, { cursor, limit: 12 })
      total += page.items.length
      cursor = page.nextCursor ?? undefined
    } while (cursor)
    expect(total).toBe(50)
    const first = await prisma.browsingHistoryItem.findFirstOrThrow()
    await prisma.browsingHistoryItem.update({
      where: { userId_productId: { userId: first.userId, productId: first.productId } },
      data: { lastViewedAt: new Date(Date.now() - 31 * DAY) },
    })
    expect(await purgeExpiredHistory(1)).toBe(1)
    expect(await prisma.browsingHistoryItem.count()).toBe(99)
  })

  it('filters >30d rows on read before cleanup, paginates past all-invisible pages, and rejects duplicate concurrent deletes', async () => {
    const actor = await buyer('boundaries')
    const template = await createTestProduct('boundary-base', 100)
    const [freshProd, staleProd, visProd, hidA, hidB] = await seedProducts(template, 5)
    const uid = actor.user.id
    const now = Date.now()
    await persistActorBatch(uid, [
      { userId: uid, productId: freshProd.id, generation: 0n, viewedAt: new Date(now - 29 * DAY) },
      { userId: uid, productId: visProd.id, generation: 0n, viewedAt: new Date(now - 10_000) },
      { userId: uid, productId: hidA.id, generation: 0n, viewedAt: new Date(now - 5_000) },
      { userId: uid, productId: hidB.id, generation: 0n, viewedAt: new Date(now - 2_000) },
    ])
    // Insert a 31-day-old row directly to verify read-path filtering BEFORE purgeExpiredHistory runs.
    await prisma.browsingHistoryItem.create({
      data: { userId: uid, productId: staleProd.id, lastViewedAt: new Date(now - 31 * DAY) },
    })
    await prisma.product.updateMany({ where: { id: { in: [hidA.id, hidB.id] } }, data: { status: 'inactive' } })

    const page1 = (await api.get(path).set(actor.auth).query({ limit: 2 }).expect(200)).body
    expect(page1.items).toEqual([])
    expect(page1.nextCursor).toEqual(expect.any(String))
    const page2 = (await api.get(path).set(actor.auth).query({ limit: 12, cursor: page1.nextCursor }).expect(200)).body
    expect(page2.items.map((row: { product: { id: number } }) => row.product.id)).toEqual([visProd.id, freshProd.id])
    expect(await purgeExpiredHistory(10)).toBe(1)

    // Concurrent deletes carrying the same generation: exactly one wins, the other gets 409.
    const results = await Promise.allSettled([removeHistory(uid, 0n), removeHistory(uid, 0n)])
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    expect(rejected).toHaveLength(1)
    expect(rejected[0].reason).toMatchObject({ status: 409, code: 'HISTORY_CONTEXT_CHANGED' })
  })

  it('keeps redelivered event timestamps idempotent under small Redis/PG clock skew and discards extreme future skew (P2-02)', async () => {
    const actor = await buyer('skew')
    const [prodA, prodB] = await seedProducts(await createTestProduct('skew-base', 100), 2)
    const uid = actor.user.id
    const skewedAt = new Date(Date.now() + 2_000)
    const first = await persistActorBatch(uid, [{ userId: uid, productId: prodA.id, generation: 0n, viewedAt: skewedAt }])
    expect(first).toEqual({ written: 1, discarded: 0 })
    const savedBefore = await prisma.browsingHistoryItem.findUniqueOrThrow({
      where: { userId_productId: { userId: uid, productId: prodA.id } },
    })
    expect(savedBefore.lastViewedAt.getTime()).toBe(skewedAt.getTime())

    // Exact redelivery after wall clock advances must be a strict no-op.
    const replay = await persistActorBatch(uid, [{ userId: uid, productId: prodA.id, generation: 0n, viewedAt: skewedAt }])
    expect(replay).toEqual({ written: 0, discarded: 0 })
    const savedAfter = await prisma.browsingHistoryItem.findUniqueOrThrow({
      where: { userId_productId: { userId: uid, productId: prodA.id } },
    })
    expect(savedAfter.lastViewedAt.getTime()).toBe(skewedAt.getTime())

    // Extreme future clock skew (>60s ahead) is discarded rather than written far into the future.
    const tooFuture = await persistActorBatch(uid, [
      { userId: uid, productId: prodB.id, generation: 0n, viewedAt: new Date(Date.now() + 120_000) },
    ])
    expect(tooFuture).toEqual({ written: 0, discarded: 1 })
  })

  it('stops starting new actor transactions in a batch once shutdown aborts (P2-03)', async () => {
    const controller = new AbortController()
    let releaseFirst!: () => void
    const startedUsers: number[] = []
    const now = Date.now()
    const makeEntry = (seq: number, userId: number): [string, string[]] => [
      `${now}-${seq}`,
      ['u', String(userId), 'p', String(100 + seq), 'g', '0', 't', String(now)],
    ]
    const fakeQueue = { acknowledge: async () => 1 }
    const processing = processHistoryMessages(
      fakeQueue,
      'test-consumer',
      [makeEntry(1, 10), makeEntry(2, 20), makeEntry(3, 30)],
      now,
      controller.signal,
      async (userId) => {
        startedUsers.push(userId)
        if (userId === 10) {
          await new Promise<void>(resolve => { releaseFirst = resolve })
        }
        return { written: 1, discarded: 0 }
      },
    )
    await expect.poll(() => startedUsers.length).toBe(1)
    controller.abort()
    releaseFirst()
    await processing
    expect(startedUsers).toEqual([10])
  })

  it('pre-initializes bounded history metrics, worker-expected gauge, and alert rules without mode-switch false alarms (P2-04/P2-R2-03)', async () => {
    const initialized = initHistoryMetrics({ mode: 'off', queueUrl: 'redis://127.0.0.1:6379' })
    expect(initialized).toBe(HISTORY_ENQUEUE_OUTCOMES.length + HISTORY_CONSUME_OUTCOMES.length)
    const enqueueOutcomes = (await historyEnqueue.get()).values.map(v => v.labels.outcome)
    const consumeOutcomes = (await historyConsume.get()).values.map(v => v.labels.outcome)
    for (const outcome of HISTORY_ENQUEUE_OUTCOMES) expect(enqueueOutcomes).toContain(outcome)
    for (const outcome of HISTORY_CONSUME_OUTCOMES) expect(consumeOutcomes).toContain(outcome)

    const gaugeValue = async () => (await historyWorkerExpected.get()).values[0]?.value
    expect(isHistoryWorkerExpected({ mode: 'off', queueUrl: 'redis://127.0.0.1:6379' })).toBe(false)
    expect(await gaugeValue()).toBe(0)
    initHistoryMetrics({ mode: 'read-only', queueUrl: undefined })
    expect(await gaugeValue()).toBe(0)
    initHistoryMetrics({ mode: 'read-only', queueUrl: 'redis://127.0.0.1:6379' })
    expect(await gaugeValue()).toBe(1)
    initHistoryMetrics({ mode: 'queued', queueUrl: 'redis://127.0.0.1:6379' })
    expect(await gaugeValue()).toBe(1)

    const rules = readFileSync(pathMod.resolve('..', 'docs/operations/background-alerts.rules.yml'), 'utf8')
    for (const alert of [
      'MoNexusHistoryEnqueueDegraded',
      'MoNexusHistoryDeliveryDelayed',
      'MoNexusHistoryTerminalEvents',
      'MoNexusHistoryRedisUnavailable',
      'MoNexusHistoryWorkerAbsent',
    ]) {
      expect(rules).toContain(alert)
    }
    const expectedExpr =
      '(max(monexus_history_worker_expected) == 1) and (absent(monexus_history_worker_last_success_timestamp_seconds) or (time() - max(monexus_history_worker_last_success_timestamp_seconds)) > 120)'
    expect(rules).toContain(expectedExpr)

    // Evaluate the exact MoNexusHistoryWorkerAbsent predicate across mode transitions and split topologies.
    const fires = (expectedValues: number[], heartbeatTimestamps: number[], nowSec: number) =>
      Math.max(...expectedValues) === 1 &&
      (heartbeatTimestamps.length === 0 || nowSec - Math.max(...heartbeatTimestamps) > 120)
    const nowSec = 1_800_000_000
    // queued healthy (api=0, worker=now-5) -> no alert
    expect(fires([1, 1], [0, nowSec - 5], nowSec)).toBe(false)
    // queued missing worker (api only, heartbeat 0 or absent or stale >120s) -> fires
    expect(fires([1], [0], nowSec)).toBe(true)
    expect(fires([1], [], nowSec)).toBe(true)
    expect(fires([1, 1], [0, nowSec - 180], nowSec)).toBe(true)
    // queued switched to off (all instances expected=0, heartbeat stopped) -> no false alarm
    expect(fires([0, 0], [0, nowSec - 180], nowSec)).toBe(false)
    // read-only without queueUrl (expected=0) -> no false alarm
    expect(fires([0], [0], nowSec)).toBe(false)
    // read-only with queueUrl draining (expected=1): healthy -> no alert, stalled -> fires
    expect(fires([1, 1], [0, nowSec - 5], nowSec)).toBe(false)
    expect(fires([1, 1], [0, nowSec - 180], nowSec)).toBe(true)
  })

  it('restores a pre-browsing-history portable backup onto a migrated DB cleanly and rolls back atomically on error (P1-02)', async () => {
    const prefix = legacyTargetOnlyDropPrefix('1; 1 1 TABLE public AuthNetworkSnapshot owner\n')
    expect(prefix).toContain('DROP TABLE IF EXISTS public."BrowsingHistoryItem";\nDROP TABLE IF EXISTS public."BrowsingHistoryState";\n')
    expect(prefix).not.toContain('DROP TABLE IF EXISTS public."AuthNetworkSnapshot";')

    const baseUrl = new URL(process.env.DATABASE_URL!)
    const suffix = randomUUID().replace(/-/g, '').slice(0, 12)
    const srcDb = `monexus_test_hist_src_${suffix}`
    const dstDb = `monexus_test_hist_dst_${suffix}`
    const makeDbUrl = (dbName: string, includePass: boolean) => {
      const next = new URL(baseUrl.toString())
      next.pathname = `/${dbName}`
      next.searchParams.delete('schema')
      if (!includePass) next.password = ''
      return next.toString()
    }
    const pgEnv = { ...process.env, ...(baseUrl.password ? { PGPASSWORD: decodeURIComponent(baseUrl.password) } : {}) }
    const adminUrlNoPass = makeDbUrl('postgres', false)
    const srcUrlNoPass = makeDbUrl(srcDb, false)
    const dstUrlNoPass = makeDbUrl(dstDb, false)
    const dstUrl = makeDbUrl(dstDb, true)
    const tmpDir = await fsp.mkdtemp(pathMod.join(os.tmpdir(), 'monexus-history-backup-'))
    const psqlScalar = async (dbUrl: string, sql: string) =>
      (await execFileAsync('psql', ['-X', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '--dbname', dbUrl, '-c', sql], { env: pgEnv })).stdout.trim()

    try {
      await execFileAsync('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '--dbname', adminUrlNoPass, '-c', `CREATE DATABASE "${srcDb}"`], { env: pgEnv })
      await execFileAsync('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '--dbname', adminUrlNoPass, '-c', `CREATE DATABASE "${dstDb}"`], { env: pgEnv })
      const baseSchemaSql = pathMod.join(tmpDir, 'schema.sql')
      const baseMigrationsSql = pathMod.join(tmpDir, 'migrations.sql')
      const testDbNoPass = makeDbUrl(baseUrl.pathname.replace(/^\//, ''), false)
      await execFileAsync('pg_dump', ['--schema-only', '--no-owner', '--no-privileges', '--file', baseSchemaSql, '--dbname', testDbNoPass], { env: pgEnv })
      await execFileAsync('pg_dump', ['--data-only', '--no-owner', '--no-privileges', '--table=public."_prisma_migrations"', '--file', baseMigrationsSql, '--dbname', testDbNoPass], { env: pgEnv })
      for (const db of [srcUrlNoPass, dstUrlNoPass]) {
        await execFileAsync('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '--dbname', db, '--file', baseSchemaSql], { env: pgEnv })
        await execFileAsync('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '--dbname', db, '--file', baseMigrationsSql], { env: pgEnv })
      }
      await execFileAsync('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '--dbname', srcUrlNoPass, '-c', `
        DROP TABLE public."BrowsingHistoryItem";
        DROP TABLE public."BrowsingHistoryState";
        DELETE FROM public."_prisma_migrations" WHERE migration_name = '20261215120000_account_browsing_history';
        INSERT INTO public."User" (email, password, nickname, role, status, "emailVerified", "updatedAt")
        VALUES ('legacy-hist@test.local', 'hash-placeholder', 'LegacyHistUser', 'user', 'active', NOW(), NOW());
      `], { env: pgEnv })
      const preDump = pathMod.join(tmpDir, 'pre-history.dump')
      await execFileAsync('pg_dump', ['--format=custom', '--no-owner', '--no-privileges', '--file', preDump, '--dbname', srcUrlNoPass], { env: pgEnv })
      const preToc = (await execFileAsync('pg_restore', ['--list', preDump], { env: pgEnv })).stdout
      expect(archiveIncludesBrowsingHistoryTables(preToc)).toBe(false)

      // Path 1: direct restore (`videoObjects = undefined`) + migrate deploy.
      await restoreDatabase(preDump, undefined, { databaseUrl: dstUrl })
      expect(await psqlScalar(dstUrlNoPass, `SELECT email FROM public."User" WHERE email = 'legacy-hist@test.local'`)).toBe('legacy-hist@test.local')
      await execFileAsync('npx', ['prisma', 'migrate', 'deploy'], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: dstUrl } })
      expect(await psqlScalar(dstUrlNoPass, `SELECT to_regclass('public."BrowsingHistoryItem"') IS NOT NULL`)).toBe('t')
      expect(await psqlScalar(dstUrlNoPass, `SELECT to_regclass('public."BrowsingHistoryState"') IS NOT NULL`)).toBe('t')

      // Path 2: v3 restore (`videoObjects = []`) + migrate deploy.
      await restoreDatabase(preDump, [], { databaseUrl: dstUrl })
      await execFileAsync('npx', ['prisma', 'migrate', 'deploy'], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: dstUrl } })
      expect(await psqlScalar(dstUrlNoPass, `SELECT to_regclass('public."BrowsingHistoryItem"') IS NOT NULL`)).toBe('t')

      // Atomic rollback: failed v3 restore leaves existing target-DB history canary row intact.
      await execFileAsync('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '--dbname', dstUrlNoPass, '-c', `
        INSERT INTO public."BrowsingHistoryState" ("userId", generation)
        SELECT id, 7 FROM public."User" WHERE email = 'legacy-hist@test.local';
      `], { env: pgEnv })
      await expect(restoreDatabase(preDump, [{
        storedObjectId: 999999,
        key: 'product-videos/v1/11111111-1111-4111-8111-111111111111/video.mp4',
        archivePath: `video-objects/${'a'.repeat(64)}`,
        mimeType: 'video/mp4',
        size: 123,
        sha256: 'b'.repeat(64),
      }], { databaseUrl: dstUrl })).rejects.toThrow()
      expect(await psqlScalar(dstUrlNoPass, `SELECT generation FROM public."BrowsingHistoryState"`)).toBe('7')
    } finally {
      await execFileAsync('psql', ['-X', '--dbname', adminUrlNoPass, '-c', `DROP DATABASE IF EXISTS "${srcDb}" WITH (FORCE)`], { env: pgEnv }).catch(() => {})
      await execFileAsync('psql', ['-X', '--dbname', adminUrlNoPass, '-c', `DROP DATABASE IF EXISTS "${dstDb}" WITH (FORCE)`], { env: pgEnv }).catch(() => {})
      await fsp.rm(tmpDir, { recursive: true, force: true })
    }
  }, 120_000)
})

if (!redisUrl) console.info('[history integration] TEST_HISTORY_REDIS_URL is absent; real Streams tests skipped')
describe.skipIf(!redisUrl)('专用 Redis Streams → PostgreSQL', () => {
  async function provision() {
    Object.assign(config.browsingHistory, { mode: 'queued', queueUrl: redisUrl, queueMaxEntries: 2 })
    const queue = getHistoryQueue()!
    await expect.poll(() => queue.verify().then(() => true, () => false), { timeout: 3000 }).toBe(true)
    await queue.ensureGroup()
    return queue
  }

  it('atomically dedups; queues distinct products; refuses to trim pending when full', async () => {
    const queue = await provision()
    const actor = await buyer('queue')
    const one = await createTestProduct('队列甲')
    const two = await createTestProduct('队列乙')
    const three = await createTestProduct('队列丙')
    const context = (await api.get(path + '/context').set(actor.auth).expect(200)).body.context
    const body = { productId: one.id, context }
    expectOpenApiRequest(body, 'POST', path)
    await Promise.all([api.post(path).set(actor.auth).send(body).expect(202), api.post(path).set(actor.auth).send(body).expect(202)])
    await api.post(path).set(actor.auth).send({ productId: two.id, context }).expect(202)
    expect(await prisma.browsingHistoryItem.count()).toBe(0)
    const batch = await queue.next('first-consumer')
    expect(batch).toHaveLength(2)
    await api.post(path).set(actor.auth).send({ productId: three.id, context }).expect(503)
    expect((await queue.stats()).length).toBe(2)
    await processHistoryMessages(queue, 'first-consumer', batch, Date.now())
    expect(await prisma.browsingHistoryItem.count()).toBe(2)
    expect((await queue.stats()).length).toBe(0)
    // A refused publish must not leave a dedup key which blocks safe retry.
    await api.post(path).set(actor.auth).send({ productId: three.id, context }).expect(202)
    expect((await queue.stats()).length).toBe(1)
    await processHistoryMessages(queue, 'first-consumer', await queue.next('first-consumer'), Date.now())
    expect(await prisma.browsingHistoryItem.count()).toBe(3)
  })

  it('recovers pending after simulated worker death and replays commit-before-ACK without rewinding', async () => {
    const first = await provision()
    const next = new HistoryQueue(redisUrl!, config.browsingHistory.queuePrefix, 2)
    try {
      await expect.poll(() => next.verify().then(() => true, () => false), { timeout: 3000 }).toBe(true)
      const actor = await buyer('reclaim')
      const product = await createTestProduct('重投')
      const uid = actor.user.id
      await first.enqueue(uid, product.id, 0n)
      const original = await first.next('crashed-process')
      expect(original).toHaveLength(1)
      const later = new Date()
      await persistActorBatch(uid, [{ ...view(uid, product.id), viewedAt: later }])
      first.disconnect() // crash/restart boundary: no acknowledge from the original process
      const claimed = await next.recover('new-process', '0-0', 0)
      expect(claimed.entries.map(row => row[0])).toEqual(original.map(row => row[0]))
      expect(await next.acknowledge('crashed-process', original.map(row => row[0]))).toBe(0)
      await processHistoryMessages(next, 'new-process', claimed.entries, Date.now())
      const surviving = await prisma.browsingHistoryItem.findMany()
      expect(surviving).toHaveLength(1)
      expect(surviving[0].lastViewedAt.getTime()).toBe(later.getTime())
      expect((await next.stats()).length).toBe(0)
    } finally { next.disconnect() }
  })

  it('consumes late old events after deletion but preserves new views, and is read-only on Redis failure', async () => {
    const queue = await provision()
    const actor = await buyer('queued-delete')
    const product = await createTestProduct('删除后不复活')
    const uid = actor.user.id
    const initial = (await api.get(path + '/context').set(actor.auth).expect(200)).body.context
    await api.post(path).set(actor.auth).send({ productId: product.id, context: initial }).expect(202)
    const { context } = (await api.delete(path).set(actor.auth).send({ context: initial }).expect(200)).body
    await processHistoryMessages(queue, 'worker', await queue.next('worker'), Date.now())
    expect(await prisma.browsingHistoryItem.count()).toBe(0)
    await api.post(path).set(actor.auth).send({ productId: product.id, context }).expect(202)
    await processHistoryMessages(queue, 'worker', await queue.next('worker'), Date.now())
    expect(await prisma.browsingHistoryItem.count()).toBe(1)
    queue.disconnect()
    await api.post(path).set(actor.auth).send({ productId: product.id, context }).expect(503)
    await api.get(path).set(actor.auth).expect(200)
    await api.delete(path).set(actor.auth).send({ context }).expect(200)
    expect(await prisma.browsingHistoryItem.count()).toBe(0)
  })

  it('enforces 20/60s Lua rate limit, routes invalid payloads to anonymous dead-letters, and keeps DB errors pending', async () => {
    Object.assign(config.browsingHistory, { mode: 'queued', queueUrl: redisUrl, queueMaxEntries: 100 })
    const queue = getHistoryQueue()!
    await expect.poll(() => queue.verify().then(() => true, () => false), { timeout: 3000 }).toBe(true)
    await queue.ensureGroup()
    const actor = await buyer('ratelimit-dead')
    const initial = (await api.get(path + '/context').set(actor.auth).expect(200)).body.context
    for (let i = 1; i <= 20; i++) {
      await api.post(path).set(actor.auth).send({ productId: i, context: initial }).expect(202)
    }
    await api.post(path).set(actor.auth).send({ productId: 21, context: initial })
      .expect('Retry-After', '60')
      .expect(429)

    // Inject one invalid payload and one valid entry (for a fresh actor) to verify
    // anonymous dead-lettering + PEL retention on transient DB error.
    const actor2 = await buyer('dead-retry')
    const raw = new Redis(redisUrl!)
    try {
      await raw.xtrim(queue.stream, 'MAXLEN', 0)
      await raw.xadd(queue.stream, '*', 'u', 'bad-user', 'p', '999', 'g', '0', 't', String(Date.now()))
      const validProd = await createTestProduct('transient-db-retry')
      expect(await queue.enqueue(actor2.user.id, validProd.id, 0n)).toBe('queued')
      const batch = await queue.next('dead-test-consumer')
      expect(batch).toHaveLength(2)
      await processHistoryMessages(queue, 'dead-test-consumer', batch, Date.now(), undefined, async () => {
        throw new Error('simulated transient PG error')
      })
      const dead = await raw.xrange(queue.deadLetters, '-', '+')
      expect(dead).toHaveLength(1)
      const [, deadFields] = dead[0]
      expect(deadFields).toEqual(['reason', 'invalid'])
      expect(JSON.stringify(deadFields)).not.toContain('bad-user')
      expect(JSON.stringify(deadFields)).not.toContain('999')
      const pendingSummary = await raw.xpending(queue.stream, 'history-writers-v1') as [number, ...unknown[]]
      expect(pendingSummary[0]).toBe(1)
    } finally {
      raw.disconnect()
    }
  })
})
