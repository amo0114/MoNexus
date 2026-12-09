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

function showFallbackBootFailure(): void {
  if (typeof document === 'undefined') return
  const bootEl = document.getElementById(BOOT_ELEMENT_ID)
  if (bootEl) {
    bootEl.setAttribute('data-boot-state', 'failed')
    bootEl.setAttribute('role', 'alert')
    bootEl.setAttribute('aria-label', '应用未能启动')
  }
  const reloadBtn = document.getElementById('app-boot-reload')
  if (reloadBtn && !(reloadBtn as HTMLElement & { __monexusReloadWired?: boolean }).__monexusReloadWired) {
    ;(reloadBtn as HTMLElement & { __monexusReloadWired?: boolean }).__monexusReloadWired = true
    reloadBtn.addEventListener('click', () => window.location.reload())
  }
}

/**
 * Fallback activation for `link[data-monexus-app-css]` when `/theme-boot.js`
 * is missing (404) or cached from a previous release without `whenAppCssReady`.
 */
function activateAppCssDirectly(): Promise<void> {
  if (typeof document === 'undefined') return Promise.resolve()
  const links = [...document.querySelectorAll<HTMLLinkElement>('link[data-monexus-app-css]')]
  if (links.length === 0) return Promise.resolve()

  const pending: HTMLLinkElement[] = []
  for (const link of links) {
    if (link.media === 'all') continue
    if (link.sheet) {
      link.media = 'all'
      continue
    }
    // If the document already finished loading and the link still has no sheet,
    // it failed before main.tsx ran; keep the static failure screen instead of FOUC.
    if (document.readyState === 'complete') {
      showFallbackBootFailure()
      return new Promise(() => {})
    }
    pending.push(link)
  }

  if (pending.length === 0) return Promise.resolve()

  return new Promise<void>((resolve) => {
    let remaining = pending.length
    let failed = false

    const finishOne = (link: HTMLLinkElement) => {
      if (failed) return
      link.media = 'all'
      remaining -= 1
      if (remaining <= 0) resolve()
    }

    const failBoot = () => {
      if (failed) return
      failed = true
      showFallbackBootFailure()
    }

    for (const link of pending) {
      link.addEventListener('load', () => finishOne(link), { once: true })
      link.addEventListener('error', failBoot, { once: true })
    }

    // Belt-and-suspenders: if window load completes while a link still lacks a sheet,
    // either activate an already-populated sheet or surface the boot failure screen.
    window.addEventListener(
      'load',
      () => {
        if (failed || remaining <= 0) return
        for (const link of pending) {
          if (link.media === 'all') continue
          if (link.sheet) {
            finishOne(link)
          } else {
            failBoot()
            return
          }
        }
      },
      { once: true },
    )
  })
}

/**
 * Waits for the non-blocking main application stylesheet (if present in production
 * builds) to finish loading and activate (`media="all"`) before mounting React,
 * ensuring zero FOUC and preserving product-shell first-frame geometry — even if
 * `/theme-boot.js` was missing or stale in browser cache.
 */
export function whenAppCssReady(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve()
  if (typeof window.__monexusBoot?.whenAppCssReady === 'function') {
    return window.__monexusBoot.whenAppCssReady()
  }
  return activateAppCssDirectly()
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
