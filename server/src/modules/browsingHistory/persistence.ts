import { Prisma } from '@prisma/client'
import { prisma } from '../../lib/prisma.js'
import { publicVisibilityWhere } from '../../lib/productCatalog/visibility.js'
import { activeUserWhere } from '../accountGovernance/status.js'
import { getPublicProductCardsByIds } from '../products/service.js'
import { maxShown, maxStored, retentionDays, type PageQuery, type ViewEvent } from './schema.js'
import { readCursor, signContext, signCursor, staleHistoryContext } from './tokens.js'

const retainAgeMs = retentionDays * 86_400_000
const maxFutureSkewMs = 60_000
const txOptions = { maxWait: 400, timeout: 1800 }

async function boundedTx<T>(run: (tx: Prisma.TransactionClient) => Promise<T>) {
  return prisma.$transaction(async tx => {
    // Limits roll back with the transaction and never alter other modules' sessions.
    await tx.$executeRaw`SET LOCAL lock_timeout = '300ms'`
    await tx.$executeRaw`SET LOCAL statement_timeout = '1200ms'`
    return run(tx)
  }, txOptions)
}

async function lockGeneration(tx: Prisma.TransactionClient, userId: number) {
  // Use the user FK; if account deletion races with this insert, the FK
  // prevents resurrecting an account and the transaction is retried safely.
  await tx.$executeRaw`
    INSERT INTO "BrowsingHistoryState" ("userId") VALUES (${userId})
    ON CONFLICT DO NOTHING`
  const [row] = await tx.$queryRaw<{ generation: bigint }[]>`
    SELECT "generation" FROM "BrowsingHistoryState" WHERE "userId" = ${userId} FOR UPDATE`
  return row.generation
}

function contextValue(userId: number, generation: bigint) {
  return { context: signContext(userId, generation), generation: generation.toString() }
}

export async function getHistoryContext(userId: number) {
  const state = await boundedTx(tx => tx.browsingHistoryState.findUnique({
    where: { userId },
    select: { generation: true },
  }))
  return contextValue(userId, state?.generation ?? 0n)
}

export async function removeHistory(userId: number, generation: bigint, productId?: number) {
  const next = await boundedTx(async tx => {
    if (await lockGeneration(tx, userId) !== generation) throw staleHistoryContext()
    await tx.browsingHistoryItem.deleteMany({ where: { userId, ...(productId === undefined ? {} : { productId }) } })
    return (await tx.browsingHistoryState.update({
      where: { userId }, data: { generation: { increment: 1n } }, select: { generation: true },
    })).generation
  })
  return contextValue(userId, next)
}

export async function listHistory(userId: number, query: PageQuery) {
  const cursor = query.cursor ? readCursor(userId, query.cursor) : null
  const budget = maxShown - (cursor?.n ?? 0)
  const limit = Math.min(query.limit, budget)
  const after = cursor
    ? Prisma.sql`WHERE ("lastViewedAt", "productId") < (${new Date(cursor.t)}::timestamptz, ${cursor.p}::int)`
    : Prisma.empty
  // Capture generation + scanned rows in one PG statement snapshot.
  const rows = await boundedTx(tx => tx.$queryRaw<Array<{
    generation: bigint
    productId: number | null
    lastViewedAt: Date | null
  }>>`
    SELECT COALESCE(s."generation", 0::bigint) AS "generation", page.*
    FROM (SELECT ${userId}::int AS "userId") actor
    LEFT JOIN "BrowsingHistoryState" s USING ("userId")
    LEFT JOIN LATERAL (
      SELECT "productId", "lastViewedAt" FROM (
        SELECT "productId", "lastViewedAt"
        FROM "BrowsingHistoryItem"
        WHERE "userId" = actor."userId" AND "lastViewedAt" >= CURRENT_TIMESTAMP - ${retentionDays} * INTERVAL '24 hours'
        ORDER BY "lastViewedAt" DESC, "productId" DESC LIMIT ${maxShown}
      ) recent
      ${after}
      ORDER BY "lastViewedAt" DESC, "productId" DESC LIMIT ${limit + 1}
    ) page ON TRUE
    ORDER BY page."lastViewedAt" DESC, page."productId" DESC`)
  const generation = rows[0].generation
  if (cursor && cursor.generation !== generation) throw staleHistoryContext()
  const scanned = rows.slice(0, limit).flatMap(row =>
    row.productId === null || row.lastViewedAt === null ? [] : [{ id: row.productId, at: row.lastViewedAt }],
  )
  const cards = scanned.length === 0 ? [] : (await getPublicProductCardsByIds(scanned.map(row => row.id), 'member')).items
  const byId = new Map(cards.map(card => [card.id, card]))
  const items = scanned.flatMap(row => {
    const product = byId.get(row.id)
    return product ? [{
      product: {
        id: product.id, name: product.name, price: product.price,
        imageUrl: product.images?.[0] || product.imageUrl || null,
        hasPriceRange: Boolean(product.hasPriceRange), availability: product.availability,
      },
      lastViewedAt: row.at.toISOString(),
    }] : []
  })
  const last = scanned.at(-1)
  return {
    items,
    nextCursor: last && rows.length > limit && budget > limit
      ? signCursor(userId, { generation, t: last.at.getTime(), p: last.id, n: (cursor?.n ?? 0) + scanned.length })
      : null,
    ...contextValue(userId, generation),
  }
}

/** One actor per short transaction, so a hot/busy actor cannot hold other actors' locks. */
export async function persistActorBatch(userId: number, events: readonly ViewEvent[]) {
  return boundedTx(async tx => {
    const actor = await tx.user.findFirst({
      where: { id: userId, role: { not: 'admin' }, ...activeUserWhere() },
      select: { id: true },
    })
    if (!actor) return { written: 0, discarded: events.length }
    const generation = await lockGeneration(tx, userId)
    const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT date_trunc('milliseconds', clock_timestamp()) AS "now"`
    const now = clock.now.getTime()
    const latest = new Map<number, Date>()
    let discarded = 0
    for (const event of events) {
      const eventMs = event.viewedAt.getTime()
      if (event.generation !== generation || eventMs < now - retainAgeMs || eventMs > now + maxFutureSkewMs) {
        discarded += 1
        continue
      }
      // Keep the Redis-assigned event timestamp verbatim rather than clamping to
      // PG's moving clock_timestamp(), so redelivery under small Redis/PG clock
      // skew stays strictly idempotent and never rewrites lastViewedAt.
      const at = new Date(eventMs)
      const recent = latest.get(event.productId)
      if (!recent || at > recent) latest.set(event.productId, at)
    }
    if (!latest.size) return { written: 0, discarded }
    const visible = await tx.product.findMany({
      where: { id: { in: [...latest.keys()] }, ...publicVisibilityWhere('member') },
      select: { id: true },
      orderBy: { id: 'asc' },
    })
    if (!visible.length) return { written: 0, discarded: discarded + latest.size }
    const values = visible.map(({ id }) => Prisma.sql`(${userId}::int, ${id}::int, ${latest.get(id)!}::timestamptz)`)
    const written = await tx.$executeRaw`
      INSERT INTO "BrowsingHistoryItem" ("userId", "productId", "lastViewedAt")
      VALUES ${Prisma.join(values)}
      ON CONFLICT ("userId", "productId") DO UPDATE SET "lastViewedAt" = EXCLUDED."lastViewedAt"
      WHERE "BrowsingHistoryItem"."lastViewedAt" < EXCLUDED."lastViewedAt"`
    // Only if a row changed; index bounds the scan to the previous 100 + batch size.
    if (written > 0) {
      await tx.$executeRaw`
        DELETE FROM "BrowsingHistoryItem" h USING (
          SELECT "productId" FROM "BrowsingHistoryItem" WHERE "userId" = ${userId}
          ORDER BY "lastViewedAt" DESC, "productId" DESC OFFSET ${maxStored}
        ) overflow WHERE h."userId" = ${userId} AND h."productId" = overflow."productId"`
    }
    return { written, discarded: discarded + latest.size - visible.length }
  })
}

export async function purgeExpiredHistory(limit = 500) {
  return boundedTx(tx => tx.$executeRaw`
    WITH expired AS (
      SELECT "userId", "productId"
      FROM "BrowsingHistoryItem"
      WHERE "lastViewedAt" < CURRENT_TIMESTAMP - ${retentionDays} * INTERVAL '24 hours'
      ORDER BY "lastViewedAt" LIMIT ${limit} FOR UPDATE SKIP LOCKED
    )
    DELETE FROM "BrowsingHistoryItem" h USING expired
    WHERE h."userId" = expired."userId" AND h."productId" = expired."productId"`)
}
