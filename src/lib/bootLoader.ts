const BOOT_ELEMENT_ID = 'app-boot'
const FADE_DURATION_MS = 120

export type BootFailureReason = 'entry' | 'css' | 'init'

export const BOOT_FAILURE_MESSAGES: Record<BootFailureReason, string> = {
  entry: '入口脚本加载失败，可能是网络波动或站点刚完成更新。',
  css: '页面样式加载失败，可能是网络波动或站点刚完成更新。',
  init: '应用初始化异常，请刷新页面重试。',
}

declare global {
  interface Window {
    __monexusBoot?: {
      dismiss: () => void
      markFailed?: (reason?: BootFailureReason) => void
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

function showFallbackBootFailure(
  reason: BootFailureReason = 'entry',
  options?: { wireReload?: boolean },
): void {
  if (typeof document === 'undefined') return
  const bootEl = document.getElementById(BOOT_ELEMENT_ID)
  if (bootEl) {
    if (bootEl.getAttribute('data-boot-state') !== 'failed') {
      bootEl.setAttribute('data-boot-state', 'failed')
    }
    if (bootEl.getAttribute('data-boot-failure-kind') !== reason) {
      bootEl.setAttribute('data-boot-failure-kind', reason)
    }
    if (bootEl.getAttribute('role') !== 'alert') {
      bootEl.setAttribute('role', 'alert')
    }
    if (bootEl.getAttribute('aria-label') !== '应用未能启动') {
      bootEl.setAttribute('aria-label', '应用未能启动')
    }
  }
  const errEl = document.getElementById('app-boot-error')
  if (errEl && errEl.hasAttribute('hidden')) {
    errEl.removeAttribute('hidden')
  }
  const descEl = document.getElementById('app-boot-error-desc')
  if (descEl && descEl.textContent !== BOOT_FAILURE_MESSAGES[reason]) {
    descEl.textContent = BOOT_FAILURE_MESSAGES[reason]
  }
  if (options?.wireReload !== false) {
    const reloadBtn = document.getElementById('app-boot-reload')
    if (reloadBtn && !(reloadBtn as HTMLElement & { __monexusReloadWired?: boolean }).__monexusReloadWired) {
      ;(reloadBtn as HTMLElement & { __monexusReloadWired?: boolean }).__monexusReloadWired = true
      reloadBtn.addEventListener('click', () => window.location.reload())
    }
  }
}

export function reportBootFailure(reason: BootFailureReason = 'init'): void {
  if (typeof window === 'undefined') return
  if (typeof window.__monexusBoot?.markFailed === 'function') {
    window.__monexusBoot.markFailed(reason)
    // Only fill in missing DOM fields (e.g. if a legacy cached theme-boot.js
    // lacked `hidden`/reason handling). Do NOT wire a second reload click
    // listener — both legacy and current theme-boot.js already delegate
    // `#app-boot-reload` clicks at document level.
    showFallbackBootFailure(reason, { wireReload: false })
    return
  }
  showFallbackBootFailure(reason, { wireReload: true })
}

function isSameOriginHref(href: string): boolean {
  if (!href || typeof window === 'undefined') return true
  try {
    return new URL(href, window.location.href).origin === window.location.origin
  } catch {
    return true
  }
}

function hasPopulatedSheet(link: HTMLLinkElement): boolean {
  const sheet = link.sheet
  if (!sheet) return false
  try {
    // Chromium can expose a non-null, 0-rule CSSStyleSheet after a 404.
    // A real production stylesheet always has rules.
    if (sheet.cssRules && sheet.cssRules.length === 0) return false
    return true
  } catch {
    // On an aborted same-origin stylesheet fetch, Chromium exposes an opaque
    // CSSStyleSheet whose `.cssRules` throws SecurityError — treat as failed.
    return !isSameOriginHref(link.href)
  }
}

function hasCompletedResourceEntry(link: HTMLLinkElement): boolean {
  if (typeof performance === 'undefined' || typeof performance.getEntriesByName !== 'function') return false
  const href = link.href
  if (!href) return false
  const entries = performance.getEntriesByName(href, 'resource') as PerformanceResourceTiming[]
  return entries.some((entry) => entry.responseEnd > 0)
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
    if (hasPopulatedSheet(link)) {
      link.media = 'all'
      continue
    }
    // If the request already finished (e.g. 404 before main.tsx ran) or the
    // document already completed loading without populated CSS rules, surface
    // the static failure screen instead of mounting unstyled React.
    if (document.readyState === 'complete' || hasCompletedResourceEntry(link) || (link.sheet && !hasPopulatedSheet(link))) {
      showFallbackBootFailure('css')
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
      showFallbackBootFailure('css')
    }

    for (const link of pending) {
      link.addEventListener(
        'load',
        () => {
          if (link.sheet && !hasPopulatedSheet(link)) {
            failBoot()
            return
          }
          finishOne(link)
        },
        { once: true },
      )
      link.addEventListener('error', failBoot, { once: true })
    }

    // Belt-and-suspenders: if window load completes while a link still lacks a
    // populated stylesheet (e.g. an early network abort before main.tsx ran),
    // either activate an already-populated sheet or surface the boot failure screen.
    window.addEventListener(
      'load',
      () => {
        if (failed || remaining <= 0) return
        for (const link of pending) {
          if (link.media === 'all') continue
          if (hasPopulatedSheet(link)) {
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
