// add-paid-customer-service-v1 (M3a): Stateless thin PostgreSQL row-lease worker
// loop primitive (design.md §5).
//
// Red lines:
// - Pure infrastructure: ZERO imports from `server/src/modules/*`.
// - Holds ZERO DB locks across `process()`: `claimNext()` runs in its own short tx
//   and commits BEFORE `process()` begins.
// - Always keeps jittered fallback polling + immediate startup/reconnect sweep so
//   future `scheduledRunAt` tasks are never missed even if PG LISTEN is omitted or drops.
// - Graceful shutdown `stop()` stops claiming immediately, aborts in-flight work via
//   `AbortSignal`, and drains strictly within `shutdownDrainMs` (<= 12_000 ms for main.ts's
//   20s hard exit budget).

import pg from 'pg'
import { config } from '../config/index.js'
import { logger } from './logger.js'

const MAX_SHUTDOWN_DRAIN_MS = 12_000
const DEFAULT_SHUTDOWN_DRAIN_MS = 10_000
const DEFAULT_POLL_INTERVAL_MS = 1_000
const DEFAULT_JITTER_RATIO = 0.2
const DEFAULT_CONCURRENCY = 2
const DEFAULT_LISTEN_RECONNECT_MS = 5_000

const PG_CHANNEL_PATTERN = /^[a-z][a-z0-9_]{0,62}$/

export interface PgRowLeaseWorkerOptions<TItem> {
  /** Bounded worker name for structured logs. */
  name: string
  /** Base polling interval in milliseconds (fallback loop always stays active). */
  pollIntervalMs?: number
  /** Random +/- jitter ratio applied to poll interval (0..0.5, default 0.2). */
  jitterRatio?: number
  /** Max concurrent in-flight items in this process (default 2). */
  concurrency?: number
  /** Bounded graceful shutdown drain cap in ms (clamped to <= 12_000 ms). */
  shutdownDrainMs?: number
  /** Optional PostgreSQL LISTEN channel name (latency optimization ONLY). */
  listenChannel?: string
  /** Optional Postgres connection string override for LISTEN client (defaults to config.databaseUrl). */
  listenDatabaseUrl?: string
  /** Whether to auto-skip `start()` when `NODE_ENV === 'test'` (default true). */
  skipInTest?: boolean
  /**
   * Short-transaction row-claim callback. Must commit and release all locks before
   * returning. Returns `null` when no due work is available.
   */
  claimNext: (signal: AbortSignal) => Promise<TItem | null>
  /** Work processor executed outside any claim transaction. */
  process: (item: TItem, signal: AbortSignal) => Promise<void>
  /** Optional hook invoked whenever in-flight count changes (for Prometheus gauges). */
  onInflightChange?: (inflight: number) => void
  /** Optional error hook; errors are also logged and never crash the polling loop. */
  onError?: (err: unknown, phase: 'claim' | 'process' | 'listen') => void
}

export interface PgRowLeaseWorkerHandle {
  start(): void
  stop(): Promise<void>
  /** Manually poke the loop (e.g. from tests or local hints). */
  wake(): void
  /** Run one bounded claim-and-process step directly (useful in deterministic tests). */
  runOnce(signal?: AbortSignal): Promise<boolean>
  isRunning(): boolean
  inflightCount(): number
}

function clampInt(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.trunc(value)))
}

function computeJitteredDelayMs(baseMs: number, jitterRatio: number): number {
  const ratio = Math.max(0, Math.min(0.5, jitterRatio))
  if (ratio === 0) return baseMs
  const delta = (Math.random() * 2 - 1) * ratio * baseMs
  return Math.max(50, Math.round(baseMs + delta))
}

export function createPgRowLeaseWorker<TItem>(
  options: PgRowLeaseWorkerOptions<TItem>,
): PgRowLeaseWorkerHandle {
  const name = options.name
  const pollIntervalMs = clampInt(options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS, 50, 60_000)
  const jitterRatio = Math.max(0, Math.min(0.5, options.jitterRatio ?? DEFAULT_JITTER_RATIO))
  const concurrency = clampInt(options.concurrency ?? DEFAULT_CONCURRENCY, 1, 32)
  const shutdownDrainMs = clampInt(
    options.shutdownDrainMs ?? DEFAULT_SHUTDOWN_DRAIN_MS,
    100,
    MAX_SHUTDOWN_DRAIN_MS,
  )
  const skipInTest = options.skipInTest ?? true

  if (options.listenChannel !== undefined && !PG_CHANNEL_PATTERN.test(options.listenChannel)) {
    throw new Error(`Invalid pgRowLeaseWorker listenChannel: ${options.listenChannel}`)
  }

  let running = false
  let stopping = false
  let stopPromise: Promise<void> | null = null
  let pollTimer: NodeJS.Timeout | null = null
  let listenReconnectTimer: NodeJS.Timeout | null = null
  let listenClient: pg.Client | null = null
  let shutdownController = new AbortController()
  let claiming = false
  let activeFillPromise: Promise<void> | null = null
  let wakeRequested = false
  const inflight = new Set<Promise<void>>()

  function reportInflight() {
    try {
      options.onInflightChange?.(inflight.size)
    } catch {
      // Never allow gauge hook errors to disrupt worker scheduling.
    }
  }

  function reportError(err: unknown, phase: 'claim' | 'process' | 'listen') {
    logger.error({ err, worker: name, phase }, 'pgRowLeaseWorker error')
    try {
      options.onError?.(err, phase)
    } catch {
      // Isolate hook failures.
    }
  }

  function clearPollTimer() {
    if (pollTimer) {
      clearTimeout(pollTimer)
      pollTimer = null
    }
  }

  function schedulePoll() {
    clearPollTimer()
    if (!running || stopping) return
    const delay = computeJitteredDelayMs(pollIntervalMs, jitterRatio)
    pollTimer = setTimeout(() => {
      pollTimer = null
      void fillSlots()
    }, delay)
    pollTimer.unref?.()
  }

  async function fillSlots() {
    if (!running || stopping) return
    if (claiming) {
      wakeRequested = true
      return
    }
    claiming = true
    let run: Promise<void> | null = null
    run = (async () => {
      try {
        while (running && !stopping && inflight.size < concurrency) {
          let item: TItem | null = null
          try {
            item = await options.claimNext(shutdownController.signal)
          } catch (err) {
            if (!stopping && !shutdownController.signal.aborted) {
              reportError(err, 'claim')
            }
            break
          }
          if (item === null) break

          const job = (async () => {
            try {
              await options.process(item, shutdownController.signal)
            } catch (err) {
              if (!stopping && !shutdownController.signal.aborted) {
                reportError(err, 'process')
              }
            }
          })()

          inflight.add(job)
          reportInflight()
          void job.finally(() => {
            inflight.delete(job)
            reportInflight()
            if (running && !stopping) {
              void fillSlots()
            }
          })
        }
      } finally {
        claiming = false
        if (activeFillPromise === run) {
          activeFillPromise = null
        }
        const shouldReRun = wakeRequested && running && !stopping && inflight.size < concurrency
        wakeRequested = false
        if (shouldReRun) {
          queueMicrotask(() => void fillSlots())
        } else if (running && !stopping) {
          schedulePoll()
        }
      }
    })()
    activeFillPromise = run
    await run
  }

  function clearListenReconnectTimer() {
    if (listenReconnectTimer) {
      clearTimeout(listenReconnectTimer)
      listenReconnectTimer = null
    }
  }

  async function closeListenClient() {
    clearListenReconnectTimer()
    const client = listenClient
    listenClient = null
    if (!client) return
    try {
      client.removeAllListeners()
      await client.end()
    } catch {
      // Best-effort close on shutdown/reconnect.
    }
  }

  function scheduleListenReconnect() {
    if (!running || stopping || !options.listenChannel) return
    clearListenReconnectTimer()
    listenReconnectTimer = setTimeout(() => {
      listenReconnectTimer = null
      void connectListenClient()
    }, DEFAULT_LISTEN_RECONNECT_MS)
    listenReconnectTimer.unref?.()
  }

  async function connectListenClient() {
    if (!running || stopping || !options.listenChannel) return
    const channel = options.listenChannel
    const client = new pg.Client({
      connectionString: options.listenDatabaseUrl ?? config.databaseUrl,
    })
    listenClient = client

    client.on('notification', (msg) => {
      if (msg.channel === channel && running && !stopping) {
        void fillSlots()
      }
    })
    client.on('error', (err) => {
      if (!stopping) {
        reportError(err, 'listen')
      }
      if (listenClient === client) {
        void closeListenClient().finally(() => scheduleListenReconnect())
      }
    })
    client.on('end', () => {
      if (listenClient === client) {
        listenClient = null
        if (running && !stopping) scheduleListenReconnect()
      }
    })

    try {
      await client.connect()
      if (!running || stopping || listenClient !== client) {
        await client.end().catch(() => undefined)
        return
      }
      // Safe validated identifier (PG_CHANNEL_PATTERN strictly ^[a-z][a-z0-9_]{0,62}$).
      await client.query(`LISTEN "${channel}"`)
      // Immediate sweep after startup/reconnect so items arriving while offline are never missed.
      if (running && !stopping) {
        void fillSlots()
      }
    } catch (err) {
      if (!stopping) {
        reportError(err, 'listen')
      }
      if (listenClient === client) {
        await closeListenClient()
        scheduleListenReconnect()
      }
    }
  }

  return {
    start() {
      if (skipInTest && config.nodeEnv === 'test') return
      if (running) return
      running = true
      stopping = false
      stopPromise = null
      shutdownController = new AbortController()
      reportInflight()
      // Immediate startup sweep + fallback polling.
      void fillSlots()
      if (options.listenChannel) {
        void connectListenClient()
      }
    },

    stop(): Promise<void> {
      if (!running && !stopPromise) {
        return Promise.resolve()
      }
      if (stopPromise) return stopPromise

      stopping = true
      running = false
      clearPollTimer()
      clearListenReconnectTimer()
      shutdownController.abort('worker_shutdown')

      stopPromise = (async () => {
        const listenClose = closeListenClient()
        let timeoutHandle: NodeJS.Timeout | null = null
        let timedOut = false
        const timeoutPromise = new Promise<'timeout'>((resolve) => {
          timeoutHandle = setTimeout(() => {
            timedOut = true
            resolve('timeout')
          }, shutdownDrainMs)
          timeoutHandle.unref?.()
        })

        // Drain both any active claimNext() round AND all in-flight process() jobs
        // under one shared shutdownDrainMs budget so stop() never resolves while DB
        // queries are still running (unless the hard drain cap is reached).
        while (!timedOut) {
          const pending: Promise<unknown>[] = [...inflight]
          if (activeFillPromise) pending.push(activeFillPromise)
          if (pending.length === 0) break
          const outcome = await Promise.race([
            Promise.allSettled(pending).then(() => 'settled' as const),
            timeoutPromise,
          ])
          if (outcome === 'timeout') break
        }

        if (timeoutHandle) clearTimeout(timeoutHandle)
        if (timedOut && (claiming || inflight.size > 0)) {
          logger.warn(
            { worker: name, claiming, remainingInflight: inflight.size, shutdownDrainMs },
            'pgRowLeaseWorker shutdown drain cap reached',
          )
        }
        await listenClose
        reportInflight()
      })()

      return stopPromise
    },

    wake() {
      if (!running || stopping) return
      void fillSlots()
    },

    async runOnce(signal?: AbortSignal): Promise<boolean> {
      const effectiveSignal = signal ?? new AbortController().signal
      const item = await options.claimNext(effectiveSignal)
      if (item === null) return false
      const job = options.process(item, effectiveSignal)
      inflight.add(job)
      reportInflight()
      try {
        await job
      } finally {
        inflight.delete(job)
        reportInflight()
      }
      return true
    },

    isRunning() {
      return running && !stopping
    },

    inflightCount() {
      return inflight.size
    },
  }
}
