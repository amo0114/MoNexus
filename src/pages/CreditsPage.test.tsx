import { fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import CreditsPage from './CreditsPage'

function mockViewport(matchers: Record<string, boolean>) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: matchers[query] ?? false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      onchange: null,
      dispatchEvent: vi.fn(),
    })),
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('CreditsPage', () => {
  it('renders the four classical arch niches, switches lectern & figure form, ignites inscription, and shows attribution', () => {
    render(
      <MemoryRouter initialEntries={['/credits']}>
        <CreditsPage />
      </MemoryRouter>,
    )

    expect(screen.getByTestId('credits-page')).toBeInTheDocument()
    expect(screen.getByTestId('credits-rotunda')).toHaveAttribute('aria-hidden', 'true')
    expect(screen.getByTestId('credits-foreground-beam')).toHaveAttribute('aria-hidden', 'true')
    expect(screen.getByRole('heading', { level: 1, name: /群星圣殿/ })).toBeInTheDocument()
    expect(screen.getByTestId('companion-card-claude')).toHaveTextContent('Claude')
    expect(screen.getByTestId('companion-card-gemini')).toHaveTextContent('Gemini')
    expect(screen.getByTestId('companion-card-chatgpt')).toHaveTextContent('ChatGPT')
    expect(screen.getByTestId('companion-card-deepseek')).toHaveTextContent('DeepSeek')

    // Selecting another pillar updates the chronicle lectern & reactive page atmosphere
    expect(screen.getByTestId('credits-page')).toHaveAttribute('data-atmosphere', 'claude')
    expect(screen.getByTestId('credits-chronicle-lectern')).toHaveTextContent('典籍与秩序之座')
    fireEvent.click(screen.getByTestId('companion-card-deepseek'))
    expect(screen.getByTestId('credits-page')).toHaveAttribute('data-atmosphere', 'deepseek')
    expect(screen.getByTestId('credits-chronicle-lectern')).toHaveTextContent('沧溟与洞察之座')

    // Switching between full classical portrait and chibi form
    fireEvent.click(screen.getByTestId('credits-form-chibi'))
    expect(screen.getByTestId('credits-form-chibi')).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByTestId('credits-form-portrait'))
    expect(screen.getByTestId('credits-form-portrait')).toHaveAttribute('aria-pressed', 'true')

    // Igniting the eternal inscription monolith
    expect(screen.getByTestId('credits-monolith')).toHaveAttribute('data-ignited', 'false')
    fireEvent.click(screen.getByTestId('credits-ignite-btn'))
    expect(screen.getByTestId('credits-monolith')).toHaveAttribute('data-ignited', 'true')
    expect(screen.getByTestId('credits-signature')).toHaveTextContent('MoYuan')

    // CC BY-NC-SA 4.0 attribution & creators
    const attribution = screen.getByTestId('credits-attribution')
    expect(attribution).toHaveTextContent('ZipZipPipe')
    expect(attribution).toHaveTextContent('上善无形')
    expect(attribution).toHaveTextContent('CC BY-NC-SA 4.0')
    expect(attribution).toHaveTextContent('shuaizenge/ai-girls')
  })

  it('syncs desktop notes tabs with activeId and keeps backdrop off mobile', () => {
    mockViewport({ '(min-width: 1024px)': true })
    const { unmount } = render(
      <MemoryRouter initialEntries={['/credits']}>
        <CreditsPage />
      </MemoryRouter>,
    )

    expect(document.querySelector('.credits-rotunda-img')).not.toBeNull()
    expect(document.head.querySelector('link[rel="preload"][href="/credits/roman-rotunda.webp"]')).not.toBeNull()

    fireEvent.click(screen.getByTestId('credits-notes-tab-deepseek'))
    expect(screen.getByTestId('companion-card-deepseek')).toHaveAttribute('data-active', 'true')
    expect(screen.getByTestId('credits-notes-tab-deepseek')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('credits-notes-tab-claude')).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByTestId('credits-chronicle-lectern')).toHaveTextContent('沧溟与洞察之座')
    expect(screen.getByTestId('credits-page')).toHaveAttribute('data-atmosphere', 'deepseek')

    unmount()
    expect(document.head.querySelector('link[rel="preload"][href="/credits/roman-rotunda.webp"]')).toBeNull()
  })

  it('does not mount the rotunda image or preload on mobile, and never injects web fonts', () => {
    mockViewport({ '(min-width: 1024px)': false })
    render(
      <MemoryRouter initialEntries={['/credits']}>
        <CreditsPage />
      </MemoryRouter>,
    )
    expect(document.querySelector('.credits-rotunda-img')).toBeNull()
    expect(document.head.querySelector('link[rel="preload"][href="/credits/roman-rotunda.webp"]')).toBeNull()
    expect(document.getElementById('font-credits-serif')).toBeNull()
    expect(document.getElementById('credits-notes')).not.toBeNull()
  })

  it('scrolls to the notes heading with reduced-motion awareness', () => {
    mockViewport({ '(min-width: 1024px)': true })
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView

    render(
      <MemoryRouter initialEntries={['/credits']}>
        <CreditsPage />
      </MemoryRouter>,
    )

    fireEvent.click(screen.getByTestId('credits-jump-notes'))
    expect(scrollIntoView).toHaveBeenLastCalledWith({ behavior: 'smooth' })
    expect(screen.getByTestId('credits-jump-notes')).toHaveClass('credits-jump-notes')

    mockViewport({ '(min-width: 1024px)': true, '(prefers-reduced-motion: reduce)': true })
    fireEvent.click(screen.getByTestId('credits-jump-notes'))
    expect(scrollIntoView).toHaveBeenLastCalledWith({ behavior: 'auto' })
  })

  it('keeps dark-theme root background theme-aware and header button contrast covered in CSS', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/pages/CreditsPage.css'), 'utf8')
    expect(css).not.toMatch(/\.sanctuary-root\.credits-root\s*\{[^}]*background-color:\s*#f6f0e7/)
    expect(css).toMatch(/\.credits-header \.credits-jump-notes[\s\S]{0,40}\{\s*color:\s*#231912 !important/)
    expect(css).toMatch(/#credits-notes|scroll-margin-top:\s*4\.5rem/)
    expect(css).not.toContain('--sanc-rotunda-scrim')
    expect(css).not.toContain('mix-blend-mode: screen')
  })
})
