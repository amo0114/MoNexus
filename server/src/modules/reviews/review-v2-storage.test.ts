import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import type { Response } from 'supertest'
import { api, createTestProduct } from '../../__tests__/helpers.js'
import { prisma } from '../../lib/prisma.js'
import { normalizeProductListParams } from '../../lib/productCatalog/publicCache.js'
import { reviewFixture, reviewMerchant, seedReview } from './testFixtures.js'

it('enforces data constraints and replays backfill without changing already-correct rows', async () => {
  const f = await reviewFixture()
  const review = await seedReview(f, { rating: 4 })
  const unrated = await createTestProduct('没有评价的商品', 100, 0, [])
  await expect(prisma.review.update({ where: { id: review.id }, data: { version: 0 } })).rejects.toThrow()
  await expect(prisma.review.update({ where: { id: review.id }, data: { status: 'removed' } })).rejects.toThrow()
  await expect(prisma.review.update({ where: { id: review.id }, data: { tagCodes: ['good_value', 'good_value'] } })).rejects.toThrow()
  await expect(prisma.review.update({ where: { id: review.id }, data: { helpfulCount: -1 } })).rejects.toThrow()
  await expect(prisma.product.update({ where: { id: f.product.id }, data: { ratingSum: -1 } })).rejects.toThrow()
  await expect(prisma.reviewFollowUp.create({ data: { reviewId: review.id, text: '\t\n ' } })).rejects.toThrow()

  await prisma.product.updateMany({ data: { ratingCount: 3, ratingAvg: 5, ratingSum: 15 } })
  const migration = readFileSync(new URL(
    '../../../prisma/migrations/20261130120000_review_system_v2/migration.sql', import.meta.url,
  ), 'utf8')
  const backfill = migration
    .split('-- Keep legacy removals auditable without inventing an action timestamp.')[1]
    .split('ALTER TABLE "Product" ADD CONSTRAINT')[0].split(';').map(statement => statement.trim()).filter(Boolean)
  expect(backfill).toHaveLength(2)
  const replay = () => prisma.$transaction(async tx => {
    const updated: number[] = []
    // The SQL is read from the checked-in migration, with no dynamic values.
    for (const statement of backfill) updated.push(await tx.$executeRawUnsafe(statement))
    return updated
  })
  expect(await replay()).toEqual([0, 2])
  expect(await replay()).toEqual([0, 0])
  const records = await prisma.product.findMany({ select: { id: true, ratingCount: true, ratingAvg: true, ratingSum: true } })
  expect(records.find(row => row.id === f.product.id)).toMatchObject({ ratingCount: 1, ratingSum: 4n })
  expect(records.find(row => row.id === unrated.id)).toMatchObject({ ratingCount: 0, ratingSum: 0n })
  expect(records.map(row => Number(row.ratingAvg)).sort()).toEqual([0, 4])
})

it('rechecks merchant capability after waiting for the merchant row lock', async () => {
  const seller = await reviewMerchant('locking-seller')
  const f = await reviewFixture(seller.merchant.id)
  const review = await seedReview(f)
  let reply: PromiseLike<Response> | undefined
  await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Merchant" WHERE id = ${seller.merchant.id} FOR UPDATE`
    const [{ pid }] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`
    reply = api.post(review.replyPath).set(seller.auth).send({ text: '等待商家锁' }).then(result => result)
    await expect.poll(async () => {
      const [waiting] = await prisma.$queryRaw<Array<{ waiting: boolean }>>`
        SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity
          WHERE datname = current_database() AND ${pid} = ANY(pg_blocking_pids(pid))
            AND query LIKE '%Merchant%FOR SHARE%'
        ) AS waiting
      `
      return waiting.waiting
    }, { timeout: 3000 }).toBe(true)
    await tx.merchant.update({ where: { id: seller.merchant.id }, data: { status: 'suspended' } })
  }, { timeout: 10000 })
  expect(await reply).toMatchObject({ status: 403, body: { error: { code: 'FORBIDDEN' } } })
  expect(await prisma.reviewMerchantReply.count()).toBe(0)
})

it('includes only rating cursors in the dedicated cache version and separates guest/member cache inputs', () => {
  const guest = normalizeProductListParams({ sort: 'rating_desc' })
  const member = normalizeProductListParams({ sort: 'rating_desc', audience: 'member' })
  const previousSort = normalizeProductListParams({ sort: 'price_desc' })
  expect(guest).toMatchObject({ ratingSortVersion: 1, audience: 'guest', orderBy: ['rating_desc', 'id'] })
  expect(member).toMatchObject({ ratingSortVersion: 1, audience: 'member', orderBy: ['rating_desc', 'id'] })
  expect(previousSort).not.toHaveProperty('ratingSortVersion')
})
