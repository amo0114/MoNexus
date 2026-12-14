import { describe, expect, it } from 'vitest'
import { prisma } from '../lib/prisma.js'
import {
  captureInTx,
  creditInTx,
  findWalletInvariantViolations,
  refundInTx,
  releaseInTx,
} from '../modules/wallet/index.js'
import {
  buildCheckinPointsSplitAudit,
  formatAuditReportMarkdown,
} from '../scripts/auditCheckinPointsSplit.js'
import { runCheckinPointsSplitMigration } from '../scripts/migrateCheckinPointsSplit.js'
import { createTestUser } from './helpers.js'

let seq = 0
function nextEmail(tag: string) {
  seq += 1
  return `${tag}-${seq}@migration.test`
}

async function initLegacyUser(tag: string, balance: number, frozenBalance = 0) {
  const { user } = await createTestUser(nextEmail(tag), 'pass123', 'user', 0)
  // Delete fixture PointLog so pre-wallet logs are controlled cleanly by each case
  await prisma.pointLog.deleteMany({ where: { userId: user.id } })
  await prisma.pointAccount.update({
    where: { userId: user.id },
    data: {
      balance,
      frozenBalance,
      generalBalance: 0,
      generalFrozen: 0,
      checkinBalance: 0,
      checkinFrozen: 0,
      walletInitializedAt: null,
    },
  })
  return user
}

async function triggerLegacyInit(userId: number) {
  await prisma.$transaction(tx =>
    creditInTx(
      tx,
      {
        operationKey: `init-trigger:${userId}`,
        userId,
        source: { kind: 'test', id: userId },
        reasonCode: 'init',
        log: { reason: 'init' },
      },
      { amount: 0, origin: 'reward' },
    ),
  )
}

describe('Stock check-in points audit & idempotent migration (T10, T11)', () => {
  it('audits exact, estimated, unproven, and legacy_refund accounts accurately and executes idempotently with full conservation (T10, T11)', async () => {
    const past = new Date(Date.now() - 60_000)

    // User 1: Post-2026-11-10 exact checkin lot that defaulted to bucket='general' during schema migration
    const { user: uExact } = await createTestUser(nextEmail('exact'), 'pass123', 'user', 0)
    await prisma.$transaction(tx =>
      creditInTx(
        tx,
        {
          operationKey: `checkin:${uExact.id}:2026-12-01`,
          userId: uExact.id,
          source: { kind: 'checkin', id: `${uExact.id}:2026-12-01` },
          reasonCode: 'checkin_daily',
          log: { reason: '每日打卡签到', growthEligible: true },
        },
        // Pre-upgrade checkin lot landed in 'general' bucket with no expiresAt
        { amount: 120, origin: 'reward', bucket: 'general' },
      ),
    )

    // User 2: Legacy account with admin adjustment (500) + register reward (100), 0 checkin -> MUST preserve all 600 in general!
    const uGeneralOnly = await initLegacyUser('gen-only', 600, 0)
    await prisma.pointLog.createMany({
      data: [
        { userId: uGeneralOnly.id, type: 'in', amount: 500, balanceAfter: 500, reason: '后台调整: 补偿', createdAt: past },
        { userId: uGeneralOnly.id, type: 'in', amount: 100, balanceAfter: 600, reason: '注册奖励', createdAt: past },
      ],
    })
    await triggerLegacyInit(uGeneralOnly.id)

    // User 3 (T10): Legacy account with available=400, frozen=100; settlement_in=100, checkin_in=180, unproven=120
    // Expected: preservedGeneral=100, checkinSplit=180 (bounded by provableCheckinEarned!), unprovenRetained=120, frozen=100 untouched!
    const uMixedLegacy = await initLegacyUser('mixed-legacy', 400, 100)
    await prisma.pointLog.createMany({
      data: [
        { userId: uMixedLegacy.id, type: 'settlement_in', amount: 100, balanceAfter: 100, reason: '商家结算', createdAt: past },
        { userId: uMixedLegacy.id, type: 'in', amount: 180, balanceAfter: 280, reason: '每日打卡签到', createdAt: past },
        { userId: uMixedLegacy.id, type: 'in', amount: 220, balanceAfter: 500, reason: '历史导入活动', createdAt: past },
      ],
    })
    await triggerLegacyInit(uMixedLegacy.id)

    // User 4: Account with a `legacy_refund` lot (originKind='legacy_unknown' but kind='legacy_refund') -> MUST NOT be split!
    const { user: uLegacyRefund } = await createTestUser(nextEmail('leg-ref'), 'pass123', 'user', 0)
    await prisma.$transaction(tx =>
      refundInTx(
        tx,
        {
          operationKey: `order:8888:refund`,
          userId: uLegacyRefund.id,
          source: { kind: 'order', id: 8888 },
          reasonCode: 'order_refund',
          log: { reason: '历史订单退款' },
        },
        { originalKey: 'order:8888:spend', legacyAmount: 250 },
      ),
    )

    // 1. Dry-run audit check
    const audit = await buildCheckinPointsSplitAudit(prisma)
    expect(audit.summary).toMatchObject({
      exactCheckinAccounts: 1,
      exactCheckinLots: 1,
      exactCheckinAvailablePoints: 120,
      estimatedSplitAccounts: 1,
      estimatedSplitPoints: 180,
      unprovenLegacyAccounts: 1,
      unprovenLegacyPoints: 120,
      legacyFrozenLotsUntouched: 1,
      legacyFrozenPointsUntouched: 100,
      preExistingViolations: 0,
    })
    const md = formatAuditReportMarkdown(audit)
    expect(md).toContain('精确拆分')
    expect(md).toContain('估算拆分')
    expect(md).toContain('无法追溯余额')

    // Dry-run migration mutates nothing
    const dryRes = await runCheckinPointsSplitMigration(prisma, { dryRun: true })
    expect(dryRes.mode).toBe('dry-run')
    expect(dryRes.applied.exactCheckinUsers).toBe(0)
    expect(dryRes.applied.legacySplitUsers).toBe(0)
    expect(dryRes.conservation.ok).toBe(true)

    // 2. Partial apply (simulate interruption with limitUsers: 1), then full resume apply (T11)
    const partial = await runCheckinPointsSplitMigration(prisma, { dryRun: false, limitUsers: 1 })
    expect(partial.conservation.ok).toBe(true)

    const resumed = await runCheckinPointsSplitMigration(prisma, { dryRun: false })
    expect(resumed.conservation.ok).toBe(true)

    // 3. Re-running full apply a second time is a pure no-op (T11)
    const secondRun = await runCheckinPointsSplitMigration(prisma, { dryRun: false })
    expect(secondRun.applied.exactCheckinUsers).toBe(0)
    expect(secondRun.applied.legacySplitUsers).toBe(0)
    expect(secondRun.conservation.ok).toBe(true)

    // Verify per-user post-migration balances
    const aExact = await prisma.pointAccount.findUniqueOrThrow({ where: { userId: uExact.id } })
    expect(aExact).toMatchObject({ balance: 120, generalBalance: 0, checkinBalance: 120 })
    const exactLot = await prisma.pointLot.findFirstOrThrow({ where: { userId: uExact.id } })
    expect(exactLot).toMatchObject({ bucket: 'checkin', expiresAt: null })

    const aGenOnly = await prisma.pointAccount.findUniqueOrThrow({ where: { userId: uGeneralOnly.id } })
    expect(aGenOnly).toMatchObject({ balance: 600, generalBalance: 600, checkinBalance: 0 })

    const aMixed = await prisma.pointAccount.findUniqueOrThrow({ where: { userId: uMixedLegacy.id } })
    expect(aMixed).toMatchObject({
      balance: 400,
      frozenBalance: 100,
      generalBalance: 220, // 100 preserved + 120 unproven retained conservatively
      generalFrozen: 100,
      checkinBalance: 180,
      checkinFrozen: 0,
    })
    const newCkLot = await prisma.pointLot.findFirstOrThrow({ where: { userId: uMixedLegacy.id, bucket: 'checkin' } })
    expect(newCkLot).toMatchObject({ originKind: 'legacy_unknown', availablePoints: 180, expiresAt: null })

    const aLegRef = await prisma.pointAccount.findUniqueOrThrow({ where: { userId: uLegacyRefund.id } })
    expect(aLegRef).toMatchObject({ balance: 250, generalBalance: 250, checkinBalance: 0 })

    // T10: Verify legacyOnly capture & release on uMixedLegacy's untouched frozenPoints (100 = 60 captured + 40 released)!
    await prisma.$transaction(async tx => {
      await captureInTx(
        tx,
        {
          operationKey: `legacy-ord-1:capture`,
          userId: uMixedLegacy.id,
          source: { kind: 'order', id: 'legacy-1' },
          reasonCode: 'order_capture',
          log: { reason: '旧单捕获' },
        },
        { reserveKey: 'legacy-ord-1:reserve', legacyAmount: 60 },
      )
      await releaseInTx(
        tx,
        {
          operationKey: `legacy-ord-2:release`,
          userId: uMixedLegacy.id,
          source: { kind: 'order', id: 'legacy-2' },
          reasonCode: 'order_release',
          log: { reason: '旧单释放' },
        },
        { reserveKey: 'legacy-ord-2:reserve', legacyAmount: 40 },
      )
    })
    const afterLegacySettle = await prisma.pointAccount.findUniqueOrThrow({ where: { userId: uMixedLegacy.id } })
    expect(afterLegacySettle).toMatchObject({
      balance: 440,
      frozenBalance: 0,
      generalBalance: 260,
      generalFrozen: 0,
      checkinBalance: 180,
      checkinFrozen: 0,
    })
    expect(await findWalletInvariantViolations()).toEqual([])
  })
})
