import crypto from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { config } from '../../config/index.js'
import { getMailRuntimeConfig } from '../../lib/mailer/runtimeConfig.js'
import { prisma } from '../../lib/prisma.js'

export const REGISTRATION_MAIL_NOTIFY_CHANNEL = 'registration_mail_jobs'

/**
 * Serializes all candidate activations and final account creations for a
 * normalized email address using a dedicated two-int32 advisory lock namespace
 * orthogonal to `lockUserRefreshSessionMutations`.
 */
export async function lockRegistrationEmail(
  tx: Prisma.TransactionClient,
  normalizedEmail: string,
): Promise<void> {
  const digest = crypto
    .createHash('sha256')
    .update(`registration-email-lock:v1:${normalizedEmail}`, 'utf8')
    .digest()
  const key1 = digest.readInt32BE(0)
  const key2 = digest.readInt32BE(4)
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${key1}::int4, ${key2}::int4)`
}

/**
 * Best-effort wake signal for `registrationMailWorker`. Polling remains the
 * durability fallback, so a notify error never fails request acceptance.
 */
export async function notifyRegistrationMailWorker(): Promise<void> {
  try {
    await prisma.$executeRaw`SELECT pg_notify(${REGISTRATION_MAIL_NOTIFY_CHANNEL}, '')`
  } catch {
    // Non-fatal: the worker's fallback polling loop will still claim the row.
  }
}

export function evaluateRegistrationMailReady(
  runtime: Awaited<ReturnType<typeof getMailRuntimeConfig>>,
  nodeEnv: string = config.nodeEnv,
): boolean {
  if (nodeEnv === 'production' && runtime.mailer.kind === 'console') {
    return false
  }
  return true
}

/**
 * Safely checks whether transactional registration mail can be sent without
 * leaking operational decryption/config error details to public callers.
 */
export async function isRegistrationMailReady(): Promise<boolean> {
  try {
    const runtime = await getMailRuntimeConfig()
    return evaluateRegistrationMailReady(runtime, config.nodeEnv)
  } catch {
    return false
  }
}
