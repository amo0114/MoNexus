import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { prisma } from '../lib/prisma.js'
import { HttpError } from '../lib/httpError.js'
import {
  POINT_ACCOUNT_HARD_CAP,
  captureInTx,
  creditInTx,
  findWalletInvariantViolations,
  getEffectiveWalletSummary,
  lockAndSettleAccountInTx,
  refundInTx,
  releaseInTx,
  reserveInTx,
  resetCheckinExpirySweepCursorForTests,
  runCheckinExpiryBatch,
  spendInTx,
  type WalletContext,
} from '../modules/wallet/index.js'
import { runIntegrityBatch } from '../modules/wallet/integrity.js'
import { createTestUser } from './helpers.js'

let seq = 0
function nextEmail(tag: string) {
  seq += 1
  return `${tag}-${seq}@wallet-bucket.test`
}

function ctx(userId: number, key: string, kind = 'test', id: string | number = key, reason = key): WalletContext {
  return {
    operationKey: key,
    userId,
    source: { kind, id },
    reasonCode: kind,
    log: { reason },
  }
}

async function createZeroUser(tag: string) {
  const { user } = await createTestUser(nextEmail(tag), 'pass123', 'user', 0)
  return user
}

describe('Wallet dual-bucket accounting, FEFO, expiry & grace invariants', () => {
  it('picks check-in lots in FEFO order (earliest expiresAt first, NULL last) and general lots non-recharge first', async () => {
    const user = await createZeroUser('fefo')
    const t1 = new Date(Date.now() + 10 * 86400_000)
    const t2 = new Date(Date.now() + 30 * 86400_000)

    await prisma.$transaction(async tx => {
      // Checkin: no-expiry stock lot first, later-expiry lot second, earliest-expiry lot third
      await creditInTx(tx, ctx(user.id, 'ck-noexp', 'checkin', 'noexp'), { amount: 50, origin: 'reward', bucket: 'checkin', expiresAt: null })
      await creditInTx(tx, ctx(user.id, 'ck-late', 'checkin', 'late'), { amount: 40, origin: 'reward', bucket: 'checkin', expiresAt: t2 })
      await creditInTx(tx, ctx(user.id, 'ck-soon', 'checkin', 'soon'), { amount: 30, origin: 'reward', bucket: 'checkin', expiresAt: t1 })

      // General: recharge first, merchant_settlement second, reward third
      await creditInTx(tx, ctx(user.id, 'gen-rc', 'recharge', 'rc1'), { amount: 100, origin: 'recharge', bucket: 'general' })
      await creditInTx(tx, ctx(user.id, 'gen-ms', 'settlement', 'ms1'), { amount: 60, origin: 'merchant_settlement', bucket: 'general' })
      await creditInTx(tx, ctx(user.id, 'gen-rw', 'growth_reward', 'rw1'), { amount: 40, origin: 'reward', bucket: 'general' })
    })

    // Spend split: 50 checkin (should drain 30 from ck-soon + 20 from ck-late, untouched ck-noexp)
    // and 80 general (should drain 40 from gen-rw + 40 from gen-ms, untouched gen-rc)
    const spend = await prisma.$transaction(tx =>
      spendInTx(tx, ctx(user.id, 'order-fefo-1', 'order', '1'), {
        amount: 130,
        split: { checkin: 50, general: 80 },
      }),
    )
    expect(spend).toMatchObject({
      amount: 130,
      checkinPoints: 50,
      generalPoints: 80,
      checkinBalance: 70,
      generalBalance: 120,
      balance: 190,
    })

    const lots = await prisma.pointLot.findMany({
      where: { userId: user.id },
      include: { sourceOperation: { select: { operationKey: true } } },
    })
    const byKey = new Map(lots.map(l => [l.sourceOperation.operationKey, l]))
    expect(byKey.get('ck-soon')?.availablePoints).toBe(0)
    expect(byKey.get('ck-late')?.availablePoints).toBe(20)
    expect(byKey.get('ck-noexp')?.availablePoints).toBe(50)
    expect(byKey.get('gen-rw')?.availablePoints).toBe(0)
    expect(byKey.get('gen-ms')?.availablePoints).toBe(20)
    expect(byKey.get('gen-rc')?.availablePoints).toBe(100)
    expect(await findWalletInvariantViolations()).toEqual([])
  })

  it('T09: explicit origins and onlySourceOperationIds override default consumption order', async () => {
    const user = await createZeroUser('t09')
    const { rcOpId } = await prisma.$transaction(async tx => {
      await creditInTx(tx, ctx(user.id, 't09-rw', 'growth_reward', '1'), { amount: 100, origin: 'reward', bucket: 'general' })
      const rc = await creditInTx(tx, ctx(user.id, 't09-rc', 'recharge', '1'), { amount: 100, origin: 'recharge', bucket: 'general' })
      await creditInTx(tx, ctx(user.id, 't09-ms', 'settlement', '1'), { amount: 80, origin: 'merchant_settlement', bucket: 'general' })
      return { rcOpId: rc.operationId }
    })

    await prisma.$transaction(async tx => {
      await spendInTx(tx, ctx(user.id, 't09-clawback', 'after_sales', '1'), {
        amount: 50,
        origins: ['merchant_settlement'],
        allowPartial: true,
      })
      await reserveInTx(tx, ctx(user.id, 't09-rc-ref', 'recharge_refund', '1'), {
        amount: 40,
        onlySourceOperationIds: [rcOpId],
      })
    })

    const lots = await prisma.pointLot.findMany({
      where: { userId: user.id },
      include: { sourceOperation: { select: { operationKey: true } } },
    })
    const byKey = new Map(lots.map(l => [l.sourceOperation.operationKey, l]))
    expect(byKey.get('t09-rw')?.availablePoints).toBe(100)
    expect(byKey.get('t09-ms')?.availablePoints).toBe(30)
    expect(byKey.get('t09-rc')?.availablePoints).toBe(60)
    expect(byKey.get('t09-rc')?.frozenPoints).toBe(40)
    expect(await findWalletInvariantViolations()).toEqual([])
  })

  it('T02: two orders from the same expired check-in lot each receive one-time 7-day grace', async () => {
    const user = await createZeroUser('t02')
    const future = new Date(Date.now() + 60_000)

    const { lotId } = await prisma.$transaction(async tx => {
      const c = await creditInTx(tx, ctx(user.id, 't02-ck', 'checkin', '1'), {
        amount: 100,
        origin: 'reward',
        bucket: 'checkin',
        expiresAt: future,
      })
      await creditInTx(tx, ctx(user.id, 't02-gen', 'recharge', '1'), { amount: 400, origin: 'recharge', bucket: 'general' })
      await spendInTx(tx, ctx(user.id, 't02-ord1', 'order', '1'), { amount: 100, split: { checkin: 20, general: 80 } })
      await spendInTx(tx, ctx(user.id, 't02-ord2', 'order', '2'), { amount: 100, split: { checkin: 20, general: 80 } })
      const lot = await tx.pointLot.findFirstOrThrow({ where: { sourceOperationId: c.operationId } })
      return { lotId: lot.id }
    })

    // Expire the original check-in lot in the past
    await prisma.pointLot.update({
      where: { id: lotId },
      data: { expiresAt: new Date(Date.now() - 10_000) },
    })

    // Refund order 1 and order 2 separately after expiry
    const r1 = await prisma.$transaction(tx =>
      refundInTx(tx, ctx(user.id, 't02-ref1', 'order', '1'), { originalKey: 't02-ord1' }),
    )
    const r2 = await prisma.$transaction(tx =>
      refundInTx(tx, ctx(user.id, 't02-ref2', 'order', '2'), { originalKey: 't02-ord2' }),
    )

    expect(r1).toMatchObject({ amount: 100, generalPoints: 80, checkinPoints: 20, expiredPoints: 0 })
    expect(r2).toMatchObject({ amount: 100, generalPoints: 80, checkinPoints: 20, expiredPoints: 0 })

    // Original lot must still have graceApplied = false, availablePoints = 0 (60 expired from sweep + 40 moved to expired on refund)
    const origLot = await prisma.pointLot.findUniqueOrThrow({ where: { id: lotId } })
    expect(origLot.graceApplied).toBe(false)
    expect(origLot.availablePoints).toBe(0)
    expect(origLot.expiredPoints).toBe(100)

    // Two distinct grace lots created with graceApplied = true and future expiresAt
    const graceLots = await prisma.pointLot.findMany({ where: { originLotId: lotId }, orderBy: { id: 'asc' } })
    expect(graceLots).toHaveLength(2)
    for (const gl of graceLots) {
      expect(gl.bucket).toBe('checkin')
      expect(gl.graceApplied).toBe(true)
      expect(gl.availablePoints).toBe(20)
      expect(gl.expiresAt!.getTime()).toBeGreaterThan(Date.now())
    }
    expect(await findWalletInvariantViolations()).toEqual([])
  })

  it('T01 & T03 & T04: already-graced expired check-in refund records full R + child expire E, skips credit when N=0 even at HARD_CAP, and replays idempotently', async () => {
    const user = await createZeroUser('t01-t03')
    const future = new Date(Date.now() + 60_000)

    const { origLotId } = await prisma.$transaction(async tx => {
      const c = await creditInTx(tx, ctx(user.id, 't01-ck', 'checkin', '1'), {
        amount: 20,
        origin: 'reward',
        bucket: 'checkin',
        expiresAt: future,
      })
      await spendInTx(tx, ctx(user.id, 't01-sp1', 'order', '1'), { amount: 20, split: { checkin: 20, general: 0 } })
      const lot = await tx.pointLot.findFirstOrThrow({ where: { sourceOperationId: c.operationId } })
      return { origLotId: lot.id }
    })

    // Expire original lot -> first refund yields a 7-day grace lot (20 pts, graceApplied=true)
    await prisma.pointLot.update({ where: { id: origLotId }, data: { expiresAt: new Date(Date.now() - 10_000) } })
    await prisma.$transaction(tx => refundInTx(tx, ctx(user.id, 't01-ref1', 'order', '1'), { originalKey: 't01-sp1' }))
    const graceLot = await prisma.pointLot.findFirstOrThrow({ where: { originLotId: origLotId } })
    expect(graceLot.graceApplied).toBe(true)

    // Spend the graced lot on order 2, then fill user's general balance right up to POINT_ACCOUNT_HARD_CAP!
    await prisma.$transaction(async tx => {
      await spendInTx(tx, ctx(user.id, 't01-sp2', 'order', '2'), { amount: 20, split: { checkin: 20, general: 0 } })
      await creditInTx(tx, ctx(user.id, 't01-cap-fill', 'recharge', 'cap'), {
        amount: POINT_ACCOUNT_HARD_CAP,
        origin: 'recharge',
        bucket: 'general',
      })
    })

    // Now expire the graced lot in the past -> refunding order 2 has R=20, E=20, N=0 at HARD_CAP!
    await prisma.pointLot.update({ where: { id: graceLot.id }, data: { expiresAt: new Date(Date.now() - 10_000) } })

    const ref2 = await prisma.$transaction(tx =>
      refundInTx(tx, ctx(user.id, 't01-ref2', 'order', '2'), { originalKey: 't01-sp2' }),
    )
    expect(ref2).toMatchObject({
      amount: 20,
      expiredPoints: 20,
      balance: POINT_ACCOUNT_HARD_CAP,
      checkinBalance: 0,
      generalBalance: POINT_ACCOUNT_HARD_CAP,
      replayed: false,
    })

    // Replay same refund key (T04) -> returns stored result, zero extra rows
    const ref2Replay = await prisma.$transaction(tx =>
      refundInTx(tx, ctx(user.id, 't01-ref2', 'order', '2'), { originalKey: 't01-sp2' }),
    )
    expect(ref2Replay).toMatchObject({
      operationId: ref2.operationId,
      amount: 20,
      expiredPoints: 20,
      replayed: true,
    })

    // Child expire operation exists once and links to refund op
    const childExpires = await prisma.walletOperation.findMany({
      where: { operationKey: 't01-ref2:expire-graced' },
    })
    expect(childExpires).toHaveLength(1)
    expect(childExpires[0].parentOperationId).toBe(ref2.operationId)
    expect(childExpires[0].amount).toBe(20)
    expect(childExpires[0].kind).toBe('expire')

    // Grace lot moved consumed -> expired with availablePoints = 0
    const updatedGraceLot = await prisma.pointLot.findUniqueOrThrow({ where: { id: graceLot.id } })
    expect(updatedGraceLot.availablePoints).toBe(0)
    expect(updatedGraceLot.consumedPoints).toBe(0)
    expect(updatedGraceLot.expiredPoints).toBe(20)
    expect(await findWalletInvariantViolations()).toEqual([])
  })

  it('T07: manual-service frozen check-in points survive expiry and capture cleanly after expiresAt; release applies 7-day grace', async () => {
    const user = await createZeroUser('t07')
    const future = new Date(Date.now() + 60_000)

    const { lotId } = await prisma.$transaction(async tx => {
      const c = await creditInTx(tx, ctx(user.id, 't07-ck', 'checkin', '1'), {
        amount: 60,
        origin: 'reward',
        bucket: 'checkin',
        expiresAt: future,
      })
      await creditInTx(tx, ctx(user.id, 't07-gen', 'recharge', '1'), { amount: 200, origin: 'recharge', bucket: 'general' })
      // Reserve 20 checkin + 80 general for order 1 (will capture after expiry)
      await reserveInTx(tx, ctx(user.id, 't07-res1', 'order', '1'), { amount: 100, split: { checkin: 20, general: 80 } })
      // Reserve 15 checkin + 60 general for order 2 (will release after expiry)
      await reserveInTx(tx, ctx(user.id, 't07-res2', 'order', '2'), { amount: 75, split: { checkin: 15, general: 60 } })
      // Remaining 25 checkin is available (will expire on sweep)
      const lot = await tx.pointLot.findFirstOrThrow({ where: { sourceOperationId: c.operationId } })
      return { lotId: lot.id }
    })

    // Expire lot and run background sweep
    await prisma.pointLot.update({ where: { id: lotId }, data: { expiresAt: new Date(Date.now() - 10_000) } })
    const swept = await runCheckinExpiryBatch()
    expect(swept).toMatchObject({ usersProcessed: 1, lotsExpired: 1, pointsExpired: 25 })

    // Frozen points untouched!
    const afterSweep = await prisma.pointAccount.findUniqueOrThrow({ where: { userId: user.id } })
    expect(afterSweep.checkinBalance).toBe(0)
    expect(afterSweep.checkinFrozen).toBe(35)

    // Order 1 captures cleanly AFTER expiresAt
    const captured = await prisma.$transaction(tx =>
      captureInTx(tx, ctx(user.id, 't07-cap1', 'order', '1'), { reserveKey: 't07-res1' }),
    )
    expect(captured).toMatchObject({ amount: 100, checkinPoints: 20, generalPoints: 80, checkinFrozen: 15 })

    // Order 2 releases AFTER expiresAt -> 60 general restored + 15 checkin gets 7-day grace lot
    const released = await prisma.$transaction(tx =>
      releaseInTx(tx, ctx(user.id, 't07-rel2', 'order', '2'), { reserveKey: 't07-res2' }),
    )
    expect(released).toMatchObject({ amount: 75, checkinPoints: 15, generalPoints: 60, checkinBalance: 15, checkinFrozen: 0 })
    const graceLot = await prisma.pointLot.findFirstOrThrow({ where: { originLotId: lotId } })
    expect(graceLot).toMatchObject({ bucket: 'checkin', graceApplied: true, availablePoints: 15 })
    expect(await findWalletInvariantViolations()).toEqual([])
  })

  it('T05 & T06: replay of prior spend causes zero expiry side effects; concurrent expiry cron + spend do not deadlock or double-expire', async () => {
    const user = await createZeroUser('t05-t06')
    const future = new Date(Date.now() + 60_000)

    const { lotId } = await prisma.$transaction(async tx => {
      const c = await creditInTx(tx, ctx(user.id, 't05-ck', 'checkin', '1'), {
        amount: 50,
        origin: 'reward',
        bucket: 'checkin',
        expiresAt: future,
      })
      await creditInTx(tx, ctx(user.id, 't05-gen', 'recharge', '1'), { amount: 200, origin: 'recharge', bucket: 'general' })
      await spendInTx(tx, ctx(user.id, 't05-early-spend', 'order', '1'), { amount: 10, split: { checkin: 10, general: 0 } })
      const lot = await tx.pointLot.findFirstOrThrow({ where: { sourceOperationId: c.operationId } })
      return { lotId: lot.id }
    })

    // Now expire the check-in lot (40 points still sitting in availablePoints)
    await prisma.pointLot.update({ where: { id: lotId }, data: { expiresAt: new Date(Date.now() - 10_000) } })

    // Read-side lazy summary excludes the 40 expired points BEFORE sweep
    const summaryBefore = await getEffectiveWalletSummary(prisma, user.id)
    expect(summaryBefore).toMatchObject({
      generalBalance: 200,
      checkinBalance: 0,
      balance: 200,
      pendingExpiredPoints: 40,
    })

    // T06: Replay the earlier spend -> MUST return stored result without settling the expired lot!
    const replayed = await prisma.$transaction(tx =>
      spendInTx(tx, ctx(user.id, 't05-early-spend', 'order', '1'), { amount: 10, split: { checkin: 10, general: 0 } }),
    )
    expect(replayed?.replayed).toBe(true)
    const expireOpsAfterReplay = await prisma.walletOperation.count({ where: { userId: user.id, kind: 'expire' } })
    expect(expireOpsAfterReplay).toBe(0)

    // T05: Run expiry cron and a concurrent spend in parallel -> no deadlock, single expire op, exact conservation
    const [cronRes, spendRes] = await Promise.allSettled([
      runCheckinExpiryBatch(),
      prisma.$transaction(async tx => {
        const { balances } = await lockAndSettleAccountInTx(tx, user.id)
        expect(balances.checkinBalance).toBe(0)
        return spendInTx(tx, ctx(user.id, 't05-gen-spend', 'order', '2'), {
          amount: 50,
          split: { checkin: 0, general: 50 },
        })
      }),
    ])
    expect(cronRes.status).toBe('fulfilled')
    expect(spendRes.status).toBe('fulfilled')
    const expireOps = await prisma.walletOperation.findMany({ where: { userId: user.id, kind: 'expire' } })
    expect(expireOps).toHaveLength(1)
    expect(expireOps[0].amount).toBe(40)
    expect(await findWalletInvariantViolations()).toEqual([])
  })

  it('T12: uninitialized non-zero legacy account initializes exact dual-bucket projections on first lock', async () => {
    const { user } = await createTestUser(nextEmail('t12'), 'pass123', 'user', 0)
    // Simulate a legacy row where only balance/frozenBalance were written directly and walletInitializedAt is null
    await prisma.pointAccount.update({
      where: { userId: user.id },
      data: { balance: 300, frozenBalance: 50, generalBalance: 0, generalFrozen: 0, checkinBalance: 0, checkinFrozen: 0, walletInitializedAt: null },
    })

    // Read-side summary treats uninitialized balance as general
    const readBefore = await getEffectiveWalletSummary(prisma, user.id)
    expect(readBefore).toMatchObject({ balance: 300, frozenBalance: 50, generalBalance: 300, generalFrozen: 50, checkinBalance: 0 })

    // First wallet write initializes walletInitializedAt AND projections
    const credited = await prisma.$transaction(tx =>
      creditInTx(tx, ctx(user.id, 't12-ck', 'checkin', '1'), { amount: 25, origin: 'reward', bucket: 'checkin' }),
    )
    expect(credited).toMatchObject({
      balance: 325,
      frozenBalance: 50,
      generalBalance: 300,
      generalFrozen: 50,
      checkinBalance: 25,
      checkinFrozen: 0,
    })
    expect(await findWalletInvariantViolations()).toEqual([])

    // Integrity scan passes with zero open issues
    await runIntegrityBatch(true)
    const issues = await prisma.walletIntegrityIssue.findMany({ where: { userId: user.id, status: 'open' } })
    expect(issues).toEqual([])
  })

  it('T14: pre-upgrade WalletOperation requestHash replays cleanly and rejects mismatched bucket reuse', async () => {
    const user = await createZeroUser('t14')
    await prisma.$transaction(tx =>
      creditInTx(tx, ctx(user.id, 't14-seed', 'recharge', '1'), { amount: 200, origin: 'recharge', bucket: 'general' }),
    )

    // Pre-upgrade spend hash format (no `buckets` field)
    const opCtx = ctx(user.id, 't14-promo-1', 'promotion_campaign', '1', '推广活动扣款')
    const preUpgradeHash = createHash('sha256')
      .update(
        JSON.stringify({
          kind: 'spend',
          userId: user.id,
          source: ['promotion_campaign', '1'],
          reasonCode: 'promotion_campaign',
          params: { amount: 50, origins: null, partial: false },
        }),
      )
      .digest('hex')

    // Simulate a pre-upgrade WalletOperation already committed
    await prisma.walletOperation.create({
      data: {
        operationKey: opCtx.operationKey,
        kind: 'spend',
        userId: user.id,
        amount: 50,
        requestHash: preUpgradeHash,
        sourceKind: 'promotion_campaign',
        sourceId: '1',
        reasonCode: 'promotion_campaign',
        balanceAfter: 150,
        frozenAfter: 0,
      },
    })

    // Post-upgrade caller passing explicit `buckets: ['general']` replays cleanly
    const replayed = await prisma.$transaction(tx =>
      spendInTx(tx, opCtx, { amount: 50, buckets: ['general'] }),
    )
    expect(replayed).toMatchObject({ amount: 50, balance: 150, replayed: true })

    // Reusing the same key with `buckets: ['checkin']` MUST fail with 409 IDEMPOTENCY_KEY_REUSED
    await expect(
      prisma.$transaction(tx => spendInTx(tx, opCtx, { amount: 50, buckets: ['checkin'] })),
    ).rejects.toSatisfy((err: unknown) => err instanceof HttpError && err.code === 'IDEMPOTENCY_KEY_REUSED')
  })

  it('P0-02 & P0-R2-02: DB trigger mirrors legacy writes only on never-checkin accounts and blocks legacy writes whenever checkin balance/frozen/lot exists', async () => {
    const user = await createZeroUser('p002-trig')
    await prisma.$transaction(tx =>
      creditInTx(tx, ctx(user.id, 'p002-gen', 'recharge', '1'), { amount: 100, origin: 'recharge', bucket: 'general' }),
    )

    // 1. Pure general account (no checkinBalance, no checkinFrozen, no checkin PointLot):
    //    legacy single-bucket balance & frozenBalance writes mirror cleanly into general*.
    await prisma.$executeRaw`UPDATE "PointAccount" SET "balance" = "balance" + 50 WHERE "userId" = ${user.id}`
    const afterGeneralWrite = await prisma.pointAccount.findUniqueOrThrow({ where: { userId: user.id } })
    expect(afterGeneralWrite).toMatchObject({ balance: 150, generalBalance: 150, checkinBalance: 0 })

    await prisma.$executeRaw`UPDATE "PointAccount" SET "frozenBalance" = 20 WHERE "userId" = ${user.id}`
    const afterGeneralFreeze = await prisma.pointAccount.findUniqueOrThrow({ where: { userId: user.id } })
    expect(afterGeneralFreeze).toMatchObject({ frozenBalance: 20, generalFrozen: 20, checkinFrozen: 0 })

    // Re-align back to 100 / 0 before adding check-in points
    await prisma.$executeRaw`UPDATE "PointAccount" SET "balance" = 100, "frozenBalance" = 0 WHERE "userId" = ${user.id}`
    await prisma.$transaction(tx =>
      creditInTx(tx, ctx(user.id, 'p002-ck', 'checkin', '1'), { amount: 40, origin: 'reward', bucket: 'checkin' }),
    )

    // 2. Account has checkinBalance > 0: legacy balance & frozenBalance writes MUST fail closed
    await expect(
      prisma.$executeRaw`UPDATE "PointAccount" SET "balance" = "balance" - 10 WHERE "userId" = ${user.id}`,
    ).rejects.toThrow(/bucket balance mismatch|legacy writer/i)
    await expect(
      prisma.$executeRaw`UPDATE "PointAccount" SET "frozenBalance" = "frozenBalance" + 10 WHERE "userId" = ${user.id}`,
    ).rejects.toThrow(/bucket frozen mismatch|legacy writer/i)

    // 3. P0-R2-02: Freeze ALL 40 check-in points (checkinBalance = 0, checkinFrozen = 40):
    //    legacy write mutating ONLY `balance` MUST STILL fail closed!
    await prisma.$transaction(tx =>
      reserveInTx(tx, ctx(user.id, 'p002-ck-res', 'order', 'p002'), {
        amount: 40,
        split: { checkin: 40, general: 0 },
      }),
    )
    const frozenState = await prisma.pointAccount.findUniqueOrThrow({ where: { userId: user.id } })
    expect(frozenState).toMatchObject({ balance: 100, generalBalance: 100, checkinBalance: 0, frozenBalance: 40, checkinFrozen: 40 })
    await expect(
      prisma.$executeRaw`UPDATE "PointAccount" SET "balance" = "balance" + 10 WHERE "userId" = ${user.id}`,
    ).rejects.toThrow(/bucket balance mismatch|legacy writer/i)

    // 4. P0-R2-02: Capture all 40 check-in points (checkinBalance = 0, checkinFrozen = 0,
    //    yet historical checkin PointLot exists — old-writer refund scenario):
    //    legacy write mutating ONLY `balance` or `frozenBalance` MUST STILL fail closed!
    await prisma.$transaction(tx =>
      captureInTx(tx, ctx(user.id, 'p002-ck-cap', 'order', 'p002'), { reserveKey: 'p002-ck-res' }),
    )
    const zeroCheckinState = await prisma.pointAccount.findUniqueOrThrow({ where: { userId: user.id } })
    expect(zeroCheckinState).toMatchObject({ balance: 100, generalBalance: 100, checkinBalance: 0, frozenBalance: 0, checkinFrozen: 0 })
    await expect(
      prisma.$executeRaw`UPDATE "PointAccount" SET "balance" = "balance" + 20 WHERE "userId" = ${user.id}`,
    ).rejects.toThrow(/bucket balance mismatch|legacy writer/i)
    await expect(
      prisma.$executeRaw`UPDATE "PointAccount" SET "frozenBalance" = "frozenBalance" + 10 WHERE "userId" = ${user.id}`,
    ).rejects.toThrow(/bucket frozen mismatch|legacy writer/i)

    const unchanged = await prisma.pointAccount.findUniqueOrThrow({ where: { userId: user.id } })
    expect(unchanged).toMatchObject({ balance: 100, generalBalance: 100, checkinBalance: 0, frozenBalance: 0, checkinFrozen: 0 })
    expect(await findWalletInvariantViolations()).toEqual([])
  })

  it('P1-01 & T04: concurrent first-time grace refund AND post-commit replay return exact bucket totals and snapshots without double-counting', async () => {
    const user = await createZeroUser('p101-replay')
    const future = new Date(Date.now() + 60 * 60_000)

    await prisma.$transaction(async tx => {
      await creditInTx(tx, ctx(user.id, 'p101-gen', 'recharge', '1'), { amount: 100, origin: 'recharge', bucket: 'general' })
      await creditInTx(tx, ctx(user.id, 'p101-ck', 'checkin', '1'), { amount: 50, origin: 'reward', bucket: 'checkin', expiresAt: future })
    })

    // Mixed spend: 80 general + 20 checkin
    await prisma.$transaction(tx =>
      spendInTx(tx, ctx(user.id, 'p101-ord:spend', 'order', '101'), {
        amount: 100,
        split: { general: 80, checkin: 20 },
      }),
    )

    // Expire the check-in lot before refunding
    await prisma.pointLot.updateMany({
      where: { userId: user.id, bucket: 'checkin' },
      data: { expiresAt: new Date(Date.now() - 10_000) },
    })

    // True concurrent first-time grace refund race on the same key (before any refund has committed!)
    const firstRace = await Promise.all([
      prisma.$transaction(tx =>
        refundInTx(tx, ctx(user.id, 'p101-ord:refund', 'order', '101', '全额退款'), {
          originalKey: 'p101-ord:spend',
        }),
      ),
      prisma.$transaction(tx =>
        refundInTx(tx, ctx(user.id, 'p101-ord:refund', 'order', '101', '全额退款'), {
          originalKey: 'p101-ord:spend',
        }),
      ),
    ])
    const nonReplayed = firstRace.filter(r => !r.replayed)
    const replayedInRace = firstRace.filter(r => r.replayed)
    expect(nonReplayed).toHaveLength(1)
    expect(replayedInRace).toHaveLength(1)
    const first = nonReplayed[0]
    for (const res of firstRace) {
      expect(res).toMatchObject({
        operationId: first.operationId,
        amount: 100,
        generalPoints: 80,
        checkinPoints: 20,
        expiredPoints: 0,
        generalBalance: 100,
        checkinBalance: 20,
      })
    }
    const graceLots = await prisma.pointLot.findMany({ where: { userId: user.id, graceApplied: true } })
    expect(graceLots).toHaveLength(1)
    expect(graceLots[0].availablePoints).toBe(20)

    // Spend 15 general later so live balances diverge from refund-time snapshot
    await prisma.$transaction(tx =>
      spendInTx(tx, ctx(user.id, 'p101-later', 'order', '102'), {
        amount: 15,
        split: { general: 15, checkin: 0 },
      }),
    )

    // Replay same refund key concurrently -> MUST NOT double-count checkinPoints (20, NOT 40!) and MUST preserve snapshots!
    const concurrentReplays = await Promise.all([
      prisma.$transaction(tx =>
        refundInTx(tx, ctx(user.id, 'p101-ord:refund', 'order', '101', '全额退款'), {
          originalKey: 'p101-ord:spend',
        }),
      ),
      prisma.$transaction(tx =>
        refundInTx(tx, ctx(user.id, 'p101-ord:refund', 'order', '101', '全额退款'), {
          originalKey: 'p101-ord:spend',
        }),
      ),
    ])
    for (const rep of concurrentReplays) {
      expect(rep).toMatchObject({
        operationId: first.operationId,
        amount: 100,
        generalPoints: 80,
        checkinPoints: 20,
        expiredPoints: 0,
        generalBalance: 100,
        checkinBalance: 20,
        replayed: true,
      })
    }
    expect(await findWalletInvariantViolations()).toEqual([])
  })

  it('P1-07 & P2-R2-04: poison account is isolated with sanitized errorCode/incidentId (no raw error text) and never blocks higher userIds', async () => {
    resetCheckinExpirySweepCursorForTests()
    const poison = await createZeroUser('p107-poison')
    const healthy = await createZeroUser('p107-healthy')
    expect(poison.id).toBeLessThan(healthy.id)

    const future = new Date(Date.now() + 60 * 60_000)
    await prisma.$transaction(async tx => {
      await creditInTx(tx, ctx(poison.id, 'p107-p-ck', 'checkin', '1'), { amount: 50, origin: 'reward', bucket: 'checkin', expiresAt: future })
      await creditInTx(tx, ctx(healthy.id, 'p107-h-ck', 'checkin', '2'), { amount: 30, origin: 'reward', bucket: 'checkin', expiresAt: future })
    })

    // Corrupt poison user's lot so lot.availablePoints (100) > PointAccount.checkinBalance (50) -> expiry settlement throws
    await prisma.pointLot.updateMany({
      where: { userId: poison.id, bucket: 'checkin' },
      data: { issuedPoints: 100, availablePoints: 100, expiresAt: new Date(Date.now() - 10_000) },
    })
    await prisma.pointLot.updateMany({
      where: { userId: healthy.id, bucket: 'checkin' },
      data: { expiresAt: new Date(Date.now() - 10_000) },
    })

    const batch = await runCheckinExpiryBatch({ batchSize: 10 })
    expect(batch.failedUsers).toHaveLength(1)
    expect(batch.failedUsers[0]).toEqual({
      userId: poison.id,
      errorCode: expect.stringMatching(/^[A-Z0-9_]+$/),
      incidentId: expect.any(String),
    })
    // P2-R2-04: never expose raw Error.message / SQL text in failedUsers
    expect('error' in batch.failedUsers[0]).toBe(false)
    expect(batch.usersProcessed).toBe(1)
    expect(batch.lotsExpired).toBe(1)
    expect(batch.pointsExpired).toBe(30)

    const healthyAcct = await prisma.pointAccount.findUniqueOrThrow({ where: { userId: healthy.id } })
    expect(healthyAcct).toMatchObject({ balance: 0, checkinBalance: 0 })
  })

  it('P2-R2-01: resumable cross-tick cursor advances past >maxScanned persistent poison accounts without starving healthy users', async () => {
    resetCheckinExpirySweepCursorForTests()
    const u1 = await createZeroUser('p2r2-poison-1')
    const u2 = await createZeroUser('p2r2-poison-2')
    const u3 = await createZeroUser('p2r2-poison-3')
    const u4 = await createZeroUser('p2r2-healthy-4')
    expect(u1.id).toBeLessThan(u2.id)
    expect(u2.id).toBeLessThan(u3.id)
    expect(u3.id).toBeLessThan(u4.id)

    const future = new Date(Date.now() + 60 * 60_000)
    await prisma.$transaction(async tx => {
      for (const [idx, u] of [u1, u2, u3].entries()) {
        await creditInTx(tx, ctx(u.id, `p2r2-p-${idx}`, 'checkin', idx), { amount: 50, origin: 'reward', bucket: 'checkin', expiresAt: future })
      }
      await creditInTx(tx, ctx(u4.id, 'p2r2-h-4', 'checkin', '4'), { amount: 35, origin: 'reward', bucket: 'checkin', expiresAt: future })
    })

    // Corrupt u1..u3 so they fail persistently; expire all 4 users
    await prisma.pointLot.updateMany({
      where: { userId: { in: [u1.id, u2.id, u3.id] }, bucket: 'checkin' },
      data: { issuedPoints: 100, availablePoints: 100, expiresAt: new Date(Date.now() - 10_000) },
    })
    await prisma.pointLot.updateMany({
      where: { userId: u4.id, bucket: 'checkin' },
      data: { expiresAt: new Date(Date.now() - 10_000) },
    })

    // Tick 1 with batchSize=1 (maxScanned=3): hits u1..u3 poisons and persists cursor at u3.id
    const tick1 = await runCheckinExpiryBatch({ batchSize: 1 })
    expect(tick1.usersProcessed).toBe(0)
    expect(tick1.failedUsers.map(f => f.userId)).toEqual([u1.id, u2.id, u3.id])
    expect(tick1.nextCursorUserId).toBe(u3.id)
    expect(tick1.hasMore).toBe(true)

    // Tick 2 resumes after u3.id and settles u4 immediately (no starvation!)
    const tick2 = await runCheckinExpiryBatch({ batchSize: 1 })
    expect(tick2.usersProcessed).toBe(1)
    expect(tick2.lotsExpired).toBe(1)
    expect(tick2.pointsExpired).toBe(35)
    expect(tick2.failedUsers).toEqual([])
    expect(tick2.nextCursorUserId).toBe(0) // wrapped cleanly at tail

    const u4Acct = await prisma.pointAccount.findUniqueOrThrow({ where: { userId: u4.id } })
    expect(u4Acct).toMatchObject({ balance: 0, checkinBalance: 0 })
  })
})
