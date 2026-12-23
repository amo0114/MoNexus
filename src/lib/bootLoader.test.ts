import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BOOT_FAILURE_MESSAGES,
  BOOT_THEME_ASSETS,
  BOOT_THEME_BACKGROUNDS,
  dismissBootLoader,
  reportBootFailure,
  whenAppCssReady,
} from './bootLoader'
import { monexusBootHtmlPlugin } from '../../scripts/viteBootHtmlPlugin'

const THEME_BOOT_SOURCE = readFileSync(join(process.cwd(), 'public/theme-boot.js'), 'utf8')

function mountBootDom(options?: { withHidden?: boolean; initialState?: string }) {
  const bootEl = document.createElement('div')
  bootEl.id = 'app-boot'
  bootEl.setAttribute('role', 'status')
  bootEl.setAttribute('aria-label', '正在启动应用')
  bootEl.setAttribute('data-boot-state', options?.initialState ?? 'loading')

  const errEl = document.createElement('div')
  errEl.id = 'app-boot-error'
  errEl.className = 'boot-error'
  if (options?.withHidden !== false) {
    errEl.setAttribute('hidden', '')
  }

  const titleEl = document.createElement('p')
  titleEl.id = 'app-boot-error-title'
  titleEl.textContent = '应用未能启动'

  const descEl = document.createElement('p')
  descEl.id = 'app-boot-error-desc'
  descEl.textContent = BOOT_FAILURE_MESSAGES.entry

  const reloadBtn = document.createElement('button')
  reloadBtn.id = 'app-boot-reload'
  reloadBtn.type = 'button'
  reloadBtn.textContent = '刷新页面'

  errEl.append(titleEl, descEl, reloadBtn)
  bootEl.appendChild(errEl)
  document.body.appendChild(bootEl)
  return { bootEl, errEl, titleEl, descEl, reloadBtn }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  window.__monexusBoot?.dismiss()
  document.getElementById('app-boot')?.remove()
  document.querySelectorAll('script[data-test-boot], link[data-test-boot], link[data-monexus-app-css]').forEach((el) => el.remove())
  delete window.__monexusBoot
})

describe('bootLoader cold-start handoff & theme contract', () => {
  it('immediately drops status announcements and removes #app-boot after fade (including after failed state for AppErrorBoundary recovery)', () => {
    vi.useFakeTimers()
    const dismissWatchdog = vi.fn()
    window.__monexusBoot = { dismiss: dismissWatchdog }
    const { bootEl } = mountBootDom({ initialState: 'failed' })
    bootEl.setAttribute('role', 'alert')
    bootEl.setAttribute('aria-label', '应用未能启动')

    dismissBootLoader()
    // Second call is a safe no-op for DOM removal
    dismissBootLoader()

    expect(dismissWatchdog).toHaveBeenCalledTimes(2)
    expect(bootEl.getAttribute('role')).toBeNull()
    expect(bootEl.getAttribute('aria-hidden')).toBe('true')
    expect(bootEl.getAttribute('data-boot-dismissing')).toBe('true')
    expect(document.getElementById('app-boot')).toBe(bootEl)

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
    const { bootEl } = mountBootDom()

    dismissBootLoader()
    expect(document.getElementById('app-boot')).toBeNull()
    expect(bootEl.isConnected).toBe(false)
  })

  it('keeps index.html CSP-safe, marks entry & hidden error fallback, and keeps 4 themes aligned', () => {
    const html = readFileSync(join(process.cwd(), 'index.html'), 'utf8')
    const bootCss = readFileSync(join(process.cwd(), 'public/boot-loader.css'), 'utf8')

    // Every <script> tag in index.html must use an external src attribute (strict CSP script-src 'self')
    const scriptTags = [...html.matchAll(/<script\b([^>]*)>/gi)]
    expect(scriptTags.length).toBeGreaterThanOrEqual(2)
    for (const [, attrs] of scriptTags) {
      expect(attrs).toMatch(/\bsrc=/i)
    }
    expect(html).toContain('href="/boot-loader.css"')
    expect(html).toContain('<noscript>')
    expect(html).toMatch(/<div\b[^>]*id="app-boot-error"[^>]*\bhidden\b/)
    expect(html).toMatch(/<script\b[^>]*id="app-entry-script"[^>]*\bdata-monexus-entry\b[^>]*src="\/src\/main\.tsx"/)

    for (const bg of Object.values(BOOT_THEME_BACKGROUNDS)) {
      expect(bootCss).toContain(bg)
      expect(THEME_BOOT_SOURCE).toContain(bg)
    }
    for (const asset of Object.values(BOOT_THEME_ASSETS)) {
      expect(asset).toMatch(/^(black|dark|soft|light)$/)
      // Theme brand mark is chosen purely by CSS theme selectors (never waits for DOMContentLoaded)
      expect(bootCss).toContain(`/brand/ledger-knot/mark-${asset}.png`)
    }
  })

  it('handles marked production entry failures, legacy unmarked entry HTML, and bundle evaluation errors without double-firing', async () => {
    // 1) Marked production entry script fails -> single state write, entry copy, hidden removed, blocks CSS waiter
    const { bootEl, errEl, descEl } = mountBootDom()
    const setAttrSpy = vi.spyOn(bootEl, 'setAttribute')
    new Function(THEME_BOOT_SOURCE)()

    const markedEntry = document.createElement('script')
    markedEntry.setAttribute('data-test-boot', '1')
    markedEntry.setAttribute('data-monexus-entry', '')
    markedEntry.type = 'module'
    markedEntry.src = '/assets/index-abc123.js'
    document.head.appendChild(markedEntry)
    markedEntry.dispatchEvent(new Event('error'))

    expect(bootEl.getAttribute('data-boot-state')).toBe('failed')
    expect(bootEl.getAttribute('data-boot-failure-kind')).toBe('entry')
    expect(bootEl.getAttribute('role')).toBe('alert')
    expect(errEl.hasAttribute('hidden')).toBe(false)
    expect(descEl.textContent).toBe(BOOT_FAILURE_MESSAGES.entry)
    // Resource error must be handled exactly once (not duplicated on document + window capture).
    expect(setAttrSpy.mock.calls.filter(([k, v]) => k === 'data-boot-state' && v === 'failed')).toHaveLength(1)

    let resolvedAfterEntryFail = false
    void window.__monexusBoot!.whenAppCssReady!().then(() => { resolvedAfterEntryFail = true })
    await Promise.resolve()
    expect(resolvedAfterEntryFail).toBe(false)

    window.__monexusBoot?.dismiss()
    markedEntry.remove()
    bootEl.remove()

    // 2) Backward compatibility: cached older HTML without data-monexus-entry still catches /assets/index-*.js
    const legacy = mountBootDom()
    new Function(THEME_BOOT_SOURCE)()
    const legacyEntry = document.createElement('script')
    legacyEntry.setAttribute('data-test-boot', '1')
    legacyEntry.type = 'module'
    legacyEntry.src = '/assets/index-legacy99.js'
    document.head.appendChild(legacyEntry)
    legacyEntry.dispatchEvent(new Event('error'))

    expect(legacy.bootEl.getAttribute('data-boot-state')).toBe('failed')
    expect(legacy.bootEl.getAttribute('data-boot-failure-kind')).toBe('entry')
    expect(legacy.errEl.hasAttribute('hidden')).toBe(false)
    window.__monexusBoot?.dismiss()
    legacyEntry.remove()
    legacy.bootEl.remove()

    // 3) Pre-boot evaluation exception from own bundle surfaces distinct init failure
    const evalCase = mountBootDom()
    new Function(THEME_BOOT_SOURCE)()
    window.dispatchEvent(
      new ErrorEvent('error', {
        message: 'Uncaught ReferenceError: boom',
        filename: `${window.location.origin}/assets/index-abc123.js`,
        error: new ReferenceError('boom'),
      }),
    )
    expect(evalCase.bootEl.getAttribute('data-boot-state')).toBe('failed')
    expect(evalCase.bootEl.getAttribute('data-boot-failure-kind')).toBe('init')
    expect(evalCase.errEl.hasAttribute('hidden')).toBe(false)
    expect(evalCase.descEl.textContent).toBe(BOOT_FAILURE_MESSAGES.init)
  })

  it('ignores third-party CSP-blocked module scripts, non-entry scripts, empty-filename ErrorEvents, and unhandledrejections across all timings with zero failed flashes or deadlocks', async () => {
    const readyStateSpy = vi.spyOn(document, 'readyState', 'get').mockReturnValue('interactive')
    const { bootEl, errEl } = mountBootDom()
    const failedMutations: string[] = []
    const observer = new MutationObserver((records) => {
      for (const rec of records) {
        if (rec.attributeName === 'data-boot-state' && bootEl.getAttribute('data-boot-state') === 'failed') {
          failedMutations.push('failed')
        }
      }
    })
    observer.observe(bootEl, { attributes: true })

    new Function(THEME_BOOT_SOURCE)()

    const realEntry = document.createElement('script')
    realEntry.setAttribute('data-test-boot', '1')
    realEntry.setAttribute('data-monexus-entry', '')
    realEntry.type = 'module'
    realEntry.src = '/assets/index-prod123.js'
    document.head.appendChild(realEntry)

    const cssLink = document.createElement('link')
    cssLink.setAttribute('data-test-boot', '1')
    cssLink.rel = 'stylesheet'
    cssLink.media = 'print'
    cssLink.setAttribute('data-monexus-app-css', '')
    cssLink.href = '/assets/index-prod123.css'
    document.head.appendChild(cssLink)

    const dispatchThirdPartyBeacon = (withFakeMarker = false) => {
      const beacon = document.createElement('script')
      beacon.setAttribute('data-test-boot', '1')
      beacon.type = 'module'
      if (withFakeMarker) beacon.setAttribute('data-monexus-entry', '')
      beacon.src = 'https://static.cloudflareinsights.com/beacon.min.js/vce701823e78c4301a35b7e07294d87301792088814092'
      document.body.appendChild(beacon)
      beacon.dispatchEvent(new Event('error'))
      beacon.remove()
    }

    // Timing 1: BEFORE main.tsx calls whenAppCssReady() — must NOT trigger failed or deadlock!
    dispatchThirdPartyBeacon(false)
    dispatchThirdPartyBeacon(true)

    // Same-origin non-module optional script, non-entry module, and unmarked secondary index-*.js chunk
    const optionalClassic = document.createElement('script')
    optionalClassic.setAttribute('data-test-boot', '1')
    optionalClassic.src = '/assets/optional.js'
    document.body.appendChild(optionalClassic)
    optionalClassic.dispatchEvent(new Event('error'))

    const optionalModule = document.createElement('script')
    optionalModule.setAttribute('data-test-boot', '1')
    optionalModule.type = 'module'
    optionalModule.src = '/assets/widget-xyz.js'
    document.body.appendChild(optionalModule)
    optionalModule.dispatchEvent(new Event('error'))

    const secondaryIndexChunk = document.createElement('script')
    secondaryIndexChunk.setAttribute('data-test-boot', '1')
    secondaryIndexChunk.type = 'module'
    secondaryIndexChunk.src = '/assets/index-CaxEGRLu.js'
    document.body.appendChild(secondaryIndexChunk)
    secondaryIndexChunk.dispatchEvent(new Event('error'))

    // Empty-filename ErrorEvents (ResizeObserver / cross-origin "Script error."), cross-origin ErrorEvent, theme-boot self error, and unhandledrejection
    window.dispatchEvent(new ErrorEvent('error', { message: 'ResizeObserver loop completed with undelivered notifications.', filename: '' }))
    window.dispatchEvent(new ErrorEvent('error', { message: 'Script error.', filename: '' }))
    window.dispatchEvent(new ErrorEvent('error', { message: 'Third-party boom', filename: 'https://static.cloudflareinsights.com/beacon.min.js' }))
    window.dispatchEvent(new ErrorEvent('error', { message: 'Self noise', filename: `${window.location.origin}/assets/theme-boot-91334df0.js` }))
    window.dispatchEvent(new Event('unhandledrejection'))

    // Timing 2: DURING whenAppCssReady() wait
    let cssResolved = false
    const readyPromise = window.__monexusBoot!.whenAppCssReady!().then(() => { cssResolved = true })
    await Promise.resolve()
    expect(cssResolved).toBe(false)

    dispatchThirdPartyBeacon(false)
    window.dispatchEvent(new Event('unhandledrejection'))
    expect(bootEl.getAttribute('data-boot-state')).toBe('loading')
    expect(errEl.hasAttribute('hidden')).toBe(true)

    // CSS arrives -> resolves cleanly (never deadlocked!)
    cssLink.dispatchEvent(new Event('load'))
    await readyPromise
    expect(cssResolved).toBe(true)
    expect(cssLink.media).toBe('all')

    // Timing 3: AFTER CSS ready, BEFORE BootHandoff dismisses #app-boot
    dispatchThirdPartyBeacon(false)
    window.dispatchEvent(new ErrorEvent('error', { message: 'Script error.', filename: '' }))
    window.dispatchEvent(new Event('unhandledrejection'))

    // Timing 4: AFTER dismiss
    dismissBootLoader()
    dispatchThirdPartyBeacon(false)

    // Flush MutationObserver queue
    await Promise.resolve()
    observer.disconnect()

    expect(failedMutations).toEqual([])
    expect(bootEl.getAttribute('data-boot-state')).toBe('loading')
    expect(errEl.hasAttribute('hidden')).toBe(true)
    readyStateSpy.mockRestore()
  })

  it('activates main app stylesheet, validates sheet rules on load, and blocks waiters deterministically on CSS failure', async () => {
    const readyStateSpy = vi.spyOn(document, 'readyState', 'get').mockReturnValue('interactive')
    // 1) Normal load
    const normal = mountBootDom()
    new Function(THEME_BOOT_SOURCE)()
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
    normal.bootEl.remove()

    // 2) Multi-CSS where 1 of 2 fails during wait -> fatalBlocked prevents flushAppCssWaiters from ever resolving
    const multi = mountBootDom()
    new Function(THEME_BOOT_SOURCE)()
    const css1 = document.createElement('link')
    css1.rel = 'stylesheet'
    css1.media = 'print'
    css1.setAttribute('data-monexus-app-css', '')
    css1.href = '/assets/index-part1.css'
    const css2 = document.createElement('link')
    css2.rel = 'stylesheet'
    css2.media = 'print'
    css2.setAttribute('data-monexus-app-css', '')
    css2.href = '/assets/index-part2.css'
    document.head.append(css1, css2)

    let multiResolved = false
    void window.__monexusBoot!.whenAppCssReady!().then(() => { multiResolved = true })
    css2.dispatchEvent(new Event('error'))
    css1.dispatchEvent(new Event('load'))
    await Promise.resolve()
    expect(multiResolved).toBe(false)
    expect(multi.bootEl.getAttribute('data-boot-state')).toBe('failed')
    expect(multi.bootEl.getAttribute('data-boot-failure-kind')).toBe('css')
    expect(multi.errEl.hasAttribute('hidden')).toBe(false)
    expect(multi.descEl.textContent).toBe(BOOT_FAILURE_MESSAGES.css)
    css1.remove()
    css2.remove()
    window.__monexusBoot?.dismiss()
    multi.bootEl.remove()

    // 3) onAppCssLoad with Chromium empty CSSStyleSheet (cssRules: []) rejects mount & surfaces css failure
    const emptySheet = mountBootDom()
    new Function(THEME_BOOT_SOURCE)()
    const emptyCss = document.createElement('link')
    emptyCss.rel = 'stylesheet'
    emptyCss.media = 'print'
    emptyCss.setAttribute('data-monexus-app-css', '')
    emptyCss.href = `${window.location.origin}/assets/index-empty.css`
    Object.defineProperty(emptyCss, 'sheet', { value: { cssRules: [] }, configurable: true })
    document.head.appendChild(emptyCss)

    let emptyResolved = false
    void window.__monexusBoot!.whenAppCssReady!().then(() => { emptyResolved = true })
    emptyCss.dispatchEvent(new Event('load'))
    await Promise.resolve()
    expect(emptyResolved).toBe(false)
    expect(emptyCss.media).toBe('print')
    expect(emptySheet.bootEl.getAttribute('data-boot-state')).toBe('failed')
    expect(emptySheet.bootEl.getAttribute('data-boot-failure-kind')).toBe('css')
    expect(emptySheet.errEl.hasAttribute('hidden')).toBe(false)
    emptyCss.remove()
    window.__monexusBoot?.dismiss()
    emptySheet.bootEl.remove()

    // 4) window load completes while link still lacks a populated sheet (early abort) -> css failure
    const aborted = mountBootDom()
    new Function(THEME_BOOT_SOURCE)()
    const abortedCss = document.createElement('link')
    abortedCss.rel = 'stylesheet'
    abortedCss.media = 'print'
    abortedCss.setAttribute('data-monexus-app-css', '')
    abortedCss.href = `${window.location.origin}/assets/index-abort.css`
    const taintedSheet = {}
    Object.defineProperty(taintedSheet, 'cssRules', {
      get() {
        throw new DOMException('Cannot access rules', 'SecurityError')
      },
    })
    Object.defineProperty(abortedCss, 'sheet', { value: taintedSheet, configurable: true })
    document.head.appendChild(abortedCss)

    let abortResolved = false
    void window.__monexusBoot!.whenAppCssReady!().then(() => { abortResolved = true })
    window.dispatchEvent(new Event('load'))
    await Promise.resolve()
    expect(abortResolved).toBe(false)
    expect(aborted.bootEl.getAttribute('data-boot-state')).toBe('failed')
    expect(aborted.bootEl.getAttribute('data-boot-failure-kind')).toBe('css')
    abortedCss.remove()
    readyStateSpy.mockRestore()
  })

  it('reportBootFailure works with new theme-boot.js, legacy cached theme-boot.js, and missing theme-boot.js', () => {
    // Legacy theme-boot.js without hidden/reason support
    const legacy = mountBootDom()
    const legacyMarkFailed = vi.fn(() => {
      legacy.bootEl.setAttribute('data-boot-state', 'failed')
    })
    window.__monexusBoot = { dismiss: vi.fn(), markFailed: legacyMarkFailed }

    reportBootFailure('init')
    expect(legacyMarkFailed).toHaveBeenCalledWith('init')
    expect(legacy.bootEl.getAttribute('data-boot-state')).toBe('failed')
    expect(legacy.bootEl.getAttribute('data-boot-failure-kind')).toBe('init')
    expect(legacy.errEl.hasAttribute('hidden')).toBe(false)
    expect(legacy.descEl.textContent).toBe(BOOT_FAILURE_MESSAGES.init)
    legacy.bootEl.remove()

    // Missing theme-boot.js
    delete window.__monexusBoot
    const missing = mountBootDom()
    reportBootFailure('css')
    expect(missing.bootEl.getAttribute('data-boot-state')).toBe('failed')
    expect(missing.bootEl.getAttribute('data-boot-failure-kind')).toBe('css')
    expect(missing.errEl.hasAttribute('hidden')).toBe(false)
    expect(missing.descEl.textContent).toBe(BOOT_FAILURE_MESSAGES.css)
  })

  it('activates main app stylesheet directly via whenAppCssReady when theme-boot.js is missing or stale', async () => {
    delete window.__monexusBoot
    const { bootEl, errEl, descEl } = mountBootDom()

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

    // Case 3: link errors while theme-boot.js is missing -> shows static css boot failure instead of mounting FOUC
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
    expect(bootEl.getAttribute('data-boot-failure-kind')).toBe('css')
    expect(bootEl.getAttribute('role')).toBe('alert')
    expect(errEl.hasAttribute('hidden')).toBe(false)
    expect(descEl.textContent).toBe(BOOT_FAILURE_MESSAGES.css)
    failingCss.remove()

    // Case 4: early 404/abort before main.tsx runs leaves a Chromium-style empty
    // sheet (`cssRules: []`). whenAppCssReady must NOT mount unstyled React.
    bootEl.setAttribute('data-boot-state', 'loading')
    bootEl.removeAttribute('role')
    errEl.setAttribute('hidden', '')
    const earlyFailedCss = document.createElement('link')
    earlyFailedCss.rel = 'stylesheet'
    earlyFailedCss.media = 'print'
    earlyFailedCss.href = 'http://localhost/assets/index-early-404.css'
    earlyFailedCss.setAttribute('data-monexus-app-css', '')
    Object.defineProperty(earlyFailedCss, 'sheet', { value: { cssRules: [] }, configurable: true })
    document.head.appendChild(earlyFailedCss)

    let resolvedOnEarlyFail = false
    void whenAppCssReady().then(() => { resolvedOnEarlyFail = true })
    await Promise.resolve()
    expect(resolvedOnEarlyFail).toBe(false)
    expect(earlyFailedCss.media).toBe('print')
    expect(bootEl.getAttribute('data-boot-state')).toBe('failed')
    expect(bootEl.getAttribute('data-boot-failure-kind')).toBe('css')
    expect(errEl.hasAttribute('hidden')).toBe(false)
    earlyFailedCss.remove()

    // Case 5: early network abort on same-origin CSS throws SecurityError when
    // reading `sheet.cssRules`. whenAppCssReady must treat it as failed.
    bootEl.setAttribute('data-boot-state', 'loading')
    bootEl.removeAttribute('role')
    errEl.setAttribute('hidden', '')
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
    await Promise.resolve()
    expect(resolvedOnAbort).toBe(false)
    expect(abortedCss.media).toBe('print')
    expect(bootEl.getAttribute('data-boot-state')).toBe('failed')
    expect(bootEl.getAttribute('data-boot-failure-kind')).toBe('css')
    abortedCss.remove()
    readyStateSpy.mockRestore()
  })

  it('monexusBootHtmlPlugin hashes boot assets, marks unique entry script, keeps boot CSS blocking, and fails on ambiguous entry count', () => {
    const plugin = monexusBootHtmlPlugin({ rootDir: process.cwd() })
    const emitted: Array<{ type: string; fileName: string; source: Buffer }> = []

    const buildStart = plugin.buildStart as unknown as (this: { emitFile: (f: any) => void }) => void
    buildStart.call({ emitFile: (f) => emitted.push(f) })

    const expectedThemeHash = crypto
      .createHash('sha256')
      .update(readFileSync(join(process.cwd(), 'public/theme-boot.js')))
      .digest('hex')
      .slice(0, 8)
    const expectedCssHash = crypto
      .createHash('sha256')
      .update(readFileSync(join(process.cwd(), 'public/boot-loader.css')))
      .digest('hex')
      .slice(0, 8)

    expect(emitted.map((e) => e.fileName)).toEqual([
      `assets/theme-boot-${expectedThemeHash}.js`,
      `assets/boot-loader-${expectedCssHash}.css`,
    ])

    const sampleBuiltHtml = [
      '<!DOCTYPE html><html><head>',
      '<link rel="stylesheet" href="/boot-loader.css" />',
      '<script src="/theme-boot.js"></script>',
      '<script type="module" crossorigin src="/assets/index-MainHash.js"></script>',
      '<link rel="stylesheet" crossorigin href="/assets/index-CssHash.css">',
      '</head><body><div id="root"></div></body></html>',
    ].join('\n')

    const transform = plugin.transformIndexHtml as unknown as (
      html: string,
      ctx: { bundle?: Record<string, { type: string; isEntry?: boolean; fileName: string }> },
    ) => string

    const result = transform(sampleBuiltHtml, {
      bundle: {
        'assets/index-MainHash.js': { type: 'chunk', isEntry: true, fileName: 'assets/index-MainHash.js' },
        'assets/index-Other.js': { type: 'chunk', isEntry: false, fileName: 'assets/index-Other.js' },
      },
    })

    // Boot assets are content-hashed and boot-loader CSS remains render-blocking (NO media="print" or data-monexus-app-css)
    expect(result).toContain(`<link rel="stylesheet" href="/assets/boot-loader-${expectedCssHash}.css" />`)
    expect(result).not.toContain(`data-monexus-app-css" href="/assets/boot-loader-${expectedCssHash}.css"`)
    expect(result).toContain(`<script src="/assets/theme-boot-${expectedThemeHash}.js"></script>`)
    // Unique entry script gets data-monexus-entry
    expect(result).toContain('<script type="module" crossorigin src="/assets/index-MainHash.js" data-monexus-entry></script>')
    expect(result.match(/data-monexus-entry/g)).toHaveLength(1)
    // Main app CSS becomes non-blocking with data-monexus-app-css
    expect(result).toContain('<link rel="stylesheet" media="print" data-monexus-app-css crossorigin href="/assets/index-CssHash.css">')

    // Fails fast when entry chunk count !== 1
    expect(() => transform(sampleBuiltHtml, { bundle: {} })).toThrow(/Expected exactly 1 entry chunk/)
    expect(() =>
      transform(sampleBuiltHtml, {
        bundle: {
          'assets/a.js': { type: 'chunk', isEntry: true, fileName: 'assets/a.js' },
          'assets/b.js': { type: 'chunk', isEntry: true, fileName: 'assets/b.js' },
        },
      }),
    ).toThrow(/Expected exactly 1 entry chunk/)
    // Fails fast when entry script tag is missing from HTML
    expect(() =>
      transform(sampleBuiltHtml.replace('/assets/index-MainHash.js', '/assets/wrong.js'), {
        bundle: {
          'assets/index-MainHash.js': { type: 'chunk', isEntry: true, fileName: 'assets/index-MainHash.js' },
        },
      }),
    ).toThrow(/Expected exactly 1 entry <script/)
  })
})
