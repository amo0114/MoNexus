import { describe, expect, it } from 'vitest'
import { prisma } from '../lib/prisma.js'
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
  classifyPreWalletInLogReason,
  formatAuditReportMarkdown,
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

describe('Stock check-in points audit & idempotent migration (T10, T11, P0-01, P1-02, P1-06, P2-02)', () => {
  it('P0-01 & P2-02: classifies admin free-text with check-in keywords as general and validates CLI args strictly', () => {
    // Admin adjustment mentioning check-in keywords MUST stay general even when user has checkin records
    expect(classifyPreWalletInLogReason('后台调整: 签到活动补偿', { checkinRecordCount: 0, claimedCheckinRewardCount: 0 })).toBe('general')
    expect(classifyPreWalletInLogReason('后台调整: 连签 7 天补发', { checkinRecordCount: 10, claimedCheckinRewardCount: 2 })).toBe('general')
    expect(classifyPreWalletInLogReason('邀请签到活动奖励', { checkinRecordCount: 5, claimedCheckinRewardCount: 0 })).toBe('general')
    expect(classifyPreWalletInLogReason('新用户注册奖励', { checkinRecordCount: 5, claimedCheckinRewardCount: 0 })).toBe('general')

    // Exact system templates require DB check-in evidence
    expect(classifyPreWalletInLogReason('每日打卡签到', { checkinRecordCount: 0, claimedCheckinRewardCount: 0 })).toBe('unknown')
    expect(classifyPreWalletInLogReason('每日打卡签到', { checkinRecordCount: 1, claimedCheckinRewardCount: 0 })).toBe('checkin')
    expect(classifyPreWalletInLogReason('每日打卡签到 (tier:gold +5)', { checkinRecordCount: 3, claimedCheckinRewardCount: 0 })).toBe('checkin')
    expect(classifyPreWalletInLogReason('连签 7 天奖励', { checkinRecordCount: 7, claimedCheckinRewardCount: 1 })).toBe('checkin')
    expect(classifyPreWalletInLogReason('2026-10 月度全勤奖励', { checkinRecordCount: 31, claimedCheckinRewardCount: 1 })).toBe('checkin')

    // Free text without known prefix is unknown -> conservatively retained in general
    expect(classifyPreWalletInLogReason('运营活动赠送签到券', { checkinRecordCount: 5, claimedCheckinRewardCount: 1 })).toBe('unknown')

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
      data: { userId: uMixedLegacy.id, date: '2026-10-15' },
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

  it('P1-06: skips legacy split cleanly instead of compressing general balance when balance changes after audit', async () => {
    const past = new Date(Date.now() - 60_000)
    const user = await initLegacyUser('stale-audit', 400, 0)
    await prisma.checkinRecord.create({ data: { userId: user.id, date: '2026-10-18' } })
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
