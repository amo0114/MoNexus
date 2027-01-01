import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { useLocation } from 'react-router-dom'
import { getConfigRegistry } from '../api/registry'
import { useAuthStore } from '../stores/authStore'
import type { Festival2027Config, Festival2027Phase } from '../types/config'

const STORAGE_KEY = 'monexus:festival:hidden:suisijie_2027'
const MAX_TIMER_MS = 60 * 60 * 1000 // Bounded 1h timer; re-arms on each tick until boundary.

const YUANDAN_START_MS = Date.parse('2027-01-01T00:00:00+08:00')
const SPRING_PRELUDE_START_MS = Date.parse('2027-01-04T00:00:00+08:00')
const SPRING_FESTIVAL_START_MS = Date.parse('2027-02-06T00:00:00+08:00')
const END_EXCLUSIVE_MS = Date.parse('2027-02-21T00:00:00+08:00')

export type FestivalDesktopMode = 'hidden' | 'seal' | 'compact' | 'full'

export function resolveFestivalPhaseAt(nowMs: number): {
  phase: Festival2027Phase
  nextTransitionAtMs: number | null
} {
  if (nowMs < YUANDAN_START_MS) return { phase: 'off', nextTransitionAtMs: YUANDAN_START_MS }
  if (nowMs < SPRING_PRELUDE_START_MS) return { phase: 'yuandan', nextTransitionAtMs: SPRING_PRELUDE_START_MS }
  if (nowMs < SPRING_FESTIVAL_START_MS) return { phase: 'spring_prelude', nextTransitionAtMs: SPRING_FESTIVAL_START_MS }
  if (nowMs < END_EXCLUSIVE_MS) return { phase: 'spring_festival', nextTransitionAtMs: END_EXCLUSIVE_MS }
  return { phase: 'off', nextTransitionAtMs: null }
}

function parsePreviewParam(search: string, isAdmin: boolean): Festival2027Phase | null {
  if (!isAdmin) return null
  const params = new URLSearchParams(search)
  const raw = params.get('festivalPreview')
  if (raw === 'yuandan' || raw === 'spring_prelude' || raw === 'spring_festival' || raw === 'off') {
    return raw
  }
  return null
}

function readHiddenPreference(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

export function isFestivalEligibleRoute(pathname: string): boolean {
  return pathname === '/'
}

export function useFestival2027(mainRef?: RefObject<HTMLElement | null>) {
  const location = useLocation()
  const user = useAuthStore((s) => s.user)
  const isAdmin = user?.role === 'admin'
  const routeEligible = isFestivalEligibleRoute(location.pathname)
  const previewPhase = useMemo(
    () => parsePreviewParam(location.search, isAdmin),
    [location.search, isAdmin],
  )

  const [serverConfig, setServerConfig] = useState<Festival2027Config | null>(null)
  const [clockOffsetMs, setClockOffsetMs] = useState(0)
  const [tickNowMs, setTickNowMs] = useState(() => Date.now())
  const [decorHidden, setDecorHidden] = useState<boolean>(() =>
    typeof window !== 'undefined' ? readHiddenPreference() : false,
  )
  const [sideMarginPx, setSideMarginPx] = useState(0)
  // Guard against recomputing clockOffsetMs from a 30s cached registry response.
  const lastServerNowRef = useRef<string | null>(null)

  const fetchConfig = useCallback(async () => {
    try {
      const reg = await getConfigRegistry()
      if (reg.festival2027) {
        const rawServerNow = reg.festival2027.serverNow
        if (rawServerNow && rawServerNow !== lastServerNowRef.current) {
          const parsedServerMs = Date.parse(rawServerNow)
          if (!Number.isNaN(parsedServerMs)) {
            lastServerNowRef.current = rawServerNow
            setClockOffsetMs(parsedServerMs - Date.now())
          }
        }
        setServerConfig(reg.festival2027)
        setTickNowMs(Date.now())
      }
    } catch {
      // Non-critical decoration metadata: fail closed silently.
    }
  }, [])

  useEffect(() => {
    void fetchConfig()
  }, [fetchConfig])

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return
    const onVisibleOrOnline = () => {
      if (document.visibilityState === 'visible') {
        setTickNowMs(Date.now())
        void fetchConfig()
      }
    }
    const onFocus = () => {
      setTickNowMs(Date.now())
    }
    document.addEventListener('visibilitychange', onVisibleOrOnline)
    window.addEventListener('online', onVisibleOrOnline)
    window.addEventListener('focus', onFocus)
    return () => {
      document.removeEventListener('visibilitychange', onVisibleOrOnline)
      window.removeEventListener('online', onVisibleOrOnline)
      window.removeEventListener('focus', onFocus)
    }
  }, [fetchConfig])

  const liveResolved = useMemo(() => {
    if (previewPhase !== null) {
      return { phase: previewPhase, nextTransitionAtMs: null }
    }
    if (!serverConfig?.enabled) {
      return { phase: 'off' as Festival2027Phase, nextTransitionAtMs: null }
    }
    return resolveFestivalPhaseAt(tickNowMs + clockOffsetMs)
  }, [previewPhase, serverConfig, tickNowMs, clockOffsetMs])

  // Re-arms after every bounded 1h tick (`tickNowMs` dependency) until crossing
  // each Shanghai boundary so long-lived tabs always transition automatically.
  useEffect(() => {
    if (previewPhase !== null || !serverConfig?.enabled) return
    const nextMs = liveResolved.nextTransitionAtMs
    if (nextMs === null) return
    const remaining = nextMs - (Date.now() + clockOffsetMs)
    const waitMs = Math.max(1_000, Math.min(remaining + 500, MAX_TIMER_MS))
    const timer = window.setTimeout(() => {
      setTickNowMs(Date.now())
      if (remaining <= MAX_TIMER_MS) {
        void fetchConfig()
      }
    }, waitMs)
    return () => window.clearTimeout(timer)
  }, [previewPhase, serverConfig, liveResolved.nextTransitionAtMs, tickNowMs, clockOffsetMs, fetchConfig])

  useEffect(() => {
    if (typeof window === 'undefined' || !routeEligible) {
      setSideMarginPx(0)
      return
    }
    const measure = () => {
      const vw = window.innerWidth
      if (vw < 768) {
        setSideMarginPx(0)
        return
      }
      const el = mainRef?.current
      if (el) {
        const rect = el.getBoundingClientRect()
        const leftNet = Math.max(0, Math.floor(rect.left))
        const rightNet = Math.max(0, Math.floor(vw - rect.right))
        setSideMarginPx(Math.min(leftNet, rightNet))
      } else {
        setSideMarginPx(Math.max(0, Math.floor((vw - 1280) / 2)))
      }
    }
    measure()
    window.addEventListener('resize', measure, { passive: true })
    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined' && mainRef?.current) {
      ro = new ResizeObserver(measure)
      ro.observe(mainRef.current)
    }
    return () => {
      window.removeEventListener('resize', measure)
      ro?.disconnect()
    }
  }, [routeEligible, mainRef])

  const toggleDecorHidden = useCallback(() => {
    setDecorHidden((prev) => {
      const next = !prev
      try {
        if (next) window.localStorage.setItem(STORAGE_KEY, '1')
        else window.localStorage.removeItem(STORAGE_KEY)
      } catch {
        // Ignore storage quota / private-mode restrictions.
      }
      return next
    })
  }, [])

  const activePhase: Festival2027Phase = routeEligible && !decorHidden ? liveResolved.phase : 'off'
  const featureActive = routeEligible && liveResolved.phase !== 'off'

  const desktopMode: FestivalDesktopMode = useMemo(() => {
    if (activePhase === 'off') return 'hidden'
    if (sideMarginPx >= 200) return 'full'
    if (sideMarginPx >= 100) return 'compact'
    return 'seal'
  }, [activePhase, sideMarginPx])

  return {
    phase: activePhase,
    rawPhase: routeEligible ? liveResolved.phase : ('off' as Festival2027Phase),
    featureActive,
    decorHidden,
    toggleDecorHidden,
    sideMarginPx,
    desktopMode,
    isPreview: previewPhase !== null,
  }
}
