import { describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { prisma } from '../lib/prisma.js'
import { businessDateString } from '../lib/businessTime.js'
import {
  captureInTx,
  creditInTx,
  findWalletInvariantViolations,
  refundInTx,
  releaseInTx,
  reserveInTx,
  spendInTx,
} from '../modules/wallet/index.js'
import {
  buildCheckinPointsSplitAudit,
  classifyPreWalletInLog,
  formatAuditReportMarkdown,
  type PreWalletLogEvidence,
} from '../scripts/auditCheckinPointsSplit.js'
import {
  parseMigrationCliArgs,
  runCheckinPointsSplitMigration,
} from '../scripts/migrateCheckinPointsSplit.js'
import { createTestUser } from './helpers.js'

let seq = 0
function nextEmail(tag: string) {
  seq += 1
  return `${tag}-${seq}@migration.test`
}

function emptyEvidence(overrides: Partial<PreWalletLogEvidence> = {}): PreWalletLogEvidence {
  return {
    rechargePointLogIds: overrides.rechargePointLogIds ?? new Set<number>(),
    preInitDailyDates: overrides.preInitDailyDates ?? new Set<string>(),
    preInitClaimedRewardsByLogId: overrides.preInitClaimedRewardsByLogId ?? new Map(),
    preInitUnlinkedClaimedRewards: overrides.preInitUnlinkedClaimedRewards ?? [],
  }
}

async function seedPricePolicy() {
  return prisma.rechargePricePolicy.create({
    data: {
      code: `rp-mig-${randomUUID()}`,
      version: 1,
      currency: 'CNY',
      currencyScale: 2,
      pointsNumerator: 1n,
      pointsDenominator: 1n,
      roundingMode: 'HALF_EVEN',
      minAmountMinor: 100n,
      maxAmountMinor: 100_000n,
      amountStepMinor: 100n,
      dailyLimitMinor: 200_000n,
      monthlyLimitMinor: 1_000_000n,
      limitTimeZone: 'Asia/Shanghai',
      status: 'active',
      effectiveAt: new Date(),
    },
  })
}

async function seedLegacyRechargeCredit(opts: {
  userId: number
  policyId: string
  points: number
  createdAt: Date
  adminSandbox?: boolean
  withReversal?: boolean
}) {
  const orderId = randomUUID()
  const quoteId = randomUUID()
  const intentId = randomUUID()
  const attemptId = randomUUID()
  const creditId = randomUUID()
  const pts = BigInt(opts.points)

  await prisma.rechargeQuote.create({
    data: {
      id: quoteId,
      userId: opts.userId,
      pricePolicyId: opts.policyId,
      currency: 'CNY',
      amountMinor: pts,
      basePoints: pts,
      bonusPoints: 0n,
      totalPoints: pts,
      amountSource: 'custom',
      provider: 'simulator',
      paymentMethod: 'redirect',
      providerAccountKey: 'default',
      capabilityVersion: 'v1',
      capabilityDigest: 'test',
      effectiveMinAmountMinor: 100n,
      effectiveMaxAmountMinor: 100_000n,
      expiresAt: new Date(Date.now() + 3600_000),
    },
  })

  await prisma.rechargeOrder.create({
    data: {
      id: orderId,
      userId: opts.userId,
      quoteId,
      pricePolicyId: opts.policyId,
      pricePolicyCode: 'rp-mig-test',
      pricePolicyVersion: 1,
      currency: 'CNY',
      currencyScale: 2,
      amountMinor: pts,
      basePoints: pts,
      bonusPoints: 0n,
      totalPoints: pts,
      amountSource: 'custom',
      adminSandbox: opts.adminSandbox ?? false,
      provider: 'simulator',
      paymentMethod: 'redirect',
      providerAccountKey: 'default',
      capabilityVersion: 'v1',
      capabilityDigest: 'test',
      effectiveMinAmountMinor: 100n,
      effectiveMaxAmountMinor: 100_000n,
      disclosureVersion: 'v1',
      pointsNumerator: 1n,
      pointsDenominator: 1n,
      roundingMode: 'HALF_EVEN',
      status: opts.withReversal ? 'refunded' : 'credited',
      creditedAt: opts.createdAt,
      expiresAt: new Date(Date.now() + 3600_000),
    },
  })

  await prisma.paymentIntent.create({
    data: {
      id: intentId,
      rechargeOrderId: orderId,
      status: 'succeeded',
      currency: 'CNY',
      amountMinor: pts,
      expiresAt: new Date(Date.now() + 3600_000),
    },
  })

  const creditLog = await prisma.pointLog.create({
    data: {
      userId: opts.userId,
      type: 'in',
      amount: opts.points,
      balanceAfter: opts.points,
      reason: opts.adminSandbox ? '管理员沙箱充值入账' : '充值入账',
      createdAt: opts.createdAt,
    },
  })

  await prisma.rechargeCredit.create({
    data: {
      id: creditId,
      rechargeOrderId: orderId,
      paymentIntentId: intentId,
      userId: opts.userId,
      points: pts,
      adminSandbox: opts.adminSandbox ?? false,
      balanceBefore: 0,
      balanceAfter: opts.points,
      businessEventKey: `mig-test:credit:${randomUUID()}`,
      pointLogId: creditLog.id,
      createdAt: opts.createdAt,
      reversedAt: opts.withReversal ? opts.createdAt : null,
    },
  })

  if (opts.withReversal) {
    await prisma.paymentAttempt.create({
      data: {
        id: attemptId,
        paymentIntentId: intentId,
        provider: 'simulator',
        providerAccountKey: 'default',
        method: 'redirect',
        status: 'succeeded',
        requestIdempotencyKey: randomUUID(),
        actionType: 'redirect',
        expectedProviderAmountMinor: pts,
      },
    })
    const refundId = randomUUID()
    await prisma.rechargeRefund.create({
      data: {
        id: refundId,
        rechargeOrderId: orderId,
        paymentAttemptId: attemptId,
        requestIdempotencyKey: randomUUID(),
        amountMinor: pts,
        pointsToReverse: pts,
        status: 'succeeded',
        reasonCode: 'user_requested',
        createdByUserId: opts.userId,
        createdAt: opts.createdAt,
        updatedAt: opts.createdAt,
      },
    })
    const revLog = await prisma.pointLog.create({
      data: {
        userId: opts.userId,
        type: 'out',
        amount: -opts.points,
        balanceAfter: 0,
        reason: '充值退款',
        createdAt: opts.createdAt,
      },
    })
    await prisma.rechargeReversal.create({
      data: {
        rechargeRefundId: refundId,
        rechargeCreditId: creditId,
        userId: opts.userId,
        points: pts,
        balanceBefore: opts.points,
        balanceAfter: 0,
        businessEventKey: `mig-test:reversal:${randomUUID()}`,
        pointLogId: revLog.id,
        createdAt: opts.createdAt,
      },
    })
  }
}

async function initLegacyUser(tag: string, balance: number, frozenBalance = 0) {
  const { user } = await createTestUser(nextEmail(tag), 'pass123', 'user', 0)
  await prisma.pointLog.deleteMany({ where: { userId: user.id } })
  await prisma.pointAccount.update({
    where: { userId: user.id },
    data: {
      balance,
      frozenBalance,
      generalBalance: balance,
      generalFrozen: frozenBalance,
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

describe('Stock check-in points audit & idempotent migration (T10, T11, P0-01, P0-R2-01, P1-02, P1-06, P1-R2-01..02, P2-02, P2-R2-03)', () => {
  it('P0-01, P0-R2-01, P1-R2-02 & P2-02: classifies recharge-linked, admin-keyword, exact-day daily, and reward-backed logs strictly and validates CLI args', () => {
    const dayDate = new Date('2026-10-15T04:00:00.000Z') // 2026-10-15 12:00 Asia/Shanghai
    const dayStr = businessDateString(dayDate)

    // P0-R2-01: Any RechargeCredit-linked PointLog (including sandbox/admin-prefixed) is deduplicated as recharge_linked
    expect(
      classifyPreWalletInLog(
        { id: 10, amount: 100, reason: '充值入账', createdAt: dayDate },
        emptyEvidence({ rechargePointLogIds: new Set([10]) }),
      ),
    ).toBe('recharge_linked')
    expect(
      classifyPreWalletInLog(
        { id: 11, amount: 100, reason: '管理员沙箱充值入账', createdAt: dayDate },
        emptyEvidence({ rechargePointLogIds: new Set([11]) }),
      ),
    ).toBe('recharge_linked')

    // Admin adjustment mentioning check-in keywords MUST stay general even with matching check-in evidence
    expect(
      classifyPreWalletInLog(
        { id: 1, amount: 100, reason: '后台调整: 签到活动补偿', createdAt: dayDate },
        emptyEvidence({ preInitDailyDates: new Set([dayStr]) }),
      ),
    ).toBe('general')
    expect(
      classifyPreWalletInLog(
        { id: 2, amount: 50, reason: '后台调整: 连签 7 天补发', createdAt: dayDate },
        emptyEvidence({ preInitDailyDates: new Set([dayStr]) }),
      ),
    ).toBe('general')
    expect(
      classifyPreWalletInLog(
        { id: 3, amount: 30, reason: '邀请签到活动奖励', createdAt: dayDate },
        emptyEvidence({ preInitDailyDates: new Set([dayStr]) }),
      ),
    ).toBe('general')
    expect(
      classifyPreWalletInLog(
        { id: 4, amount: 20, reason: '新用户注册奖励', createdAt: dayDate },
        emptyEvidence({ preInitDailyDates: new Set([dayStr]) }),
      ),
    ).toBe('general')

    // Exact daily templates require matching pre-init Shanghai day and consume it once
    const dailyEv = emptyEvidence({ preInitDailyDates: new Set([dayStr]) })
    expect(classifyPreWalletInLog({ id: 20, amount: 10, reason: '每日打卡签到', createdAt: dayDate }, emptyEvidence())).toBe('unknown')
    expect(classifyPreWalletInLog({ id: 21, amount: 10, reason: '每日打卡签到', createdAt: dayDate }, dailyEv)).toBe('checkin')
    // Second daily log on the SAME day cannot reuse the already-consumed CheckinRecord
    expect(classifyPreWalletInLog({ id: 22, amount: 10, reason: '每日打卡签到 (tier:gold +5)', createdAt: dayDate }, dailyEv)).toBe('unknown')

    // P1-R2-02: Bare CheckinRecord NEVER corroborates streak/monthly reward logs
    expect(
      classifyPreWalletInLog(
        { id: 30, amount: 50, reason: '连签 7 天奖励', createdAt: dayDate },
        emptyEvidence({ preInitDailyDates: new Set([dayStr]) }),
      ),
    ).toBe('unknown')
    expect(
      classifyPreWalletInLog(
        { id: 31, amount: 100, reason: '2026-10 月度全勤奖励', createdAt: dayDate },
        emptyEvidence({ preInitDailyDates: new Set([dayStr]) }),
      ),
    ).toBe('unknown')

    // Linked or unlinked pre-init claimed CheckinReward corroborates exact streak/monthly reward once
    const linkedEv = emptyEvidence({
      preInitClaimedRewardsByLogId: new Map([
        [32, { id: 1, kind: 'streak', milestone: 7, periodKey: '2026-10-09', amount: 50, pointLogId: 32 }],
      ]),
      preInitUnlinkedClaimedRewards: [
        { id: 2, kind: 'monthly', milestone: 31, periodKey: '2026-10', amount: 100, pointLogId: null },
      ],
    })
    expect(classifyPreWalletInLog({ id: 32, amount: 50, reason: '连签 7 天奖励', createdAt: dayDate }, linkedEv)).toBe('checkin')
    expect(classifyPreWalletInLog({ id: 33, amount: 100, reason: '2026-10 月度全勤奖励', createdAt: dayDate }, linkedEv)).toBe('checkin')
    // Duplicate unlinked monthly log has no remaining reward evidence -> unknown
    expect(classifyPreWalletInLog({ id: 34, amount: 100, reason: '2026-10 月度全勤奖励', createdAt: dayDate }, linkedEv)).toBe('unknown')

    // Free text without known prefix is unknown -> conservatively retained in general
    expect(
      classifyPreWalletInLog(
        { id: 40, amount: 25, reason: '运营活动赠送签到券', createdAt: dayDate },
        emptyEvidence({ preInitDailyDates: new Set([dayStr]) }),
      ),
    ).toBe('unknown')

    // P2-02 CLI parser rejects mutually exclusive or malformed arguments
    expect(parseMigrationCliArgs([])).toEqual({ dryRun: true })
    expect(parseMigrationCliArgs(['--dry-run'])).toEqual({ dryRun: true })
    expect(parseMigrationCliArgs(['--apply', '--limit=5', '--output=/tmp/r.json'])).toEqual({
      dryRun: false,
      limitUsers: 5,
      outputPath: '/tmp/r.json',
    })
    expect(() => parseMigrationCliArgs(['--dry-run', '--apply'])).toThrow(/Cannot pass both/)
    expect(() => parseMigrationCliArgs(['--apply', '--limit=0'])).toThrow(/Invalid --limit/)
    expect(() => parseMigrationCliArgs(['--apply', '--limit=abc'])).toThrow(/Invalid --limit/)
    expect(() => parseMigrationCliArgs(['--bogus'])).toThrow(/Unknown CLI argument/)
  })

  it('audits exact, estimated, admin-keyword, frozen-checkin, unproven, and legacy_refund accounts accurately and executes idempotently (T10, T11, P0-01, P1-02, P2-02)', async () => {
    const past = new Date(Date.now() - 60_000)
    const pastDay = businessDateString(past)

    // User 1: Post-2026-11-10 unfrozen check-in lot that defaulted to bucket='general'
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
        { amount: 120, origin: 'reward', bucket: 'general' },
      ),
    )

    // User 2 (P0-01): Legacy account whose ONLY credit is admin adjustment mentioning "签到" (0 checkin records) -> MUST stay 100% general!
    const uAdminKeyword = await initLegacyUser('admin-kw', 600, 0)
    await prisma.pointLog.createMany({
      data: [
        { userId: uAdminKeyword.id, type: 'in', amount: 500, balanceAfter: 500, reason: '后台调整: 签到活动补偿', createdAt: past },
        { userId: uAdminKeyword.id, type: 'in', amount: 100, balanceAfter: 600, reason: '注册奖励', createdAt: past },
      ],
    })
    await triggerLegacyInit(uAdminKeyword.id)

    // User 3 (T10): Legacy account with available=400, frozen=100; settlement_in=100, corroborated checkin_in=180, unproven=120
    const uMixedLegacy = await initLegacyUser('mixed-legacy', 400, 100)
    await prisma.checkinRecord.create({
      data: { userId: uMixedLegacy.id, date: pastDay, source: 'web', createdAt: past },
    })
    await prisma.pointLog.createMany({
      data: [
        { userId: uMixedLegacy.id, type: 'settlement_in', amount: 100, balanceAfter: 100, reason: '商家结算', createdAt: past },
        { userId: uMixedLegacy.id, type: 'in', amount: 180, balanceAfter: 280, reason: '每日打卡签到', createdAt: past },
        { userId: uMixedLegacy.id, type: 'in', amount: 220, balanceAfter: 500, reason: '历史导入活动', createdAt: past },
      ],
    })
    await triggerLegacyInit(uMixedLegacy.id)

    // User 4: Account with a `legacy_refund` lot -> MUST NOT be split!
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

    // User 5 (P1-02): Post-2026-11-10 check-in lot with frozenPoints > 0 -> MUST be skipped while frozen, migrated after release!
    const { user: uFrozenCheckin } = await createTestUser(nextEmail('frozen-ck'), 'pass123', 'user', 0)
    await prisma.$transaction(async tx => {
      await creditInTx(
        tx,
        {
          operationKey: `checkin:${uFrozenCheckin.id}:2026-12-02`,
          userId: uFrozenCheckin.id,
          source: { kind: 'checkin', id: `${uFrozenCheckin.id}:2026-12-02` },
          reasonCode: 'checkin_daily',
          log: { reason: '每日打卡签到', growthEligible: true },
        },
        { amount: 90, origin: 'reward', bucket: 'general' },
      )
      await reserveInTx(
        tx,
        {
          operationKey: `order:7777:reserve`,
          userId: uFrozenCheckin.id,
          source: { kind: 'order', id: 7777 },
          reasonCode: 'order_reserve',
          log: { reason: '人工订单冻结' },
        },
        { amount: 40, buckets: ['general'] },
      )
    })

    // 1. Dry-run audit check
    const audit = await buildCheckinPointsSplitAudit(prisma)
    expect(audit.summary).toMatchObject({
      exactCheckinAccounts: 1,
      exactCheckinLots: 1,
      exactCheckinAvailablePoints: 120,
      skippedFrozenCheckinLots: 1,
      skippedFrozenCheckinFrozenPoints: 40,
      estimatedSplitAccounts: 1,
      estimatedSplitPoints: 180,
      unprovenLegacyAccounts: 1,
      unprovenLegacyPoints: 120,
      legacyFrozenLotsUntouched: 1,
      legacyFrozenPointsUntouched: 100,
      preExistingViolations: 0,
    })
    const adminPlan = audit.legacyPlans.find(p => p.userId === uAdminKeyword.id)
    expect(adminPlan).toMatchObject({
      knownGeneralGrants: 600,
      provableCheckinEarned: 0,
      checkinSplitAmount: 0,
    })

    const md = formatAuditReportMarkdown(audit)
    expect(md).toContain('精确归类')
    expect(md).toContain('跳过冻结中的签到批次')
    expect(md).toContain('估算拆分')
    expect(md).toContain('证据不足保守保留通用桶')

    // Dry-run mutates nothing
    const dryRes = await runCheckinPointsSplitMigration(prisma, { dryRun: true })
    expect(dryRes.mode).toBe('dry-run')
    expect(dryRes.applied.exactCheckinUsers).toBe(0)
    expect(dryRes.applied.legacySplitUsers).toBe(0)
    expect(dryRes.conservation.ok).toBe(true)

    // 2. P2-02: Unified `limitUsers: 1` MUST process ONLY 1 unique user across exact + legacy (NOT 2!)
    const partial = await runCheckinPointsSplitMigration(prisma, { dryRun: false, limitUsers: 1 })
    expect(partial.conservation.ok).toBe(true)
    expect(partial.applied.exactCheckinUsers + partial.applied.legacySplitUsers).toBe(1)

    // Resume full apply (T11) -> picks up the remaining 1 user cleanly
    const resumed = await runCheckinPointsSplitMigration(prisma, { dryRun: false })
    expect(resumed.conservation.ok).toBe(true)
    expect(resumed.applied.exactCheckinUsers + resumed.applied.legacySplitUsers).toBe(1)

    // 3. Re-running full apply a third time is a pure no-op (T11)
    const thirdRun = await runCheckinPointsSplitMigration(prisma, { dryRun: false })
    expect(thirdRun.applied.exactCheckinUsers).toBe(0)
    expect(thirdRun.applied.legacySplitUsers).toBe(0)
    expect(thirdRun.conservation.ok).toBe(true)

    // Verify per-user post-migration balances
    const aExact = await prisma.pointAccount.findUniqueOrThrow({ where: { userId: uExact.id } })
    expect(aExact).toMatchObject({ balance: 120, generalBalance: 0, checkinBalance: 120 })
    const exactChildLot = await prisma.pointLot.findFirstOrThrow({ where: { userId: uExact.id, bucket: 'checkin' } })
    expect(exactChildLot).toMatchObject({ bucket: 'checkin', availablePoints: 120, expiresAt: null })
    expect(exactChildLot.originLotId).not.toBeNull()

    const aAdmin = await prisma.pointAccount.findUniqueOrThrow({ where: { userId: uAdminKeyword.id } })
    expect(aAdmin).toMatchObject({ balance: 600, generalBalance: 600, checkinBalance: 0 })

    const aMixed = await prisma.pointAccount.findUniqueOrThrow({ where: { userId: uMixedLegacy.id } })
    expect(aMixed).toMatchObject({
      balance: 400,
      frozenBalance: 100,
      generalBalance: 220,
      generalFrozen: 100,
      checkinBalance: 180,
      checkinFrozen: 0,
    })

    const aLegRef = await prisma.pointAccount.findUniqueOrThrow({ where: { userId: uLegacyRefund.id } })
    expect(aLegRef).toMatchObject({ balance: 250, generalBalance: 250, checkinBalance: 0 })

    // P1-02: Frozen post-11-10 check-in lot stayed completely untouched while frozen!
    const aFrozenCkBefore = await prisma.pointAccount.findUniqueOrThrow({ where: { userId: uFrozenCheckin.id } })
    expect(aFrozenCkBefore).toMatchObject({
      balance: 50,
      frozenBalance: 40,
      generalBalance: 50,
      generalFrozen: 40,
      checkinBalance: 0,
      checkinFrozen: 0,
    })

    // Once the order releases (frozenPoints -> 0), re-running migration migrates all 90 into no-expiry checkin lot!
    await prisma.$transaction(tx =>
      releaseInTx(
        tx,
        {
          operationKey: `order:7777:release`,
          userId: uFrozenCheckin.id,
          source: { kind: 'order', id: 7777 },
          reasonCode: 'order_release',
          log: { reason: '人工订单取消释放' },
        },
        { reserveKey: `order:7777:reserve` },
      ),
    )
    const followUp = await runCheckinPointsSplitMigration(prisma, { dryRun: false })
    expect(followUp.conservation.ok).toBe(true)
    expect(followUp.applied.exactCheckinUsers).toBe(1)
    expect(followUp.applied.exactCheckinAvailableShifted).toBe(90)
    const aFrozenCkAfter = await prisma.pointAccount.findUniqueOrThrow({ where: { userId: uFrozenCheckin.id } })
    expect(aFrozenCkAfter).toMatchObject({ balance: 90, generalBalance: 0, checkinBalance: 90, frozenBalance: 0 })

    // T10: Verify legacyOnly capture & release on uMixedLegacy's untouched frozenPoints (100 = 60 captured + 40 released)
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

  it('P0-R2-01: deduplicates RechargeCredit PointLogs (no double-count of real/reversed/sandbox recharges)', async () => {
    const past = new Date(Date.now() - 60_000)
    const pastDay = businessDateString(past)
    const policy = await seedPricePolicy()

    // Case 1: Real RechargeCredit(100) + linked '充值入账' PointLog(100) + corroborated checkin(50), balance=150
    // MUST yield netRecharge=100, knownGeneralGrants=0, estimatedGeneral=100, checkinSplitAmount=50 (NOT 200 general / 0 split!)
    const uPaid = await initLegacyUser('p0r2-paid', 150, 0)
    await seedLegacyRechargeCredit({ userId: uPaid.id, policyId: policy.id, points: 100, createdAt: past })
    await prisma.checkinRecord.create({ data: { userId: uPaid.id, date: pastDay, source: 'web', createdAt: past } })
    await prisma.pointLog.create({
      data: { userId: uPaid.id, type: 'in', amount: 50, balanceAfter: 150, reason: '每日打卡签到', createdAt: past },
    })
    await triggerLegacyInit(uPaid.id)

    // Case 2: Reversed RechargeCredit(100) + RechargeReversal(100) + corroborated checkin(50), balance=100
    // MUST yield netRecharge=0, knownGeneralGrants=0, estimatedGeneral=0, checkinSplitAmount=50, unprovenRetainedGeneral=50
    const uReversed = await initLegacyUser('p0r2-reversed', 100, 0)
    await seedLegacyRechargeCredit({
      userId: uReversed.id,
      policyId: policy.id,
      points: 100,
      createdAt: past,
      withReversal: true,
    })
    await prisma.checkinRecord.create({ data: { userId: uReversed.id, date: pastDay, source: 'web', createdAt: past } })
    await prisma.pointLog.create({
      data: { userId: uReversed.id, type: 'in', amount: 50, balanceAfter: 100, reason: '每日打卡签到', createdAt: past },
    })
    await triggerLegacyInit(uReversed.id)

    // Case 3: Admin sandbox RechargeCredit(100) + corroborated checkin(40), balance=140
    // Sandbox credit is excluded from BOTH netRecharge AND knownGeneralGrants!
    const uSandbox = await initLegacyUser('p0r2-sandbox', 140, 0)
    await seedLegacyRechargeCredit({
      userId: uSandbox.id,
      policyId: policy.id,
      points: 100,
      createdAt: past,
      adminSandbox: true,
    })
    await prisma.checkinRecord.create({ data: { userId: uSandbox.id, date: pastDay, source: 'web', createdAt: past } })
    await prisma.pointLog.create({
      data: { userId: uSandbox.id, type: 'in', amount: 40, balanceAfter: 140, reason: '每日打卡签到', createdAt: past },
    })
    await triggerLegacyInit(uSandbox.id)

    const audit = await buildCheckinPointsSplitAudit(prisma)
    expect(audit.legacyPlans.find(p => p.userId === uPaid.id)).toMatchObject({
      netRecharge: 100,
      knownGeneralGrants: 0,
      estimatedGeneral: 100,
      provableCheckinEarned: 50,
      checkinSplitAmount: 50,
      unprovenRetainedGeneral: 0,
    })
    expect(audit.legacyPlans.find(p => p.userId === uReversed.id)).toMatchObject({
      netRecharge: 0,
      knownGeneralGrants: 0,
      estimatedGeneral: 0,
      provableCheckinEarned: 50,
      checkinSplitAmount: 50,
      unprovenRetainedGeneral: 50,
    })
    expect(audit.legacyPlans.find(p => p.userId === uSandbox.id)).toMatchObject({
      netRecharge: 0,
      knownGeneralGrants: 0,
      estimatedGeneral: 0,
      provableCheckinEarned: 40,
      checkinSplitAmount: 40,
      unprovenRetainedGeneral: 100,
    })
  })

  it('P1-R2-02: post-init check-ins, makeup records, and missing CheckinReward rows never corroborate pre-init legacy logs', async () => {
    const past = new Date(Date.now() - 120_000)
    const pastDay = businessDateString(past)

    // User A: pre-init daily & streak logs, ONLY a pre-init makeup record + a post-init web check-in, NO CheckinReward -> 0 provable!
    const uNoProof = await initLegacyUser('p1r2-noproof', 200, 0)
    await prisma.checkinRecord.create({
      data: { userId: uNoProof.id, date: pastDay, source: 'makeup', createdAt: past },
    })
    await prisma.pointLog.createMany({
      data: [
        { userId: uNoProof.id, type: 'in', amount: 50, balanceAfter: 50, reason: '每日打卡签到', createdAt: past },
        { userId: uNoProof.id, type: 'in', amount: 80, balanceAfter: 130, reason: '连签 7 天奖励', createdAt: past },
      ],
    })
    await triggerLegacyInit(uNoProof.id)
    // Post-init web check-in on a different date (createdAt > walletInitializedAt) MUST NOT retroactively corroborate!
    await prisma.checkinRecord.create({
      data: { userId: uNoProof.id, date: '2026-12-10', source: 'web' },
    })

    // User B: pre-init streak reward log backed by a pre-init claimed CheckinReward -> corroborated & split accurately!
    const uRewardOk = await initLegacyUser('p1r2-rewardok', 80, 0)
    const rewardLog = await prisma.pointLog.create({
      data: { userId: uRewardOk.id, type: 'in', amount: 80, balanceAfter: 80, reason: '连签 7 天奖励', createdAt: past },
    })
    await prisma.checkinReward.create({
      data: {
        userId: uRewardOk.id,
        kind: 'streak',
        milestone: 7,
        periodKey: '2026-10-01',
        amount: 80,
        state: 'claimed',
        expiresAt: new Date(past.getTime() + 7 * 86400_000),
        claimedAt: past,
        createdAt: past,
        pointLogId: rewardLog.id,
      },
    })
    await triggerLegacyInit(uRewardOk.id)

    const audit = await buildCheckinPointsSplitAudit(prisma)
    expect(audit.legacyPlans.find(p => p.userId === uNoProof.id)).toMatchObject({
      checkinRecordCount: 0,
      claimedCheckinRewardCount: 0,
      provableCheckinEarned: 0,
      checkinSplitAmount: 0,
      unprovenRetainedGeneral: 200,
    })
    expect(audit.legacyPlans.find(p => p.userId === uRewardOk.id)).toMatchObject({
      claimedCheckinRewardCount: 1,
      provableCheckinEarned: 80,
      checkinSplitAmount: 80,
      unprovenRetainedGeneral: 0,
    })
  })

  it('P1-R2-01 & P2-R2-03: historical refund back to an already-reclassified check-in lot converges via monotonic key without blocking --limit', async () => {
    const { user: uRefund } = await createTestUser(nextEmail('p1r2-ref'), 'pass123', 'user', 0)
    const { user: uNext } = await createTestUser(nextEmail('p1r2-next'), 'pass123', 'user', 0)
    expect(uRefund.id).toBeLessThan(uNext.id)

    // Pre-upgrade check-in lot of 150 in general; 50 spent on an order -> 100 available
    const lotId = await prisma.$transaction(async tx => {
      const ck = await creditInTx(
        tx,
        {
          operationKey: `checkin:${uRefund.id}:2026-12-01`,
          userId: uRefund.id,
          source: { kind: 'checkin', id: `${uRefund.id}:2026-12-01` },
          reasonCode: 'checkin_daily',
          log: { reason: '每日打卡签到' },
        },
        { amount: 150, origin: 'reward', bucket: 'general' },
      )
      await spendInTx(
        tx,
        {
          operationKey: `p1r2-ord:spend`,
          userId: uRefund.id,
          source: { kind: 'order', id: 'p1r2-ord' },
          reasonCode: 'order_spend',
          log: { reason: '历史订单' },
        },
        { amount: 50, buckets: ['general'] },
      )
      return (await tx.pointLot.findFirstOrThrow({ where: { sourceOperationId: ck.operationId } })).id
    })

    // First migration pass shifts the 100 available points (reclassifiedPoints: 0 -> 100)
    const pass1 = await runCheckinPointsSplitMigration(prisma, { dryRun: false })
    expect(pass1.conservation).toMatchObject({ ok: true, perOpConserved: true, windowTotalsQuiet: true })
    expect(pass1.applied).toMatchObject({ exactCheckinUsers: 1, exactCheckinAvailableShifted: 100, replayedCount: 0 })

    // Historical order refunds 50 back to the original general lot (availablePoints=50, reclassifiedPoints=100)
    await prisma.$transaction(tx =>
      refundInTx(
        tx,
        {
          operationKey: `p1r2-ord:refund`,
          userId: uRefund.id,
          source: { kind: 'order', id: 'p1r2-ord' },
          reasonCode: 'order_refund',
          log: { reason: '历史订单退款' },
        },
        { originalKey: `p1r2-ord:spend` },
      ),
    )

    // Add a second user needing exact migration (higher userId)
    await prisma.$transaction(tx =>
      creditInTx(
        tx,
        {
          operationKey: `checkin:${uNext.id}:2026-12-02`,
          userId: uNext.id,
          source: { kind: 'checkin', id: `${uNext.id}:2026-12-02` },
          reasonCode: 'checkin_daily',
          log: { reason: '每日打卡签到' },
        },
        { amount: 60, origin: 'reward', bucket: 'general' },
      ),
    )

    // Pass 2 with limitUsers=1 MUST migrate uRefund's refunded 50 using generation key :r100 (NOT replay :r0!)
    const pass2 = await runCheckinPointsSplitMigration(prisma, { dryRun: false, limitUsers: 1 })
    expect(pass2.conservation).toMatchObject({ ok: true, perOpConserved: true, windowTotalsQuiet: true })
    expect(pass2.applied).toMatchObject({ exactCheckinUsers: 1, exactCheckinAvailableShifted: 50, replayedCount: 0 })

    const origLotAfter = await prisma.pointLot.findUniqueOrThrow({ where: { id: lotId } })
    expect(origLotAfter).toMatchObject({ availablePoints: 0, reclassifiedPoints: 150 })
    const uRefundAcct = await prisma.pointAccount.findUniqueOrThrow({ where: { userId: uRefund.id } })
    expect(uRefundAcct).toMatchObject({ balance: 150, generalBalance: 0, checkinBalance: 150 })

    // Pass 3 with limitUsers=1 MUST advance cleanly to uNext (zero starvation/loop!)
    const pass3 = await runCheckinPointsSplitMigration(prisma, { dryRun: false, limitUsers: 1 })
    expect(pass3.conservation).toMatchObject({ ok: true, perOpConserved: true, windowTotalsQuiet: true })
    expect(pass3.applied).toMatchObject({ exactCheckinUsers: 1, exactCheckinAvailableShifted: 60, replayedCount: 0 })

    const uNextAcct = await prisma.pointAccount.findUniqueOrThrow({ where: { userId: uNext.id } })
    expect(uNextAcct).toMatchObject({ balance: 60, generalBalance: 0, checkinBalance: 60 })
    expect(await findWalletInvariantViolations()).toEqual([])
  })

  it('P1-06: skips legacy split cleanly instead of compressing general balance when balance changes after audit', async () => {
    const past = new Date(Date.now() - 60_000)
    const pastDay = businessDateString(past)
    const user = await initLegacyUser('stale-audit', 400, 0)
    await prisma.checkinRecord.create({ data: { userId: user.id, date: pastDay, source: 'web', createdAt: past } })
    await prisma.pointLog.createMany({
      data: [
        { userId: user.id, type: 'settlement_in', amount: 200, balanceAfter: 200, reason: '商家结算', createdAt: past },
        { userId: user.id, type: 'in', amount: 200, balanceAfter: 400, reason: '每日打卡签到', createdAt: past },
      ],
    })
    await triggerLegacyInit(user.id)

    // 1. Audit snapshot says legacyAvailable=400, estimatedGeneral=200, checkinSplit=200
    const staleAudit = await buildCheckinPointsSplitAudit(prisma)
    expect(staleAudit.legacyPlans[0]).toMatchObject({ legacyAvailable: 400, preservedGeneral: 200, checkinSplitAmount: 200 })

    // 2. Concurrent spend of 100 occurs BEFORE migration locks the account (now legacyAvailable=300)
    await prisma.$transaction(tx =>
      spendInTx(
        tx,
        {
          operationKey: `p106-spend:${user.id}`,
          userId: user.id,
          source: { kind: 'order', id: 9999 },
          reasonCode: 'order_spend',
          log: { reason: '并发消费' },
        },
        { amount: 100, buckets: ['general'] },
      ),
    )

    // 3. Running migration with the stale audit MUST skip this lot instead of migrating 200 and leaving only 100 general!
    const res = await runCheckinPointsSplitMigration(prisma, { dryRun: false, precomputedAudit: staleAudit })
    expect(res.conservation.ok).toBe(true)
    expect(res.applied.legacySplitUsers).toBe(0)
    expect(res.skippedLots).toEqual([
      expect.objectContaining({ userId: user.id, phase: 'legacy_split', reason: 'lot_changed_since_audit' }),
    ])

    // 4. Fresh re-audit & apply splits ONLY 100 and preserves all 200 general!
    const fresh = await runCheckinPointsSplitMigration(prisma, { dryRun: false })
    expect(fresh.conservation.ok).toBe(true)
    expect(fresh.applied.legacySplitUsers).toBe(1)
    expect(fresh.applied.legacySplitPointsShifted).toBe(100)
    const acct = await prisma.pointAccount.findUniqueOrThrow({ where: { userId: user.id } })
    expect(acct).toMatchObject({ balance: 300, generalBalance: 200, checkinBalance: 100 })
    expect(await findWalletInvariantViolations()).toEqual([])
  })
})
