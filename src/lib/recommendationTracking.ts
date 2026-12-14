import { getTrafficVisitorId } from '../hooks/usePageView'
import { useAuthStore } from '../stores/authStore'
import { hasUncertainAuthRefreshFor } from '../auth/pendingAuthRefresh'
import {
  getAuthSessionContext,
  hasUnexpiredAccessToken,
  matchesAuthSessionContext,
  type AuthSessionContext,
} from '../auth/sessionContext'

type Event = { type: 'impression' | 'click'; productId: number }

function isPageVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState === 'visible'
}

function waitForForegroundRetryDelay(delayMs: number): Promise<boolean> {
  if (!isPageVisible()) return Promise.resolve(false)

  return new Promise<boolean>((resolve) => {
    let settled = false
    const finish = (canRetry: boolean) => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', onHide)
      resolve(canRetry)
    }

    const onHide = () => finish(false)
    const onVisibility = () => {
      if (!isPageVisible()) finish(false)
    }
    const timer = window.setTimeout(() => finish(isPageVisible()), delayMs)

    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', onHide)
  })
}

/**
 * Sends a recommendation telemetry batch without ever consuming or rotating
 * the shared refresh cookie. If a logged-in batch no longer has an unexpired
 * access token for the captured session (or refresh state is uncertain), the
 * batch is silently dropped rather than downgraded to guest or refreshing auth.
 */
export async function sendRecommendationEvents(
  listToken: string,
  events: Event[],
  context: AuthSessionContext | null,
) {
  const body = JSON.stringify({ listToken, visitorId: getTrafficVisitorId(), events })
  let pageHiddenDuringCall = false
  const markHidden = () => {
    pageHiddenDuringCall = true
  }
  const onVisibility = () => {
    if (!isPageVisible()) pageHiddenDuringCall = true
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', markHidden)
    document.addEventListener('visibilitychange', onVisibility)
  }

  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      let timer: number | undefined
      try {
        const state = useAuthStore.getState()
        const currentContext = getAuthSessionContext(state)
        let accessToken: string | null = null
        if (context) {
          if (!matchesAuthSessionContext(context, currentContext)) return
          if (hasUncertainAuthRefreshFor(context)) return
          const candidateToken = state.accessToken
          if (!candidateToken || !hasUnexpiredAccessToken(candidateToken)) return
          accessToken = candidateToken
        } else if (currentContext) {
          return
        }

        const controller = new AbortController()
        timer = window.setTimeout(() => controller.abort(), 5000)
        const response = await fetch('/api/recommendations/events', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
          },
          body,
          keepalive: true,
          signal: controller.signal,
        })
        if (response.ok || response.status < 500) return
      } catch {
        // Network failures retain the same batch for at most one foreground retry.
      } finally {
        window.clearTimeout(timer)
      }

      if (attempt === 0) {
        if (pageHiddenDuringCall || !isPageVisible()) return
        const canRetry = await waitForForegroundRetryDelay(1000)
        if (!canRetry || pageHiddenDuringCall) return
      }
    }
  } finally {
    if (typeof window !== 'undefined') {
      window.removeEventListener('pagehide', markHidden)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }
}

/** One controller per returned list; survives a responsive layout replacing its DOM. */
export function createRecommendationTracker(send: (events: Event[]) => void) {
  const seen = new Set<number>()
  const clicked = new Set<number>()
  let pending: Event[] = []
  let batchTimer: ReturnType<typeof setTimeout> | undefined
  const flush = () => {
    clearTimeout(batchTimer); batchTimer = undefined
    if (!pending.length) return
    const events = pending; pending = []; send(events)
  }
  const queue = (event: Event) => {
    pending.push(event)
    if (pending.length >= 6) flush()
    else batchTimer ??= setTimeout(flush, 5000)
  }
  return {
    flush,
    click(productId: number) {
      if (clicked.has(productId)) return
      clicked.add(productId); queue({ type: 'click', productId }); flush()
    },
    observe(root: HTMLElement) {
      if (typeof IntersectionObserver === 'undefined') return () => {}
      const timers = new Map<number, ReturnType<typeof setTimeout>>()
      const visible = new Set<number>()
      const stop = (id: number) => { clearTimeout(timers.get(id)); timers.delete(id) }
      const start = (id: number) => {
        if (seen.has(id) || timers.has(id) || document.visibilityState !== 'visible') return
        timers.set(id, setTimeout(() => {
          timers.delete(id)
          if (document.visibilityState !== 'visible' || !visible.has(id)) return
          seen.add(id); queue({ type: 'impression', productId: id })
        }, 1000))
      }
      const observer = new IntersectionObserver(entries => {
        for (const entry of entries) {
          const id = Number((entry.target as HTMLElement).dataset.recommendationId)
          if (entry.isIntersecting && entry.intersectionRatio >= 0.5) { visible.add(id); start(id) }
          else { visible.delete(id); stop(id) }
        }
      }, { threshold: 0.5 })
      root.querySelectorAll('[data-recommendation-id]').forEach(card => observer.observe(card))
      const hide = () => { timers.forEach(clearTimeout); timers.clear(); flush() }
      const visibility = () => {
        if (document.visibilityState !== 'visible') hide()
        else visible.forEach(start)
      }
      document.addEventListener('visibilitychange', visibility)
      window.addEventListener('pagehide', hide)
      return () => {
        observer.disconnect(); hide()
        document.removeEventListener('visibilitychange', visibility)
        window.removeEventListener('pagehide', hide)
      }
    },
  }
}
export type RecommendationTracker = ReturnType<typeof createRecommendationTracker>
