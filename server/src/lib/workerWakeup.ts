import Redis from 'ioredis'
import { config } from '../config/index.js'
import { logger } from './logger.js'
import { getRedis, sanitizeRedisUrl } from './redis.js'

/**
 * Pure infrastructure cross-process worker wakeup via Redis Pub/Sub.
 *
 * - Carries ONLY a coarse signal (`{"kind":"fulfillment"|"media_entitlement"}`),
 *   never user PII, secrets, or entitlement state.
 * - Publishing is strictly best-effort after PostgreSQL commit; Redis failure
 *   never rolls back transactions or blocks HTTP responses.
 * - PostgreSQL polling remains the durable fallback whenever Redis is absent or
 *   transiently unavailable.
 */

export type WorkerWakeupKind = 'fulfillment' | 'media_entitlement' | 'media_gift_eligibility'

const VALID_KINDS = new Set<WorkerWakeupKind>(['fulfillment', 'media_entitlement', 'media_gift_eligibility'])
const handlers = new Map<WorkerWakeupKind, Set<() => void>>()
let subscriber: Redis | null = null
let starting = false

function channelName(): string {
  return `${config.cacheKeyPrefix}:worker:wakeup:v1`
}

export function registerWorkerWakeupHandler(kind: WorkerWakeupKind, handler: () => void): () => void {
  let set = handlers.get(kind)
  if (!set) {
    set = new Set()
    handlers.set(kind, set)
  }
  set.add(handler)
  return () => {
    set?.delete(handler)
  }
}

export function triggerLocalWorkerWakeup(kind: WorkerWakeupKind): void {
  const set = handlers.get(kind)
  if (!set) return
  for (const fn of set) {
    try {
      fn()
    } catch (err) {
      logger.warn({ err, kind }, 'local worker wakeup handler failed')
    }
  }
}

/**
 * Trigger local handlers (when running in `all`/`worker` role) AND broadcast a
 * best-effort Redis Pub/Sub hint so an isolated `worker` container wakes up
 * immediately after an `api` container commits an order or entitlement change.
 */
export function publishWorkerWakeup(kind: WorkerWakeupKind): void {
  triggerLocalWorkerWakeup(kind)
  if (config.nodeEnv === 'test' || !config.redisEnabled) return
  const client = getRedis() as (ReturnType<typeof getRedis> & { publish?: (ch: string, msg: string) => Promise<number> }) | null
  if (!client || typeof client.publish !== 'function') return
  const payload = JSON.stringify({ kind })
  void client.publish(channelName(), payload).catch(err => {
    logger.warn({ err, kind }, 'worker wakeup publish failed (fallback polling stays active)')
  })
}

export function startWorkerWakeupSubscriber(): void {
  if (subscriber || starting || config.nodeEnv === 'test' || config.processRole === 'api' || !config.redisEnabled) {
    return
  }
  starting = true
  const ch = channelName()
  const sub = new Redis(config.redisUrl, {
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: config.redisConnectTimeoutMs,
    password: config.redisPassword,
    tls: config.redisTls ? {} : undefined,
    retryStrategy(times) {
      return Math.min(times * 250, 5_000)
    },
  })
  subscriber = sub
  starting = false

  sub.on('message', (_channel, raw) => {
    try {
      const parsed = JSON.parse(raw) as { kind?: unknown }
      if (typeof parsed?.kind === 'string' && VALID_KINDS.has(parsed.kind as WorkerWakeupKind)) {
        // Trigger local handlers only — never re-publish on receive.
        triggerLocalWorkerWakeup(parsed.kind as WorkerWakeupKind)
      }
    } catch {
      // Ignore malformed wakeup hints.
    }
  })

  sub.on('ready', () => {
    void sub.subscribe(ch).then(() => {
      // Immediate sweep after (re)connect so messages missed during disconnect are processed.
      for (const kind of VALID_KINDS) triggerLocalWorkerWakeup(kind)
      logger.info({ channel: ch }, 'worker wakeup subscriber ready')
    }).catch(err => {
      logger.warn({ err, channel: ch }, 'worker wakeup subscribe failed')
    })
  })

  sub.on('error', err => {
    logger.warn({ err, redisUrl: sanitizeRedisUrl(config.redisUrl) }, 'worker wakeup subscriber error')
  })

  void sub.connect().catch(err => {
    logger.warn({ err, redisUrl: sanitizeRedisUrl(config.redisUrl) }, 'worker wakeup initial connect failed')
  })
}

export async function stopWorkerWakeupSubscriber(): Promise<void> {
  const sub = subscriber
  subscriber = null
  if (!sub) return
  try {
    await sub.quit()
  } catch {
    sub.disconnect()
  }
}
