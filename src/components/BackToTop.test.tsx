import { render, screen, fireEvent, act } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import BackToTop from './BackToTop'
import { useAppStore } from '../stores/appStore'

describe('BackToTop', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    window.scrollTo = vi.fn()
    useAppStore.setState({ tabbarHidden: false })
  })

  it('renders with button accessible role and hidden by default when scrollY is 0', () => {
    Object.defineProperty(window, 'scrollY', { value: 0, writable: true })
    render(<BackToTop threshold={400} />)

    const btn = screen.getByRole('button', { name: '回到顶部' })
    expect(btn).toBeInTheDocument()
    expect(btn.className).toContain('opacity-0')
    expect(btn.className).toContain('pointer-events-none')
  })

  it('becomes visible when scrollY exceeds threshold', () => {
    Object.defineProperty(window, 'scrollY', { value: 500, writable: true })
    render(<BackToTop threshold={400} />)

    act(() => {
      fireEvent.scroll(window)
    })

    const btn = screen.getByRole('button', { name: '回到顶部' })
    expect(btn.className).toContain('opacity-100')
    expect(btn.className).toContain('pointer-events-auto')
  })

  it('calls window.scrollTo with smooth behavior on click', () => {
    Object.defineProperty(window, 'scrollY', { value: 600, writable: true })
    render(<BackToTop threshold={400} />)

    const btn = screen.getByRole('button', { name: '回到顶部' })
    fireEvent.click(btn)

    expect(window.scrollTo).toHaveBeenCalledWith({
      top: 0,
      behavior: 'smooth',
    })
  })

  it('respects prefers-reduced-motion when scrolling to top', () => {
    Object.defineProperty(window, 'scrollY', { value: 600, writable: true })
    vi.spyOn(window, 'matchMedia').mockReturnValue({
      matches: true,
      media: '(prefers-reduced-motion: reduce)',
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    } as MediaQueryList)
    render(<BackToTop threshold={400} />)

    fireEvent.click(screen.getByRole('button', { name: '回到顶部' }))
    expect(window.scrollTo).toHaveBeenCalledWith({
      top: 0,
      behavior: 'auto',
    })
  })

  it('adjusts mobile dock avoidance via composited wrapper transform according to tabbarHidden', () => {
    Object.defineProperty(window, 'scrollY', { value: 600, writable: true })
    const { rerender } = render(<BackToTop threshold={400} />)

    const wrapper = screen.getByTestId('back-to-top-wrapper')
    expect(wrapper.style.bottom).toBe('calc(var(--safe-bottom, 0px) + 1.25rem)')
    expect(wrapper.className).toContain('z-30')
    expect(wrapper.getAttribute('data-dock-raised')).toBe('true')
    expect(wrapper.className).toContain('max-md:-translate-y-[var(--tabbar-h,80px)]')

    act(() => {
      useAppStore.setState({ tabbarHidden: true })
    })
    rerender(<BackToTop threshold={400} />)

    expect(wrapper.style.bottom).toBe('calc(var(--safe-bottom, 0px) + 1.25rem)')
    expect(wrapper.getAttribute('data-dock-raised')).toBeNull()
    expect(wrapper.className).not.toContain('max-md:-translate-y-[var(--tabbar-h,80px)]')
  })

  it('honors custom bottomOffset prop without dock transform shift', () => {
    Object.defineProperty(window, 'scrollY', { value: 600, writable: true })
    render(<BackToTop threshold={400} bottomOffset="calc(5rem + var(--safe-bottom))" />)

    const wrapper = screen.getByTestId('back-to-top-wrapper')
    expect(wrapper.style.bottom).toBe('calc(5rem + var(--safe-bottom))')
    expect(wrapper.getAttribute('data-dock-raised')).toBeNull()
  })
})
