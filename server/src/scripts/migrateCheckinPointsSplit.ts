import 'dotenv/config'
import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { prisma } from '../lib/prisma.js'
import {
  findWalletInvariantViolations,
  reclassifyCheckinLotsInTx,
  reclassifyLegacyLotInTx,
} from '../modules/wallet/index.js'
import { buildCheckinPointsSplitAudit, type CheckinPointsSplitAuditReport } from './auditCheckinPointsSplit.js'

export interface BalanceTotalsSnapshot {
  totalBalance: number
  totalFrozen: number
  generalBalance: number
  generalFrozen: number
  checkinBalance: number
  checkinFrozen: number
}

export interface MigrationResult {
  mode: 'dry-run' | 'apply'
  startedAt: string
  finishedAt: string
  before: BalanceTotalsSnapshot
  after: BalanceTotalsSnapshot
  applied: {
    exactCheckinUsers: number
    exactCheckinLots: number
    exactCheckinAvailableShifted: number
    exactCheckinFrozenShifted: number
    legacySplitUsers: number
    legacySplitPointsShifted: number
    replayedCount: number
  }
  conservation: {
    totalBalanceConserved: boolean
    totalFrozenConserved: boolean
    generalAvailableDeltaExact: boolean
    checkinAvailableDeltaExact: boolean
    generalFrozenDeltaExact: boolean
    checkinFrozenDeltaExact: boolean
    postInvariantViolations: number
    ok: boolean
  }
  audit: CheckinPointsSplitAuditReport
}

async function readTotalsSnapshot(db: typeof prisma): Promise<BalanceTotalsSnapshot> {
  const agg = await db.pointAccount.aggregate({
    _sum: {
      balance: true,
      frozenBalance: true,
      generalBalance: true,
      generalFrozen: true,
      checkinBalance: true,
      checkinFrozen: true,
    },
  })
  return {
    totalBalance: agg._sum.balance ?? 0,
    totalFrozen: agg._sum.frozenBalance ?? 0,
    generalBalance: agg._sum.generalBalance ?? 0,
    generalFrozen: agg._sum.generalFrozen ?? 0,
    checkinBalance: agg._sum.checkinBalance ?? 0,
    checkinFrozen: agg._sum.checkinFrozen ?? 0,
  }
}

/**
 * Idempotent, ledger-audited stock check-in points migration.
 * - Defaults to `dryRun: true` (no writes).
 * - All mutations flow strictly through `wallet` commands (`reclassifyCheckinLotsInTx`
 *   and `reclassifyLegacyLotInTx`), one user transaction at a time, so interruption
 *   and re-execution always converge cleanly with zero double-splitting.
 */
export async function runCheckinPointsSplitMigration(
  db: typeof prisma = prisma,
  options?: { dryRun?: boolean; limitUsers?: number },
): Promise<MigrationResult> {
  const dryRun = options?.dryRun !== false
  const startedAt = new Date().toISOString()
  const before = await readTotalsSnapshot(db)
  const audit = await buildCheckinPointsSplitAudit(db)

  if (audit.preExistingViolations.length > 0 && !dryRun) {
    throw new Error(
      `Aborting migration: ${audit.preExistingViolations.length} pre-existing wallet invariant violations found. Resolve them first.`,
    )
  }

  let exactCheckinUsers = 0
  let exactCheckinLots = 0
  let exactCheckinAvailableShifted = 0
  let exactCheckinFrozenShifted = 0
  let legacySplitUsers = 0
  let legacySplitPointsShifted = 0
  let replayedCount = 0

  if (!dryRun) {
    const exactPlans = options?.limitUsers
      ? audit.exactCheckinPlans.slice(0, options.limitUsers)
      : audit.exactCheckinPlans
    for (const plan of exactPlans) {
      const res = await db.$transaction(tx =>
        reclassifyCheckinLotsInTx(
          tx,
          {
            operationKey: `checkin-lot-bucket:${plan.userId}`,
            userId: plan.userId,
            source: { kind: 'migration', id: `checkin-bucket:${plan.userId}` },
            reasonCode: 'stock_checkin_bucket_upgrade',
            log: { reason: '存量签到批次归桶' },
          },
          { lotIds: plan.lotIds },
        ),
      )
      if (res.replayed) {
        replayedCount += 1
      } else {
        exactCheckinUsers += 1
        exactCheckinLots += plan.lotIds.length
        exactCheckinAvailableShifted += plan.availablePoints
        exactCheckinFrozenShifted += plan.frozenPoints
      }
    }

    const eligibleLegacy = audit.legacyPlans.filter(p => p.checkinSplitAmount > 0)
    const legacyPlans = options?.limitUsers
      ? eligibleLegacy.slice(0, options.limitUsers)
      : eligibleLegacy
    for (const plan of legacyPlans) {
      const res = await db.$transaction(tx =>
        reclassifyLegacyLotInTx(
          tx,
          {
            operationKey: `legacy-split:${plan.userId}`,
            userId: plan.userId,
            source: { kind: 'migration', id: `legacy-split:${plan.userId}` },
            reasonCode: 'stock_legacy_checkin_split',
            log: { reason: '存量历史余额签到拆分' },
          },
          { lotId: plan.lotId, amount: plan.checkinSplitAmount },
        ),
      )
      if (res.replayed) {
        replayedCount += 1
      } else {
        legacySplitUsers += 1
        legacySplitPointsShifted += plan.checkinSplitAmount
      }
    }
  }

  const after = await readTotalsSnapshot(db)
  const postViolations = await findWalletInvariantViolations(db, 200)

  const totalAvailShifted = exactCheckinAvailableShifted + legacySplitPointsShifted
  const totalFrozenShifted = exactCheckinFrozenShifted

  const totalBalanceConserved = before.totalBalance === after.totalBalance
  const totalFrozenConserved = before.totalFrozen === after.totalFrozen
  const generalAvailableDeltaExact = after.generalBalance === before.generalBalance - totalAvailShifted
  const checkinAvailableDeltaExact = after.checkinBalance === before.checkinBalance + totalAvailShifted
  const generalFrozenDeltaExact = after.generalFrozen === before.generalFrozen - totalFrozenShifted
  const checkinFrozenDeltaExact = after.checkinFrozen === before.checkinFrozen + totalFrozenShifted

  const conservation = {
    totalBalanceConserved,
    totalFrozenConserved,
    generalAvailableDeltaExact,
    checkinAvailableDeltaExact,
    generalFrozenDeltaExact,
    checkinFrozenDeltaExact,
    postInvariantViolations: postViolations.length,
    ok:
      totalBalanceConserved
      && totalFrozenConserved
      && generalAvailableDeltaExact
      && checkinAvailableDeltaExact
      && generalFrozenDeltaExact
      && checkinFrozenDeltaExact
      && postViolations.length === 0,
  }

  if (!dryRun && !conservation.ok) {
    throw new Error(`Migration conservation check failed: ${JSON.stringify({ before, after, conservation })}`)
  }

  return {
    mode: dryRun ? 'dry-run' : 'apply',
    startedAt,
    finishedAt: new Date().toISOString(),
    before,
    after,
    applied: {
      exactCheckinUsers,
      exactCheckinLots,
      exactCheckinAvailableShifted,
      exactCheckinFrozenShifted,
      legacySplitUsers,
      legacySplitPointsShifted,
      replayedCount,
    },
    conservation,
    audit,
  }
}

async function main() {
  const args = process.argv.slice(2)
  const apply = args.includes('--apply')
  const outputArg = args.find(a => a.startsWith('--output='))?.split('=')[1]
  const limitArg = args.find(a => a.startsWith('--limit='))?.split('=')[1]
  const limitUsers = limitArg ? Number(limitArg) : undefined

  const result = await runCheckinPointsSplitMigration(prisma, {
    dryRun: !apply,
    ...(limitUsers && Number.isInteger(limitUsers) && limitUsers > 0 ? { limitUsers } : {}),
  })
  const payload = JSON.stringify(result, null, 2)
  if (outputArg) {
    await writeFile(outputArg, payload, 'utf8')
    console.log(`Migration (${result.mode}) report written to ${outputArg}`)
  } else {
    console.log(payload)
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
