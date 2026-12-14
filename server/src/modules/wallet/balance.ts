import { Prisma } from '@prisma/client'
import {
  badRequest,
  HttpError,
  notFound,
  pointBalanceConflict,
  pointBalanceHardCap,
  pointInsufficient,
} from '../../lib/httpError.js'
import { prisma } from '../../lib/prisma.js'
import type { BucketSplit } from './types.js'

/** Frozen PointAccount total: balance + frozenBalance must stay within this cap. */
export const POINT_ACCOUNT_HARD_CAP = 2_000_000_000

/** Prisma Int column upper bound (PostgreSQL INTEGER). */
const PRISMA_INT_MAX = 2_147_483_647

type PointMutationClient = Prisma.TransactionClient | typeof prisma

export type PointAccountBalances = {
  balance: number
  frozenBalance: number
  generalBalance: number
  generalFrozen: number
  checkinBalance: number
  checkinFrozen: number
}

type UpdatedRow = {
  balance: number | bigint
  frozenBalance: number | bigint
  generalBalance: number | bigint
  generalFrozen: number | bigint
  checkinBalance: number | bigint
  checkinFrozen: number | bigint
}

type UpdatedSandboxRow = {
  sandboxBalance: number | bigint
}

export function assertPositivePointAmount(amount: number): number {
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > PRISMA_INT_MAX) {
    throw badRequest('积分数量不合法')
  }
  return amount
}

export function assertNonNegativePointAmount(amount: number): number {
  if (!Number.isSafeInteger(amount) || amount < 0 || amount > PRISMA_INT_MAX) {
    throw badRequest('积分数量不合法')
  }
  return amount
}

export function assertBucketSplit(split: BucketSplit): { general: number; checkin: number; total: number } {
  const general = assertNonNegativePointAmount(split.general)
  const checkin = assertNonNegativePointAmount(split.checkin)
  const total = general + checkin
  if (!Number.isSafeInteger(total) || total > PRISMA_INT_MAX) {
    throw badRequest('积分数量不合法')
  }
  return { general, checkin, total }
}

function asStoredInt(value: number | bigint): number {
  const n = typeof value === 'bigint' ? Number(value) : value
  if (!Number.isSafeInteger(n)) {
    throw pointBalanceConflict('积分账户数据异常，请联系管理员')
  }
  return n
}

function toBalances(row: UpdatedRow): PointAccountBalances {
  return {
    balance: asStoredInt(row.balance),
    frozenBalance: asStoredInt(row.frozenBalance),
    generalBalance: asStoredInt(row.generalBalance),
    generalFrozen: asStoredInt(row.generalFrozen),
    checkinBalance: asStoredInt(row.checkinBalance),
    checkinFrozen: asStoredInt(row.checkinFrozen),
  }
}

function errorPayload(error: unknown): { code: string; pgCode: string; text: string } {
  const message = error instanceof Error ? error.message : String(error)
  const rec = typeof error === 'object' && error !== null ? error as Record<string, unknown> : {}
  const code = rec.code != null ? String(rec.code) : ''
  const meta = rec.meta && typeof rec.meta === 'object' ? rec.meta as Record<string, unknown> : {}
  const pgCode = meta.code != null ? String(meta.code) : ''
  const text = [message, JSON.stringify(meta)].join(' ')
  return { code, pgCode, text }
}

function isCheckConstraintViolation(error: unknown): boolean {
  const { code, pgCode, text } = errorPayload(error)
  if (code === 'P2004' || code === '23514' || pgCode === '23514') return true
  return /23514/.test(text) || /check constraint/i.test(text)
}

/**
 * Map a PointAccount CHECK failure to a ledger HttpError. Race/0-row updates
 * stay in the diagnose helpers as POINT_BALANCE_CONFLICT.
 */
export function classifyPointAccountWriteError(error: unknown): HttpError | null {
  if (error instanceof HttpError) return error
  if (!isCheckConstraintViolation(error)) return null
  const { text } = errorPayload(error)
  if (
    /balance|frozen|bucket/i.test(text)
    && />=\s*0|negative|non.?neg/i.test(text)
    && !/hard.?cap|2000000000|2_000_000_000/i.test(text)
  ) {
    return pointInsufficient()
  }
  return pointBalanceHardCap()
}

export function mapPointAccountWriteError(error: unknown): never {
  const mapped = classifyPointAccountWriteError(error)
  if (mapped) throw mapped
  throw error
}

async function loadAccountOrThrow(client: PointMutationClient, userId: number) {
  const account = await client.pointAccount.findUnique({ where: { userId } })
  if (!account) throw notFound('积分账户不存在')
  return account
}

async function runConditionalUpdate(
  client: PointMutationClient,
  query: Promise<UpdatedRow[]>,
): Promise<PointAccountBalances | null> {
  try {
    const rows = await query
    if (rows.length === 0) return null
    return toBalances(rows[0])
  } catch (error) {
    mapPointAccountWriteError(error)
  }
}

async function diagnoseCreditFailure(
  client: PointMutationClient,
  userId: number,
  amount: number,
): Promise<never> {
  const account = await loadAccountOrThrow(client, userId)
  if (account.balance < 0 || account.frozenBalance < 0) {
    throw pointBalanceConflict('积分账户数据异常，请联系管理员')
  }
  const total = BigInt(account.balance) + BigInt(account.frozenBalance)
  if (total + BigInt(amount) > BigInt(POINT_ACCOUNT_HARD_CAP)) {
    throw pointBalanceHardCap()
  }
  throw pointBalanceConflict('积分入账失败，请重试')
}

async function diagnoseSpendFailure(
  client: PointMutationClient,
  userId: number,
  amount: number,
  conflictMessage: string,
  bucketSplit?: BucketSplit,
): Promise<never> {
  const account = await loadAccountOrThrow(client, userId)
  if (account.balance < amount) throw pointInsufficient()
  if (bucketSplit) {
    if (account.generalBalance < bucketSplit.general || account.checkinBalance < bucketSplit.checkin) {
      throw pointInsufficient()
    }
  }
  throw pointBalanceConflict(conflictMessage)
}

async function diagnoseFrozenFailure(
  client: PointMutationClient,
  userId: number,
  _amount: number,
): Promise<never> {
  await loadAccountOrThrow(client, userId)
  throw pointBalanceConflict('订单冻结积分状态异常，请联系管理员')
}

// ---------------------------------------------------------------------------
// Strict dual-bucket mutations (used by wallet/commands.ts after lockAccount)
// ---------------------------------------------------------------------------

/** Credit available balance by bucket. When total = 0, skips write & never triggers HARD_CAP. */
export async function creditBucketPoints(
  client: PointMutationClient,
  userId: number,
  split: BucketSplit,
): Promise<PointAccountBalances> {
  const { general, checkin, total } = assertBucketSplit(split)
  if (total === 0) {
    const account = await loadAccountOrThrow(client, userId)
    return toBalances(account)
  }
  const updated = await runConditionalUpdate(
    client,
    client.$queryRaw<UpdatedRow[]>`
      UPDATE "PointAccount"
      SET "balance" = "balance" + ${total},
          "generalBalance" = "generalBalance" + ${general},
          "checkinBalance" = "checkinBalance" + ${checkin}
      WHERE "userId" = ${userId}
        AND "balance" >= 0
        AND "frozenBalance" >= 0
        AND "generalBalance" >= 0
        AND "checkinBalance" >= 0
        AND ("balance"::bigint + "frozenBalance"::bigint + ${BigInt(total)})
          <= ${BigInt(POINT_ACCOUNT_HARD_CAP)}
      RETURNING "balance", "frozenBalance", "generalBalance", "generalFrozen", "checkinBalance", "checkinFrozen"`,
  )
  if (!updated) return diagnoseCreditFailure(client, userId, total)
  return updated
}

/** Debit available balance by bucket. Rejects when either bucket is insufficient. */
export async function debitBucketPoints(
  client: PointMutationClient,
  userId: number,
  split: BucketSplit,
): Promise<PointAccountBalances> {
  const { general, checkin, total } = assertBucketSplit(split)
  assertPositivePointAmount(total)
  const updated = await runConditionalUpdate(
    client,
    client.$queryRaw<UpdatedRow[]>`
      UPDATE "PointAccount"
      SET "balance" = "balance" - ${total},
          "generalBalance" = "generalBalance" - ${general},
          "checkinBalance" = "checkinBalance" - ${checkin}
      WHERE "userId" = ${userId}
        AND "balance" >= ${total}
        AND "generalBalance" >= ${general}
        AND "checkinBalance" >= ${checkin}
        AND "frozenBalance" >= 0
      RETURNING "balance", "frozenBalance", "generalBalance", "generalFrozen", "checkinBalance", "checkinFrozen"`,
  )
  if (!updated) {
    return diagnoseSpendFailure(client, userId, total, '积分扣减失败，请重试', { general, checkin })
  }
  return updated
}

/** Hold available points into frozenBalance per bucket. */
export async function holdBucketPoints(
  client: PointMutationClient,
  userId: number,
  split: BucketSplit,
): Promise<PointAccountBalances> {
  const { general, checkin, total } = assertBucketSplit(split)
  assertPositivePointAmount(total)
  const updated = await runConditionalUpdate(
    client,
    client.$queryRaw<UpdatedRow[]>`
      UPDATE "PointAccount"
      SET "balance" = "balance" - ${total},
          "frozenBalance" = "frozenBalance" + ${total},
          "generalBalance" = "generalBalance" - ${general},
          "generalFrozen" = "generalFrozen" + ${general},
          "checkinBalance" = "checkinBalance" - ${checkin},
          "checkinFrozen" = "checkinFrozen" + ${checkin}
      WHERE "userId" = ${userId}
        AND "balance" >= ${total}
        AND "generalBalance" >= ${general}
        AND "checkinBalance" >= ${checkin}
        AND "frozenBalance" >= 0
        AND ("frozenBalance"::bigint + ${BigInt(total)}) <= ${BigInt(PRISMA_INT_MAX)}
      RETURNING "balance", "frozenBalance", "generalBalance", "generalFrozen", "checkinBalance", "checkinFrozen"`,
  )
  if (!updated) {
    return diagnoseSpendFailure(client, userId, total, '积分冻结失败，请重试', { general, checkin })
  }
  return updated
}

/** Consume held points (frozen -> consumed) per bucket. */
export async function consumeHeldBucketPoints(
  client: PointMutationClient,
  userId: number,
  split: BucketSplit,
): Promise<PointAccountBalances> {
  const { general, checkin, total } = assertBucketSplit(split)
  assertPositivePointAmount(total)
  const updated = await runConditionalUpdate(
    client,
    client.$queryRaw<UpdatedRow[]>`
      UPDATE "PointAccount"
      SET "frozenBalance" = "frozenBalance" - ${total},
          "generalFrozen" = "generalFrozen" - ${general},
          "checkinFrozen" = "checkinFrozen" - ${checkin}
      WHERE "userId" = ${userId}
        AND "frozenBalance" >= ${total}
        AND "generalFrozen" >= ${general}
        AND "checkinFrozen" >= ${checkin}
      RETURNING "balance", "frozenBalance", "generalBalance", "generalFrozen", "checkinBalance", "checkinFrozen"`,
  )
  if (!updated) return diagnoseFrozenFailure(client, userId, total)
  return updated
}

/**
 * Release held points back to available balance per bucket, with optional immediate
 * expiration of already-graced checkin points (frozen drops by full R, available
 * increases only by net N = R - expireFromFrozenCheckin).
 */
export async function releaseHeldBucketPoints(
  client: PointMutationClient,
  userId: number,
  frozenSplit: BucketSplit,
  expireFromFrozenCheckin = 0,
): Promise<PointAccountBalances> {
  const { general, checkin, total } = assertBucketSplit(frozenSplit)
  assertPositivePointAmount(total)
  const expired = assertNonNegativePointAmount(expireFromFrozenCheckin)
  if (expired > checkin) throw badRequest('释放失效积分超过冻结签到积分')
  const returnCheckin = checkin - expired
  const returnTotal = general + returnCheckin

  const updated = await runConditionalUpdate(
    client,
    client.$queryRaw<UpdatedRow[]>`
      UPDATE "PointAccount"
      SET "frozenBalance" = "frozenBalance" - ${total},
          "generalFrozen" = "generalFrozen" - ${general},
          "checkinFrozen" = "checkinFrozen" - ${checkin},
          "balance" = "balance" + ${returnTotal},
          "generalBalance" = "generalBalance" + ${general},
          "checkinBalance" = "checkinBalance" + ${returnCheckin}
      WHERE "userId" = ${userId}
        AND "frozenBalance" >= ${total}
        AND "generalFrozen" >= ${general}
        AND "checkinFrozen" >= ${checkin}
        AND "balance" >= 0
        AND ("balance"::bigint + ${BigInt(returnTotal)}) <= ${BigInt(PRISMA_INT_MAX)}
      RETURNING "balance", "frozenBalance", "generalBalance", "generalFrozen", "checkinBalance", "checkinFrozen"`,
  )
  if (!updated) return diagnoseFrozenFailure(client, userId, total)
  return updated
}

/** Expire available check-in points (available -> expired). Never touches frozen. */
export async function expireCheckinPoints(
  client: PointMutationClient,
  userId: number,
  amount: number,
): Promise<PointAccountBalances> {
  assertPositivePointAmount(amount)
  const updated = await runConditionalUpdate(
    client,
    client.$queryRaw<UpdatedRow[]>`
      UPDATE "PointAccount"
      SET "balance" = "balance" - ${amount},
          "checkinBalance" = "checkinBalance" - ${amount}
      WHERE "userId" = ${userId}
        AND "balance" >= ${amount}
        AND "checkinBalance" >= ${amount}
      RETURNING "balance", "frozenBalance", "generalBalance", "generalFrozen", "checkinBalance", "checkinFrozen"`,
  )
  if (!updated) {
    throw pointBalanceConflict('签到积分过期扣减异常，请联系管理员')
  }
  return updated
}

/**
 * Reclassify balances from general to checkin during stock migration.
 * Total balance and total frozenBalance are strictly unchanged.
 */
export async function reclassifyGeneralToCheckin(
  client: PointMutationClient,
  userId: number,
  availableAmount: number,
  frozenAmount = 0,
): Promise<PointAccountBalances> {
  const avail = assertNonNegativePointAmount(availableAmount)
  const frozen = assertNonNegativePointAmount(frozenAmount)
  if (avail === 0 && frozen === 0) {
    const account = await loadAccountOrThrow(client, userId)
    return toBalances(account)
  }
  const updated = await runConditionalUpdate(
    client,
    client.$queryRaw<UpdatedRow[]>`
      UPDATE "PointAccount"
      SET "generalBalance" = "generalBalance" - ${avail},
          "checkinBalance" = "checkinBalance" + ${avail},
          "generalFrozen" = "generalFrozen" - ${frozen},
          "checkinFrozen" = "checkinFrozen" + ${frozen}
      WHERE "userId" = ${userId}
        AND "generalBalance" >= ${avail}
        AND "generalFrozen" >= ${frozen}
      RETURNING "balance", "frozenBalance", "generalBalance", "generalFrozen", "checkinBalance", "checkinFrozen"`,
  )
  if (!updated) {
    throw pointBalanceConflict('存量积分分桶结转失败：通用余额不足')
  }
  return updated
}

// ---------------------------------------------------------------------------
// Legacy single-amount helpers (preserved for existing hard-cap tests & callers)
// ---------------------------------------------------------------------------

/** Credit available balance. Concurrent credits cannot both pass the cap predicate. */
export async function creditAvailablePoints(
  client: PointMutationClient,
  userId: number,
  amount: number,
): Promise<PointAccountBalances> {
  assertPositivePointAmount(amount)
  const updated = await runConditionalUpdate(
    client,
    client.$queryRaw<UpdatedRow[]>`
      UPDATE "PointAccount"
      SET "balance" = "balance" + ${amount},
          "generalBalance" = CASE
            WHEN "walletInitializedAt" IS NULL AND "checkinBalance" = 0 THEN "balance" + ${amount}
            ELSE "generalBalance" + ${amount}
          END
      WHERE "userId" = ${userId}
        AND "balance" >= 0
        AND "frozenBalance" >= 0
        AND ("balance"::bigint + "frozenBalance"::bigint + ${BigInt(amount)})
          <= ${BigInt(POINT_ACCOUNT_HARD_CAP)}
      RETURNING "balance", "frozenBalance", "generalBalance", "generalFrozen", "checkinBalance", "checkinFrozen"`,
  )
  if (!updated) return diagnoseCreditFailure(client, userId, amount)
  return updated
}

/** Credit the isolated administrator sandbox bucket. It is never spendable. */
export async function creditSandboxPoints(
  client: PointMutationClient,
  userId: number,
  amount: number,
): Promise<{ sandboxBalance: number }> {
  assertPositivePointAmount(amount)
  let rows: UpdatedSandboxRow[]
  try {
    rows = await client.$queryRaw<UpdatedSandboxRow[]>`
      UPDATE "PointAccount"
      SET "sandboxBalance" = "sandboxBalance" + ${amount}
      WHERE "userId" = ${userId}
        AND "sandboxBalance" >= 0
        AND ("sandboxBalance"::bigint + ${BigInt(amount)}) <= ${BigInt(POINT_ACCOUNT_HARD_CAP)}
      RETURNING "sandboxBalance"`
  } catch (error) {
    mapPointAccountWriteError(error)
  }
  if (rows.length === 1) {
    return { sandboxBalance: asStoredInt(rows[0].sandboxBalance) }
  }
  const account = await loadAccountOrThrow(client, userId)
  if (account.sandboxBalance < 0) {
    throw pointBalanceConflict('沙箱积分账户数据异常，请联系管理员')
  }
  if (BigInt(account.sandboxBalance) + BigInt(amount) > BigInt(POINT_ACCOUNT_HARD_CAP)) {
    throw pointBalanceHardCap('沙箱积分余额已达到上限')
  }
  throw pointBalanceConflict('沙箱积分入账失败，请重试')
}

/** Debit available balance. Rejects when available points are insufficient. */
export async function debitAvailablePoints(
  client: PointMutationClient,
  userId: number,
  amount: number,
): Promise<PointAccountBalances> {
  assertPositivePointAmount(amount)
  const updated = await runConditionalUpdate(
    client,
    client.$queryRaw<UpdatedRow[]>`
      UPDATE "PointAccount"
      SET "balance" = "balance" - ${amount},
          "generalBalance" = CASE
            WHEN "walletInitializedAt" IS NULL AND "checkinBalance" = 0 THEN "balance" - ${amount}
            ELSE GREATEST(0, "generalBalance" - ${amount})
          END
      WHERE "userId" = ${userId}
        AND "balance" >= ${amount}
        AND "frozenBalance" >= 0
      RETURNING "balance", "frozenBalance", "generalBalance", "generalFrozen", "checkinBalance", "checkinFrozen"`,
  )
  if (!updated) {
    return diagnoseSpendFailure(client, userId, amount, '积分扣减失败，请重试')
  }
  return updated
}

/**
 * Move available points into frozenBalance. Total is unchanged, so the hard
 * cap still holds if it already did; still reject Int overflow on frozen.
 */
export async function holdAvailablePoints(
  client: PointMutationClient,
  userId: number,
  amount: number,
): Promise<PointAccountBalances> {
  assertPositivePointAmount(amount)
  const updated = await runConditionalUpdate(
    client,
    client.$queryRaw<UpdatedRow[]>`
      UPDATE "PointAccount"
      SET "balance" = "balance" - ${amount},
          "frozenBalance" = "frozenBalance" + ${amount},
          "generalBalance" = CASE
            WHEN "walletInitializedAt" IS NULL AND "checkinBalance" = 0 THEN "balance" - ${amount}
            ELSE GREATEST(0, "generalBalance" - ${amount})
          END,
          "generalFrozen" = CASE
            WHEN "walletInitializedAt" IS NULL AND "checkinFrozen" = 0 THEN "frozenBalance" + ${amount}
            ELSE "generalFrozen" + ${amount}
          END
      WHERE "userId" = ${userId}
        AND "balance" >= ${amount}
        AND "frozenBalance" >= 0
        AND ("frozenBalance"::bigint + ${BigInt(amount)}) <= ${BigInt(PRISMA_INT_MAX)}
      RETURNING "balance", "frozenBalance", "generalBalance", "generalFrozen", "checkinBalance", "checkinFrozen"`,
  )
  if (!updated) {
    return diagnoseSpendFailure(client, userId, amount, '积分冻结失败，请重试')
  }
  return updated
}

/** Consume a hold: frozenBalance decreases, available balance is unchanged. */
export async function consumeHeldPoints(
  client: PointMutationClient,
  userId: number,
  amount: number,
): Promise<PointAccountBalances> {
  assertPositivePointAmount(amount)
  const updated = await runConditionalUpdate(
    client,
    client.$queryRaw<UpdatedRow[]>`
      UPDATE "PointAccount"
      SET "frozenBalance" = "frozenBalance" - ${amount},
          "generalFrozen" = CASE
            WHEN "walletInitializedAt" IS NULL AND "checkinFrozen" = 0 THEN "frozenBalance" - ${amount}
            ELSE GREATEST(0, "generalFrozen" - ${amount})
          END
      WHERE "userId" = ${userId}
        AND "frozenBalance" >= ${amount}
      RETURNING "balance", "frozenBalance", "generalBalance", "generalFrozen", "checkinBalance", "checkinFrozen"`,
  )
  if (!updated) return diagnoseFrozenFailure(client, userId, amount)
  return updated
}

/** Release a hold back to available balance. Total is unchanged, so this must
 *  not refuse pre-existing over-cap rows. */
export async function releaseHeldPoints(
  client: PointMutationClient,
  userId: number,
  amount: number,
): Promise<PointAccountBalances> {
  assertPositivePointAmount(amount)
  const updated = await runConditionalUpdate(
    client,
    client.$queryRaw<UpdatedRow[]>`
      UPDATE "PointAccount"
      SET "frozenBalance" = "frozenBalance" - ${amount},
          "balance" = "balance" + ${amount},
          "generalFrozen" = CASE
            WHEN "walletInitializedAt" IS NULL AND "checkinFrozen" = 0 THEN "frozenBalance" - ${amount}
            ELSE GREATEST(0, "generalFrozen" - ${amount})
          END,
          "generalBalance" = CASE
            WHEN "walletInitializedAt" IS NULL AND "checkinBalance" = 0 THEN "balance" + ${amount}
            ELSE "generalBalance" + ${amount}
          END
      WHERE "userId" = ${userId}
        AND "frozenBalance" >= ${amount}
        AND "balance" >= 0
        AND ("balance"::bigint + ${BigInt(amount)}) <= ${BigInt(PRISMA_INT_MAX)}
      RETURNING "balance", "frozenBalance", "generalBalance", "generalFrozen", "checkinBalance", "checkinFrozen"`,
  )
  if (!updated) return diagnoseFrozenFailure(client, userId, amount)
  return updated
}
