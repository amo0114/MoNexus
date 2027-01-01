import type { Prisma } from '@prisma/client'
import { logger } from './logger.js'

/**
 * Shared user-level advisory transaction lock class matching
 * `auth/sessionService.ts` (`REFRESH_SESSION_LOCK_CLASS = 20260727`).
 * Serializes first-time MediaPass provisioning with concurrent account bans so
 * a ban transaction never misses an uncommitted MediaPass row.
 */
const USER_GOVERNANCE_LOCK_CLASS = 20260727

export async function lockUserGovernanceInTx(
  tx: Prisma.TransactionClient,
  userId: number,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${USER_GOVERNANCE_LOCK_CLASS}::int4, ${userId}::int4)`
}

export type AccountGovernanceChangeEvent = 'account_banned' | 'ban_released' | 'ban_expired'

export type AccountGovernanceTxHook = (
  tx: Prisma.TransactionClient,
  userId: number,
  event: AccountGovernanceChangeEvent,
) => Promise<void>

export type AccountGovernancePostCommitHook = (
  userId: number,
  event: AccountGovernanceChangeEvent,
) => Promise<void> | void

const txHooks = new Set<AccountGovernanceTxHook>()
const postCommitHooks = new Set<AccountGovernancePostCommitHook>()

export function registerAccountGovernanceHooks(hooks: {
  onTx?: AccountGovernanceTxHook
  onPostCommit?: AccountGovernancePostCommitHook
}): () => void {
  if (hooks.onTx) txHooks.add(hooks.onTx)
  if (hooks.onPostCommit) postCommitHooks.add(hooks.onPostCommit)
  return () => {
    if (hooks.onTx) txHooks.delete(hooks.onTx)
    if (hooks.onPostCommit) postCommitHooks.delete(hooks.onPostCommit)
  }
}

export async function runAccountGovernanceTxHooks(
  tx: Prisma.TransactionClient,
  userId: number,
  event: AccountGovernanceChangeEvent,
): Promise<void> {
  for (const hook of txHooks) {
    await hook(tx, userId, event)
  }
}

export async function runAccountGovernancePostCommitHooks(
  userId: number,
  event: AccountGovernanceChangeEvent,
): Promise<void> {
  for (const hook of postCommitHooks) {
    try {
      await hook(userId, event)
    } catch (err) {
      logger.warn({ err, userId, event }, 'account governance post-commit hook failed')
    }
  }
}
