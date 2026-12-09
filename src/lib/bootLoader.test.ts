import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BOOT_THEME_ASSETS, BOOT_THEME_BACKGROUNDS, dismissBootLoader } from './bootLoader'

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
})
