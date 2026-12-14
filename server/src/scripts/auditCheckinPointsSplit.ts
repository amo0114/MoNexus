import 'dotenv/config'
import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { prisma } from '../lib/prisma.js'
import { findWalletInvariantViolations, type WalletInvariantViolation } from '../modules/wallet/index.js'

const CHECKIN_REASON_PATTERNS = ['签到', '连签', '全勤'] as const
const KNOWN_GENERAL_REASON_PATTERNS = ['注册', '邀请', '后台调整', '管理员'] as const

function matchesAny(reason: string | null | undefined, patterns: readonly string[]): boolean {
  if (!reason) return false
  return patterns.some(p => reason.includes(p))
}

export interface ExactCheckinLotPlanItem {
  userId: number
  lotIds: number[]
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
    exactCheckinFrozenPoints: number
    estimatedSplitAccounts: number
    estimatedSplitPoints: number
    unprovenLegacyAccounts: number
    unprovenLegacyPoints: number
    legacyFrozenLotsUntouched: number
    legacyFrozenPointsUntouched: number
    preExistingViolations: number
  }
  exactCheckinPlans: ExactCheckinLotPlanItem[]
  legacyPlans: LegacySplitPlanItem[]
  unprovenLegacyAccounts: LegacySplitPlanItem[]
  preExistingViolations: WalletInvariantViolation[]
}

/**
 * Pure read-only audit of all PointAccounts and PointLots for check-in bucket stock migration.
 * Classifies accounts into:
 *   1. Exact post-2026-11-10 check-in lots (`sourceKind IN ('checkin', 'checkin_reward')`, `bucket = 'general'`).
 *   2. Estimated `legacy_init` splits using policy-approved `estimatedGeneral` preservation
 *      bounded above by `provableCheckinEarned` (frozen legacy points are never altered).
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

  // 1. Group exact post-2026-11-10 check-in lots by user
  const exactByUser = new Map<number, ExactCheckinLotPlanItem>()
  for (const lot of exactLots) {
    const existing = exactByUser.get(lot.userId) ?? {
      userId: lot.userId,
      lotIds: [],
      availablePoints: 0,
      frozenPoints: 0,
    }
    existing.lotIds.push(lot.id)
    existing.availablePoints += lot.availablePoints
    existing.frozenPoints += lot.frozenPoints
    exactByUser.set(lot.userId, existing)
  }
  const exactCheckinPlans = [...exactByUser.values()]

  // 2. Analyze legacy_init lots per user (only availablePoints are ever eligible for split; frozen untouched)
  const legacyUserIds = [...new Set(legacyLots.map(l => l.userId))]
  const legacyPlans: LegacySplitPlanItem[] = []
  let legacyFrozenLotsUntouched = 0
  let legacyFrozenPointsUntouched = 0

  if (legacyUserIds.length > 0) {
    // Load existing legacy-split operations to avoid re-splitting already-migrated users
    const alreadySplitOps = await db.walletOperation.findMany({
      where: {
        userId: { in: legacyUserIds },
        operationKey: { in: legacyUserIds.map(id => `legacy-split:${id}`) },
      },
      select: { userId: true },
    })
    const alreadySplitUsers = new Set(alreadySplitOps.map(op => op.userId))

    const [credits, reversals, preLogs, checkinCounts] = await Promise.all([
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
    ])

    const checkinCountByUser = new Map(checkinCounts.map(c => [c.userId, c._count.id]))

    for (const lot of legacyLots) {
      if (lot.frozenPoints > 0) {
        legacyFrozenLotsUntouched += 1
        legacyFrozenPointsUntouched += lot.frozenPoints
      }
      if (lot.availablePoints <= 0 || alreadySplitUsers.has(lot.userId)) continue

      const initAt = accountByUser.get(lot.userId)?.walletInitializedAt ?? lot.createdAt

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
          if (matchesAny(log.reason, CHECKIN_REASON_PATTERNS)) {
            provableCheckinEarned += log.amount
          } else if (matchesAny(log.reason, KNOWN_GENERAL_REASON_PATTERNS)) {
            knownGeneralGrants += log.amount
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
        checkinRecordCount: checkinCountByUser.get(lot.userId) ?? 0,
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
      exactCheckinFrozenPoints: exactCheckinPlans.reduce((s, p) => s + p.frozenPoints, 0),
      estimatedSplitAccounts: estimatedSplitItems.length,
      estimatedSplitPoints: estimatedSplitItems.reduce((s, p) => s + p.checkinSplitAmount, 0),
      unprovenLegacyAccounts: unprovenLegacyAccounts.length,
      unprovenLegacyPoints: unprovenLegacyAccounts.reduce((s, p) => s + p.unprovenRetainedGeneral, 0),
      legacyFrozenLotsUntouched,
      legacyFrozenPointsUntouched,
      preExistingViolations: violations.length,
    },
    exactCheckinPlans,
    legacyPlans,
    unprovenLegacyAccounts,
    preExistingViolations: violations,
  }
}

export function formatAuditReportMarkdown(report: CheckinPointsSplitAuditReport): string {
  const s = report.summary
  const t = report.platformTotals
  const lines = [
    '# 签到积分存量盘点报告（只读）',
    '',
    `- 生成时间：${report.generatedAt}`,
    `- 总账户数：${t.accounts}（已初始化 ${t.initializedAccounts}，未初始化 ${t.uninitializedAccounts}）`,
    `- 平台当前可用总积分：${t.totalBalance}（通用 ${t.generalBalance} / 签到 ${t.checkinBalance}）`,
    `- 平台当前冻结总积分：${t.totalFrozen}（通用 ${t.generalFrozen} / 签到 ${t.checkinFrozen}）`,
    '',
    '## 分层统计',
    '',
    '| 分类 | 账户数 | 积分数 | 说明 |',
    '|---|---:|---:|---|',
    `| 1. 精确拆分（2026-11-10 后签到批次） | ${s.exactCheckinAccounts} | 可用 ${s.exactCheckinAvailablePoints} / 冻结 ${s.exactCheckinFrozenPoints} | 共 ${s.exactCheckinLots} 个批次，原地升级为 checkin 桶、不设过期 |`,
    `| 2. 估算拆分（legacy_init 付费优先保全） | ${s.estimatedSplitAccounts} | ${s.estimatedSplitPoints} | 受历史可证签到入账封顶，结转至新 checkin 批次、不设过期 |`,
    `| 3. 无法追溯余额（保守留通用桶） | ${s.unprovenLegacyAccounts} | ${s.unprovenLegacyPoints} | 超过估算通用与历史签到上限的差额，不误拆入签到桶 |`,
    `| 4. 历史冻结中批次（保持不动） | ${s.legacyFrozenLotsUntouched} 批次 | ${s.legacyFrozenPointsUntouched} | 保护既有 legacyOnly 捕获/释放链路 |`,
    `| 5. 迁移前钱包守恒异常 | ${s.preExistingViolations} | — | 若 > 0，须先排查再执行迁移 |`,
    '',
  ]
  if (report.unprovenLegacyAccounts.length > 0) {
    lines.push('## 无法追溯余额账户明细（前 50 户）', '')
    lines.push('| userId | lotId | legacyAvailable | estimatedGeneral | provableCheckinEarned | checkinSplit | unprovenRetained |')
    lines.push('|---:|---:|---:|---:|---:|---:|---:|')
    for (const row of report.unprovenLegacyAccounts.slice(0, 50)) {
      lines.push(
        `| ${row.userId} | ${row.lotId} | ${row.legacyAvailable} | ${row.estimatedGeneral} | ${row.provableCheckinEarned} | ${row.checkinSplitAmount} | ${row.unprovenRetainedGeneral} |`,
      )
    }
    lines.push('')
  }
  return lines.join('\n')
}

async function main() {
  const args = process.argv.slice(2)
  const formatArg = args.find(a => a.startsWith('--format='))?.split('=')[1] ?? 'json'
  const outputArg = args.find(a => a.startsWith('--output='))?.split('=')[1]
  const report = await buildCheckinPointsSplitAudit(prisma)
  const content = formatArg === 'markdown' ? formatAuditReportMarkdown(report) : JSON.stringify(report, null, 2)
  if (outputArg) {
    await writeFile(outputArg, content, 'utf8')
    console.log(`Audit report written to ${outputArg}`)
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
