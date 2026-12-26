import type { Prisma } from '@prisma/client'
import { config } from '../config/index.js'
import {
  buildDutyTenureKey,
  readEffectiveDutyState,
  type CsDutyStatus,
} from './csAccessPolicy.js'
import { readDbClockTimestamp } from './csLocks.js'
import {
  buildCanonicalMerchantDigest,
  clearMemberPresenceInShop,
  COLD_PG_CONCURRENCY_WINDOW_MS,
  commitShopDigest,
  deferFailedShopInRedis,
  deriveMemberPresenceState,
  deriveShopBuyerStatus,
  isPresenceRedisEnabled,
  markShopDirtyInRedis,
  parseColdOriginHint,
  parseDirtyRaw,
  readAndPruneShopLeases,
  readOrInitShopSeq,
  resolvePresenceTimings,
  revokeSessionsAndListUserShops,
  type CanonicalMemberInput,
  type ConcreteShopCsStatus,
  type CsPresenceMode,
  type CsPresenceState,
  type ParsedColdOriginHint,
  type PresenceTimings,
  type ShopCsStatusValue,
} from './csPresence.js'
import { logger } from './logger.js'
import { csPresenceEventsTotal, csPresenceSyncTotal } from './metrics.js'
import { prisma } from './prisma.js'
import { publishCsSyncBestEffortWithOutcome } from './realtimeCsSync.js'

/**
 * Multi-CS P2 aggregation, reconciliation, bounded buyer fan-out, and post-commit
 * cleanup layer (`server/src/lib/`).
 *
 * Strictly zero `modules/*` imports (AG-05 compliant), mirroring `supportCsSync.ts`.
 * Never executes Redis I/O inside a PostgreSQL transaction.
 */

type DbClient = Prisma.TransactionClient | typeof prisma

const MAX_RECONCILE_ATTEMPTS = 3
const BUYER_FANOUT_LIMIT = 200
const BUYER_FANOUT_CONCURRENCY = 10
const BUYER_ACTIVITY_WINDOW_MS = 24 * 60 * 60 * 1000

/**
 * Exact mirror of `merchantCapabilities(status, ownerBanned, ownerRole).includes('orders.existing.write')`
 * in `server/src/modules/merchantGovernance/accessPolicy.ts:50-71`.
 */
export function merchantCanHandleManualCs(
  status: string | null,
  ownerBanned: boolean,
  ownerRole: string | null,
): boolean {
  if (ownerBanned || ownerRole === 'admin' || !status) return false
  if (status === 'active') return ownerRole === 'merchant'
  if (status === 'suspended') return true
  return false
}

/** Exact mirror of `merchantCapabilities(...).includes('history.read')`. */
function merchantHasHistoryRead(
  status: string | null,
  ownerBanned: boolean,
  ownerRole: string | null,
): boolean {
  if (ownerBanned || ownerRole === 'admin' || !status) return false
  return true
}

/**
 * Batch live-ban check (zero N+1), strictly mirroring `accountGovernance/status.ts`
 * and `supportCsSync.ts`.
 */
export async function findBannedUserIds(
  db: DbClient,
  userIds: readonly number[],
  now: Date,
): Promise<Set<number>> {
  const uniqueIds = [...new Set(userIds.filter((id) => Number.isInteger(id) && id > 0))]
  const banned = new Set<number>()
  if (uniqueIds.length === 0) return banned

  const users = await db.user.findMany({
    where: { id: { in: uniqueIds } },
    select: {
      id: true,
      status: true,
      accountBans: { where: { releasedAt: null }, select: { expiresAt: true } },
    },
  })
  const byId = new Map(users.map((u) => [u.id, u]))
  const legacyCheckIds: number[] = []

  for (const uid of uniqueIds) {
    const user = byId.get(uid)
    if (!user) {
      banned.add(uid)
      continue
    }
    if (user.accountBans.some((b) => b.expiresAt === null || b.expiresAt.getTime() > now.getTime())) {
      banned.add(uid)
      continue
    }
    if (user.status === 'active' || user.status === '正常') continue
    if (!['banned', '已封禁'].includes(user.status)) {
      banned.add(uid)
      continue
    }
    if (user.accountBans.length > 0) continue
    legacyCheckIds.push(uid)
  }

  if (legacyCheckIds.length > 0) {
    const historicalRows = await db.accountBan.findMany({
      where: { userId: { in: legacyCheckIds } },
      distinct: ['userId'],
      select: { userId: true },
    })
    const hasHistorical = new Set(historicalRows.map((r) => r.userId))
    for (const uid of legacyCheckIds) {
      if (!hasHistorical.has(uid)) banned.add(uid)
    }
  }

  return banned
}

export type ShopMemberPgRow = {
  userId: number
  nickname: string | null
  email: string
  role: 'owner' | 'staff'
  staffId: number | null
  staffIdNum: number
  dutyTenureKey: string
  dutyStatus: CsDutyStatus
  effectiveDutyStatus: CsDutyStatus
  dutyVersion: number
  dutyStatusUpdatedAt: Date | null
  isBanned: boolean
}

export type ShopPresencePgSnapshot = {
  merchantId: number
  ownerUserId: number
  merchantStatus: string
  ownerRole: string
  ownerBanned: boolean
  lifecycleVersion: number
  canHandleManualCs: boolean
  hasHistoryRead: boolean
  dbNow: Date
  members: ShopMemberPgRow[]
  pgStateSignature: string
}

export async function loadShopPresencePgSnapshot(
  db: DbClient,
  merchantId: number,
): Promise<ShopPresencePgSnapshot | null> {
  const [dbNow, merchant, staffRows] = await Promise.all([
    readDbClockTimestamp(db),
    db.merchant.findUnique({
      where: { id: merchantId },
      select: {
        id: true,
        userId: true,
        status: true,
        lifecycleVersion: true,
        user: { select: { id: true, role: true, email: true, nickname: true } },
      },
    }),
    db.merchantStaff.findMany({
      where: { merchantId, status: 'active' },
      select: {
        id: true,
        userId: true,
        user: { select: { id: true, email: true, nickname: true } },
      },
      orderBy: { id: 'asc' },
    }),
  ])
  if (!merchant) return null

  const memberUserIds = [...new Set([merchant.userId, ...staffRows.map((s) => s.userId)])]
  const [dutyRows, bannedSet] = await Promise.all([
    db.merchantCsDutyState.findMany({
      where: { merchantId, userId: { in: memberUserIds } },
      select: { userId: true, staffId: true, dutyStatus: true, statusUpdatedAt: true, version: true },
    }),
    findBannedUserIds(db, memberUserIds, dbNow),
  ])
  const dutyByUser = new Map(dutyRows.map((d) => [d.userId, d]))

  const ownerBanned = bannedSet.has(merchant.userId)
  const canHandleManualCs = merchantCanHandleManualCs(merchant.status, ownerBanned, merchant.user.role)
  const hasHistoryRead = merchantHasHistoryRead(merchant.status, ownerBanned, merchant.user.role)

  const members: ShopMemberPgRow[] = []
  const ownerEffective = readEffectiveDutyState(dutyByUser.get(merchant.userId) ?? null, {
    merchantId,
    memberRole: 'owner',
    staffId: null,
  })
  members.push({
    userId: merchant.userId,
    nickname: merchant.user.nickname,
    email: merchant.user.email,
    role: 'owner',
    staffId: null,
    staffIdNum: 0,
    dutyTenureKey: buildDutyTenureKey({ merchantId, memberRole: 'owner', staffId: null }),
    dutyStatus: ownerEffective.dutyStatus,
    effectiveDutyStatus: ownerBanned ? 'offline' : ownerEffective.dutyStatus,
    dutyVersion: ownerEffective.version,
    dutyStatusUpdatedAt: ownerEffective.statusUpdatedAt,
    isBanned: ownerBanned,
  })

  for (const s of staffRows) {
    if (s.userId === merchant.userId) continue
    const isBanned = bannedSet.has(s.userId)
    const effective = readEffectiveDutyState(dutyByUser.get(s.userId) ?? null, {
      merchantId,
      memberRole: 'staff',
      staffId: s.id,
    })
    members.push({
      userId: s.userId,
      nickname: s.user.nickname,
      email: s.user.email,
      role: 'staff',
      staffId: s.id,
      staffIdNum: s.id,
      dutyTenureKey: buildDutyTenureKey({ merchantId, memberRole: 'staff', staffId: s.id }),
      dutyStatus: effective.dutyStatus,
      effectiveDutyStatus: isBanned ? 'offline' : effective.dutyStatus,
      dutyVersion: effective.version,
      dutyStatusUpdatedAt: effective.statusUpdatedAt,
      isBanned,
    })
  }

  const sortedForSig = [...members].sort((a, b) => a.userId - b.userId)
  const pgStateSignature =
    `${canHandleManualCs ? 1 : 0}:${merchant.lifecycleVersion}|`
    + sortedForSig
      .map(
        (m) =>
          `${m.userId}:${m.dutyTenureKey}:${m.role}:${m.effectiveDutyStatus}:${m.dutyVersion}:${m.isBanned ? 1 : 0}`,
      )
      .join(',')

  return {
    merchantId,
    ownerUserId: merchant.userId,
    merchantStatus: merchant.status,
    ownerRole: merchant.user.role,
    ownerBanned,
    lifecycleVersion: merchant.lifecycleVersion,
    canHandleManualCs,
    hasHistoryRead,
    dbNow,
    members,
    pgStateSignature,
  }
}

/**
 * Pure-PG shop state baseline signature captured inside a mutating transaction
 * right before commit (zero Redis I/O inside PG tx).
 */
export async function computeShopPgStateSignature(
  tx: Prisma.TransactionClient,
  merchantId: number,
): Promise<string | null> {
  const snapshot = await loadShopPresencePgSnapshot(tx, merchantId)
  return snapshot?.pgStateSignature ?? null
}

export type MerchantPresenceMemberProjection = {
  userId: number
  nickname: string | null
  email: string | null
  role: 'owner' | 'staff'
  dutyStatus: CsDutyStatus
  dutyStatusUpdatedAt: string | null
  isConnected: boolean | null
  presenceState: CsPresenceState
  activeLeaseCount: number | null
}

export type MerchantShopPresenceView = {
  presenceMode: CsPresenceMode
  asOf: string
  leaseTtlMs: number
  heartbeatIntervalMs: number
  shopStatus: ShopCsStatusValue
  summary: {
    totalMembers: number
    onlineActiveCount: number | null
    onlinePausedCount: number | null
    disconnectedActiveCount: number | null
    connectedCount: number | null
  }
  self: {
    userId: number
    dutyStatus: CsDutyStatus
    dutyTenureKey: string
    isConnected: boolean | null
    presenceState: CsPresenceState
    activeLeaseCount: number | null
  }
  members: MerchantPresenceMemberProjection[]
}

export type BuyerShopCsStatus = {
  status: ShopCsStatusValue
  presenceMode: CsPresenceMode
}

function buildShopPresenceProjection(
  pg: ShopPresencePgSnapshot,
  presenceMode: CsPresenceMode,
  rawCounts: readonly number[] | null,
  viewer: { userId: number; isOwner: boolean } | null,
  timings: PresenceTimings,
  asOfDate: Date,
): {
  shopStatus: ShopCsStatusValue
  concreteShopStatus: ConcreteShopCsStatus | null
  canonicalMembers: CanonicalMemberInput[]
  members: MerchantPresenceMemberProjection[]
  summary: MerchantShopPresenceView['summary']
  self: MerchantShopPresenceView['self'] | null
} {
  let onlineActiveCount = 0
  let onlinePausedCount = 0
  let disconnectedActiveCount = 0
  let connectedCount = 0

  const canonicalMembers: CanonicalMemberInput[] = []
  const members: MerchantPresenceMemberProjection[] = []

  for (let i = 0; i < pg.members.length; i += 1) {
    const m = pg.members[i]
    const rawCount = rawCounts ? Math.max(0, rawCounts[i] ?? 0) : null
    const effectiveCount =
      presenceMode === 'redis' && rawCount !== null
        ? m.isBanned || !pg.canHandleManualCs
          ? 0
          : rawCount
        : null
    const { isConnected, presenceState } = deriveMemberPresenceState(
      presenceMode,
      m.effectiveDutyStatus,
      effectiveCount,
    )
    if (presenceMode === 'redis') {
      if (presenceState === 'online') onlineActiveCount += 1
      else if (presenceState === 'paused') onlinePausedCount += 1
      else if (presenceState === 'away') disconnectedActiveCount += 1
      if (isConnected) connectedCount += 1
    }

    canonicalMembers.push({
      userId: m.userId,
      dutyTenureKey: m.dutyTenureKey,
      role: m.role,
      dutyStatus: m.effectiveDutyStatus,
      presenceState,
    })

    // Privacy boundary: email is strictly owner-only; never expose leaseId or sid.
    members.push({
      userId: m.userId,
      nickname: m.nickname,
      email: viewer?.isOwner ? m.email : null,
      role: m.role,
      dutyStatus: m.dutyStatus,
      dutyStatusUpdatedAt: m.dutyStatusUpdatedAt ? m.dutyStatusUpdatedAt.toISOString() : null,
      isConnected,
      presenceState,
      // Never expose other members' exact device/lease count; expose self only.
      activeLeaseCount: viewer && viewer.userId === m.userId ? effectiveCount : null,
    })
  }

  const shopStatus = deriveShopBuyerStatus(pg.canHandleManualCs, presenceMode, canonicalMembers)
  const concreteShopStatus: ConcreteShopCsStatus | null =
    shopStatus === 'unknown' ? null : shopStatus

  const summary: MerchantShopPresenceView['summary'] =
    presenceMode === 'redis'
      ? {
          totalMembers: members.length,
          onlineActiveCount,
          onlinePausedCount,
          disconnectedActiveCount,
          connectedCount,
        }
      : {
          totalMembers: members.length,
          onlineActiveCount: null,
          onlinePausedCount: null,
          disconnectedActiveCount: null,
          connectedCount: null,
        }

  let selfView: MerchantShopPresenceView['self'] | null = null
  if (viewer) {
    const foundPg = pg.members.find((m) => m.userId === viewer.userId)
    const foundProj = members.find((m) => m.userId === viewer.userId)
    if (foundPg && foundProj) {
      selfView = {
        userId: foundPg.userId,
        dutyStatus: foundPg.dutyStatus,
        dutyTenureKey: foundPg.dutyTenureKey,
        isConnected: foundProj.isConnected,
        presenceState: foundProj.presenceState,
        activeLeaseCount: foundProj.activeLeaseCount,
      }
    }
  }

  void asOfDate
  void timings

  return {
    shopStatus,
    concreteShopStatus,
    canonicalMembers,
    members,
    summary,
    self: selfView,
  }
}

async function hasRecentOtherPgMutation(
  db: DbClient,
  pg: ShopPresencePgSnapshot,
  parsedHint: ParsedColdOriginHint,
): Promise<boolean> {
  const cutoff = new Date(pg.dbNow.getTime() - COLD_PG_CONCURRENCY_WINDOW_MS)
  const memberUserIds = pg.members.map((m) => m.userId)
  const banUserIds = [...new Set([pg.ownerUserId, ...memberUserIds])]

  const [recentDuty, recentRevokedStaff, recentLifecycle, recentBan] = await Promise.all([
    db.merchantCsDutyState.findFirst({
      where: {
        merchantId: pg.merchantId,
        version: { gt: 0 },
        statusUpdatedAt: { gte: cutoff },
        ...(parsedHint.kind === 'duty_change' ? { userId: { not: parsedHint.userId } } : {}),
      },
      select: { userId: true },
    }),
    db.merchantStaff.findFirst({
      where: {
        merchantId: pg.merchantId,
        status: 'revoked',
        revokedAt: { gte: cutoff },
        ...(parsedHint.kind === 'member_removed' ? { id: { not: parsedHint.staffId } } : {}),
      },
      select: { id: true },
    }),
    db.merchantLifecycleEvent.findFirst({
      where: {
        merchantId: pg.merchantId,
        createdAt: { gte: cutoff },
      },
      select: { id: true },
    }),
    db.accountBan.findFirst({
      where: {
        userId: { in: banUserIds },
        OR: [
          { createdAt: { gte: cutoff } },
          { releasedAt: { gte: cutoff } },
          { releasedAt: null, expiresAt: { gte: cutoff, lte: pg.dbNow } },
        ],
      },
      select: { id: true },
    }),
  ])

  return Boolean(recentDuty || recentRevokedStaff || recentLifecycle || recentBan)
}

function reconstructColdPriorBuyerStatus(
  pg: ShopPresencePgSnapshot,
  rawCounts: readonly number[],
  parsedHint: ParsedColdOriginHint,
): ConcreteShopCsStatus | '' {
  if (parsedHint.kind === 'multi') return ''

  const priorMembers: Array<{ dutyStatus: CsDutyStatus; presenceState: CsPresenceState }> = []

  for (let i = 0; i < pg.members.length; i += 1) {
    const m = pg.members[i]
    if (parsedHint.kind === 'member_added' && m.userId === parsedHint.userId) {
      continue
    }
    let priorDuty: CsDutyStatus = m.effectiveDutyStatus
    let priorCount = m.isBanned || !pg.canHandleManualCs ? 0 : Math.max(0, rawCounts[i] ?? 0)

    if (parsedHint.kind === 'lease_online' && m.userId === parsedHint.userId) {
      priorCount = 0
    } else if (parsedHint.kind === 'lease_offline' && m.userId === parsedHint.userId) {
      priorCount = m.isBanned || !pg.canHandleManualCs ? 0 : 1
    } else if (parsedHint.kind === 'duty_change' && m.userId === parsedHint.userId) {
      priorDuty = m.isBanned ? 'offline' : parsedHint.prevDutyStatus
    } else if (parsedHint.kind === 'leases_pruned' && parsedHint.userIds.includes(m.userId)) {
      priorCount = m.isBanned || !pg.canHandleManualCs ? 0 : 1
    }

    const { presenceState } = deriveMemberPresenceState('redis', priorDuty, priorCount)
    priorMembers.push({ dutyStatus: priorDuty, presenceState })
  }

  if (parsedHint.kind === 'member_removed') {
    const priorCount = pg.canHandleManualCs && parsedHint.prevConnected ? 1 : 0
    const { presenceState } = deriveMemberPresenceState('redis', parsedHint.prevDutyStatus, priorCount)
    priorMembers.push({ dutyStatus: parsedHint.prevDutyStatus, presenceState })
  }

  const derived = deriveShopBuyerStatus(pg.canHandleManualCs, 'redis', priorMembers)
  return derived === 'unknown' ? '' : derived
}

async function emitChunkedPresenceSync(
  userIds: readonly number[],
  scope: 'merchant' | 'buyer',
  trigger: string,
): Promise<void> {
  const uniqueIds = [...new Set(userIds.filter((id) => Number.isInteger(id) && id > 0))]
  for (let i = 0; i < uniqueIds.length; i += BUYER_FANOUT_CONCURRENCY) {
    const chunk = uniqueIds.slice(i, i + BUYER_FANOUT_CONCURRENCY)
    await Promise.all(
      chunk.map(async (uid) => {
        const outcome = await publishCsSyncBestEffortWithOutcome(uid, scope, trigger)
        const metricOutcome = outcome === 'sent' ? 'sent' : outcome === 'disabled' ? 'disabled' : 'error'
        csPresenceSyncTotal.inc({ scope, trigger, outcome: metricOutcome })
      }),
    )
  }
}

/**
 * Bounded cross-channel buyer fan-out query (design.md §5.2):
 * - After-sales: `requesterUserId`, `channel='merchant'`, `status IN ['open','waiting_requester','resolved']`,
 *   `lastVisibleActivityAt >= cutoff24h` (internal notes never skew order), `take: 200`.
 * - Pre-sales: `buyerUserId`, `status IN ['open','grace']`, `lastActivityAt >= cutoff24h`, `take: 200`.
 * Deduplicated, sorted by most-recent buyer-visible activity desc, capped at 200, single batch ban check.
 */
export async function findActiveShopBuyerRecipients(
  merchantId: number,
  dbNow: Date,
): Promise<number[]> {
  const cutoff24h = new Date(dbNow.getTime() - BUYER_ACTIVITY_WINDOW_MS)
  const [afterSalesRows, preSalesRows] = await Promise.all([
    prisma.supportTicket.findMany({
      where: {
        merchantId,
        channel: 'merchant',
        status: { in: ['open', 'waiting_requester', 'resolved'] },
        lastVisibleActivityAt: { gte: cutoff24h },
      },
      select: { requesterUserId: true, lastVisibleActivityAt: true },
      orderBy: { lastVisibleActivityAt: 'desc' },
      take: BUYER_FANOUT_LIMIT,
    }),
    prisma.preSalesConversation.findMany({
      where: {
        merchantId,
        status: { in: ['open', 'grace'] },
        lastActivityAt: { gte: cutoff24h },
      },
      select: { buyerUserId: true, lastActivityAt: true },
      orderBy: { lastActivityAt: 'desc' },
      take: BUYER_FANOUT_LIMIT,
    }),
  ])

  const latestByBuyer = new Map<number, number>()
  for (const row of afterSalesRows) {
    const ts = row.lastVisibleActivityAt.getTime()
    const prev = latestByBuyer.get(row.requesterUserId)
    if (prev === undefined || ts > prev) latestByBuyer.set(row.requesterUserId, ts)
  }
  for (const row of preSalesRows) {
    const ts = row.lastActivityAt.getTime()
    const prev = latestByBuyer.get(row.buyerUserId)
    if (prev === undefined || ts > prev) latestByBuyer.set(row.buyerUserId, ts)
  }

  const ranked = [...latestByBuyer.entries()]
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .slice(0, BUYER_FANOUT_LIMIT)
    .map(([uid]) => uid)

  if (ranked.length === 0) return []
  const banned = await findBannedUserIds(prisma, ranked, dbNow)
  return ranked.filter((uid) => !banned.has(uid))
}

export type ReconcileShopPresenceOptions = {
  trigger: string
  originSeq?: number
  alreadyNotifiedMerchantUserIds?: readonly number[]
  expectedPgSignature?: string | null
  viewer?: { userId: number; isOwner: boolean } | null
  timings?: Partial<PresenceTimings>
}

export type ReconcileShopPresenceResult = {
  ok: boolean
  presenceMode: CsPresenceMode
  emitMerchant: boolean
  emitBuyer: boolean
  shopPresence: MerchantShopPresenceView | null
}

/**
 * Four-step recoverable shop presence convergence (`design.md §3.4`):
 * 1. `READ_SHOP_SEQ_LUA` (`seqBefore >= 1`)
 * 2. PG snapshot + `dbNow`
 * 3. `READ_AND_PRUNE_SHOP_LEASES_LUA(mode='reconcile', expectedSeq=seqBefore)` + 4-guard cold proof
 * 4. `COMMIT_SHOP_DIGEST_LUA(commitSeq=liveSeq)` + bounded retry / `DEFER_FAILED_SHOP_LUA`
 * 5. Separated best-effort `cs.sync` fan-out with accurate outcome metrics
 */
export async function reconcileAndPublishShopPresence(
  merchantId: number,
  options: ReconcileShopPresenceOptions,
): Promise<ReconcileShopPresenceResult> {
  const timings = resolvePresenceTimings(options.timings)
  if (!isPresenceRedisEnabled()) {
    const pg = options.viewer ? await loadShopPresencePgSnapshot(prisma, merchantId) : null
    const view = pg && options.viewer
      ? buildMerchantViewFromSnapshot(pg, 'disabled', null, options.viewer, timings, pg.dbNow)
      : null
    return {
      ok: false,
      presenceMode: 'disabled',
      emitMerchant: false,
      emitBuyer: false,
      shopPresence: view,
    }
  }

  try {
    for (let attempt = 0; attempt < MAX_RECONCILE_ATTEMPTS; attempt += 1) {
      // Step 1: read or atomically initialize shop seq >= 1.
      const seqBefore = await readOrInitShopSeq(merchantId, timings)

      // Step 2: lock-free PG snapshot + dbNow.
      const pg = await loadShopPresencePgSnapshot(prisma, merchantId)
      if (!pg) {
        return {
          ok: true,
          presenceMode: 'redis',
          emitMerchant: false,
          emitBuyer: false,
          shopPresence: null,
        }
      }

      // Step 3: seq-verified prune & counts.
      const pruned = await readAndPruneShopLeases(
        {
          merchantId,
          mode: 'reconcile',
          expectedSeq: seqBefore,
          members: pg.members.map((m) => ({
            userId: m.userId,
            dutyTenureKey: m.dutyTenureKey,
            staffIdNum: m.staffIdNum,
          })),
        },
        timings,
      )
      if (pruned.status === 'SEQ_CONFLICT') {
        csPresenceEventsTotal.inc({ event: 'reconcile', outcome: 'seq_conflict' })
        continue
      }

      const asOfDate = new Date(pruned.nowMs || Date.now())
      const proj = buildShopPresenceProjection(
        pg,
        'redis',
        pruned.counts,
        options.viewer ?? null,
        timings,
        asOfDate,
      )
      const concreteBuyerStatus: ConcreteShopCsStatus = proj.concreteShopStatus ?? 'human_offline'
      const merchantDigest = buildCanonicalMerchantDigest(
        pg.canHandleManualCs,
        concreteBuyerStatus,
        proj.canonicalMembers,
      )

      // Cold-start 4-guard proof (only runs when digestKey is absent & dirtyKey exists; zero warm overhead).
      let fallbackPrevBuyerStatus: ConcreteShopCsStatus | '' = ''
      if (!pruned.hasDigest && pruned.liveDirtyRaw) {
        const parsedDirty = parseDirtyRaw(pruned.liveDirtyRaw)
        if (parsedDirty && parsedDirty.dirtySeq === pruned.liveSeq) {
          const parsedHint = parseColdOriginHint(parsedDirty.coldOriginHint)
          const ageMs = pruned.nowMs - parsedDirty.originCreatedAtMs
          const proofFresh =
            parsedDirty.originCreatedAtMs > 0
            && ageMs >= 0
            && ageMs <= timings.coldProofMaxAgeMs
          const pgSigMatches =
            options.expectedPgSignature == null
            || pg.pgStateSignature === options.expectedPgSignature

          if (parsedHint.kind !== 'multi' && proofFresh && pgSigMatches) {
            const otherMutated = await hasRecentOtherPgMutation(prisma, pg, parsedHint)
            if (!otherMutated) {
              fallbackPrevBuyerStatus = reconstructColdPriorBuyerStatus(pg, pruned.counts, parsedHint)
            }
          }
        }
      }

      // Eligible merchant recipients for team presence updates (non-banned shop members when shop retains history.read).
      const allMerchantRecipientIds = pg.hasHistoryRead
        ? pg.members.filter((m) => !m.isBanned).map((m) => m.userId)
        : []

      const originMatched =
        options.originSeq !== undefined
        && seqBefore === options.originSeq
        && pruned.liveSeq === options.originSeq
      const alreadySet = new Set(options.alreadyNotifiedMerchantUserIds ?? [])
      const hasMerchantDeduction = originMatched && alreadySet.size > 0
      const remainingMerchantRecipientIds = hasMerchantDeduction
        ? allMerchantRecipientIds.filter((uid) => !alreadySet.has(uid))
        : allMerchantRecipientIds

      // Step 4: commit digest atomically.
      const commit = await commitShopDigest(
        {
          merchantId,
          commitSeq: pruned.liveSeq,
          merchantDigest,
          buyerShopStatus: concreteBuyerStatus,
          fallbackPrevBuyerStatus,
          hasOriginSeq: originMatched,
          originSeq: options.originSeq ?? 0,
          hasMerchantDeduction,
          remainingRecipientCount: remainingMerchantRecipientIds.length,
          totalMerchantRecipientCount: allMerchantRecipientIds.length,
        },
        timings,
      )

      if (commit.status === 'STALE') {
        csPresenceEventsTotal.inc({ event: 'reconcile', outcome: 'stale' })
        continue
      }

      csPresenceEventsTotal.inc({ event: 'reconcile', outcome: 'ok' })

      // Step 5: best-effort fan-out (separated from digest commit so NOTIFY failures never cause infinite loops).
      if (commit.emitMerchant) {
        const targets = commit.emitAllMerchant
          ? allMerchantRecipientIds
          : remainingMerchantRecipientIds
        await emitChunkedPresenceSync(targets, 'merchant', options.trigger)
      }
      if (commit.emitBuyer) {
        const buyers = await findActiveShopBuyerRecipients(merchantId, pg.dbNow)
        if (buyers.length > 0) {
          await emitChunkedPresenceSync(buyers, 'buyer', options.trigger)
        }
      }

      const shopPresence: MerchantShopPresenceView | null =
        options.viewer && proj.self
          ? {
              presenceMode: 'redis',
              asOf: asOfDate.toISOString(),
              leaseTtlMs: timings.leaseTtlMs,
              heartbeatIntervalMs: timings.heartbeatIntervalMs,
              shopStatus: proj.shopStatus,
              summary: proj.summary,
              self: proj.self,
              members: proj.members,
            }
          : null

      return {
        ok: true,
        presenceMode: 'redis',
        emitMerchant: commit.emitMerchant,
        emitBuyer: commit.emitBuyer,
        shopPresence,
      }
    }

    // Exhausted retries under high contention: preserve dirtyKey & defer 5s for sweeper convergence.
    csPresenceEventsTotal.inc({ event: 'reconcile', outcome: 'deferred' })
    await deferFailedShopInRedis(merchantId, 5_000, timings).catch((err) => {
      logger.warn({ err, merchantId, trigger: options.trigger }, 'cs presence defer after retry exhaustion failed')
    })
    const fallbackRead = options.viewer
      ? await readMerchantShopPresenceWithMode(
          { merchantId, userId: options.viewer.userId, isOwner: options.viewer.isOwner },
          timings,
        ).catch(() => ({ presenceMode: 'degraded' as const, shopPresence: null }))
      : { presenceMode: 'redis' as const, shopPresence: null }
    return {
      ok: false,
      presenceMode: fallbackRead.presenceMode,
      emitMerchant: false,
      emitBuyer: false,
      shopPresence: fallbackRead.shopPresence,
    }
  } catch (err) {
    logger.warn({ err, merchantId, trigger: options.trigger }, 'cs presence reconcile degraded')
    csPresenceEventsTotal.inc({ event: 'reconcile', outcome: 'degraded' })
    const pg = options.viewer ? await loadShopPresencePgSnapshot(prisma, merchantId).catch(() => null) : null
    const view = pg && options.viewer
      ? buildMerchantViewFromSnapshot(pg, 'degraded', null, options.viewer, timings, pg.dbNow)
      : null
    return {
      ok: false,
      presenceMode: 'degraded',
      emitMerchant: false,
      emitBuyer: false,
      shopPresence: view,
    }
  }
}

function buildMerchantViewFromSnapshot(
  pg: ShopPresencePgSnapshot,
  presenceMode: CsPresenceMode,
  counts: readonly number[] | null,
  viewer: { userId: number; isOwner: boolean },
  timings: PresenceTimings,
  asOfDate: Date,
): MerchantShopPresenceView | null {
  const proj = buildShopPresenceProjection(pg, presenceMode, counts, viewer, timings, asOfDate)
  if (!proj.self) return null
  return {
    presenceMode,
    asOf: asOfDate.toISOString(),
    leaseTtlMs: timings.leaseTtlMs,
    heartbeatIntervalMs: timings.heartbeatIntervalMs,
    shopStatus: proj.shopStatus,
    summary: proj.summary,
    self: proj.self,
    members: proj.members,
  }
}

/**
 * Pure-PG degraded projection for heartbeat write failures (`R1 P2-03`):
 * NEVER calls Redis again so outer `presenceMode: 'degraded'` and inner
 * `shopPresence.presenceMode: 'degraded'` are strictly consistent.
 */
export async function readDegradedMerchantShopPresence(
  viewer: { merchantId: number; userId: number; isOwner: boolean },
  overrides?: Partial<PresenceTimings>,
): Promise<MerchantShopPresenceView | null> {
  const timings = resolvePresenceTimings(overrides)
  const pg = await loadShopPresencePgSnapshot(prisma, viewer.merchantId)
  if (!pg) return null
  return buildMerchantViewFromSnapshot(pg, 'degraded', null, viewer, timings, pg.dbNow)
}

/**
 * Pure passive read returning both the explicit `presenceMode` and the viewer snapshot
 * (`R2-P2-01`), so callers never lose an explicit `'degraded'` signal even when
 * `shopPresence` is `null`.
 */
export async function readMerchantShopPresenceWithMode(
  viewer: { merchantId: number; userId: number; isOwner: boolean },
  overrides?: Partial<PresenceTimings>,
): Promise<{ presenceMode: CsPresenceMode; shopPresence: MerchantShopPresenceView | null }> {
  const timings = resolvePresenceTimings(overrides)
  let pg = await loadShopPresencePgSnapshot(prisma, viewer.merchantId)
  if (!pg) {
    return {
      presenceMode: isPresenceRedisEnabled() ? 'redis' : 'disabled',
      shopPresence: null,
    }
  }

  if (!isPresenceRedisEnabled()) {
    return {
      presenceMode: 'disabled',
      shopPresence: buildMerchantViewFromSnapshot(pg, 'disabled', null, viewer, timings, pg.dbNow),
    }
  }

  try {
    let read = await readAndPruneShopLeases(
      {
        merchantId: viewer.merchantId,
        mode: 'passive_read',
        expectedSeq: -1,
        members: pg.members.map((m) => ({
          userId: m.userId,
          dutyTenureKey: m.dutyTenureKey,
          staffIdNum: m.staffIdNum,
        })),
      },
      timings,
    )
    if (read.status === 'OK' && read.counts.some((c) => c < 0)) {
      // PG snapshot lagged behind newer tenureFloor; refresh PG once and re-read.
      const refreshed = await loadShopPresencePgSnapshot(prisma, viewer.merchantId)
      if (refreshed) {
        pg = refreshed
        read = await readAndPruneShopLeases(
          {
            merchantId: viewer.merchantId,
            mode: 'passive_read',
            expectedSeq: -1,
            members: pg.members.map((m) => ({
              userId: m.userId,
              dutyTenureKey: m.dutyTenureKey,
              staffIdNum: m.staffIdNum,
            })),
          },
          timings,
        )
      }
    }
    if (read.status !== 'OK') {
      return {
        presenceMode: 'degraded',
        shopPresence: buildMerchantViewFromSnapshot(pg, 'degraded', null, viewer, timings, pg.dbNow),
      }
    }

    if (read.needsReconcile) {
      void reconcileAndPublishShopPresence(viewer.merchantId, {
        trigger: 'presence_lazy_prune',
        timings,
      }).catch((err) => {
        logger.warn({ err, merchantId: viewer.merchantId }, 'async lazy-prune presence reconcile failed')
      })
    }

    const sanitizedCounts = read.counts.map((c) => (c < 0 ? 0 : c))
    return {
      presenceMode: 'redis',
      shopPresence: buildMerchantViewFromSnapshot(
        pg,
        'redis',
        sanitizedCounts,
        viewer,
        timings,
        new Date(read.nowMs || Date.now()),
      ),
    }
  } catch (err) {
    logger.warn({ err, merchantId: viewer.merchantId }, 'readMerchantShopPresence degraded')
    csPresenceEventsTotal.inc({ event: 'read', outcome: 'degraded' })
    return {
      presenceMode: 'degraded',
      shopPresence: buildMerchantViewFromSnapshot(pg, 'degraded', null, viewer, timings, pg.dbNow),
    }
  }
}

/**
 * Pure passive read for merchant workbench (`GET /presence`, steady-state heartbeat,
 * and `GET /members` enrichment). NEVER writes `digestKey` or consumes `dirtyKey`
 * and NEVER deletes unexpired users absent from the PG snapshot.
 */
export async function readMerchantShopPresence(
  viewer: { merchantId: number; userId: number; isOwner: boolean },
  overrides?: Partial<PresenceTimings>,
): Promise<MerchantShopPresenceView | null> {
  const res = await readMerchantShopPresenceWithMode(viewer, overrides)
  return res.shopPresence
}

/**
 * Pure passive read for buyer-facing endpoints (`/pre-sales/entry`,
 * `/pre-sales/:conversationNo`, merchant `/support/tickets/:ticketNo`).
 * Returns ONLY coarse 4-state `shopCsStatus` + `presenceMode` (zero PII/counts).
 */
export async function readBuyerShopCsStatus(
  merchantId: number,
  overrides?: Partial<PresenceTimings>,
): Promise<BuyerShopCsStatus> {
  const timings = resolvePresenceTimings(overrides)
  if (!isPresenceRedisEnabled()) {
    return { status: 'unknown', presenceMode: 'disabled' }
  }

  let pg = await loadShopPresencePgSnapshot(prisma, merchantId)
  if (!pg) {
    return { status: 'human_offline', presenceMode: 'redis' }
  }

  try {
    let read = await readAndPruneShopLeases(
      {
        merchantId,
        mode: 'passive_read',
        expectedSeq: -1,
        members: pg.members.map((m) => ({
          userId: m.userId,
          dutyTenureKey: m.dutyTenureKey,
          staffIdNum: m.staffIdNum,
        })),
      },
      timings,
    )
    if (read.status === 'OK' && read.counts.some((c) => c < 0)) {
      const refreshed = await loadShopPresencePgSnapshot(prisma, merchantId)
      if (refreshed) {
        pg = refreshed
        read = await readAndPruneShopLeases(
          {
            merchantId,
            mode: 'passive_read',
            expectedSeq: -1,
            members: pg.members.map((m) => ({
              userId: m.userId,
              dutyTenureKey: m.dutyTenureKey,
              staffIdNum: m.staffIdNum,
            })),
          },
          timings,
        )
      }
    }
    if (read.status !== 'OK') {
      return { status: 'unknown', presenceMode: 'degraded' }
    }

    if (read.needsReconcile) {
      void reconcileAndPublishShopPresence(merchantId, {
        trigger: 'presence_lazy_prune',
        timings,
      }).catch((err) => {
        logger.warn({ err, merchantId }, 'async buyer lazy-prune presence reconcile failed')
      })
    }

    const sanitizedCounts = read.counts.map((c) => (c < 0 ? 0 : c))
    const proj = buildShopPresenceProjection(
      pg,
      'redis',
      sanitizedCounts,
      null,
      timings,
      new Date(read.nowMs || Date.now()),
    )
    return { status: proj.shopStatus, presenceMode: 'redis' }
  } catch (err) {
    logger.warn({ err, merchantId }, 'readBuyerShopCsStatus degraded')
    csPresenceEventsTotal.inc({ event: 'buyer_read', outcome: 'degraded' })
    return { status: 'unknown', presenceMode: 'degraded' }
  }
}

// ===========================================================================
// Post-commit hooks (all executed strictly OUTSIDE PG transactions, best-effort).
// ===========================================================================

export async function syncPresenceAfterDutyStatusChange(input: {
  merchantId: number
  userId: number
  prevDutyStatus: CsDutyStatus
  recentSelfWrite: boolean
  alreadyNotifiedMerchantUserIds: readonly number[]
  expectedPgSignature: string | null
  timings?: Partial<PresenceTimings>
}): Promise<void> {
  if (!isPresenceRedisEnabled()) return
  try {
    const coldOriginHint = input.recentSelfWrite
      ? 'MULTI'
      : `DC:${input.userId}:${input.prevDutyStatus}`
    const originSeq = await markShopDirtyInRedis(
      {
        merchantId: input.merchantId,
        forceFullMerchantNotify: input.alreadyNotifiedMerchantUserIds.length === 0,
        coldOriginHint,
      },
      input.timings,
    )
    await reconcileAndPublishShopPresence(input.merchantId, {
      trigger: 'duty_status_changed',
      originSeq,
      alreadyNotifiedMerchantUserIds: input.alreadyNotifiedMerchantUserIds,
      expectedPgSignature: input.expectedPgSignature,
      timings: input.timings,
    })
  } catch (err) {
    logger.warn({ err, merchantId: input.merchantId, userId: input.userId }, 'post-commit duty presence sync failed')
  }
}

export async function clearPresenceAfterStaffRevoked(input: {
  merchantId: number
  revokedUserId: number
  revokedStaffId: number
  prevDutyStatus: CsDutyStatus
  alreadyNotifiedMerchantUserIds: readonly number[]
  expectedPgSignature: string | null
  timings?: Partial<PresenceTimings>
}): Promise<void> {
  if (!isPresenceRedisEnabled()) return
  try {
    const revokedTenureKey = buildDutyTenureKey({
      merchantId: input.merchantId,
      memberRole: 'staff',
      staffId: input.revokedStaffId,
    })
    const cleared = await clearMemberPresenceInShop(
      {
        mode: 'revoke_tenure',
        merchantId: input.merchantId,
        userId: input.revokedUserId,
        revokedTenureKey,
        revokedStaffIdNum: input.revokedStaffId,
        prevDutyStatus: input.prevDutyStatus,
        forceFullMerchantNotify: input.alreadyNotifiedMerchantUserIds.length === 0,
      },
      input.timings,
    )
    await reconcileAndPublishShopPresence(input.merchantId, {
      trigger: 'staff_revoked',
      originSeq: cleared.originSeq,
      alreadyNotifiedMerchantUserIds: input.alreadyNotifiedMerchantUserIds,
      expectedPgSignature: input.expectedPgSignature,
      timings: input.timings,
    })
  } catch (err) {
    logger.warn(
      { err, merchantId: input.merchantId, revokedUserId: input.revokedUserId },
      'post-commit staff revocation presence cleanup failed',
    )
  }
}

export async function advancePresenceAfterStaffHired(input: {
  merchantId: number
  userId: number
  newStaffId: number
  expectedPgSignature: string | null
  timings?: Partial<PresenceTimings>
}): Promise<void> {
  if (!isPresenceRedisEnabled()) return
  try {
    const advanced = await clearMemberPresenceInShop(
      {
        mode: 'rehire_floor',
        merchantId: input.merchantId,
        userId: input.userId,
        newStaffIdNum: input.newStaffId,
      },
      input.timings,
    )
    await reconcileAndPublishShopPresence(input.merchantId, {
      trigger: 'staff_joined',
      originSeq: advanced.originSeq,
      expectedPgSignature: input.expectedPgSignature,
      timings: input.timings,
    })
  } catch (err) {
    logger.warn(
      { err, merchantId: input.merchantId, userId: input.userId },
      'post-commit staff hire presence advance failed',
    )
  }
}

/**
 * Exact session-scoped post-commit cleanup (`design.md §3.3 #4-5 & §5.1`).
 * Never wipes newly logged-in sessions; writes tombstones BEFORE reading reverse index.
 */
export async function clearPresenceForRevokedSessions(
  userId: number,
  revokedSessionIds: readonly string[],
  options?: {
    trigger?: string
    extraAffectedMerchantIds?: readonly number[]
    skipReconcileMerchantIds?: readonly number[]
    forceFullByMerchant?: ReadonlyMap<number, boolean>
    timings?: Partial<PresenceTimings>
  },
): Promise<Map<number, { transitioned: boolean; originSeq: number }>> {
  const outcomes = new Map<number, { transitioned: boolean; originSeq: number }>()
  if (!isPresenceRedisEnabled()) return outcomes
  const uniqueSids = [...new Set(revokedSessionIds.filter((s) => typeof s === 'string' && s.length > 0))]
  if (uniqueSids.length === 0) return outcomes

  const skipSet = new Set(options?.skipReconcileMerchantIds ?? [])

  try {
    const shopsFromIndex = await revokeSessionsAndListUserShops(userId, uniqueSids, options?.timings)
    const targetShopIds = [
      ...new Set([...shopsFromIndex, ...(options?.extraAffectedMerchantIds ?? [])]),
    ].filter((id) => Number.isInteger(id) && id > 0)

    for (const merchantId of targetShopIds) {
      const forceFullMerchantNotify = options?.forceFullByMerchant?.get(merchantId)
      const cleared = await clearMemberPresenceInShop(
        {
          mode: 'sessions',
          merchantId,
          userId,
          revokedSessionIds: uniqueSids,
          ...(forceFullMerchantNotify !== undefined ? { forceFullMerchantNotify } : {}),
        },
        options?.timings,
      )
      outcomes.set(merchantId, {
        transitioned: cleared.transitioned,
        originSeq: cleared.originSeq,
      })
      if (cleared.transitioned && !skipSet.has(merchantId)) {
        await reconcileAndPublishShopPresence(merchantId, {
          trigger: options?.trigger ?? 'session_revoked',
          timings: options?.timings,
        })
      }
    }
  } catch (err) {
    logger.warn({ err, userId, sidCount: uniqueSids.length }, 'post-commit session presence cleanup failed')
  }
  return outcomes
}

export async function syncPresenceAfterShopGovernanceChange(input: {
  merchantId: number
  trigger: string
  alreadyNotifiedMerchantUserIds?: readonly number[]
  existingOriginSeq?: number
  timings?: Partial<PresenceTimings>
}): Promise<void> {
  if (!isPresenceRedisEnabled()) return
  try {
    const already = input.alreadyNotifiedMerchantUserIds ?? []
    const originSeq =
      input.existingOriginSeq !== undefined && input.existingOriginSeq > 0
        ? input.existingOriginSeq
        : await markShopDirtyInRedis(
            {
              merchantId: input.merchantId,
              forceFullMerchantNotify: already.length === 0,
              coldOriginHint: 'MULTI',
            },
            input.timings,
          )
    await reconcileAndPublishShopPresence(input.merchantId, {
      trigger: input.trigger,
      originSeq,
      alreadyNotifiedMerchantUserIds: already,
      timings: input.timings,
    })
  } catch (err) {
    logger.warn({ err, merchantId: input.merchantId, trigger: input.trigger }, 'post-commit governance presence sync failed')
  }
}

/** Export default config timing reference for API responses. */
export function getConfiguredPresenceTimings() {
  return {
    leaseTtlMs: config.csPresence.leaseTtlMs,
    heartbeatIntervalMs: config.csPresence.heartbeatIntervalMs,
  }
}
