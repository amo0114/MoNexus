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

/**
 * Visible-only degraded polling fallback when SSE (`notificationStreamState`) is
 * not `'healthy'` (e.g. `disabled` / `polling_only` / `degraded` / `idle`).
 * Stops immediately while hidden or unmounted, and never overlaps timers.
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
    let timer: ReturnType<typeof setInterval> | null = null

    const stopTimer = () => {
      if (timer !== null) {
        clearInterval(timer)
        timer = null
      }
    }

    const startTimer = () => {
      stopTimer()
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      timer = setInterval(() => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          stopTimer()
          return
        }
        onPollRef.current()
      }, intervalMs)
    }

    const onVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        stopTimer()
      } else {
        startTimer()
      }
    }

    startTimer()
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility)
    }
    return () => {
      stopTimer()
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility)
      }
    }
  }, [shouldPoll, intervalMs])
}
