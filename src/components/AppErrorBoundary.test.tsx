import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Link, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppErrorBoundary } from './AppErrorBoundary'
import { RouteErrorBoundary } from './RouteErrorBoundary'
import {
  _resetChunkRecoveryTestState,
  installChunkRecovery,
  markAsLazyImportError,
  SAFE_RELOAD_TIMEOUT_MESSAGE,
} from '../lib/chunkRecovery'
import { withAuthCookieMutationLock } from '../api/authCookieLock'

afterEach(() => {
  cleanup()
  _resetChunkRecoveryTestState()
  window.sessionStorage.clear()
  vi.useRealTimers()
  vi.restoreAllMocks()
  document.getElementById('app-boot')?.remove()
})

describe('AppErrorBoundary & RouteErrorBoundary', () => {
  it('root AppErrorBoundary dismisses boot loader and offers both reload and static home link', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const bootEl = document.createElement('div')
    bootEl.id = 'app-boot'
    document.body.appendChild(bootEl)

    function Boom(): never {
      throw new Error('root crash')
    }

    render(
      <AppErrorBoundary>
        <Boom />
      </AppErrorBoundary>,
    )

    expect(screen.getByTestId('app-error-boundary')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '刷新页面' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '返回首页' })).toHaveAttribute('href', '/')
    expect(bootEl.getAttribute('data-boot-dismissing')).toBe('true')
  })

  it('RouteErrorBoundary keeps shell usable, retries runtime errors, and resets automatically on route change', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let shouldCrash = true

    function FlakyPage() {
      if (shouldCrash) throw new Error('render boom')
      return <h1>恢复后的页面</h1>
    }

    function Shell() {
      const location = useLocation()
      return (
        <>
          <nav aria-label="外壳导航">
            <Link to="/">回首页</Link>
          </nav>
          <RouteErrorBoundary resetKey={location.pathname}>
            <Routes>
              <Route path="/" element={<h1>商城首页</h1>} />
              <Route path="/flaky" element={<FlakyPage />} />
            </Routes>
          </RouteErrorBoundary>
        </>
      )
    }

    render(
      <MemoryRouter initialEntries={['/flaky']}>
        <Shell />
      </MemoryRouter>,
    )

    expect(screen.getByRole('navigation', { name: '外壳导航' })).toBeInTheDocument()
    expect(screen.getByTestId('route-error-boundary')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: '当前页面遇到问题' })).toBeInTheDocument()

    shouldCrash = false
    fireEvent.click(screen.getByRole('button', { name: '重试此页面' }))
    expect(screen.getByRole('heading', { level: 1, name: '恢复后的页面' })).toBeInTheDocument()
  })

  it('RouteErrorBoundary resets error state when navigating via outer shell link', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    function AlwaysCrash(): never {
      throw new Error('hard page error')
    }

    function Shell() {
      const location = useLocation()
      return (
        <>
          <nav aria-label="外壳导航">
            <Link to="/">回首页</Link>
          </nav>
          <RouteErrorBoundary resetKey={location.pathname}>
            <Routes>
              <Route path="/" element={<h1>商城首页</h1>} />
              <Route path="/broken" element={<AlwaysCrash />} />
            </Routes>
          </RouteErrorBoundary>
        </>
      )
    }

    render(
      <MemoryRouter initialEntries={['/broken']}>
        <Shell />
      </MemoryRouter>,
    )

    expect(screen.getByTestId('route-error-boundary')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('link', { name: '回首页' }))
    expect(screen.getByRole('heading', { level: 1, name: '商城首页' })).toBeInTheDocument()
    expect(screen.queryByTestId('route-error-boundary')).not.toBeInTheDocument()
  })

  it('RouteErrorBoundary offers reload (not useless remount) for both chunk fetch errors and module evaluation errors', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const evalErr = new ReferenceError('top-level module init crash')
    markAsLazyImportError(evalErr)
    function EvalCrash(): never {
      throw evalErr
    }

    render(
      <MemoryRouter initialEntries={['/foo']}>
        <RouteErrorBoundary resetKey="/foo">
          <EvalCrash />
        </RouteErrorBoundary>
      </MemoryRouter>,
    )

    expect(screen.getByRole('heading', { level: 1, name: '页面模块初始化失败' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '刷新页面' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '重试此页面' })).not.toBeInTheDocument()
  })

  it('RouteErrorBoundary updates offline chunk error copy automatically when browser comes back online', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const onLineSpy = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    function ChunkCrash(): never {
      throw new TypeError('Failed to fetch dynamically imported module: /assets/Foo-123.js')
    }

    render(
      <MemoryRouter initialEntries={['/foo']}>
        <RouteErrorBoundary resetKey="/foo">
          <ChunkCrash />
        </RouteErrorBoundary>
      </MemoryRouter>,
    )

    expect(screen.getByRole('heading', { level: 1, name: '网络已断开，无法加载此页面' })).toBeInTheDocument()

    onLineSpy.mockReturnValue(true)
    act(() => {
      window.dispatchEvent(new Event('online'))
    })

    expect(screen.getByRole('heading', { level: 1, name: '页面资源加载失败' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '刷新页面' })).toBeInTheDocument()
  })

  it('surfaces automatic vite:preloadError wait and timeout feedback in both RouteErrorBoundary and AppErrorBoundary without manual clicks', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const reload = vi.fn()
    const uninstall = installChunkRecovery({ reload, timeoutMs: 120 })

    let releaseLock!: () => void
    const lockGate = new Promise<void>((resolve) => {
      releaseLock = resolve
    })
    const inFlightLock = withAuthCookieMutationLock(async () => {
      await lockGate
    }, { kind: 'session' })
    await Promise.resolve()

    function ChunkCrash(): never {
      throw new TypeError('Failed to fetch dynamically imported module: /assets/NewRelease-123.js')
    }

    const preloadEvent = Object.assign(new Event('vite:preloadError'), {
      payload: new TypeError('Failed to fetch dynamically imported module: /assets/NewRelease-123.js'),
    })

    try {
      act(() => {
        window.dispatchEvent(preloadEvent)
      })

      const routeView = render(
        <MemoryRouter initialEntries={['/new-release']}>
          <RouteErrorBoundary resetKey="/new-release">
            <ChunkCrash />
          </RouteErrorBoundary>
        </MemoryRouter>,
      )
      const appView = render(
        <AppErrorBoundary>
          <ChunkCrash />
        </AppErrorBoundary>,
      )

      // Both boundaries immediately reflect the automatic preload wait state before any button click.
      const waitButtons = screen.getAllByRole('button', { name: '正在等待同步…' })
      expect(waitButtons).toHaveLength(2)
      waitButtons.forEach((btn) => expect(btn).toBeDisabled())

      await act(async () => {
        await vi.advanceTimersByTimeAsync(150)
      })

      // Once automatic recovery times out, both boundaries show the timeout notice and re-enable manual reload.
      expect(reload).not.toHaveBeenCalled()
      expect(screen.getAllByText(SAFE_RELOAD_TIMEOUT_MESSAGE)).toHaveLength(2)
      const reloadButtons = screen.getAllByRole('button', { name: '刷新页面' })
      expect(reloadButtons).toHaveLength(2)
      reloadButtons.forEach((btn) => expect(btn).toBeEnabled())

      routeView.unmount()
      appView.unmount()
    } finally {
      uninstall()
      releaseLock()
      await inFlightLock
    }
  })
})
