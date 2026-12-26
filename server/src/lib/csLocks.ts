import type { Prisma } from '@prisma/client'

type LockClient = Pick<Prisma.TransactionClient, '$executeRaw' | '$queryRaw'>

/** Platform AI & CS rollout lock class (shared with admin/aiSettings.ts:67). */
export const CS_PLATFORM_CONFIG_LOCK_CLASS = 20261008
/** Account governance & session mutation lock class (shared with auth/sessionService.ts:88). */
export const CS_ACCOUNT_GOVERNANCE_LOCK_CLASS = 20260727

/** Slot 0: serialize global open-conversation cap & creation per buyer. */
export async function lockPreSalesBuyerCreate(tx: LockClient, buyerUserId: number): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`presales-buyer:${buyerUserId}`}, 0))`
}

/**
 * Slot 0.5: serialize ordinary pre-sales messages and context-product switches
 * sharing the same `(buyerUserId, requestKey)` across PreSalesMessage and
 * PreSalesContextSwitchReceipt.
 */
export async function lockPreSalesWriteIdempotency(
  tx: LockClient,
  buyerUserId: number,
  requestKey: string,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`presales-idemp:${buyerUserId}:${requestKey}`}, 0))`
}

/** Slot 2 (shared): serialize against concurrent admin AI/rollout switch mutations. */
export async function lockPlatformAiConfigShared(tx: LockClient): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(${CS_PLATFORM_CONFIG_LOCK_CLASS}::int4, 1::int4)`
}

/** Slot 2 (exclusive): held by admin AI settings & tri-state rollout updates. */
export async function lockPlatformAiConfigExclusive(tx: LockClient): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${CS_PLATFORM_CONFIG_LOCK_CLASS}::int4, 1::int4)`
}

/**
 * Slot 2 (shared): serialize merchant `/read` receipt advancement against
 * concurrent `csReadReceiptsEnabled` kill-switch updates (including when the
 * `SystemConfig` row does not exist yet and defaults to 1).
 * Must be acquired BEFORE Slot 3 (`20260727`) / Slot 3.5 / Slot 4.
 */
export async function lockCsReadReceiptsConfigShared(tx: LockClient): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(${CS_PLATFORM_CONFIG_LOCK_CLASS}::int4, 2::int4)`
}

/** Slot 2 (exclusive): held by admin `csReadReceiptsEnabled` system-config updates. */
export async function lockCsReadReceiptsConfigExclusive(tx: LockClient): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${CS_PLATFORM_CONFIG_LOCK_CLASS}::int4, 2::int4)`
}

/**
 * Slot 3 (shared): acquire account governance shared locks for a deduplicated set
 * of userIds in strictly ascending order to serialize against createBan/decideMerchant.
 */
export async function lockAccountGovernanceSharedAsc(
  tx: LockClient,
  userIds: readonly number[],
): Promise<void> {
  const sortedUnique = [...new Set(userIds.filter((id) => Number.isSafeInteger(id) && id > 0))].sort((a, b) => a - b)
  for (const uid of sortedUnique) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(${CS_ACCOUNT_GOVERNANCE_LOCK_CLASS}::int4, ${uid}::int4)`
  }
}

/**
 * Slot 3.5 (shared): serialize merchant member reads/writes against `revokeStaff` / `acceptInvite` /
 * `toggleSharedRead` (`merchant-staff:${merchantId}` exclusive lock). Must be acquired AFTER Slot 3
 * (`20260727`) and BEFORE Slot 4 (`Merchant`) / Slot 4.5 / Slot 5 (`PreSalesConversation` / `SupportTicket`).
 */
export async function lockMerchantStaffShared(tx: LockClient, merchantId: number): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${`merchant-staff:${merchantId}`}, 0))`
}

/**
 * Slot 3.5 (exclusive): serialize shop staffing mutations (`revokeStaff`, `acceptInvite`) and
 * D1 shared-read switch toggles (`PUT /settings/shared-read`) against all in-flight merchant
 * detail/incremental/attachment/read/write transactions.
 */
export async function lockMerchantStaffExclusive(tx: LockClient, merchantId: number): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`merchant-staff:${merchantId}`}, 0))`
}

/** Slot 4 (shared): serialize against Merchant lifecycle FOR UPDATE mutations. */
export async function lockMerchantRowShared(tx: LockClient, merchantId: number): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "Merchant" WHERE "id" = ${merchantId} FOR SHARE`
}

/**
 * Slot 4.5 (shared): serialize all claim / auto-claim paths against `PUT /duty-status` and
 * `revokeStaff` even when no `MerchantCsDutyState` row exists yet.
 * Must be acquired AFTER Slot 4 (`Merchant`) and BEFORE Slot 5 (`PreSalesConversation` / `SupportTicket`).
 */
export async function lockMerchantCsDutyShared(
  tx: LockClient,
  merchantId: number,
  userId: number,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${`merchant-cs-duty:${merchantId}:${userId}`}, 0))`
}

/**
 * Slot 4.5 (exclusive): held by `PUT /duty-status`, `revokeStaff`, and `acceptInvite` when
 * mutating `MerchantCsDutyState` (and before Slot 5 batch claim release).
 */
export async function lockMerchantCsDutyExclusive(
  tx: LockClient,
  merchantId: number,
  userId: number,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`merchant-cs-duty:${merchantId}:${userId}`}, 0))`
}

/** Slot 5 (shared): lock one PreSalesConversation row FOR SHARE (linearizes GET /read against Slot 5 EX). */
export async function lockPreSalesConversationShared(tx: LockClient, conversationId: number): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "PreSalesConversation" WHERE "id" = ${conversationId} FOR SHARE`
}

/** Slot 5 (exclusive): lock one PreSalesConversation row FOR UPDATE. */
export async function lockPreSalesConversationForUpdate(tx: LockClient, conversationId: number): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "PreSalesConversation" WHERE "id" = ${conversationId} FOR UPDATE`
}

/** Slot 5 (shared): lock one SupportTicket row FOR SHARE (linearizes GET /attachment /read against Slot 5 EX). */
export async function lockSupportTicketShared(tx: LockClient, ticketId: number): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "SupportTicket" WHERE "id" = ${ticketId} FOR SHARE`
}

/** Slot 6 (exclusive): serialize all customer-service billing mutations for one shop. */
export async function lockCsBillingMerchant(tx: LockClient, merchantId: number): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`cs-billing:${merchantId}`}, 0))`
}

/** Slot 6 (shared): serialize against MerchantCsConfig FOR UPDATE authEpoch mutations. */
export async function lockMerchantCsConfigShared(tx: LockClient, merchantId: number): Promise<void> {
  await tx.$queryRaw`SELECT "merchantId" FROM "MerchantCsConfig" WHERE "merchantId" = ${merchantId} FOR SHARE`
}

/** Slot 6 (exclusive): lock one MerchantCsConfig row FOR UPDATE. */
export async function lockMerchantCsConfigForUpdate(tx: LockClient, merchantId: number): Promise<void> {
  await tx.$queryRaw`SELECT "merchantId" FROM "MerchantCsConfig" WHERE "merchantId" = ${merchantId} FOR UPDATE`
}

/** Read single authoritative PostgreSQL clock_timestamp() inside a transaction. */
export async function readDbClockTimestamp(tx: LockClient): Promise<Date> {
  const rows = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS "now"`
  return rows[0]?.now ?? new Date()
}
