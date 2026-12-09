import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'

export type Theme = 'light' | 'dark' | 'soft' | 'ink'

const STORAGE_KEY = 'theme'
const THEME_BACKGROUND: Record<Theme, string> = {
  light: '#F8FAFC',
  dark: '#0A0A14',
  soft: '#FFF8EC',
  ink: '#EEF0EE',
}

/** 品牌素材文件名：ink 主题对应 black 系列（favicon-black-* / mark-black）。 */
const ASSET_VARIANT: Record<Theme, string> = {
  light: 'light',
  dark: 'dark',
  soft: 'soft',
  ink: 'black',
}

// Mirrors public/theme-boot.js: the soft theme's font is fetched on demand
// when a visitor switches to it after boot.
const SOFT_FONT_ID = 'font-soft'
const SOFT_FONT_HREF = 'https://fonts.googleapis.com/css2?family=Nunito:wght@400;500;600;700;800&display=swap'

interface ThemeContextValue {
  theme: Theme
  setTheme: (t: Theme) => void
}

const ThemeContext = createContext<ThemeContextValue>({
  theme: 'ink',
  setTheme: () => {},
})

// Legacy stored values: 'default' was the old system's explicit light
// choice, so it maps to light. Unknown values fall back to null and receive
// the product default (ink) in the provider below.
function normalizeTheme(raw: string | null): Theme | null {
  if (raw === 'dark' || raw === 'soft' || raw === 'ink') return raw
  if (raw === 'light' || raw === 'default') return 'light'
  return null
}

function replaceFaviconHref(link: HTMLLinkElement, nextHref: string) {
  if (link.getAttribute('href') === nextHref) return
  // Re-inserting the <link> forces Chromium/Edge/Safari to immediately repaint
  // the browser tab icon instead of sticking to the initial cached favicon.
  const next = link.cloneNode(true) as HTMLLinkElement
  next.setAttribute('href', nextHref)
  link.replaceWith(next)
}

function applyTheme(t: Theme) {
  const root = document.documentElement
  root.classList.toggle('dark', t === 'dark')
  if (t === 'soft' || t === 'ink') {
    root.setAttribute('data-theme', t)
  } else {
    root.removeAttribute('data-theme')
  }

  if (t === 'soft' && !document.getElementById(SOFT_FONT_ID)) {
    const link = document.createElement('link')
    link.id = SOFT_FONT_ID
    link.rel = 'stylesheet'
    link.href = SOFT_FONT_HREF
    document.head.appendChild(link)
  }

  const variant = ASSET_VARIANT[t]
  const ico = document.getElementById('brand-favicon-ico') as HTMLLinkElement | null
  if (ico) {
    replaceFaviconHref(ico, '/brand/ledger-knot/favicon-' + variant + '.ico')
  }

  document
    .querySelectorAll<HTMLLinkElement>('link[data-brand-favicon-size]')
    .forEach((link) => {
      const size = link.dataset.brandFaviconSize
      if (size) {
        replaceFaviconHref(link, '/brand/ledger-knot/favicon-' + variant + '-' + size + '.png')
      }
    })

  const appleTouchIcon = document.getElementById('brand-apple-touch-icon') as HTMLLinkElement | null
  if (appleTouchIcon) {
    replaceFaviconHref(appleTouchIcon, '/brand/ledger-knot/favicon-' + variant + '-180.png')
  }

  const themeColor = document.getElementById('brand-theme-color') as HTMLMetaElement | null
  if (themeColor) {
    themeColor.content = THEME_BACKGROUND[t]
  }
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(() => {
    if (typeof window === 'undefined') return 'ink'
    // A first visit should present the approved 墨韵 palette consistently,
    // rather than silently varying with the operating-system colour scheme.
    // Existing explicit choices remain untouched.
    try {
      return normalizeTheme(localStorage.getItem(STORAGE_KEY)) ?? 'ink'
    } catch {
      return 'ink'
    }
  })

  useEffect(() => {
    applyTheme(theme)
  }, [theme])

  // Only explicit user choices are persisted. The absence of a preference
  // always resolves to the approved ink default on a later visit too.
  const setTheme = (t: Theme) => {
    setThemeState(t)
    try { localStorage.setItem(STORAGE_KEY, t) } catch {}
  }

  return (
    <ThemeContext.Provider value={{ theme, setTheme }}>
      {children}
    </ThemeContext.Provider>
  )
}

export const useTheme = () => useContext(ThemeContext)
