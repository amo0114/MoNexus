import { useEffect, useState } from 'react'
import { MOBILE_MEDIA_QUERY } from './mobileViewport'

/**
 * Reactive media-query hook. SSR-safe (defaults to false server-side).
 * Prefer this over reading window.innerWidth so breakpoint branches
 * respond to rotation / split-screen resizes.
 */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(
    () => typeof window !== 'undefined' && window.matchMedia(query).matches,
  )

  useEffect(() => {
    const mq = window.matchMedia(query)
    const update = () => setMatches(mq.matches)
    update()
    mq.addEventListener('change', update)
    return () => mq.removeEventListener('change', update)
  }, [query])

  return matches
}

/** Shared Tailwind md breakpoint (768px), mobile = below it. */
export function useIsMobileViewport(): boolean {
  return useMediaQuery(MOBILE_MEDIA_QUERY)
}

/** Shared Tailwind lg breakpoint (1024px), desktop = at or above it. */
export function useIsDesktopViewport(): boolean {
  return useMediaQuery('(min-width: 1024px)')
}

/** Shared Tailwind xl breakpoint (1280px), wide desktop = 3-column workspace at or above it. */
export function useIsWideDesktopViewport(): boolean {
  return useMediaQuery('(min-width: 1280px)')
}
