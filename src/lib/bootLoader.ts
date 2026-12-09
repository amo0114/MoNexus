const BOOT_ELEMENT_ID = 'app-boot'
const FADE_DURATION_MS = 120

declare global {
  interface Window {
    __monexusBoot?: {
      dismiss: () => void
      markFailed?: () => void
      whenAppCssReady?: () => Promise<void>
    }
  }
}

export const BOOT_THEME_BACKGROUNDS = {
  ink: '#EEF0EE',
  dark: '#0A0A14',
  soft: '#FFF8EC',
  light: '#F8FAFC',
} as const

export const BOOT_THEME_ASSETS = {
  ink: 'black',
  dark: 'dark',
  soft: 'soft',
  light: 'light',
} as const

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * Waits for the non-blocking main application stylesheet (if present in production
 * builds) to finish loading and activate (`media="all"`) before mounting React,
 * ensuring zero FOUC and preserving product-shell first-frame geometry.
 */
export function whenAppCssReady(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve()
  if (typeof window.__monexusBoot?.whenAppCssReady === 'function') {
    return window.__monexusBoot.whenAppCssReady()
  }
  return Promise.resolve()
}

/**
 * Idempotently hands off from the static cold-start boot overlay to the first
 * real React commit (or root error boundary). Immediately drops live-region
 * announcements and pointer interception, then removes the node after a short fade.
 */
export function dismissBootLoader(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  window.__monexusBoot?.dismiss()

  const el = document.getElementById(BOOT_ELEMENT_ID)
  if (!el || el.getAttribute('data-boot-dismissing') === 'true') return

  el.removeAttribute('role')
  el.removeAttribute('aria-label')
  el.setAttribute('aria-hidden', 'true')
  el.setAttribute('data-boot-dismissing', 'true')

  const removeNow = () => {
    if (el.parentNode) el.parentNode.removeChild(el)
  }

  if (prefersReducedMotion()) {
    removeNow()
    return
  }

  window.setTimeout(removeNow, FADE_DURATION_MS)
}
