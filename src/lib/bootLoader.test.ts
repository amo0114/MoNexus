import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BOOT_THEME_ASSETS, BOOT_THEME_BACKGROUNDS, dismissBootLoader, whenAppCssReady } from './bootLoader'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  document.getElementById('app-boot')?.remove()
  delete window.__monexusBoot
})

describe('bootLoader cold-start handoff & theme contract', () => {
  it('immediately drops status announcements and removes #app-boot after fade', () => {
    vi.useFakeTimers()
    const dismissWatchdog = vi.fn()
    window.__monexusBoot = { dismiss: dismissWatchdog }
    const el = document.createElement('div')
    el.id = 'app-boot'
    el.setAttribute('role', 'status')
    el.setAttribute('aria-label', '正在启动应用')
    document.body.appendChild(el)

    dismissBootLoader()
    // Second call is a safe no-op
    dismissBootLoader()

    expect(dismissWatchdog).toHaveBeenCalledTimes(2)
    expect(el.getAttribute('role')).toBeNull()
    expect(el.getAttribute('aria-hidden')).toBe('true')
    expect(el.getAttribute('data-boot-dismissing')).toBe('true')
    expect(document.getElementById('app-boot')).toBe(el)

    vi.advanceTimersByTime(120)
    expect(document.getElementById('app-boot')).toBeNull()
  })

  it('removes #app-boot immediately under prefers-reduced-motion', () => {
    vi.spyOn(window, 'matchMedia').mockReturnValue({
      matches: true,
      media: '(prefers-reduced-motion: reduce)',
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })
    const el = document.createElement('div')
    el.id = 'app-boot'
    document.body.appendChild(el)

    dismissBootLoader()
    expect(document.getElementById('app-boot')).toBeNull()
  })

  it('keeps index.html CSP-safe (no inline script) and keeps 4 theme backgrounds aligned across theme-boot.js and boot-loader.css', () => {
    const html = readFileSync(join(process.cwd(), 'index.html'), 'utf8')
    const bootCss = readFileSync(join(process.cwd(), 'public/boot-loader.css'), 'utf8')
    const themeBoot = readFileSync(join(process.cwd(), 'public/theme-boot.js'), 'utf8')

    // Every <script> tag in index.html must use an external src attribute (strict CSP script-src 'self')
    const scriptTags = [...html.matchAll(/<script\b([^>]*)>/gi)]
    expect(scriptTags.length).toBeGreaterThanOrEqual(2)
    for (const [, attrs] of scriptTags) {
      expect(attrs).toMatch(/\bsrc=/i)
    }
    expect(html).toContain('href="/boot-loader.css"')
    expect(html).toContain('<noscript>')

    for (const bg of Object.values(BOOT_THEME_BACKGROUNDS)) {
      expect(bootCss).toContain(bg)
      expect(themeBoot).toContain(bg)
    }
    for (const asset of Object.values(BOOT_THEME_ASSETS)) {
      expect(asset).toMatch(/^(black|dark|soft|light)$/)
      // Theme brand mark is chosen purely by CSS theme selectors (never waits for DOMContentLoaded)
      expect(bootCss).toContain(`/brand/ledger-knot/mark-${asset}.png`)
    }
  })

  it('theme-boot.js handles production module script errors and pre-boot module evaluation errors without relying on script id', () => {
    const themeBoot = readFileSync(join(process.cwd(), 'public/theme-boot.js'), 'utf8')
    const bootEl = document.createElement('div')
    bootEl.id = 'app-boot'
    bootEl.setAttribute('data-boot-state', 'loading')
    document.body.appendChild(bootEl)

    // Evaluate theme-boot.js in jsdom
    new Function(themeBoot)()

    // Simulate Vite production rewritten <script type="module" src="/assets/index-HASH.js"> without id
    const prodScript = document.createElement('script')
    prodScript.type = 'module'
    prodScript.src = '/assets/index-abc123.js'
    document.head.appendChild(prodScript)
    prodScript.dispatchEvent(new Event('error'))

    expect(bootEl.getAttribute('data-boot-state')).toBe('failed')
    expect(bootEl.getAttribute('role')).toBe('alert')

    // Clean up watchdog & verify pre-boot evaluation error path too
    window.__monexusBoot?.dismiss()
    prodScript.remove()

    bootEl.setAttribute('data-boot-state', 'loading')
    new Function(themeBoot)()
    window.dispatchEvent(
      new ErrorEvent('error', {
        message: 'Uncaught ReferenceError: boom',
        filename: `${window.location.origin}/assets/index-abc123.js`,
        error: new ReferenceError('boom'),
      }),
    )
    expect(bootEl.getAttribute('data-boot-state')).toBe('failed')
    window.__monexusBoot?.dismiss()
  })

  it('activates non-blocking app stylesheet on load and transitions to failed state if it 404s', async () => {
    const themeBoot = readFileSync(join(process.cwd(), 'public/theme-boot.js'), 'utf8')
    const bootEl = document.createElement('div')
    bootEl.id = 'app-boot'
    bootEl.setAttribute('data-boot-state', 'loading')
    document.body.appendChild(bootEl)

    new Function(themeBoot)()

    const cssLink = document.createElement('link')
    cssLink.rel = 'stylesheet'
    cssLink.media = 'print'
    cssLink.setAttribute('data-monexus-app-css', '')
    cssLink.href = '/assets/index-test.css'
    document.head.appendChild(cssLink)

    let resolved = false
    const readyPromise = window.__monexusBoot!.whenAppCssReady!().then(() => { resolved = true })
    await Promise.resolve()
    expect(resolved).toBe(false)

    cssLink.dispatchEvent(new Event('load'))
    await readyPromise
    expect(resolved).toBe(true)
    expect(cssLink.media).toBe('all')

    cssLink.remove()
    window.__monexusBoot?.dismiss()

    // Error on app stylesheet transitions boot overlay to failed
    bootEl.setAttribute('data-boot-state', 'loading')
    new Function(themeBoot)()
    const brokenCss = document.createElement('link')
    brokenCss.rel = 'stylesheet'
    brokenCss.media = 'print'
    brokenCss.setAttribute('data-monexus-app-css', '')
    brokenCss.href = '/assets/index-missing.css'
    document.head.appendChild(brokenCss)
    brokenCss.dispatchEvent(new Event('error'))
    expect(bootEl.getAttribute('data-boot-state')).toBe('failed')
    brokenCss.remove()
    window.__monexusBoot?.dismiss()
  })

  it('activates main app stylesheet directly via whenAppCssReady when theme-boot.js is missing or stale', async () => {
    delete window.__monexusBoot
    const bootEl = document.createElement('div')
    bootEl.id = 'app-boot'
    bootEl.setAttribute('data-boot-state', 'loading')
    document.body.appendChild(bootEl)

    // Case 1: link already has a sheet populated before main.tsx runs
    const readyCss = document.createElement('link')
    readyCss.rel = 'stylesheet'
    readyCss.media = 'print'
    readyCss.setAttribute('data-monexus-app-css', '')
    Object.defineProperty(readyCss, 'sheet', { value: {}, configurable: true })
    document.head.appendChild(readyCss)

    await whenAppCssReady()
    expect(readyCss.media).toBe('all')
    readyCss.remove()

    // Case 2: link still loading while readyState !== 'complete'
    const readyStateSpy = vi.spyOn(document, 'readyState', 'get').mockReturnValue('interactive')
    const pendingCss = document.createElement('link')
    pendingCss.rel = 'stylesheet'
    pendingCss.media = 'print'
    pendingCss.setAttribute('data-monexus-app-css', '')
    document.head.appendChild(pendingCss)

    let resolved = false
    const p = whenAppCssReady().then(() => { resolved = true })
    await Promise.resolve()
    expect(resolved).toBe(false)
    pendingCss.dispatchEvent(new Event('load'))
    await p
    expect(resolved).toBe(true)
    expect(pendingCss.media).toBe('all')
    pendingCss.remove()

    // Case 3: link errors while theme-boot.js is missing -> shows static boot failure instead of mounting FOUC
    const failingCss = document.createElement('link')
    failingCss.rel = 'stylesheet'
    failingCss.media = 'print'
    failingCss.setAttribute('data-monexus-app-css', '')
    document.head.appendChild(failingCss)

    let resolvedOnErr = false
    void whenAppCssReady().then(() => { resolvedOnErr = true })
    failingCss.dispatchEvent(new Event('error'))
    await Promise.resolve()
    expect(resolvedOnErr).toBe(false)
    expect(bootEl.getAttribute('data-boot-state')).toBe('failed')
    expect(bootEl.getAttribute('role')).toBe('alert')
    failingCss.remove()

    // Case 4: early 404/abort before main.tsx runs leaves a Chromium-style empty
    // sheet (`cssRules: []`). whenAppCssReady must NOT mount unstyled React.
    bootEl.setAttribute('data-boot-state', 'loading')
    bootEl.removeAttribute('role')
    const earlyFailedCss = document.createElement('link')
    earlyFailedCss.rel = 'stylesheet'
    earlyFailedCss.media = 'print'
    earlyFailedCss.href = 'http://localhost/assets/index-early-404.css'
    earlyFailedCss.setAttribute('data-monexus-app-css', '')
    Object.defineProperty(earlyFailedCss, 'sheet', { value: { cssRules: [] }, configurable: true })
    document.head.appendChild(earlyFailedCss)

    let resolvedOnEarlyFail = false
    void whenAppCssReady().then(() => { resolvedOnEarlyFail = true })
    window.dispatchEvent(new Event('load'))
    await Promise.resolve()
    expect(resolvedOnEarlyFail).toBe(false)
    expect(earlyFailedCss.media).toBe('print')
    expect(bootEl.getAttribute('data-boot-state')).toBe('failed')
    expect(bootEl.getAttribute('role')).toBe('alert')
    earlyFailedCss.remove()

    // Case 5: early network abort on same-origin CSS throws SecurityError when
    // reading `sheet.cssRules`. whenAppCssReady must treat it as failed.
    bootEl.setAttribute('data-boot-state', 'loading')
    bootEl.removeAttribute('role')
    const abortedCss = document.createElement('link')
    abortedCss.rel = 'stylesheet'
    abortedCss.media = 'print'
    abortedCss.href = `${window.location.origin}/assets/index-aborted.css`
    abortedCss.setAttribute('data-monexus-app-css', '')
    const taintedSheet = {}
    Object.defineProperty(taintedSheet, 'cssRules', {
      get() {
        throw new DOMException('Cannot access rules', 'SecurityError')
      },
    })
    Object.defineProperty(abortedCss, 'sheet', { value: taintedSheet, configurable: true })
    document.head.appendChild(abortedCss)

    let resolvedOnAbort = false
    void whenAppCssReady().then(() => { resolvedOnAbort = true })
    window.dispatchEvent(new Event('load'))
    await Promise.resolve()
    expect(resolvedOnAbort).toBe(false)
    expect(abortedCss.media).toBe('print')
    expect(bootEl.getAttribute('data-boot-state')).toBe('failed')
    expect(bootEl.getAttribute('role')).toBe('alert')
    abortedCss.remove()
    readyStateSpy.mockRestore()
  })
})
