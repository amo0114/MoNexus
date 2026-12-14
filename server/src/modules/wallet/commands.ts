import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { badRequest, conflict, HttpError, notFound, pointBalanceConflict, pointInsufficient } from '../../lib/httpError.js'
import { computeGraceExpiryUtc, type PointBucket, type PointLogBucket } from '../../lib/pointBuckets.js'
import {
  assertBucketSplit,
  assertPositivePointAmount,
  consumeHeldBucketPoints,
  creditBucketPoints,
  creditSandboxPoints,
  debitBucketPoints,
  expireCheckinPoints,
  holdBucketPoints,
  reclassifyGeneralToCheckin,
  releaseHeldBucketPoints,
  type PointAccountBalances,
} from './balance.js'
import {
  applyMovements,
  availableInLots,
  outstandingAllocations,
  pickLots,
  type Movement,
  type OutstandingAllocation,
  type Pick,
} from './allocation.js'
import type { BucketSplit, LotFilter, WalletContext, WalletOperationKind, WalletOriginKind, WalletResult } from './types.js'

type Tx = Prisma.TransactionClient

const DEFAULT_LOG_TYPE: Partial<Record<WalletOperationKind, string>> = {
  credit: 'in',
  spend: 'out',
  reserve: 'hold',
  capture: 'out',
  reversal: 'out',
  release: 'release',
  refund: 'refund',
  legacy_refund: 'refund',
  expire: 'expire',
  sandbox_credit: 'sandbox_in',
}

function requestHash(kind: WalletOperationKind, ctx: WalletContext, params: Record<string, unknown>): string {
  const body = JSON.stringify({
    kind,
    userId: ctx.userId,
    source: [ctx.source.kind, String(ctx.source.id)],
    reasonCode: ctx.reasonCode,
    params,
  })
  return createHash('sha256').update(body).digest('hex')
}

export type AccountRow = PointAccountBalances & { walletInitializedAt: Date | null }

/** Post-lock database wall clock; avoids transaction-start freezing across midnight. */
export async function dbClockTimestamp(tx: Tx): Promise<Date> {
  const rows = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`
  return rows[0].now
}

function classifyLogBucket(general: number, checkin: number): PointLogBucket | null {
  if (general > 0 && checkin > 0) return 'mixed'
  if (checkin > 0) return 'checkin'
  if (general > 0) return 'general'
  return null
}

function sumPicksByBucket(picks: Pick[]): BucketSplit {
  let general = 0
  let checkin = 0
  for (const p of picks) {
    if (p.bucket === 'checkin') checkin += p.points
    else general += p.points
  }
  return { general, checkin }
}

/**
 * Pure account lock + one-time legacy balance initialization.
 * Intentionally does NOT run expiry settlement so replay lookups and
 * multi-account pre-locks never cause unexpected economic side effects.
 */
export async function lockAccount(tx: Tx, userId: number): Promise<AccountRow> {
  const rows = await tx.$queryRaw<AccountRow[]>`
    SELECT "balance", "frozenBalance", "generalBalance", "generalFrozen", "checkinBalance", "checkinFrozen", "walletInitializedAt"
    FROM "PointAccount" WHERE "userId" = ${userId} FOR UPDATE`
  const row = rows[0]
  if (!row) throw notFound('积分账户不存在')
  if (!row.walletInitializedAt) {
    return initializeLegacyBalance(tx, userId, row)
  }
  return row
}

async function initializeLegacyBalance(tx: Tx, userId: number, row: AccountRow): Promise<AccountRow> {
  const grouped = await tx.pointLot.groupBy({
    by: ['bucket'],
    where: { userId },
    _sum: { availablePoints: true, frozenPoints: true },
  })
  let lotGeneralAvail = 0
  let lotGeneralFrozen = 0
  let lotCheckinAvail = 0
  let lotCheckinFrozen = 0
  for (const g of grouped) {
    const avail = g._sum.availablePoints ?? 0
    const frozen = g._sum.frozenPoints ?? 0
    if (g.bucket === 'checkin') {
      lotCheckinAvail += avail
      lotCheckinFrozen += frozen
    } else {
      lotGeneralAvail += avail
      lotGeneralFrozen += frozen
    }
  }
  const gapAvailable = row.balance - (lotGeneralAvail + lotCheckinAvail)
  const gapFrozen = row.frozenBalance - (lotGeneralFrozen + lotCheckinFrozen)
  if (gapAvailable < 0 || gapFrozen < 0) {
    throw pointBalanceConflict('积分来源记录与余额不一致，请联系管理员')
  }
  if (gapAvailable + gapFrozen > 0) {
    const operationKey = `wallet-init:${userId}`
    const op = await tx.walletOperation.create({
      data: {
        operationKey,
        kind: 'legacy_init',
        userId,
        amount: gapAvailable + gapFrozen,
        requestHash: createHash('sha256').update(`${operationKey}:${row.balance}:${row.frozenBalance}`).digest('hex'),
        sourceKind: 'migration',
        sourceId: 'wallet-v1',
        reasonCode: 'legacy_init',
        balanceAfter: row.balance,
        frozenAfter: row.frozenBalance,
      },
    })
    const lot = await tx.pointLot.create({
      data: {
        userId,
        originKind: 'legacy_unknown',
        bucket: 'general',
        sourceOperationId: op.id,
        issuedPoints: gapAvailable + gapFrozen,
        availablePoints: gapAvailable,
        frozenPoints: gapFrozen,
      },
    })
    await tx.walletAllocation.create({
      data: { operationId: op.id, lotId: lot.id, availableDelta: gapAvailable, frozenDelta: gapFrozen, consumedDelta: 0 },
    })
  }
  const initializedAt = new Date()
  const generalBalance = lotGeneralAvail + gapAvailable
  const generalFrozen = lotGeneralFrozen + gapFrozen
  const checkinBalance = lotCheckinAvail
  const checkinFrozen = lotCheckinFrozen
  await tx.pointAccount.update({
    where: { userId },
    data: {
      walletInitializedAt: initializedAt,
      generalBalance,
      generalFrozen,
      checkinBalance,
      checkinFrozen,
    },
  })
  return {
    balance: row.balance,
    frozenBalance: row.frozenBalance,
    generalBalance,
    generalFrozen,
    checkinBalance,
    checkinFrozen,
    walletInitializedAt: initializedAt,
  }
}

async function readLockedBalances(tx: Tx, userId: number): Promise<PointAccountBalances> {
  const account = await tx.pointAccount.findUnique({
    where: { userId },
    select: {
      balance: true,
      frozenBalance: true,
      generalBalance: true,
      generalFrozen: true,
      checkinBalance: true,
      checkinFrozen: true,
    },
  })
  if (!account) throw notFound('积分账户不存在')
  return account
}

/**
 * Settle any expired available check-in lots for a user whose PointAccount row
 * is ALREADY locked by the caller. Moves available -> expired only; never
 * touches frozenPoints. Each lot uses deterministic key `expire:lot:<lotId>`.
 */
export async function settleExpiredLotsInTx(
  tx: Tx,
  userId: number,
  now: Date,
): Promise<{ lotsExpired: number; pointsExpired: number; balances: PointAccountBalances | null }> {
  const expiredLots = await tx.pointLot.findMany({
    where: {
      userId,
      bucket: 'checkin',
      availablePoints: { gt: 0 },
      expiresAt: { lte: now },
    },
    select: { id: true, availablePoints: true },
    orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
  })
  if (expiredLots.length === 0) {
    return { lotsExpired: 0, pointsExpired: 0, balances: null }
  }

  let pointsExpired = 0
  let latestBalances: PointAccountBalances | null = null
  for (const lot of expiredLots) {
    const amount = lot.availablePoints
    const operationKey = `expire:lot:${lot.id}`
    const existing = await tx.walletOperation.findUnique({ where: { operationKey }, select: { id: true } })
    if (existing) {
      throw pointBalanceConflict('签到积分到期记录已存在但批次仍有可用余额，请联系管理员')
    }
    const balances = await expireCheckinPoints(tx, userId, amount)
    const log = await tx.pointLog.create({
      data: {
        userId,
        type: 'expire',
        bucket: 'checkin',
        amount,
        balanceAfter: balances.balance,
        reason: '签到积分到期失效',
        growthEligible: false,
      },
      select: { id: true },
    })
    const op = await tx.walletOperation.create({
      data: {
        operationKey,
        kind: 'expire',
        userId,
        amount,
        requestHash: createHash('sha256').update(`${operationKey}:${userId}:${amount}`).digest('hex'),
        sourceKind: 'expiry',
        sourceId: String(lot.id),
        reasonCode: 'checkin_expired',
        balanceAfter: balances.balance,
        frozenAfter: balances.frozenBalance,
        generalBalanceAfter: balances.generalBalance,
        checkinBalanceAfter: balances.checkinBalance,
        generalFrozenAfter: balances.generalFrozen,
        checkinFrozenAfter: balances.checkinFrozen,
        pointLogId: log.id,
      },
      select: { id: true },
    })
    await applyMovements(tx, [
      {
        lotId: lot.id,
        availableDelta: -amount,
        frozenDelta: 0,
        consumedDelta: 0,
        expiredDelta: amount,
      },
    ])
    await tx.walletAllocation.create({
      data: {
        operationId: op.id,
        lotId: lot.id,
        availableDelta: -amount,
        frozenDelta: 0,
        consumedDelta: 0,
        expiredDelta: amount,
      },
    })
    pointsExpired += amount
    latestBalances = balances
  }

  return { lotsExpired: expiredLots.length, pointsExpired, balances: latestBalances }
}

/**
 * Lock the account, initialize legacy balance if needed, settle any expired
 * check-in lots at post-lock `clock_timestamp()`, and return fresh balances.
 * Use in callers that must inspect exact dual balances before issuing a write
 * (e.g. checkout split validation, payment dispute recovery).
 */
export async function lockAndSettleAccountInTx(tx: Tx, userId: number): Promise<{
  balances: PointAccountBalances
  now: Date
  lotsExpired: number
  pointsExpired: number
}> {
  const account = await lockAccount(tx, userId)
  const now = await dbClockTimestamp(tx)
  const settled = await settleExpiredLotsInTx(tx, userId, now)
  return {
    balances: settled.balances ?? account,
    now,
    lotsExpired: settled.lotsExpired,
    pointsExpired: settled.pointsExpired,
  }
}

async function findReplay(
  tx: Tx,
  operationKey: string,
  hash: string,
  legacyHash?: string,
): Promise<WalletResult | null> {
  const existing = await tx.walletOperation.findUnique({ where: { operationKey } })
  if (!existing) return null
  if (existing.requestHash !== hash && (!legacyHash || existing.requestHash !== legacyHash)) {
    throw new HttpError(409, 'IDEMPOTENCY_KEY_REUSED', '积分操作与已执行的记录参数不一致')
  }
  const allocs = await tx.walletAllocation.findMany({
    where: { operationId: existing.id },
    select: {
      availableDelta: true,
      frozenDelta: true,
      consumedDelta: true,
      expiredDelta: true,
      reclassifiedDelta: true,
      lot: { select: { bucket: true, originLotId: true } },
    },
  })
  let generalPoints = 0
  let checkinPoints = 0
  for (const a of allocs) {
    // Exclude internal grace-reissue lot allocations (originLotId != null, availableDelta > 0)
    // when computing economic refund/release bucket totals so first-time grace refunds are
    // never double-counted on replay (P1-01).
    const isGraceReissue =
      a.lot.originLotId != null && a.availableDelta > 0 && a.consumedDelta === 0 && a.frozenDelta === 0
    let magnitude = 0
    if (existing.kind === 'spend' || existing.kind === 'capture' || existing.kind === 'reversal') {
      magnitude = Math.max(0, a.consumedDelta)
    } else if (existing.kind === 'reserve') {
      magnitude = Math.max(0, a.frozenDelta)
    } else if (existing.kind === 'refund') {
      magnitude = isGraceReissue ? 0 : Math.max(0, -a.consumedDelta)
    } else if (existing.kind === 'legacy_refund') {
      magnitude = Math.max(0, a.availableDelta)
    } else if (existing.kind === 'release') {
      magnitude = isGraceReissue ? 0 : Math.max(0, -a.frozenDelta)
    } else if (existing.kind === 'expire') {
      magnitude = Math.max(0, a.expiredDelta)
    } else if (existing.kind === 'bucket_reclassify') {
      magnitude = a.lot.bucket === 'checkin' && a.availableDelta > 0 ? a.availableDelta : 0
    } else {
      magnitude = Math.max(0, a.availableDelta)
    }
    if (a.lot.bucket === 'checkin') checkinPoints += magnitude
    else generalPoints += magnitude
  }
  const childExpire = await tx.walletOperation.findFirst({
    where: { parentOperationId: existing.id, kind: 'expire' },
    select: { amount: true },
  })
  return {
    operationId: existing.id,
    pointLogId: existing.pointLogId,
    amount: existing.amount,
    balance: existing.balanceAfter,
    frozenBalance: existing.frozenAfter,
    ...(existing.generalBalanceAfter != null ? { generalBalance: existing.generalBalanceAfter } : {}),
    ...(existing.generalFrozenAfter != null ? { generalFrozen: existing.generalFrozenAfter } : {}),
    ...(existing.checkinBalanceAfter != null ? { checkinBalance: existing.checkinBalanceAfter } : {}),
    ...(existing.checkinFrozenAfter != null ? { checkinFrozen: existing.checkinFrozenAfter } : {}),
    checkinPoints,
    generalPoints,
    expiredPoints: childExpire?.amount ?? 0,
    replayed: true,
  }
}

type NewLotSpec = {
  origin: WalletOriginKind
  bucket?: PointBucket
  amount?: number
  expiresAt?: Date | null
  graceApplied?: boolean
  originLotId?: number | null
  policyVersion?: string | null
}

async function record(
  tx: Tx,
  ctx: WalletContext,
  input: {
    kind: WalletOperationKind
    hash: string
    amount: number
    balances: PointAccountBalances
    logBalanceAfter?: number
    logAmount?: number
    logBucket?: PointLogBucket | null
    skipPointLog?: boolean
    parentOperationId?: number
    /** Lot updates applied directly to PointLot rows. Defaults to `allocations` if omitted. */
    lotMovements?: Movement[]
    /** WalletAllocation rows recorded under this WalletOperation. */
    allocations?: Movement[]
    newLots?: NewLotSpec[]
    checkinPoints?: number
    generalPoints?: number
    expiredPoints?: number
  },
): Promise<WalletResult> {
  const log = input.skipPointLog
    ? null
    : await tx.pointLog.create({
        data: {
          userId: ctx.userId,
          type: ctx.log.type ?? DEFAULT_LOG_TYPE[input.kind] ?? input.kind,
          amount: input.logAmount ?? input.amount,
          balanceAfter: input.logBalanceAfter ?? input.balances.balance,
          reason: ctx.log.reason,
          orderId: ctx.log.orderId ?? null,
          bucket: ctx.log.bucket !== undefined ? ctx.log.bucket : (input.logBucket ?? null),
          growthEligible: ctx.log.growthEligible ?? false,
        },
        select: { id: true },
      })

  const op = await tx.walletOperation.create({
    data: {
      operationKey: ctx.operationKey,
      kind: input.kind,
      userId: ctx.userId,
      amount: input.amount,
      requestHash: input.hash,
      sourceKind: ctx.source.kind,
      sourceId: String(ctx.source.id),
      reasonCode: ctx.reasonCode,
      actorUserId: ctx.actorUserId ?? null,
      parentOperationId: input.parentOperationId ?? null,
      balanceAfter: input.balances.balance,
      frozenAfter: input.balances.frozenBalance,
      generalBalanceAfter: input.balances.generalBalance,
      checkinBalanceAfter: input.balances.checkinBalance,
      generalFrozenAfter: input.balances.generalFrozen,
      checkinFrozenAfter: input.balances.checkinFrozen,
      pointLogId: log?.id ?? null,
    },
    select: { id: true },
  })

  for (const spec of input.newLots ?? []) {
    const lotAmount = spec.amount ?? input.amount
    if (lotAmount <= 0) continue
    const bucket = spec.bucket ?? 'general'
    const lot = await tx.pointLot.create({
      data: {
        userId: ctx.userId,
        originKind: spec.origin,
        bucket,
        sourceOperationId: op.id,
        issuedPoints: lotAmount,
        availablePoints: lotAmount,
        expiresAt: spec.expiresAt ?? null,
        graceApplied: spec.graceApplied ?? false,
        originLotId: spec.originLotId ?? null,
        policyVersion: spec.policyVersion ?? null,
      },
      select: { id: true },
    })
    await tx.walletAllocation.create({
      data: { operationId: op.id, lotId: lot.id, availableDelta: lotAmount, frozenDelta: 0, consumedDelta: 0 },
    })
  }

  const lotMovements = input.lotMovements ?? input.allocations ?? []
  const allocationRows = input.allocations ?? lotMovements
  if (lotMovements.length > 0) {
    await applyMovements(tx, lotMovements)
  }
  if (allocationRows.length > 0) {
    await tx.walletAllocation.createMany({
      data: allocationRows.map(m => ({
        operationId: op.id,
        lotId: m.lotId,
        availableDelta: m.availableDelta,
        frozenDelta: m.frozenDelta,
        consumedDelta: m.consumedDelta,
        expiredDelta: m.expiredDelta ?? 0,
        reclassifiedDelta: m.reclassifiedDelta ?? 0,
        parentAllocationId: m.parentAllocationId ?? null,
      })),
    })
  }

  return {
    operationId: op.id,
    pointLogId: log?.id ?? null,
    amount: input.amount,
    balance: input.balances.balance,
    frozenBalance: input.balances.frozenBalance,
    generalBalance: input.balances.generalBalance,
    generalFrozen: input.balances.generalFrozen,
    checkinBalance: input.balances.checkinBalance,
    checkinFrozen: input.balances.checkinFrozen,
    checkinPoints: input.checkinPoints,
    generalPoints: input.generalPoints,
    expiredPoints: input.expiredPoints ?? 0,
    replayed: false,
  }
}

async function loadParent(tx: Tx, ctx: WalletContext, key: string, kinds: WalletOperationKind[]) {
  const parent = await tx.walletOperation.findUnique({ where: { operationKey: key } })
  if (!parent) return null
  if (parent.userId !== ctx.userId || !kinds.includes(parent.kind as WalletOperationKind)) {
    throw conflict('积分原始记录不匹配')
  }
  return parent
}

/**
 * New points from a source. amount 0 records the log only (e.g. a zero-configured reward).
 * General bucket lots never carry an expiry timestamp; check-in bucket lots may snapshot expiresAt.
 */
export async function creditInTx(
  tx: Tx,
  ctx: WalletContext,
  input: {
    amount: number
    origin: WalletOriginKind
    bucket?: PointBucket
    expiresAt?: Date | null
    /**
     * Stable expiry intent for idempotency hashing ('rolling' | 'none').
     * Prevents cross-midnight or TTL-config retries from tripping 409 IDEMPOTENCY_KEY_REUSED (P1-03).
     */
    expiryPolicy?: 'rolling' | 'none'
    policyVersion?: string | null
  },
): Promise<WalletResult> {
  if (input.amount !== 0) assertPositivePointAmount(input.amount)
  const bucket: PointBucket = input.bucket ?? 'general'
  const expiresAt = input.expiresAt ?? null
  if (bucket === 'general' && expiresAt != null) {
    throw badRequest('通用积分不可设置有效期')
  }

  const account = await lockAccount(tx, ctx.userId)
  // Keep pre-upgrade hash byte-identical for general credits without expiresAt (T14).
  const hashParams: Record<string, unknown> =
    bucket === 'general' && expiresAt == null
      ? { amount: input.amount, origin: input.origin }
      : input.expiryPolicy != null
        ? { amount: input.amount, origin: input.origin, bucket, expiryPolicy: input.expiryPolicy }
        : { amount: input.amount, origin: input.origin, bucket, expiresAt: expiresAt?.toISOString() ?? null }
  const hash = requestHash('credit', ctx, hashParams)
  const replay = await findReplay(tx, ctx.operationKey, hash)
  if (replay) return replay

  const now = await dbClockTimestamp(tx)
  const settled = await settleExpiredLotsInTx(tx, ctx.userId, now)
  const current = settled.balances ?? account
  const split: BucketSplit = bucket === 'checkin'
    ? { general: 0, checkin: input.amount }
    : { general: input.amount, checkin: 0 }
  const balances = input.amount > 0 ? await creditBucketPoints(tx, ctx.userId, split) : current
  return record(tx, ctx, {
    kind: 'credit',
    hash,
    amount: input.amount,
    balances,
    logBucket: bucket,
    newLots: input.amount > 0
      ? [{ origin: input.origin, bucket, amount: input.amount, expiresAt, policyVersion: input.policyVersion }]
      : [],
    generalPoints: split.general,
    checkinPoints: split.checkin,
  })
}

async function pickBySplitOrOrder(
  tx: Tx,
  userId: number,
  amount: number,
  account: PointAccountBalances,
  now: Date,
  options: LotFilter & {
    allowPartial?: boolean
    split?: BucketSplit
    bucketOrder?: PointBucket[]
  },
): Promise<{ picks: Pick[]; split: BucketSplit; actualAmount: number }> {
  if (options.split) {
    const validated = assertBucketSplit(options.split)
    if (validated.total !== amount) {
      throw badRequest('分桶扣减总额与订单金额不一致')
    }
    if (account.generalBalance < validated.general || account.checkinBalance < validated.checkin) {
      throw pointInsufficient()
    }
    const checkinPicks = validated.checkin > 0
      ? await pickLots(tx, userId, validated.checkin, 'availablePoints', { ...options, buckets: ['checkin'], now })
      : []
    const generalPicks = validated.general > 0
      ? await pickLots(tx, userId, validated.general, 'availablePoints', { ...options, buckets: ['general'], now })
      : []
    return {
      picks: [...checkinPicks, ...generalPicks],
      split: { general: validated.general, checkin: validated.checkin },
      actualAmount: amount,
    }
  }

  if (options.bucketOrder && options.bucketOrder.length > 0) {
    const picks: Pick[] = []
    let remaining = amount
    let general = 0
    let checkin = 0
    for (const bucket of options.bucketOrder) {
      if (remaining === 0) break
      const bucketAvail = bucket === 'checkin' ? account.checkinBalance : account.generalBalance
      const take = Math.min(remaining, bucketAvail)
      if (take <= 0) continue
      const bucketPicks = await pickLots(tx, userId, take, 'availablePoints', {
        ...options,
        buckets: [bucket],
        now,
      })
      picks.push(...bucketPicks)
      if (bucket === 'checkin') checkin += take
      else general += take
      remaining -= take
    }
    if (remaining > 0 && !options.allowPartial) {
      throw pointInsufficient()
    }
    return { picks, split: { general, checkin }, actualAmount: general + checkin }
  }

  let targetAmount = amount
  if (options.allowPartial) {
    const avail = await availableInLots(tx, userId, { ...options, now })
    targetAmount = Math.min(amount, account.balance, avail)
    if (targetAmount === 0) {
      return { picks: [], split: { general: 0, checkin: 0 }, actualAmount: 0 }
    }
  } else {
    // Validate matching lot availability before picking so insufficient bucket/origin
    // funds return 400 POINT_INSUFFICIENT rather than 409 POINT_BALANCE_CONFLICT.
    if (options.buckets?.length === 1) {
      const onlyBucket = options.buckets[0]
      const bucketAvail = onlyBucket === 'checkin' ? account.checkinBalance : account.generalBalance
      if (bucketAvail < targetAmount) throw pointInsufficient()
    }
    if (options.origins?.length || options.onlySourceOperationIds?.length) {
      const filteredAvail = await availableInLots(tx, userId, { ...options, now })
      if (filteredAvail < targetAmount) throw pointInsufficient()
    } else if (account.balance < targetAmount) {
      throw pointInsufficient()
    }
  }

  const picks = await pickLots(tx, userId, targetAmount, 'availablePoints', { ...options, now }, !!options.allowPartial)
  const split = sumPicksByBucket(picks)
  return { picks, split, actualAmount: split.general + split.checkin }
}

/**
 * Consume available points (available -> consumed). With allowPartial the
 * command takes what the filtered lots hold and returns null when nothing.
 */
export async function spendInTx(
  tx: Tx,
  ctx: WalletContext,
  input: { amount: number } & LotFilter & {
    allowPartial?: boolean
    split?: BucketSplit
    bucketOrder?: PointBucket[]
    /** Caller-locked settlement timestamp to keep expiry & debit on a single clock (P1-05). */
    asOf?: Date
  },
): Promise<WalletResult | null> {
  assertPositivePointAmount(input.amount)
  const account = await lockAccount(tx, ctx.userId)

  const legacyParams = {
    amount: input.amount,
    origins: input.origins ?? null,
    partial: !!input.allowPartial,
  }
  const hasBucketParams = input.buckets != null || input.split != null || input.bucketOrder != null
  const hash = requestHash('spend', ctx, hasBucketParams
    ? {
        ...legacyParams,
        ...(input.buckets != null ? { buckets: input.buckets } : {}),
        ...(input.split != null ? { split: input.split } : {}),
        ...(input.bucketOrder != null ? { bucketOrder: input.bucketOrder } : {}),
      }
    : legacyParams)
  // Allow pre-upgrade operations (which were all general) to replay cleanly when callers
  // now pass explicit `buckets: ['general']`, while never matching checkin against general.
  const isPureGeneralUpgrade =
    input.buckets?.length === 1 && input.buckets[0] === 'general' && !input.split && !input.bucketOrder
  const legacyHash = isPureGeneralUpgrade ? requestHash('spend', ctx, legacyParams) : undefined

  const replay = await findReplay(tx, ctx.operationKey, hash, legacyHash)
  if (replay) return replay

  const now = input.asOf ?? (await dbClockTimestamp(tx))
  const settled = await settleExpiredLotsInTx(tx, ctx.userId, now)
  const current = settled.balances ?? account

  const { picks, split, actualAmount } = await pickBySplitOrOrder(tx, ctx.userId, input.amount, current, now, input)
  if (actualAmount === 0) return null

  const balances = await debitBucketPoints(tx, ctx.userId, split)
  return record(tx, ctx, {
    kind: 'spend',
    hash,
    amount: actualAmount,
    balances,
    logBucket: classifyLogBucket(split.general, split.checkin),
    allocations: picks.map(p => ({ lotId: p.lotId, availableDelta: -p.points, frozenDelta: 0, consumedDelta: p.points })),
    generalPoints: split.general,
    checkinPoints: split.checkin,
  })
}

/** Freeze available points (available -> frozen) on fixed lots for a later capture/release. */
export async function reserveInTx(
  tx: Tx,
  ctx: WalletContext,
  input: { amount: number } & LotFilter & {
    split?: BucketSplit
    bucketOrder?: PointBucket[]
    /** Caller-locked settlement timestamp to keep expiry & reserve on a single clock (P1-05). */
    asOf?: Date
  },
): Promise<WalletResult> {
  assertPositivePointAmount(input.amount)
  const account = await lockAccount(tx, ctx.userId)

  const legacyParams = {
    amount: input.amount,
    origins: input.origins ?? null,
    only: input.onlySourceOperationIds ?? null,
  }
  const hasBucketParams = input.buckets != null || input.split != null || input.bucketOrder != null
  const hash = requestHash('reserve', ctx, hasBucketParams
    ? {
        ...legacyParams,
        ...(input.buckets != null ? { buckets: input.buckets } : {}),
        ...(input.split != null ? { split: input.split } : {}),
        ...(input.bucketOrder != null ? { bucketOrder: input.bucketOrder } : {}),
      }
    : legacyParams)
  const isPureGeneralUpgrade =
    input.buckets?.length === 1 && input.buckets[0] === 'general' && !input.split && !input.bucketOrder
  const legacyHash = isPureGeneralUpgrade ? requestHash('reserve', ctx, legacyParams) : undefined

  const replay = await findReplay(tx, ctx.operationKey, hash, legacyHash)
  if (replay) return replay

  const now = input.asOf ?? (await dbClockTimestamp(tx))
  const settled = await settleExpiredLotsInTx(tx, ctx.userId, now)
  const current = settled.balances ?? account

  const { picks, split } = await pickBySplitOrOrder(tx, ctx.userId, input.amount, current, now, input)
  const balances = await holdBucketPoints(tx, ctx.userId, split)
  return record(tx, ctx, {
    kind: 'reserve',
    hash,
    amount: input.amount,
    balances,
    logBucket: classifyLogBucket(split.general, split.checkin),
    allocations: picks.map(p => ({ lotId: p.lotId, availableDelta: -p.points, frozenDelta: p.points, consumedDelta: 0 })),
    generalPoints: split.general,
    checkinPoints: split.checkin,
  })
}

type ReturnPartition = {
  /** Direct movements applied to existing PointLot rows. */
  lotMovements: Movement[]
  /** Allocations recorded under the primary refund/release WalletOperation. */
  primaryAllocations: Movement[]
  /** Allocations recorded under the child expire WalletOperation (for already-graced expired lots). */
  childExpireAllocations: Movement[]
  /** New grace PointLots issued for first-time expired check-in returns. */
  graceLots: NewLotSpec[]
  /** Total economic points returned by bucket (R). */
  economicGeneral: number
  economicCheckin: number
  /** Net points returned to available balance by bucket (N = R - E). */
  netReturnGeneral: number
  netReturnCheckin: number
  /** Already-graced expired points that immediately re-expire (E). */
  reExpiredPoints: number
}

function partitionReturnSlices(
  slices: Array<{ alloc: OutstandingAllocation; take: number }>,
  mode: 'refund' | 'release',
  now: Date,
): ReturnPartition {
  const lotMovements: Movement[] = []
  const primaryAllocations: Movement[] = []
  const childExpireAllocations: Movement[] = []
  const graceLots: NewLotSpec[] = []
  let economicGeneral = 0
  let economicCheckin = 0
  let netReturnGeneral = 0
  let netReturnCheckin = 0
  let reExpiredPoints = 0

  const graceExpiry = computeGraceExpiryUtc(now)

  for (const { alloc, take } of slices) {
    const frozenDelta = mode === 'release' ? -take : 0
    const consumedDelta = mode === 'refund' ? -take : 0

    if (alloc.bucket === 'general') {
      economicGeneral += take
      netReturnGeneral += take
      const m: Movement = {
        lotId: alloc.lotId,
        availableDelta: take,
        frozenDelta,
        consumedDelta,
        parentAllocationId: alloc.allocationId,
      }
      lotMovements.push(m)
      primaryAllocations.push(m)
      continue
    }

    // Check-in bucket lot
    economicCheckin += take
    const isExpired = alloc.expiresAt != null && alloc.expiresAt.getTime() <= now.getTime()

    if (!isExpired) {
      // Unexpired or no-expiry stock lot: restore directly to original lot with original expiry.
      netReturnCheckin += take
      const m: Movement = {
        lotId: alloc.lotId,
        availableDelta: take,
        frozenDelta,
        consumedDelta,
        parentAllocationId: alloc.allocationId,
      }
      lotMovements.push(m)
      primaryAllocations.push(m)
    } else if (!alloc.graceApplied) {
      // First-time expired check-in return: move original lot consumed/frozen -> expired
      // (never re-add availablePoints to an expired lot, never mutate original lot's graceApplied),
      // and mint a new 7-day grace lot marked graceApplied=true.
      netReturnCheckin += take
      const settleOriginal: Movement = {
        lotId: alloc.lotId,
        availableDelta: 0,
        frozenDelta,
        consumedDelta,
        expiredDelta: take,
        parentAllocationId: alloc.allocationId,
      }
      lotMovements.push(settleOriginal)
      primaryAllocations.push(settleOriginal)
      graceLots.push({
        origin: alloc.originKind,
        bucket: 'checkin',
        amount: take,
        expiresAt: graceExpiry,
        graceApplied: true,
        originLotId: alloc.lotId,
      })
    } else {
      // Already-graced check-in lot expired again: prevent infinite extension loop.
      // PointLot receives net (consumed/frozen -> expired) with 0 available change.
      // Primary refund/release records full R; child expire operation records E.
      reExpiredPoints += take
      lotMovements.push({
        lotId: alloc.lotId,
        availableDelta: 0,
        frozenDelta,
        consumedDelta,
        expiredDelta: take,
      })
      primaryAllocations.push({
        lotId: alloc.lotId,
        availableDelta: take,
        frozenDelta,
        consumedDelta,
        parentAllocationId: alloc.allocationId,
      })
      childExpireAllocations.push({
        lotId: alloc.lotId,
        availableDelta: -take,
        frozenDelta: 0,
        consumedDelta: 0,
        expiredDelta: take,
      })
    }
  }

  return {
    lotMovements,
    primaryAllocations,
    childExpireAllocations,
    graceLots,
    economicGeneral,
    economicCheckin,
    netReturnGeneral,
    netReturnCheckin,
    reExpiredPoints,
  }
}

async function recordChildGracedExpiry(
  tx: Tx,
  ctx: WalletContext,
  parentOperationId: number,
  amount: number,
  balances: PointAccountBalances,
  allocations: Movement[],
) {
  const childKey = `${ctx.operationKey}:expire-graced`
  const log = await tx.pointLog.create({
    data: {
      userId: ctx.userId,
      type: 'expire',
      bucket: 'checkin',
      amount,
      balanceAfter: balances.balance,
      reason: '宽限签到积分退回后已到期失效',
      orderId: ctx.log.orderId ?? null,
      growthEligible: false,
    },
    select: { id: true },
  })
  const op = await tx.walletOperation.create({
    data: {
      operationKey: childKey,
      kind: 'expire',
      userId: ctx.userId,
      amount,
      requestHash: createHash('sha256').update(`${childKey}:${parentOperationId}:${amount}`).digest('hex'),
      sourceKind: ctx.source.kind,
      sourceId: String(ctx.source.id),
      reasonCode: 'checkin_graced_expired',
      actorUserId: ctx.actorUserId ?? null,
      parentOperationId,
      balanceAfter: balances.balance,
      frozenAfter: balances.frozenBalance,
      generalBalanceAfter: balances.generalBalance,
      checkinBalanceAfter: balances.checkinBalance,
      generalFrozenAfter: balances.generalFrozen,
      checkinFrozenAfter: balances.checkinFrozen,
      pointLogId: log.id,
    },
    select: { id: true },
  })
  if (allocations.length > 0) {
    await tx.walletAllocation.createMany({
      data: allocations.map(m => ({
        operationId: op.id,
        lotId: m.lotId,
        availableDelta: m.availableDelta,
        frozenDelta: m.frozenDelta,
        consumedDelta: m.consumedDelta,
        expiredDelta: m.expiredDelta ?? 0,
        reclassifiedDelta: m.reclassifiedDelta ?? 0,
        parentAllocationId: null,
      })),
    })
  }
}

/**
 * Settle the outstanding part of a reserve, on the same lots it froze.
 * `legacyAmount` covers freezes made before wallet existed: they are taken from
 * the account's legacy_init lot only, never from a newer reservation.
 */
async function settleReserve(
  tx: Tx,
  ctx: WalletContext,
  kind: 'capture' | 'reversal' | 'release',
  input: { reserveKey: string; legacyAmount?: number },
): Promise<WalletResult> {
  await lockAccount(tx, ctx.userId)
  const hash = requestHash(kind, ctx, { reserveKey: input.reserveKey, legacyAmount: input.legacyAmount ?? null })
  const replay = await findReplay(tx, ctx.operationKey, hash)
  if (replay) return replay

  const now = await dbClockTimestamp(tx)
  await settleExpiredLotsInTx(tx, ctx.userId, now)

  const toAvailable = kind === 'release'
  const reserve = await loadParent(tx, ctx, input.reserveKey, ['reserve'])

  let parts: OutstandingAllocation[]
  if (reserve) {
    parts = await outstandingAllocations(tx, reserve.id, 'frozenDelta')
  } else if (input.legacyAmount != null) {
    assertPositivePointAmount(input.legacyAmount)
    const picks = await pickLots(tx, ctx.userId, input.legacyAmount, 'frozenPoints', { legacyOnly: true })
    parts = picks.map(p => ({
      allocationId: 0,
      lotId: p.lotId,
      points: p.points,
      bucket: p.bucket,
      originKind: p.originKind,
      expiresAt: null,
      graceApplied: false,
      originLotId: null,
    }))
  } else {
    throw conflict('找不到对应的冻结积分记录')
  }

  const amount = parts.reduce((sum, p) => sum + p.points, 0)
  if (amount <= 0) throw conflict('冻结积分已处理')

  if (!toAvailable) {
    // Capture / reversal: frozen -> consumed (expiry never blocks capturing held points — T07).
    const frozenSplit = parts.reduce<BucketSplit>(
      (acc, p) => {
        if (p.bucket === 'checkin') acc.checkin += p.points
        else acc.general += p.points
        return acc
      },
      { general: 0, checkin: 0 },
    )
    const balances = await consumeHeldBucketPoints(tx, ctx.userId, frozenSplit)
    return record(tx, ctx, {
      kind,
      hash,
      amount,
      balances,
      logBucket: classifyLogBucket(frozenSplit.general, frozenSplit.checkin),
      parentOperationId: reserve?.id,
      allocations: parts.map(p => ({
        lotId: p.lotId,
        availableDelta: 0,
        frozenDelta: -p.points,
        consumedDelta: p.points,
        parentAllocationId: p.allocationId || null,
      })),
      generalPoints: frozenSplit.general,
      checkinPoints: frozenSplit.checkin,
    })
  }

  // Release: frozen -> available (with 7-day one-time grace & net-credit accounting).
  const partition = partitionReturnSlices(
    parts.map(p => ({
      alloc: { ...p, allocationId: p.allocationId },
      take: p.points,
    })),
    'release',
    now,
  )
  // For legacy release where allocationId is 0, normalize parentAllocationId to null.
  if (!reserve) {
    for (const m of partition.primaryAllocations) m.parentAllocationId = null
  }
  const balances = await releaseHeldBucketPoints(
    tx,
    ctx.userId,
    { general: partition.economicGeneral, checkin: partition.economicCheckin },
    partition.reExpiredPoints,
  )
  const result = await record(tx, ctx, {
    kind: 'release',
    hash,
    amount,
    balances,
    logBucket: classifyLogBucket(partition.economicGeneral, partition.economicCheckin),
    parentOperationId: reserve?.id,
    lotMovements: partition.lotMovements,
    allocations: partition.primaryAllocations,
    newLots: partition.graceLots,
    generalPoints: partition.economicGeneral,
    checkinPoints: partition.economicCheckin,
    expiredPoints: partition.reExpiredPoints,
  })
  if (partition.reExpiredPoints > 0) {
    await recordChildGracedExpiry(
      tx,
      ctx,
      result.operationId,
      partition.reExpiredPoints,
      balances,
      partition.childExpireAllocations,
    )
  }
  return result
}

export function captureInTx(tx: Tx, ctx: WalletContext, input: { reserveKey: string; legacyAmount?: number }) {
  return settleReserve(tx, ctx, 'capture', input)
}

/** Points withdrawn because the funding payment was refunded/charged back (not a purchase). */
export function reverseReservedInTx(tx: Tx, ctx: WalletContext, input: { reserveKey: string; legacyAmount?: number }) {
  return settleReserve(tx, ctx, 'reversal', input)
}

export function releaseInTx(tx: Tx, ctx: WalletContext, input: { reserveKey: string; legacyAmount?: number }) {
  return settleReserve(tx, ctx, 'release', input)
}

/**
 * Return consumed points to the lots they came from. Rewards stay rewards,
 * check-in points return to check-in (with one-time 7-day grace if already expired,
 * and net-credit accounting when graced points have re-expired so HARD_CAP is never
 * tripped when N = 0).
 */
export async function refundInTx(
  tx: Tx,
  ctx: WalletContext,
  input: { originalKey: string; amount?: number; legacyAmount?: number },
): Promise<WalletResult> {
  if (input.amount != null) assertPositivePointAmount(input.amount)
  await lockAccount(tx, ctx.userId)
  const hash = requestHash('refund', ctx, {
    originalKey: input.originalKey,
    amount: input.amount ?? null,
    legacyAmount: input.legacyAmount ?? null,
  })
  const replay = await findReplay(tx, ctx.operationKey, hash)
  if (replay) return replay

  const now = await dbClockTimestamp(tx)
  await settleExpiredLotsInTx(tx, ctx.userId, now)

  const original = await loadParent(tx, ctx, input.originalKey, ['spend', 'capture', 'reversal'])

  if (!original) {
    if (input.legacyAmount == null) throw conflict('找不到原扣款记录，不能退还')
    assertPositivePointAmount(input.legacyAmount)
    const balances = await creditBucketPoints(tx, ctx.userId, { general: input.legacyAmount, checkin: 0 })
    return record(tx, ctx, {
      kind: 'legacy_refund',
      hash,
      amount: input.legacyAmount,
      balances,
      logBucket: 'general',
      newLots: [{ origin: 'legacy_unknown', bucket: 'general', amount: input.legacyAmount }],
      generalPoints: input.legacyAmount,
      checkinPoints: 0,
    })
  }

  const outstanding = await outstandingAllocations(tx, original.id, 'consumedDelta')
  const total = outstanding.reduce((sum, a) => sum + a.points, 0)
  const amount = input.amount ?? total
  if (amount <= 0 || amount > total) throw conflict('退还积分超过原扣款可退额度')

  const slices: Array<{ alloc: OutstandingAllocation; take: number }> = []
  let left = amount
  for (const alloc of outstanding) {
    if (left === 0) break
    const take = Math.min(left, alloc.points)
    slices.push({ alloc, take })
    left -= take
  }

  const partition = partitionReturnSlices(slices, 'refund', now)
  const netTotal = partition.netReturnGeneral + partition.netReturnCheckin
  // When N = 0 (all refunded points were already-graced and re-expired), skip positive credit
  // so accounts already at POINT_ACCOUNT_HARD_CAP still succeed cleanly (T01).
  const balances = netTotal > 0
    ? await creditBucketPoints(tx, ctx.userId, {
        general: partition.netReturnGeneral,
        checkin: partition.netReturnCheckin,
      })
    : await readLockedBalances(tx, ctx.userId)

  const result = await record(tx, ctx, {
    kind: 'refund',
    hash,
    amount,
    balances,
    logBucket: classifyLogBucket(partition.economicGeneral, partition.economicCheckin),
    parentOperationId: original.id,
    lotMovements: partition.lotMovements,
    allocations: partition.primaryAllocations,
    newLots: partition.graceLots,
    generalPoints: partition.economicGeneral,
    checkinPoints: partition.economicCheckin,
    expiredPoints: partition.reExpiredPoints,
  })
  if (partition.reExpiredPoints > 0) {
    await recordChildGracedExpiry(
      tx,
      ctx,
      result.operationId,
      partition.reExpiredPoints,
      balances,
      partition.childExpireAllocations,
    )
  }
  return result
}

/**
 * Ledger-audited reclassification of available points from a `legacy_init`
 * general lot into a no-expiry check-in lot (used by the stock migration script).
 * Preserves total balance/frozenBalance, never mutates frozen points, and skips
 * cleanly if the lot's available/frozen state changed since the out-of-lock audit (P1-06).
 */
export async function reclassifyLegacyLotInTx(
  tx: Tx,
  ctx: WalletContext,
  input: {
    lotId: number
    amount: number
    expectedAvailablePoints?: number
    expectedFrozenPoints?: number
  },
): Promise<WalletResult> {
  assertPositivePointAmount(input.amount)
  const account = await lockAccount(tx, ctx.userId)
  const hash = requestHash('bucket_reclassify', ctx, { mode: 'legacy_lot', lotId: input.lotId, amount: input.amount })
  const replay = await findReplay(tx, ctx.operationKey, hash)
  if (replay) return replay

  const lot = await tx.pointLot.findUnique({
    where: { id: input.lotId },
    include: { sourceOperation: { select: { kind: true } } },
  })
  if (!lot || lot.userId !== ctx.userId) throw notFound('来源批次不存在')
  if (lot.bucket !== 'general' || lot.sourceOperation.kind !== 'legacy_init') {
    throw conflict('仅允许对 legacy_init 的通用批次执行存量拆分')
  }
  if (
    (input.expectedAvailablePoints !== undefined && lot.availablePoints !== input.expectedAvailablePoints)
    || (input.expectedFrozenPoints !== undefined && lot.frozenPoints !== input.expectedFrozenPoints)
  ) {
    return {
      operationId: 0,
      pointLogId: null,
      amount: 0,
      balance: account.balance,
      frozenBalance: account.frozenBalance,
      generalBalance: account.generalBalance,
      generalFrozen: account.generalFrozen,
      checkinBalance: account.checkinBalance,
      checkinFrozen: account.checkinFrozen,
      generalPoints: 0,
      checkinPoints: 0,
      replayed: false,
      skipped: true,
      skipReason: 'lot_changed_since_audit',
    }
  }
  if (lot.availablePoints < input.amount) {
    throw conflict('存量批次可用积分不足，无法完成拆分')
  }

  const balances = await reclassifyGeneralToCheckin(tx, ctx.userId, input.amount, 0)
  return record(tx, ctx, {
    kind: 'bucket_reclassify',
    hash,
    amount: input.amount,
    balances,
    skipPointLog: true,
    allocations: [
      {
        lotId: lot.id,
        availableDelta: -input.amount,
        frozenDelta: 0,
        consumedDelta: 0,
        reclassifiedDelta: input.amount,
      },
    ],
    newLots: [
      {
        origin: 'legacy_unknown',
        bucket: 'checkin',
        amount: input.amount,
        expiresAt: null,
        graceApplied: false,
        originLotId: lot.id,
      },
    ],
    generalPoints: 0,
    checkinPoints: input.amount,
  })
}

/**
 * Ledger-audited reclassification for a single post-2026-11-10 check-in lot
 * (`sourceKind` in `checkin | checkin_reward`) that defaulted to `'general'` during
 * schema migration.
 * - Never mutates frozen lots (`frozenPoints > 0` -> skipped for later re-run, P1-02).
 * - Never mutates historical lot `bucket` in place (splits remaining available points
 *   into a no-expiry `checkin` child lot with `reclassifiedPoints`, preventing P2-05
 *   retroactive subsidy drift on historical orders).
 * - Skips cleanly if `availablePoints` changed since audit (P1-06).
 */
export async function reclassifyCheckinLotInTx(
  tx: Tx,
  ctx: WalletContext,
  input: {
    lotId: number
    expectedAvailablePoints?: number
    expectedReclassifiedPoints?: number
  },
): Promise<WalletResult> {
  const account = await lockAccount(tx, ctx.userId)
  const hash = requestHash('bucket_reclassify', ctx, {
    mode: 'checkin_lot',
    lotId: input.lotId,
    ...(input.expectedReclassifiedPoints !== undefined
      ? { priorReclassifiedPoints: input.expectedReclassifiedPoints }
      : {}),
  })
  const replay = await findReplay(tx, ctx.operationKey, hash)
  if (replay) return replay

  const lot = await tx.pointLot.findUnique({
    where: { id: input.lotId },
    include: { sourceOperation: { select: { sourceKind: true } } },
  })
  if (!lot || lot.userId !== ctx.userId) throw notFound('签到批次不存在或不属于该用户')
  if (lot.bucket !== 'general') throw conflict(`批次 #${lot.id} 已经归属于 ${lot.bucket} 桶`)
  if (lot.sourceOperation.sourceKind !== 'checkin' && lot.sourceOperation.sourceKind !== 'checkin_reward') {
    throw conflict(`批次 #${lot.id} 来源为 ${lot.sourceOperation.sourceKind}，不是签到批次`)
  }
  if (lot.frozenPoints > 0) {
    return {
      operationId: 0,
      pointLogId: null,
      amount: 0,
      balance: account.balance,
      frozenBalance: account.frozenBalance,
      generalBalance: account.generalBalance,
      generalFrozen: account.generalFrozen,
      checkinBalance: account.checkinBalance,
      checkinFrozen: account.checkinFrozen,
      generalPoints: 0,
      checkinPoints: 0,
      replayed: false,
      skipped: true,
      skipReason: 'lot_has_frozen_points',
    }
  }
  if (lot.availablePoints <= 0) {
    return {
      operationId: 0,
      pointLogId: null,
      amount: 0,
      balance: account.balance,
      frozenBalance: account.frozenBalance,
      generalBalance: account.generalBalance,
      generalFrozen: account.generalFrozen,
      checkinBalance: account.checkinBalance,
      checkinFrozen: account.checkinFrozen,
      generalPoints: 0,
      checkinPoints: 0,
      replayed: false,
      skipped: true,
      skipReason: 'lot_no_available_points',
    }
  }
  if (
    (input.expectedAvailablePoints !== undefined && lot.availablePoints !== input.expectedAvailablePoints)
    || (input.expectedReclassifiedPoints !== undefined && lot.reclassifiedPoints !== input.expectedReclassifiedPoints)
  ) {
    return {
      operationId: 0,
      pointLogId: null,
      amount: 0,
      balance: account.balance,
      frozenBalance: account.frozenBalance,
      generalBalance: account.generalBalance,
      generalFrozen: account.generalFrozen,
      checkinBalance: account.checkinBalance,
      checkinFrozen: account.checkinFrozen,
      generalPoints: 0,
      checkinPoints: 0,
      replayed: false,
      skipped: true,
      skipReason: 'lot_changed_since_audit',
    }
  }

  const amount = lot.availablePoints
  const balances = await reclassifyGeneralToCheckin(tx, ctx.userId, amount, 0)
  return record(tx, ctx, {
    kind: 'bucket_reclassify',
    hash,
    amount,
    balances,
    skipPointLog: true,
    allocations: [
      {
        lotId: lot.id,
        availableDelta: -amount,
        frozenDelta: 0,
        consumedDelta: 0,
        reclassifiedDelta: amount,
      },
    ],
    newLots: [
      {
        origin: lot.originKind as WalletOriginKind,
        bucket: 'checkin',
        amount,
        expiresAt: null,
        graceApplied: false,
        originLotId: lot.id,
      },
    ],
    generalPoints: 0,
    checkinPoints: amount,
  })
}

/**
 * Ledger row without a balance change. Only for the pre-frozenBalance order
 * compatibility path, whose "hold" never reserved anything to give back.
 */
export async function noteInTx(tx: Tx, ctx: WalletContext, input: { logAmount: number }): Promise<WalletResult> {
  const account = await lockAccount(tx, ctx.userId)
  const hash = requestHash('note', ctx, { logAmount: input.logAmount })
  const replay = await findReplay(tx, ctx.operationKey, hash)
  if (replay) return replay
  return record(tx, ctx, { kind: 'note', hash, amount: 0, logAmount: input.logAmount, balances: account })
}

/** Administrator sandbox bucket: isolated from real lots and never spendable. */
export async function creditSandboxInTx(tx: Tx, ctx: WalletContext, input: { amount: number }): Promise<WalletResult> {
  assertPositivePointAmount(input.amount)
  const account = await lockAccount(tx, ctx.userId)
  const hash = requestHash('sandbox_credit', ctx, { amount: input.amount })
  const replay = await findReplay(tx, ctx.operationKey, hash)
  if (replay) return replay
  const { sandboxBalance } = await creditSandboxPoints(tx, ctx.userId, input.amount)
  return record(tx, ctx, {
    kind: 'sandbox_credit',
    hash,
    amount: input.amount,
    balances: account,
    logBalanceAfter: sandboxBalance,
  })
}

/** Create the account row if missing (merchant payees may never have had one). */
export async function ensureAccountInTx(tx: Tx, userId: number) {
  await tx.pointAccount.upsert({
    where: { userId },
    create: {
      userId,
      balance: 0,
      frozenBalance: 0,
      generalBalance: 0,
      generalFrozen: 0,
      checkinBalance: 0,
      checkinFrozen: 0,
      walletInitializedAt: new Date(),
    },
    update: {},
  })
}

/** Lock several accounts in a deterministic order before a multi-account use case. */
export async function lockAccountsInTx(tx: Tx, userIds: number[]) {
  for (const userId of [...new Set(userIds)].sort((a, b) => a - b)) {
    await lockAccount(tx, userId)
  }
}
