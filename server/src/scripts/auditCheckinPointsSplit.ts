import 'dotenv/config'
import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { prisma } from '../lib/prisma.js'
import { findWalletInvariantViolations, type WalletInvariantViolation } from '../modules/wallet/index.js'

const KNOWN_GENERAL_PREFIXES = [
  '后台调整',
  '管理员',
  '新用户注册',
  '注册奖励',
  '邀请',
  '成功邀请',
  '充值',
  '退款',
] as const

const DAILY_CHECKIN_TIER_RE = /^每日打卡签到 \(tier:[a-z]+ \+\d+\)$/
const STREAK_REWARD_RE = /^连签 \d+ 天奖励$/
const MONTHLY_REWARD_RE = /^\d{4}-\d{2} 月度全勤奖励$/

/**
 * Classifies a pre-wallet `PointLog(type='in')` reason conservatively (P0-01):
 *   1. Known general prefixes (including free-text admin adjustments like
 *      "后台调整: 签到活动补偿") are ALWAYS classified as `general` first.
 *   2. Only exact system-generated check-in / streak / monthly templates
 *      corroborated by check-in records or claimed check-in rewards are counted
 *      as `checkin`.
 *   3. Any ambiguous / unrecognized text stays `unknown` (retained in `general`).
 */
export function classifyPreWalletInLogReason(
  reason: string | null | undefined,
  evidence: { checkinRecordCount: number; claimedCheckinRewardCount: number },
): 'general' | 'checkin' | 'unknown' {
  const text = (reason ?? '').trim()
  if (!text) return 'unknown'

  if (KNOWN_GENERAL_PREFIXES.some(prefix => text.startsWith(prefix))) {
    return 'general'
  }

  if (text === '每日打卡签到' || DAILY_CHECKIN_TIER_RE.test(text)) {
    return evidence.checkinRecordCount > 0 ? 'checkin' : 'unknown'
  }
  if (STREAK_REWARD_RE.test(text) || MONTHLY_REWARD_RE.test(text)) {
    return evidence.checkinRecordCount > 0 || evidence.claimedCheckinRewardCount > 0
      ? 'checkin'
      : 'unknown'
  }

  return 'unknown'
}

export interface ExactCheckinLotTarget {
  lotId: number
  availablePoints: number
}

export interface ExactCheckinLotPlanItem {
  userId: number
  lots: ExactCheckinLotTarget[]
  lotIds: number[]
  availablePoints: number
}

export interface SkippedFrozenCheckinLotItem {
  userId: number
  lotId: number
  availablePoints: number
  frozenPoints: number
}

export interface LegacySplitPlanItem {
  userId: number
  lotId: number
  legacyAvailable: number
  legacyFrozen: number
  /** Policy-estimated general credits prior to wallet initialization (not a cryptographic proof). */
  estimatedGeneral: number
  netRecharge: number
  settlementIn: number
  knownGeneralGrants: number
  /** Provable historical check-in earnings prior to wallet initialization (upper bound on checkin split). */
  provableCheckinEarned: number
  checkinRecordCount: number
  claimedCheckinRewardCount: number
  preservedGeneral: number
  checkinSplitAmount: number
  /** Excess without provable check-in evidence; retained conservatively in general bucket. */
  unprovenRetainedGeneral: number
  classification: 'estimated_split' | 'general_preserved' | 'unproven_retained' | 'estimated_split_with_unproven'
}

export interface CheckinPointsSplitAuditReport {
  generatedAt: string
  platformTotals: {
    accounts: number
    initializedAccounts: number
    uninitializedAccounts: number
    totalBalance: number
    totalFrozen: number
    generalBalance: number
    generalFrozen: number
    checkinBalance: number
    checkinFrozen: number
  }
  summary: {
    exactCheckinAccounts: number
    exactCheckinLots: number
    exactCheckinAvailablePoints: number
    skippedFrozenCheckinLots: number
    skippedFrozenCheckinAvailablePoints: number
    skippedFrozenCheckinFrozenPoints: number
    estimatedSplitAccounts: number
    estimatedSplitPoints: number
    unprovenLegacyAccounts: number
    unprovenLegacyPoints: number
    legacyFrozenLotsUntouched: number
    legacyFrozenPointsUntouched: number
    preExistingViolations: number
  }
  exactCheckinPlans: ExactCheckinLotPlanItem[]
  skippedFrozenCheckinLots: SkippedFrozenCheckinLotItem[]
  legacyPlans: LegacySplitPlanItem[]
  unprovenLegacyAccounts: LegacySplitPlanItem[]
  preExistingViolations: WalletInvariantViolation[]
}

/**
 * Pure read-only audit of all PointAccounts and PointLots for check-in bucket stock migration.
 * Classifies accounts into:
 *   1. Exact post-2026-11-10 unfrozen check-in lots (`sourceKind IN ('checkin', 'checkin_reward')`,
 *      `bucket = 'general'`, `availablePoints > 0`, `frozenPoints = 0`). Frozen check-in lots
 *      are reported in `skippedFrozenCheckinLots` for later follow-up once unfrozen (P1-02).
 *   2. Estimated `legacy_init` splits using policy-approved `estimatedGeneral` preservation
 *      bounded above by `provableCheckinEarned` (strict system templates + DB evidence;
 *      admin adjustments always stay general, P0-01; frozen legacy points never altered).
 *   3. Unproven legacy balances retained conservatively in `general` with per-account audit evidence.
 */
export async function buildCheckinPointsSplitAudit(db: typeof prisma = prisma): Promise<CheckinPointsSplitAuditReport> {
  const [accounts, exactLots, legacyLots, violations] = await Promise.all([
    db.pointAccount.findMany({
      select: {
        userId: true,
        balance: true,
        frozenBalance: true,
        generalBalance: true,
        generalFrozen: true,
        checkinBalance: true,
        checkinFrozen: true,
        walletInitializedAt: true,
      },
      orderBy: { userId: 'asc' },
    }),
    db.pointLot.findMany({
      where: {
        bucket: 'general',
        sourceOperation: { sourceKind: { in: ['checkin', 'checkin_reward'] } },
        OR: [{ availablePoints: { gt: 0 } }, { frozenPoints: { gt: 0 } }],
      },
      select: {
        id: true,
        userId: true,
        availablePoints: true,
        frozenPoints: true,
      },
      orderBy: [{ userId: 'asc' }, { id: 'asc' }],
    }),
    db.pointLot.findMany({
      where: {
        originKind: 'legacy_unknown',
        bucket: 'general',
        sourceOperation: { kind: 'legacy_init' },
      },
      select: {
        id: true,
        userId: true,
        availablePoints: true,
        frozenPoints: true,
        createdAt: true,
      },
      orderBy: [{ userId: 'asc' }, { id: 'asc' }],
    }),
    findWalletInvariantViolations(db, 200),
  ])

  const accountByUser = new Map(accounts.map(a => [a.userId, a]))
  const platformTotals = accounts.reduce(
    (acc, a) => {
      acc.accounts += 1
      if (a.walletInitializedAt) acc.initializedAccounts += 1
      else acc.uninitializedAccounts += 1
      acc.totalBalance += a.balance
      acc.totalFrozen += a.frozenBalance
      acc.generalBalance += a.generalBalance
      acc.generalFrozen += a.generalFrozen
      acc.checkinBalance += a.checkinBalance
      acc.checkinFrozen += a.checkinFrozen
      return acc
    },
    {
      accounts: 0,
      initializedAccounts: 0,
      uninitializedAccounts: 0,
      totalBalance: 0,
      totalFrozen: 0,
      generalBalance: 0,
      generalFrozen: 0,
      checkinBalance: 0,
      checkinFrozen: 0,
    },
  )

  // 1. Group exact post-2026-11-10 unfrozen check-in lots by user; skip frozen lots (P1-02)
  const exactByUser = new Map<number, ExactCheckinLotPlanItem>()
  const skippedFrozenCheckinLots: SkippedFrozenCheckinLotItem[] = []
  for (const lot of exactLots) {
    if (lot.frozenPoints > 0) {
      skippedFrozenCheckinLots.push({
        userId: lot.userId,
        lotId: lot.id,
        availablePoints: lot.availablePoints,
        frozenPoints: lot.frozenPoints,
      })
      continue
    }
    if (lot.availablePoints <= 0) continue
    const existing = exactByUser.get(lot.userId) ?? {
      userId: lot.userId,
      lots: [],
      lotIds: [],
      availablePoints: 0,
    }
    existing.lots.push({ lotId: lot.id, availablePoints: lot.availablePoints })
    existing.lotIds.push(lot.id)
    existing.availablePoints += lot.availablePoints
    exactByUser.set(lot.userId, existing)
  }
  const exactCheckinPlans = [...exactByUser.values()]

  // 2. Analyze legacy_init lots per user (only availablePoints are ever eligible for split; frozen untouched)
  const legacyUserIds = [...new Set(legacyLots.map(l => l.userId))]
  const legacyPlans: LegacySplitPlanItem[] = []
  let legacyFrozenLotsUntouched = 0
  let legacyFrozenPointsUntouched = 0

  if (legacyUserIds.length > 0) {
    const alreadySplitOps = await db.walletOperation.findMany({
      where: {
        userId: { in: legacyUserIds },
        operationKey: { in: legacyUserIds.map(id => `legacy-split:${id}`) },
      },
      select: { userId: true },
    })
    const alreadySplitUsers = new Set(alreadySplitOps.map(op => op.userId))

    const [credits, reversals, preLogs, checkinCounts, claimedRewardCounts] = await Promise.all([
      db.rechargeCredit.findMany({
        where: { userId: { in: legacyUserIds }, adminSandbox: false },
        select: { userId: true, points: true, createdAt: true },
      }),
      db.rechargeReversal.findMany({
        where: { userId: { in: legacyUserIds } },
        select: { userId: true, points: true, createdAt: true },
      }),
      db.pointLog.findMany({
        where: {
          userId: { in: legacyUserIds },
          type: { in: ['in', 'settlement_in'] },
          walletOperation: null,
        },
        select: { userId: true, type: true, amount: true, reason: true, createdAt: true },
      }),
      db.checkinRecord.groupBy({
        by: ['userId'],
        where: { userId: { in: legacyUserIds } },
        _count: { id: true },
      }),
      db.checkinReward.groupBy({
        by: ['userId'],
        where: { userId: { in: legacyUserIds }, state: 'claimed' },
        _count: { id: true },
      }),
    ])

    const checkinCountByUser = new Map(checkinCounts.map(c => [c.userId, c._count.id]))
    const claimedRewardCountByUser = new Map(claimedRewardCounts.map(c => [c.userId, c._count.id]))

    for (const lot of legacyLots) {
      if (lot.frozenPoints > 0) {
        legacyFrozenLotsUntouched += 1
        legacyFrozenPointsUntouched += lot.frozenPoints
      }
      if (lot.availablePoints <= 0 || alreadySplitUsers.has(lot.userId)) continue

      const initAt = accountByUser.get(lot.userId)?.walletInitializedAt ?? lot.createdAt
      const checkinRecordCount = checkinCountByUser.get(lot.userId) ?? 0
      const claimedCheckinRewardCount = claimedRewardCountByUser.get(lot.userId) ?? 0

      let creditSum = 0n
      for (const c of credits) {
        if (c.userId === lot.userId && c.createdAt <= initAt) creditSum += c.points
      }
      let reversalSum = 0n
      for (const r of reversals) {
        if (r.userId === lot.userId && r.createdAt <= initAt) reversalSum += r.points
      }
      const netRecharge = Number(creditSum > reversalSum ? creditSum - reversalSum : 0n)

      let settlementIn = 0
      let knownGeneralGrants = 0
      let provableCheckinEarned = 0
      for (const log of preLogs) {
        if (log.userId !== lot.userId || log.createdAt > initAt) continue
        if (log.type === 'settlement_in') {
          settlementIn += log.amount
        } else if (log.type === 'in') {
          const kind = classifyPreWalletInLogReason(log.reason, {
            checkinRecordCount,
            claimedCheckinRewardCount,
          })
          if (kind === 'general') {
            knownGeneralGrants += log.amount
          } else if (kind === 'checkin') {
            provableCheckinEarned += log.amount
          }
        }
      }

      const estimatedGeneral = netRecharge + settlementIn + knownGeneralGrants
      const preservedGeneral = Math.min(lot.availablePoints, estimatedGeneral)
      const rawExcess = lot.availablePoints - preservedGeneral
      const checkinSplitAmount = Math.min(rawExcess, provableCheckinEarned)
      const unprovenRetainedGeneral = rawExcess - checkinSplitAmount

      const classification: LegacySplitPlanItem['classification'] =
        checkinSplitAmount > 0 && unprovenRetainedGeneral > 0
          ? 'estimated_split_with_unproven'
          : checkinSplitAmount > 0
            ? 'estimated_split'
            : unprovenRetainedGeneral > 0
              ? 'unproven_retained'
              : 'general_preserved'

      legacyPlans.push({
        userId: lot.userId,
        lotId: lot.id,
        legacyAvailable: lot.availablePoints,
        legacyFrozen: lot.frozenPoints,
        estimatedGeneral,
        netRecharge,
        settlementIn,
        knownGeneralGrants,
        provableCheckinEarned,
        checkinRecordCount,
        claimedCheckinRewardCount,
        preservedGeneral,
        checkinSplitAmount,
        unprovenRetainedGeneral,
        classification,
      })
    }
  }

  const estimatedSplitItems = legacyPlans.filter(p => p.checkinSplitAmount > 0)
  const unprovenLegacyAccounts = legacyPlans.filter(p => p.unprovenRetainedGeneral > 0)

  return {
    generatedAt: new Date().toISOString(),
    platformTotals,
    summary: {
      exactCheckinAccounts: exactCheckinPlans.length,
      exactCheckinLots: exactCheckinPlans.reduce((s, p) => s + p.lotIds.length, 0),
      exactCheckinAvailablePoints: exactCheckinPlans.reduce((s, p) => s + p.availablePoints, 0),
      skippedFrozenCheckinLots: skippedFrozenCheckinLots.length,
      skippedFrozenCheckinAvailablePoints: skippedFrozenCheckinLots.reduce((s, l) => s + l.availablePoints, 0),
      skippedFrozenCheckinFrozenPoints: skippedFrozenCheckinLots.reduce((s, l) => s + l.frozenPoints, 0),
      estimatedSplitAccounts: estimatedSplitItems.length,
      estimatedSplitPoints: estimatedSplitItems.reduce((s, p) => s + p.checkinSplitAmount, 0),
      unprovenLegacyAccounts: unprovenLegacyAccounts.length,
      unprovenLegacyPoints: unprovenLegacyAccounts.reduce((s, p) => s + p.unprovenRetainedGeneral, 0),
      legacyFrozenLotsUntouched,
      legacyFrozenPointsUntouched,
      preExistingViolations: violations.length,
    },
    exactCheckinPlans,
    skippedFrozenCheckinLots,
    legacyPlans,
    unprovenLegacyAccounts,
    preExistingViolations: violations,
  }
}

export function formatAuditReportMarkdown(report: CheckinPointsSplitAuditReport): string {
  const s = report.summary
  const p = report.platformTotals
  const lines = [
    '# 存量积分双桶拆分只读盘点报告',
    '',
    `- 生成时间: ${report.generatedAt}`,
    `- 总账户数: ${p.accounts}（已初始化 ${p.initializedAccounts}，未初始化 ${p.uninitializedAccounts}）`,
    `- 平台当前总可用积分: ${p.totalBalance}（通用 ${p.generalBalance}，签到 ${p.checkinBalance}）`,
    `- 平台当前总冻结积分: ${p.totalFrozen}（通用 ${p.generalFrozen}，签到 ${p.checkinFrozen}）`,
    `- 迁移前账本守恒违例数: ${s.preExistingViolations}`,
    '',
    '## 分类汇总',
    '',
    '| 类别 | 账户/批次数 | 拟迁入签到桶积分 | 说明 |',
    '|---|---:|---:|---|',
    `| 精确归类（2026-11-10 后未冻结签到批次） | ${s.exactCheckinAccounts} 账户 / ${s.exactCheckinLots} 批次 | ${s.exactCheckinAvailablePoints} | 剩余可用积分拆分至无过期签到子批次，不改历史批次桶属性 |`,
    `| 跳过冻结中的签到批次（待解冻后复跑） | ${s.skippedFrozenCheckinLots} 批次 | 0 | 冻结 ${s.skippedFrozenCheckinFrozenPoints} / 可用 ${s.skippedFrozenCheckinAvailablePoints}，冻结中不改结构 |`,
    `| 估算拆分（legacy_init 付费优先保全） | ${s.estimatedSplitAccounts} 账户 | ${s.estimatedSplitPoints} | 按估算通用保全 + 可证系统模板签到上限拆分，无过期时间 |`,
    `| 证据不足保守保留通用桶（unproven） | ${s.unprovenLegacyAccounts} 账户 | 0（保留 ${s.unprovenLegacyPoints} 在通用桶） | 仅保留在通用桶，供人工复核 |`,
    `| 冻结中 legacy_init 批次（原样不动） | ${s.legacyFrozenLotsUntouched} 批次 | 0（冻结 ${s.legacyFrozenPointsUntouched} 原样保留） | 冻结中批次不强行改结构 |`,
    '',
  ]

  if (report.skippedFrozenCheckinLots.length > 0) {
    lines.push('## 待跟进的冻结中签到批次清单', '')
    lines.push('| 用户 ID | 批次 ID | 可用积分 | 冻结积分 |')
    lines.push('|---:|---:|---:|---:|')
    for (const item of report.skippedFrozenCheckinLots) {
      lines.push(`| ${item.userId} | ${item.lotId} | ${item.availablePoints} | ${item.frozenPoints} |`)
    }
    lines.push('')
  }

  if (report.unprovenLegacyAccounts.length > 0) {
    lines.push('## 证据不足保留在通用桶的账户清单', '')
    lines.push('| 用户 ID | legacy 可用 | 估算通用 | 可证签到 | 拟拆签到 | 保守留通用 | 签到记录数 |')
    lines.push('|---:|---:|---:|---:|---:|---:|---:|')
    for (const item of report.unprovenLegacyAccounts) {
      lines.push(
        `| ${item.userId} | ${item.legacyAvailable} | ${item.estimatedGeneral} | ${item.provableCheckinEarned} | ${item.checkinSplitAmount} | ${item.unprovenRetainedGeneral} | ${item.checkinRecordCount} |`,
      )
    }
    lines.push('')
  }

  return lines.join('\n')
}

async function main() {
  const args = process.argv.slice(2)
  const format = args.includes('--json') ? 'json' : 'markdown'
  const outArg = args.find(a => a.startsWith('--output='))?.split('=')[1]

  const report = await buildCheckinPointsSplitAudit(prisma)
  const content = format === 'json' ? JSON.stringify(report, null, 2) : formatAuditReportMarkdown(report)

  if (outArg) {
    await writeFile(outArg, content, 'utf8')
    console.log(`Audit report (${format}) written to ${outArg}`)
  } else {
    console.log(content)
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main()
    .catch(err => {
      console.error(err)
      process.exitCode = 1
    })
    .finally(() => prisma.$disconnect())
}
