import 'dotenv/config'
import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { prisma } from '../lib/prisma.js'
import {
  findWalletInvariantViolations,
  reclassifyCheckinLotInTx,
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

export interface MigrationSkippedLot {
  userId: number
  lotId: number
  phase: 'exact_checkin' | 'legacy_split'
  reason: string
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
    legacySplitUsers: number
    legacySplitPointsShifted: number
    replayedCount: number
    skippedCount: number
  }
  skippedLots: MigrationSkippedLot[]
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

export interface ParsedMigrationCliArgs {
  dryRun: boolean
  limitUsers?: number
  outputPath?: string
}

/**
 * Strict CLI parser (P2-02): rejects mutually exclusive `--dry-run` + `--apply`,
 * invalid `--limit` values, and unknown flags before touching the database.
 */
export function parseMigrationCliArgs(argv: string[]): ParsedMigrationCliArgs {
  let hasApply = false
  let hasDryRun = false
  let limitUsers: number | undefined
  let outputPath: string | undefined

  for (const arg of argv) {
    if (arg === '--apply') {
      hasApply = true
    } else if (arg === '--dry-run') {
      hasDryRun = true
    } else if (arg.startsWith('--limit=')) {
      const raw = arg.slice('--limit='.length).trim()
      if (!/^[1-9]\d*$/.test(raw)) {
        throw new Error(`Invalid --limit value "${raw}": must be a positive integer`)
      }
      const parsed = Number(raw)
      if (!Number.isSafeInteger(parsed) || parsed <= 0) {
        throw new Error(`Invalid --limit value "${raw}": out of safe integer range`)
      }
      limitUsers = parsed
    } else if (arg.startsWith('--output=')) {
      const raw = arg.slice('--output='.length).trim()
      if (!raw) {
        throw new Error('Invalid --output value: path must be non-empty')
      }
      outputPath = raw
    } else {
      throw new Error(`Unknown CLI argument "${arg}". Allowed: --dry-run, --apply, --limit=<N>, --output=<path>`)
    }
  }

  if (hasApply && hasDryRun) {
    throw new Error('Cannot pass both --dry-run and --apply')
  }

  return {
    dryRun: !hasApply,
    ...(limitUsers !== undefined ? { limitUsers } : {}),
    ...(outputPath !== undefined ? { outputPath } : {}),
  }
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
 * - Recommended to run with business write-fence / maintenance window; if any lot's
 *   available/frozen balance changed since the audit snapshot, that lot is skipped
 *   under row lock (P1-06) and reported in `skippedLots` for safe re-audit.
 * - `limitUsers` applies to the unified distinct set of target users across both
 *   exact check-in reclassification and legacy splits (P2-02).
 * - All mutations flow strictly through `wallet` commands (`reclassifyCheckinLotInTx`
 *   and `reclassifyLegacyLotInTx`), one transaction at a time, never altering frozen lots.
 */
export async function runCheckinPointsSplitMigration(
  db: typeof prisma = prisma,
  options?: {
    dryRun?: boolean
    limitUsers?: number
    /** Optional precomputed audit snapshot (for deterministic testing / two-step execution). */
    precomputedAudit?: CheckinPointsSplitAuditReport
  },
): Promise<MigrationResult> {
  const dryRun = options?.dryRun !== false
  if (options?.limitUsers !== undefined) {
    if (!Number.isSafeInteger(options.limitUsers) || options.limitUsers <= 0) {
      throw new Error(`Invalid limitUsers=${options.limitUsers}: must be a positive safe integer`)
    }
  }

  const startedAt = new Date().toISOString()
  const before = await readTotalsSnapshot(db)
  const audit = options?.precomputedAudit ?? (await buildCheckinPointsSplitAudit(db))

  if (audit.preExistingViolations.length > 0 && !dryRun) {
    throw new Error(
      `Aborting migration: ${audit.preExistingViolations.length} pre-existing wallet invariant violations found. Resolve them first.`,
    )
  }

  const exactUsersTouched = new Set<number>()
  let exactCheckinLots = 0
  let exactCheckinAvailableShifted = 0
  let legacySplitUsers = 0
  let legacySplitPointsShifted = 0
  let replayedCount = 0
  const skippedLots: MigrationSkippedLot[] = []

  if (!dryRun) {
    const eligibleLegacy = audit.legacyPlans.filter(p => p.checkinSplitAmount > 0)
    const unifiedUserIds = [
      ...new Set([
        ...audit.exactCheckinPlans.map(p => p.userId),
        ...eligibleLegacy.map(p => p.userId),
      ]),
    ].sort((a, b) => a - b)

    const selectedUserIds = options?.limitUsers !== undefined
      ? new Set(unifiedUserIds.slice(0, options.limitUsers))
      : new Set(unifiedUserIds)

    const exactPlans = audit.exactCheckinPlans.filter(p => selectedUserIds.has(p.userId))
    for (const plan of exactPlans) {
      for (const target of plan.lots) {
        const res = await db.$transaction(tx =>
          reclassifyCheckinLotInTx(
            tx,
            {
              operationKey: `checkin-lot-bucket:${target.lotId}`,
              userId: plan.userId,
              source: { kind: 'migration', id: `checkin-lot:${target.lotId}` },
              reasonCode: 'stock_checkin_bucket_upgrade',
              log: { reason: '存量签到批次归桶' },
            },
            { lotId: target.lotId, expectedAvailablePoints: target.availablePoints },
          ),
        )
        if (res.skipped) {
          skippedLots.push({
            userId: plan.userId,
            lotId: target.lotId,
            phase: 'exact_checkin',
            reason: res.skipReason ?? 'skipped',
          })
        } else if (res.replayed) {
          replayedCount += 1
        } else {
          exactUsersTouched.add(plan.userId)
          exactCheckinLots += 1
          exactCheckinAvailableShifted += res.amount
        }
      }
    }

    const legacyPlans = eligibleLegacy.filter(p => selectedUserIds.has(p.userId))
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
          {
            lotId: plan.lotId,
            amount: plan.checkinSplitAmount,
            expectedAvailablePoints: plan.legacyAvailable,
            expectedFrozenPoints: plan.legacyFrozen,
          },
        ),
      )
      if (res.skipped) {
        skippedLots.push({
          userId: plan.userId,
          lotId: plan.lotId,
          phase: 'legacy_split',
          reason: res.skipReason ?? 'skipped',
        })
      } else if (res.replayed) {
        replayedCount += 1
      } else {
        legacySplitUsers += 1
        legacySplitPointsShifted += res.amount
      }
    }
  }

  const after = await readTotalsSnapshot(db)
  const postViolations = await findWalletInvariantViolations(db, 200)

  const totalAvailShifted = exactCheckinAvailableShifted + legacySplitPointsShifted

  const totalBalanceConserved = before.totalBalance === after.totalBalance
  const totalFrozenConserved = before.totalFrozen === after.totalFrozen
  const generalAvailableDeltaExact = after.generalBalance === before.generalBalance - totalAvailShifted
  const checkinAvailableDeltaExact = after.checkinBalance === before.checkinBalance + totalAvailShifted
  const generalFrozenDeltaExact = after.generalFrozen === before.generalFrozen
  const checkinFrozenDeltaExact = after.checkinFrozen === before.checkinFrozen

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
      exactCheckinUsers: exactUsersTouched.size,
      exactCheckinLots,
      exactCheckinAvailableShifted,
      legacySplitUsers,
      legacySplitPointsShifted,
      replayedCount,
      skippedCount: skippedLots.length,
    },
    skippedLots,
    conservation,
    audit,
  }
}

async function main() {
  const parsed = parseMigrationCliArgs(process.argv.slice(2))
  const result = await runCheckinPointsSplitMigration(prisma, {
    dryRun: parsed.dryRun,
    ...(parsed.limitUsers !== undefined ? { limitUsers: parsed.limitUsers } : {}),
  })
  const payload = JSON.stringify(result, null, 2)
  if (parsed.outputPath) {
    await writeFile(parsed.outputPath, payload, 'utf8')
    console.log(`Migration (${result.mode}) report written to ${parsed.outputPath}`)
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
