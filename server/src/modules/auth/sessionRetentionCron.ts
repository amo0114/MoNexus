import { redactIpHint } from '../../lib/clientIp.js'
import {
  ALL_KNOWN_DEVICE_LABELS,
  isKnownDeviceLabel,
  normalizeStoredDeviceLabel,
  sessionDeviceLabel,
} from '../../lib/deviceHint.js'
import { defineLeasedCron } from '../../lib/leasedCron.js'
import { logger } from '../../lib/logger.js'
import {
  authNetworkExpiredDeletedTotal,
  authNetworkOldestExpiredAgeSeconds,
} from '../../lib/metrics.js'
import { prisma } from '../../lib/prisma.js'
import { resolveLegacyAbsoluteExpiresAt } from './sessionPolicy.js'
import { lockUserRefreshSessionMutations } from './sessionService.js'

const ONE_DAY_MS = 24 * 60 * 60 * 1000
const RETENTION_INTERVAL_MS = ONE_DAY_MS
export const REFRESH_TOKEN_FAMILY_RETENTION_DAYS = 30
const CLEANUP_CURSOR_KEY = 'refresh_token_cleanup'
const DEFAULT_BATCH_SIZE = 200
const DEFAULT_MAX_FAMILIES_PER_RUN = 1_000
const DEFAULT_MAX_ROWS_SCANNED_PER_RUN = 50_000
const DEFAULT_MAX_SCRUB_BATCHES_PER_RUN = 25

export type RefreshFamilyCleanupCursor = {
  expiresAt: Date
  id: number
}

export type RefreshFamilyCleanupResult = {
  rowsScanned: number
  familiesChecked: number
  familiesDeleted: number
  rowsDeleted: number
  nextCursor: RefreshFamilyCleanupCursor | null
}

type PersistedCleanupState = {
  cursor: RefreshFamilyCleanupCursor
  sweepCutoff: Date
}

type CleanupPageRow = {
  id: number
  userId: number
  sessionId: string
  expiresAt: Date
  eligible: boolean
}

async function loadCleanupState(fallbackSweepCutoff: Date): Promise<PersistedCleanupState | null> {
  const saved = await prisma.authSessionRetentionCursor.findUnique({
    where: { key: CLEANUP_CURSOR_KEY },
    select: { cursorExpiresAt: true, cursorId: true, sweepCutoff: true },
  })
  if (!saved || !saved.cursorExpiresAt || saved.cursorId === null) return null
  return {
    cursor: { expiresAt: saved.cursorExpiresAt, id: saved.cursorId },
    sweepCutoff: saved.sweepCutoff ?? fallbackSweepCutoff,
  }
}

async function saveCleanupState(state: PersistedCleanupState | null): Promise<void> {
  await prisma.authSessionRetentionCursor.upsert({
    where: { key: CLEANUP_CURSOR_KEY },
    create: {
      key: CLEANUP_CURSOR_KEY,
      cursorExpiresAt: state?.cursor.expiresAt ?? null,
      cursorId: state?.cursor.id ?? null,
      sweepCutoff: state?.sweepCutoff ?? null,
    },
    update: {
      cursorExpiresAt: state?.cursor.expiresAt ?? null,
      cursorId: state?.cursor.id ?? null,
      sweepCutoff: state?.sweepCutoff ?? null,
    },
  })
}

async function fetchCleanupPage(input: {
  scanCutoff: Date
  cutoff: Date
  now: Date
  cursor: RefreshFamilyCleanupCursor | null
  batchSize: number
}): Promise<CleanupPageRow[]> {
  if (input.cursor === null) {
    return prisma.$queryRaw<CleanupPageRow[]>`
      WITH page AS (
        SELECT rt."id", rt."userId", rt."sessionId", rt."expiresAt"
        FROM "RefreshToken" rt
        WHERE rt."expiresAt" < ${input.scanCutoff}
        ORDER BY rt."expiresAt" ASC, rt."id" ASC
        LIMIT ${input.batchSize}
      )
      SELECT
        p."id",
        p."userId",
        p."sessionId",
        p."expiresAt",
        NOT EXISTS (
          SELECT 1
          FROM "RefreshToken" newer
          WHERE newer."userId" = p."userId"
            AND newer."sessionId" = p."sessionId"
            AND (
              newer."expiresAt" >= ${input.cutoff}
              OR (newer."revoked" = false AND newer."expiresAt" > ${input.now})
            )
        ) AS "eligible"
      FROM page p
      ORDER BY p."expiresAt" ASC, p."id" ASC
    `
  }

  return prisma.$queryRaw<CleanupPageRow[]>`
    WITH page AS (
      SELECT rt."id", rt."userId", rt."sessionId", rt."expiresAt"
      FROM "RefreshToken" rt
      WHERE rt."expiresAt" < ${input.scanCutoff}
        AND (rt."expiresAt", rt."id") > (${input.cursor.expiresAt}, ${input.cursor.id})
      ORDER BY rt."expiresAt" ASC, rt."id" ASC
      LIMIT ${input.batchSize}
    )
    SELECT
      p."id",
      p."userId",
      p."sessionId",
      p."expiresAt",
      NOT EXISTS (
        SELECT 1
        FROM "RefreshToken" newer
        WHERE newer."userId" = p."userId"
          AND newer."sessionId" = p."sessionId"
          AND (
            newer."expiresAt" >= ${input.cutoff}
            OR (newer."revoked" = false AND newer."expiresAt" > ${input.now})
          )
      ) AS "eligible"
    FROM page p
    ORDER BY p."expiresAt" ASC, p."id" ASC
  `
}

/**
 * Deletes fully expired RefreshToken families after the retention grace period.
 *
 * Scans bounded pages via the composite `(expiresAt, id)` index while filtering
 * out clearly ineligible families (those still holding an active or within-grace
 * row) in PostgreSQL. Persists both the exact last-processed `(expiresAt, id)`
 * cursor and the sweep's fixed `sweepCutoff` upper bound in
 * `AuthSessionRetentionCursor` across runs: each sweep is strictly bounded by
 * its starting `sweepCutoff`, so even under continuous daily inflows of newly
 * expired families that saturate every run's budget, the cursor reaches the
 * fixed sweep end in finite runs and wraps back to the head of the table to
 * pick up any families tightened behind the previous cursor (e.g., by legacy
 * admin backfill). Each eligible family is re-verified inside the user's
 * session advisory lock before whole-family deletion.
 */
export async function cleanupExpiredRefreshTokenFamilies(options: {
  now?: Date
  retentionDays?: number
  batchSize?: number
  maxFamiliesPerRun?: number
  maxRowsScanned?: number
} = {}): Promise<RefreshFamilyCleanupResult> {
  const now = options.now ?? new Date()
  const retentionDays = options.retentionDays ?? REFRESH_TOKEN_FAMILY_RETENTION_DAYS
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE
  const maxFamiliesPerRun = options.maxFamiliesPerRun ?? DEFAULT_MAX_FAMILIES_PER_RUN
  const maxRowsScanned = options.maxRowsScanned ?? DEFAULT_MAX_ROWS_SCANNED_PER_RUN

  if (!Number.isSafeInteger(retentionDays) || retentionDays < 1) {
    throw new Error('retentionDays must be a positive integer')
  }
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    throw new Error('batchSize must be a positive integer')
  }
  if (!Number.isSafeInteger(maxFamiliesPerRun) || maxFamiliesPerRun < 1) {
    throw new Error('maxFamiliesPerRun must be a positive integer')
  }
  if (!Number.isSafeInteger(maxRowsScanned) || maxRowsScanned < 1) {
    throw new Error('maxRowsScanned must be a positive integer')
  }

  const cutoff = new Date(now.getTime() - retentionDays * ONE_DAY_MS)
  const seenFamilies = new Set<string>()
  const initialState = await loadCleanupState(cutoff)
  const initialCursor = initialState?.cursor ?? null
  let cursor = initialCursor
  let activeSweepCutoff = initialState?.sweepCutoff ?? cutoff
  let wrappedFromTail = false
  let reachedEnd = false
  let rowsScanned = 0
  let familiesChecked = 0
  let familiesDeleted = 0
  let rowsDeleted = 0

  while (familiesChecked < maxFamiliesPerRun && rowsScanned < maxRowsScanned) {
    const remainingRowBudget = maxRowsScanned - rowsScanned
    const pageLimit = Math.min(batchSize, remainingRowBudget)
    // Never scan past the current run's grace boundary even if wall clock moved backward.
    const scanCutoff = activeSweepCutoff.getTime() < cutoff.getTime() ? activeSweepCutoff : cutoff
    const candidates = await fetchCleanupPage({ scanCutoff, cutoff, now, cursor, batchSize: pageLimit })
    if (candidates.length === 0) {
      if (!wrappedFromTail && initialCursor !== null) {
        wrappedFromTail = true
        cursor = null
        activeSweepCutoff = cutoff
        continue
      }
      reachedEnd = true
      break
    }

    let exhaustedFamilyBudget = false
    for (const candidate of candidates) {
      if (familiesChecked >= maxFamiliesPerRun) {
        exhaustedFamilyBudget = true
        break
      }
      rowsScanned += 1
      cursor = { expiresAt: candidate.expiresAt, id: candidate.id }

      if (!candidate.eligible) continue
      const familyKey = `${candidate.userId}:${candidate.sessionId}`
      if (seenFamilies.has(familyKey)) continue
      seenFamilies.add(familyKey)
      familiesChecked += 1

      const deletedCount = await prisma.$transaction(async tx => {
        await lockUserRefreshSessionMutations(tx, candidate.userId)
        const blocking = await tx.refreshToken.findFirst({
          where: {
            userId: candidate.userId,
            sessionId: candidate.sessionId,
            OR: [
              { expiresAt: { gte: cutoff } },
              { revoked: false, expiresAt: { gt: now } },
            ],
          },
          select: { id: true },
        })
        if (blocking) return 0

        const deleted = await tx.refreshToken.deleteMany({
          where: {
            userId: candidate.userId,
            sessionId: candidate.sessionId,
          },
        })
        return deleted.count
      })

      if (deletedCount > 0) {
        familiesDeleted += 1
        rowsDeleted += deletedCount
      }
    }

    if (!exhaustedFamilyBudget && candidates.length < pageLimit) {
      if (!wrappedFromTail && initialCursor !== null) {
        // Reached this sweep's fixed `sweepCutoff` tail; wrap back to the head
        // for a fresh sweep bounded by the current run's `cutoff`.
        wrappedFromTail = true
        cursor = null
        activeSweepCutoff = cutoff
        continue
      }
      reachedEnd = true
      break
    }
  }

  const nextCursor = reachedEnd ? null : cursor
  await saveCleanupState(nextCursor ? { cursor: nextCursor, sweepCutoff: activeSweepCutoff } : null)

  return { rowsScanned, familiesChecked, familiesDeleted, rowsDeleted, nextCursor }
}

/**
 * Lock-free online primary-key batched backfill for legacy active RefreshToken
 * rows whose `absoluteExpiresAt` is still NULL after the metadata-only DDL
 * migration.
 *
 * - Groups candidates by `userId` and updates each user in its own short
 *   transaction after acquiring `lockUserRefreshSessionMutations(tx, userId)`,
 *   matching the universal lock order of all session writers (deadlock-free
 *   with `revokeAllUserRefreshTokens`, `changePassword`, and refresh rotation).
 * - Reuses `resolveLegacyAbsoluteExpiresAt` from `sessionPolicy.ts` so outcome
 *   is identical regardless of whether backfill or refresh runs first.
 */
export async function backfillLegacyRefreshTokenAbsoluteExpiry(options: {
  now?: Date
  batchSize?: number
  maxBatches?: number
} = {}): Promise<number> {
  const now = options.now ?? new Date()
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE
  const maxBatches = options.maxBatches ?? DEFAULT_MAX_SCRUB_BATCHES_PER_RUN
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    throw new Error('batchSize must be a positive integer')
  }
  if (!Number.isSafeInteger(maxBatches) || maxBatches < 1) {
    throw new Error('maxBatches must be a positive integer')
  }

  let lastId = 0
  let totalBackfilled = 0

  for (let batchIndex = 0; batchIndex < maxBatches; batchIndex += 1) {
    const candidates = await prisma.refreshToken.findMany({
      where: {
        id: { gt: lastId },
        revoked: false,
        expiresAt: { gt: now },
        absoluteExpiresAt: null,
      },
      select: { id: true, userId: true },
      orderBy: { id: 'asc' },
      take: batchSize,
    })

    if (candidates.length === 0) break

    const rowIdsByUser = new Map<number, number[]>()
    for (const candidate of candidates) {
      const ids = rowIdsByUser.get(candidate.userId)
      if (ids) ids.push(candidate.id)
      else rowIdsByUser.set(candidate.userId, [candidate.id])
    }

    for (const [userId, rowIds] of rowIdsByUser) {
      const userBackfilled = await prisma.$transaction(async tx => {
        await lockUserRefreshSessionMutations(tx, userId)
        const user = await tx.user.findUnique({
          where: { id: userId },
          select: { role: true },
        })
        if (!user) return 0

        const liveRows = await tx.refreshToken.findMany({
          where: {
            id: { in: rowIds },
            userId,
            revoked: false,
            expiresAt: { gt: now },
            absoluteExpiresAt: null,
          },
          select: { id: true, sessionStartedAt: true, expiresAt: true },
          orderBy: { id: 'asc' },
        })

        let count = 0
        for (const row of liveRows) {
          const absoluteExpiresAt = resolveLegacyAbsoluteExpiresAt({
            role: user.role,
            sessionStartedAt: row.sessionStartedAt,
            expiresAt: row.expiresAt,
          })
          if (user.role === 'admin') {
            const tightenedExpiresAt = row.expiresAt.getTime() <= absoluteExpiresAt.getTime()
              ? row.expiresAt
              : absoluteExpiresAt
            const alreadyPastCap = tightenedExpiresAt.getTime() <= now.getTime()
            const updated = await tx.refreshToken.updateMany({
              where: { id: row.id, userId, revoked: false, absoluteExpiresAt: null },
              data: {
                absoluteExpiresAt,
                expiresAt: tightenedExpiresAt,
                ...(alreadyPastCap ? { revoked: true, revokedAt: now, revokeReason: 'expired' } : {}),
              },
            })
            count += updated.count
          } else {
            const updated = await tx.refreshToken.updateMany({
              where: { id: row.id, userId, revoked: false, absoluteExpiresAt: null },
              data: { absoluteExpiresAt },
            })
            count += updated.count
          }
        }
        return count
      })

      totalBackfilled += userBackfilled
    }

    lastId = candidates[candidates.length - 1]!.id
    if (candidates.length < batchSize) break
  }

  return totalBackfilled
}

/**
 * Interruptible, idempotent primary-key batched backfill that populates
 * `deviceLabel` / `ipHint` and clears legacy raw `ip` / `userAgent` columns on
 * historical RefreshToken rows. Updates are scoped to one user per transaction
 * under `lockUserRefreshSessionMutations` to prevent deadlocks with concurrent
 * session revocations.
 */
export async function scrubLegacyRefreshTokenMetadata(options: {
  batchSize?: number
  maxBatches?: number
} = {}): Promise<number> {
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE
  const maxBatches = options.maxBatches ?? DEFAULT_MAX_SCRUB_BATCHES_PER_RUN
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    throw new Error('batchSize must be a positive integer')
  }
  if (!Number.isSafeInteger(maxBatches) || maxBatches < 1) {
    throw new Error('maxBatches must be a positive integer')
  }

  let lastId = 0
  let totalScrubbed = 0

  for (let batchIndex = 0; batchIndex < maxBatches; batchIndex += 1) {
    const candidates = await prisma.refreshToken.findMany({
      where: {
        id: { gt: lastId },
        OR: [{ ip: { not: null } }, { userAgent: { not: null } }],
      },
      select: { id: true, userId: true },
      orderBy: { id: 'asc' },
      take: batchSize,
    })

    if (candidates.length === 0) break

    const rowIdsByUser = new Map<number, number[]>()
    for (const candidate of candidates) {
      const ids = rowIdsByUser.get(candidate.userId)
      if (ids) ids.push(candidate.id)
      else rowIdsByUser.set(candidate.userId, [candidate.id])
    }

    for (const [userId, rowIds] of rowIdsByUser) {
      const userScrubbed = await prisma.$transaction(async tx => {
        await lockUserRefreshSessionMutations(tx, userId)
        const rows = await tx.refreshToken.findMany({
          where: {
            id: { in: rowIds },
            userId,
            OR: [{ ip: { not: null } }, { userAgent: { not: null } }],
          },
          select: {
            id: true,
            ip: true,
            userAgent: true,
            deviceLabel: true,
            ipHint: true,
          },
          orderBy: { id: 'asc' },
        })

        let count = 0
        for (const row of rows) {
          const updated = await tx.refreshToken.updateMany({
            where: {
              id: row.id,
              userId,
              OR: [{ ip: { not: null } }, { userAgent: { not: null } }],
            },
            data: {
              deviceLabel: row.deviceLabel ?? sessionDeviceLabel(row.userAgent),
              ipHint: row.ipHint ?? redactIpHint(row.ip),
              ip: null,
              userAgent: null,
            },
          })
          count += updated.count
        }
        return count
      })

      totalScrubbed += userScrubbed
    }

    lastId = candidates[candidates.length - 1]!.id
    if (candidates.length < batchSize) break
  }

  return totalScrubbed
}

/**
 * Interruptible, idempotent primary-key batched rewrite of historical raw
 * FileGrantLog.userAgent values to fixed whitelisted client summaries.
 * Already-summarized rows are recognized and left untouched.
 */
export async function scrubLegacyFileGrantUserAgents(options: {
  batchSize?: number
  maxBatches?: number
} = {}): Promise<number> {
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE
  const maxBatches = options.maxBatches ?? DEFAULT_MAX_SCRUB_BATCHES_PER_RUN
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    throw new Error('batchSize must be a positive integer')
  }
  if (!Number.isSafeInteger(maxBatches) || maxBatches < 1) {
    throw new Error('maxBatches must be a positive integer')
  }

  let lastId = 0
  let totalScrubbed = 0

  for (let batchIndex = 0; batchIndex < maxBatches; batchIndex += 1) {
    const rows = await prisma.fileGrantLog.findMany({
      where: {
        id: { gt: lastId },
        userAgent: { not: null, notIn: [...ALL_KNOWN_DEVICE_LABELS] },
      },
      select: {
        id: true,
        userAgent: true,
      },
      orderBy: { id: 'asc' },
      take: batchSize,
    })

    if (rows.length === 0) break

    const toRewrite = rows.filter(row => row.userAgent !== null && !isKnownDeviceLabel(row.userAgent))
    if (toRewrite.length > 0) {
      const batchScrubbed = await prisma.$transaction(async tx => {
        let count = 0
        for (const row of toRewrite) {
          const summary = normalizeStoredDeviceLabel(row.userAgent)
          const updated = await tx.fileGrantLog.updateMany({
            where: { id: row.id, userAgent: row.userAgent },
            data: { userAgent: summary },
          })
          count += updated.count
        }
        return count
      })
      totalScrubbed += batchScrubbed
    }

    lastId = rows[rows.length - 1]!.id
    if (rows.length < batchSize) break
  }

  return totalScrubbed
}

/**
 * Purges expired encrypted AuthNetworkSnapshot rows past their 30-day TTL.
 * Uses bounded batches with `FOR UPDATE SKIP LOCKED` and re-verifies
 * `expiresAt <= $1` on DELETE so a concurrent refresh updating `session_latest`
 * can never be deleted by an in-flight cleanup candidate.
 */
export async function cleanupExpiredAuthNetworkSnapshots(options: {
  now?: Date
  batchSize?: number
  maxBatches?: number
} = {}): Promise<{ deletedCount: number; oldestExpiredAgeSeconds: number }> {
  const now = options.now ?? new Date()
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE
  const maxBatches = options.maxBatches ?? DEFAULT_MAX_SCRUB_BATCHES_PER_RUN
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    throw new Error('batchSize must be a positive integer')
  }
  if (!Number.isSafeInteger(maxBatches) || maxBatches < 1) {
    throw new Error('maxBatches must be a positive integer')
  }

  let deletedCount = 0
  for (let batchIndex = 0; batchIndex < maxBatches; batchIndex += 1) {
    const deleted = await prisma.$queryRaw<Array<{ id: string }>>`
      WITH expired AS (
        SELECT "id"
        FROM "AuthNetworkSnapshot"
        WHERE "expiresAt" <= (${now} AT TIME ZONE 'UTC')
        ORDER BY "expiresAt", "id"
        LIMIT ${batchSize}
        FOR UPDATE SKIP LOCKED
      )
      DELETE FROM "AuthNetworkSnapshot" AS s
      USING expired
      WHERE s."id" = expired."id"
        AND s."expiresAt" <= (${now} AT TIME ZONE 'UTC')
      RETURNING s."id"
    `
    deletedCount += deleted.length
    if (deleted.length < batchSize) break
  }

  if (deletedCount > 0) {
    authNetworkExpiredDeletedTotal.inc(deletedCount)
  }

  const oldestRemaining = await prisma.authNetworkSnapshot.findFirst({
    where: { expiresAt: { lte: now } },
    orderBy: { expiresAt: 'asc' },
    select: { expiresAt: true },
  })
  const oldestExpiredAgeSeconds = oldestRemaining
    ? Math.max(0, Math.floor((now.getTime() - oldestRemaining.expiresAt.getTime()) / 1_000))
    : 0
  authNetworkOldestExpiredAgeSeconds.set(oldestExpiredAgeSeconds)

  return { deletedCount, oldestExpiredAgeSeconds }
}

/**
 * Purges expired PendingRegistration rows older than 24 hours past `expiresAt`
 * in bounded PK batches. Uses `FOR UPDATE SKIP LOCKED` and re-verifies
 * `expiresAt <= cutoff` on DELETE so an active or recently expired row is
 * never removed prematurely.
 */
export async function cleanupExpiredPendingRegistrations(options: {
  now?: Date
  graceMs?: number
  batchSize?: number
  maxBatches?: number
} = {}): Promise<number> {
  const now = options.now ?? new Date()
  const graceMs = options.graceMs ?? ONE_DAY_MS
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE
  const maxBatches = options.maxBatches ?? DEFAULT_MAX_SCRUB_BATCHES_PER_RUN
  if (!Number.isSafeInteger(graceMs) || graceMs < 0) {
    throw new Error('graceMs must be a non-negative integer')
  }
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    throw new Error('batchSize must be a positive integer')
  }
  if (!Number.isSafeInteger(maxBatches) || maxBatches < 1) {
    throw new Error('maxBatches must be a positive integer')
  }

  const cutoff = new Date(now.getTime() - graceMs)
  let deletedCount = 0
  for (let batchIndex = 0; batchIndex < maxBatches; batchIndex += 1) {
    const deleted = await prisma.$queryRaw<Array<{ id: number }>>`
      WITH expired AS (
        SELECT "id"
        FROM "PendingRegistration"
        WHERE "expiresAt" <= ${cutoff}
        ORDER BY "expiresAt" ASC, "id" ASC
        LIMIT ${batchSize}
        FOR UPDATE SKIP LOCKED
      )
      DELETE FROM "PendingRegistration" AS pr
      USING expired
      WHERE pr."id" = expired."id"
        AND pr."expiresAt" <= ${cutoff}
      RETURNING pr."id"
    `
    deletedCount += deleted.length
    if (deleted.length < batchSize) break
  }

  return deletedCount
}

export async function runAuthSessionRetentionTick(now: Date = new Date()) {
  const absoluteBackfilled = await backfillLegacyRefreshTokenAbsoluteExpiry({ now })
  const cleanup = await cleanupExpiredRefreshTokenFamilies({ now })
  const refreshTokensScrubbed = await scrubLegacyRefreshTokenMetadata()
  const fileGrantLogsScrubbed = await scrubLegacyFileGrantUserAgents()
  const networkSnapshotsCleanup = await cleanupExpiredAuthNetworkSnapshots({ now })
  const pendingRegistrationsDeleted = await cleanupExpiredPendingRegistrations({ now })

  if (
    absoluteBackfilled > 0
    || cleanup.rowsDeleted > 0
    || refreshTokensScrubbed > 0
    || fileGrantLogsScrubbed > 0
    || networkSnapshotsCleanup.deletedCount > 0
    || pendingRegistrationsDeleted > 0
  ) {
    logger.info(
      {
        absoluteBackfilled,
        rowsScanned: cleanup.rowsScanned,
        familiesDeleted: cleanup.familiesDeleted,
        rowsDeleted: cleanup.rowsDeleted,
        refreshTokensScrubbed,
        fileGrantLogsScrubbed,
        networkSnapshotsDeleted: networkSnapshotsCleanup.deletedCount,
        networkSnapshotsOldestExpiredAgeSeconds: networkSnapshotsCleanup.oldestExpiredAgeSeconds,
        pendingRegistrationsDeleted,
      },
      'auth session retention and legacy client-metadata scrub completed',
    )
  }

  return {
    absoluteBackfilled,
    ...cleanup,
    refreshTokensScrubbed,
    fileGrantLogsScrubbed,
    networkSnapshotsDeleted: networkSnapshotsCleanup.deletedCount,
    networkSnapshotsOldestExpiredAgeSeconds: networkSnapshotsCleanup.oldestExpiredAgeSeconds,
    pendingRegistrationsDeleted,
  }
}

const sessionRetentionCron = defineLeasedCron({
  name: 'authSessionRetention',
  intervalMs: RETENTION_INTERVAL_MS,
  run: async () => {
    await runAuthSessionRetentionTick()
  },
})

export function startAuthSessionRetentionCron() {
  sessionRetentionCron.start()
}

export function stopAuthSessionRetentionCron() {
  sessionRetentionCron.stop()
}
