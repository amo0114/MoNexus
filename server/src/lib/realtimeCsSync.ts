import type { Prisma } from '@prisma/client'
import { config } from '../config/index.js'
import { logger } from './logger.js'
import { csSyncSignalsTotal } from './metrics.js'
import { prisma } from './prisma.js'
import { getSystemConfigValue } from './systemConfig.js'

/** Static PostgreSQL LISTEN/NOTIFY channel shared by notifications and cs.sync. */
export const NOTIFICATION_REALTIME_CHANNEL = 'monexus_notification_created_v1'

/** Wire protocol version for PG payloads and SSE envelopes. */
export const NOTIFICATION_REALTIME_PROTOCOL_VERSION = 1 as const

export const CS_SYNC_SCOPES = ['buyer', 'merchant', 'admin'] as const
export type CsSyncScope = (typeof CS_SYNC_SCOPES)[number]

export function isCsSyncScope(value: unknown): value is CsSyncScope {
  return typeof value === 'string' && (CS_SYNC_SCOPES as readonly string[]).includes(value)
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

/**
 * Zero-body customer-service realtime sync PG NOTIFY payload.
 * Strictly 4 keys: { v: 1, kind: 'cs_sync', recipientUserId, scope }.
 * Never carries message text, ticketNo, conversationNo, or PII.
 */
export function serializeCsSyncPgPayload(recipientUserId: number, scope: CsSyncScope): string {
  if (!isPositiveSafeInteger(recipientUserId)) {
    throw new Error('serializeCsSyncPgPayload requires a positive safe integer recipientUserId')
  }
  if (!isCsSyncScope(scope)) {
    throw new Error('serializeCsSyncPgPayload requires a valid CsSyncScope')
  }
  return JSON.stringify({
    v: NOTIFICATION_REALTIME_PROTOCOL_VERSION,
    kind: 'cs_sync',
    recipientUserId,
    scope,
  })
}

type CsSyncTxClient = Pick<Prisma.TransactionClient, '$queryRaw'> & Partial<Pick<Prisma.TransactionClient, 'systemConfig'>>

export type PendingCsSyncMetric = {
  scope: CsSyncScope
  trigger: string
}

/** Record deferred `cs.sync` metrics strictly after the enclosing DB transaction commits. */
export function recordCsSyncMetrics(metrics: readonly PendingCsSyncMetric[]): void {
  for (const metric of metrics) {
    csSyncSignalsTotal.inc(metric)
  }
}

/**
 * Emit zero-body `cs.sync` pg_notify inside the caller's DB transaction so the
 * signal commits atomically with the business mutation or revocation.
 * Pass `options.deferMetrics` to collect metric increments and flush them via
 * `recordCsSyncMetrics` only after transaction commit (avoiding overcount on rollback).
 */
export async function emitCsSyncInTx(
  tx: CsSyncTxClient,
  recipientUserIds: number | readonly number[],
  scope: CsSyncScope,
  trigger = 'business',
  options?: { deferMetrics?: PendingCsSyncMetric[] },
): Promise<void> {
  if (!config.notificationRealtime.enabled) return
  if (tx.systemConfig) {
    const enabled = await getSystemConfigValue('notificationEnabled', tx as Prisma.TransactionClient)
    if (enabled !== 1) return
  }
  const list = Array.isArray(recipientUserIds) ? recipientUserIds : [recipientUserIds]
  const uniqueIds = [...new Set(list.filter(isPositiveSafeInteger))]
  for (const recipientUserId of uniqueIds) {
    const payload = serializeCsSyncPgPayload(recipientUserId, scope)
    await tx.$queryRaw`SELECT pg_notify(${NOTIFICATION_REALTIME_CHANNEL}, ${payload})::text AS result`
    if (options?.deferMetrics) {
      options.deferMetrics.push({ scope, trigger })
    } else {
      csSyncSignalsTotal.inc({ scope, trigger })
    }
  }
}

export type PublishCsSyncOutcome = 'sent' | 'disabled' | 'invalid' | 'error'

/**
 * Best-effort `cs.sync` emission outside a business transaction returning a
 * bounded terminal outcome (`sent | disabled | invalid | error`) so callers
 * such as P2 presence sync can accurately record delivery error metrics.
 * Never throws.
 */
export async function publishCsSyncBestEffortWithOutcome(
  recipientUserId: number,
  scope: CsSyncScope,
  trigger = 'read_cursor',
): Promise<PublishCsSyncOutcome> {
  if (!config.notificationRealtime.enabled) return 'disabled'
  if (!isPositiveSafeInteger(recipientUserId)) return 'invalid'
  try {
    if ((await getSystemConfigValue('notificationEnabled')) !== 1) return 'disabled'
    const payload = serializeCsSyncPgPayload(recipientUserId, scope)
    await prisma.$queryRaw`SELECT pg_notify(${NOTIFICATION_REALTIME_CHANNEL}, ${payload})::text AS result`
    csSyncSignalsTotal.inc({ scope, trigger })
    return 'sent'
  } catch (err) {
    logger.warn({ err, recipientUserId, scope, trigger }, 'cs.sync best-effort signal failed')
    return 'error'
  }
}

/**
 * Best-effort `cs.sync` emission outside a business transaction (e.g. read-cursor sync).
 * Failures are logged and never fail the caller.
 */
export async function publishCsSyncBestEffort(
  recipientUserId: number,
  scope: CsSyncScope,
  trigger = 'read_cursor',
): Promise<void> {
  await publishCsSyncBestEffortWithOutcome(recipientUserId, scope, trigger)
}
