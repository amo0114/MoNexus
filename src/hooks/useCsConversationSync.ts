/**
 * Shared customer-service realtime incremental sync & degraded foreground-only
 * polling helpers (`add-paid-customer-service-v1` M4).
 *
 * Red lines (Astra M4 run 16):
 * - Deduplicate messages strictly by ascending numeric ID (`mergeMessagesById`).
 * - Never default-inject `aiDisclosureVersion`; only submit when the server
 *   advertised a version supported by the current frontend disclosure banner.
 * - Degraded polling runs ONLY when `enabled`, `document.visibilityState === 'visible'`,
 *   and SSE stream state is NOT `'healthy'` (single timer, no stacking).
 */
import { useEffect, useRef } from 'react'
import { useAppStore } from '../stores/appStore'

export const SUPPORTED_CS_AI_DISCLOSURE_VERSION = '1.2'

export function resolveSubmittedAiDisclosureVersion(
  aiEnabled: boolean | undefined,
  serverVersion: string | null | undefined,
): string | undefined {
  if (!aiEnabled) return undefined
  if (serverVersion === SUPPORTED_CS_AI_DISCLOSURE_VERSION) {
    return SUPPORTED_CS_AI_DISCLOSURE_VERSION
  }
  return undefined
}

export function mergeMessagesById<T extends { id: number }>(
  existing: readonly T[],
  incoming: readonly T[],
): T[] {
  if (incoming.length === 0) return existing.slice()
  const byId = new Map<number, T>()
  for (const item of existing) byId.set(item.id, item)
  for (const item of incoming) byId.set(item.id, item)
  return [...byId.values()].sort((a, b) => a.id - b.id)
}

export function maxMessageIdOf<T extends { id: number }>(messages: readonly T[] | undefined): number {
  if (!messages || messages.length === 0) return 0
  let max = 0
  for (const m of messages) {
    if (m.id > max) max = m.id
  }
  return max
}

export const CS_DEGRADED_POLL_INTERVAL_MS = 10_000

interface SharedPollBucket {
  subscribers: Set<() => void>
  timer: ReturnType<typeof setInterval> | null
  onVisibility: (() => void) | null
}

const sharedDegradedPollBuckets = new Map<number, SharedPollBucket>()

function stopSharedBucketTimer(bucket: SharedPollBucket): void {
  if (bucket.timer !== null) {
    clearInterval(bucket.timer)
    bucket.timer = null
  }
}

function startSharedBucketTimer(intervalMs: number, bucket: SharedPollBucket): void {
  stopSharedBucketTimer(bucket)
  if (bucket.subscribers.size === 0) return
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
  bucket.timer = setInterval(() => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      stopSharedBucketTimer(bucket)
      return
    }
    for (const cb of [...bucket.subscribers]) {
      try {
        cb()
      } catch {
        // Isolate individual subscriber failures so sibling list/detail views keep ticking together.
      }
    }
  }, intervalMs)
}

function subscribeSharedDegradedPoll(intervalMs: number, cb: () => void): () => void {
  let bucket = sharedDegradedPollBuckets.get(intervalMs)
  if (!bucket) {
    bucket = { subscribers: new Set(), timer: null, onVisibility: null }
    sharedDegradedPollBuckets.set(intervalMs, bucket)
    const activeBucket = bucket
    const onVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        stopSharedBucketTimer(activeBucket)
      } else {
        // Restart periodic interval only (never fire an immediate tick that would double-fire alongside `all.visible`).
        startSharedBucketTimer(intervalMs, activeBucket)
      }
    }
    activeBucket.onVisibility = onVisibility
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility)
    }
  }
  const wasEmpty = bucket.subscribers.size === 0
  bucket.subscribers.add(cb)
  if (wasEmpty || bucket.timer === null) {
    startSharedBucketTimer(intervalMs, bucket)
  }

  return () => {
    const current = sharedDegradedPollBuckets.get(intervalMs)
    if (!current) return
    current.subscribers.delete(cb)
    if (current.subscribers.size === 0) {
      stopSharedBucketTimer(current)
      if (typeof document !== 'undefined' && current.onVisibility) {
        document.removeEventListener('visibilitychange', current.onVisibility)
      }
      current.onVisibility = null
      sharedDegradedPollBuckets.delete(intervalMs)
    }
  }
}

/**
 * Visible-only degraded polling fallback when SSE (`notificationStreamState`) is
 * not `'healthy'` (e.g. `disabled` / `polling_only` / `degraded` / `idle`).
 *
 * Uses a module-level shared clock per `intervalMs` so co-mounted list and detail
 * panes tick in phase without drift; releases the timer immediately when the last
 * subscriber unmounts or when the document becomes hidden.
 */
export function useCsDegradedPolling(options: {
  enabled: boolean
  onPoll: () => void
  intervalMs?: number
}): void {
  const { enabled, onPoll, intervalMs = CS_DEGRADED_POLL_INTERVAL_MS } = options
  const streamState = useAppStore((s) => s.notificationStreamState)
  const onPollRef = useRef(onPoll)
  onPollRef.current = onPoll

  const shouldPoll = enabled && streamState !== 'healthy'

  useEffect(() => {
    if (!shouldPoll) return
    return subscribeSharedDegradedPoll(intervalMs, () => {
      onPollRef.current()
    })
  }, [shouldPoll, intervalMs])
}
