import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthUser } from '../types/merchant'
import type { ConfigRegistry } from '../types/config'
import type { HistoryPage } from '../api/browsingHistory'
import { useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'
import BrowsingHistoryPage from './BrowsingHistoryPage'

const { list, remove, remember, clearCache } = vi.hoisted(() => ({
  list: vi.fn(),
  remove: vi.fn(),
  remember: vi.fn(),
  clearCache: vi.fn(),
}))
vi.mock('../api/browsingHistory', () => ({
  listBrowsingHistory: list,
  deleteBrowsingHistory: remove,
  rememberHistoryContext: remember,
  clearHistoryContextCache: clearCache,
}))

function account(id: number, role: AuthUser['role'] = 'user') {
  useAuthStore.setState({
    user: { id, role } as AuthUser, accessToken: 'test-token-' + id,
    sessionId: 'session-' + id, isLoggedIn: true, authEpoch: id,
  })
}

function setHistoryCapability(enabled: boolean, status: 'idle' | 'loading' | 'ready' | 'error' = 'ready') {
  useAppStore.setState({
    registry: status === 'ready'
      ? ({ capabilities: { browsingHistory: enabled } } as unknown as ConfigRegistry)
      : null,
    registryStatus: status,
  })
}

function page(name?: string, generation = '0', context = `ctx-gen-${generation}`): HistoryPage {
  return {
    context, generation, nextCursor: null,
    items: name ? [{
      product: { id: 42, name, hasPriceRange: false, price: 330, imageUrl: null, availability: { status: 'available' } },
      lastViewedAt: '2026-12-15T01:00:00Z',
    }] : [],
  }
}

describe('浏览历史页面', () => {
  beforeEach(() => {
    list.mockReset(); remove.mockReset(); remember.mockReset(); clearCache.mockReset()
    account(1)
    setHistoryCapability(true, 'ready')
  })
  afterEach(() => {
    useAppStore.setState({ registry: null, registryStatus: 'idle' })
  })

  it('clearing requires confirmation; only sends account-scoped removal after confirmation', async () => {
    list.mockResolvedValueOnce(page('测试商品', '0', 'first-context')).mockResolvedValueOnce(page(undefined, '1', 'next-context'))
    remove.mockResolvedValue({ context: 'next-context', generation: '1' })
    render(<MemoryRouter><BrowsingHistoryPage /></MemoryRouter>)
    await screen.findByText('测试商品')
    fireEvent.click(screen.getByRole('button', { name: '清空记录' }))
    expect(remove).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '确认清空' }))
    await waitFor(() => expect(remove).toHaveBeenCalledWith(expect.stringContaining('1'), 'first-context', undefined, expect.any(AbortSignal)))
    expect(await screen.findByText('还没有浏览记录')).toBeVisible()
  })

  it.each(['clear', 'single'] as const)(
    'closes stale %s confirmation dialog instead of deleting with refreshed generation after window focus (P1-01)',
    async (mode) => {
      list
        .mockResolvedValueOnce(page('旧记录商品', '0', 'ctx-gen-0'))
        .mockResolvedValueOnce(page('设备B新记录', '1', 'ctx-gen-1'))
      render(<MemoryRouter><BrowsingHistoryPage /></MemoryRouter>)
      await screen.findByText('旧记录商品')

      if (mode === 'clear') {
        fireEvent.click(screen.getByRole('button', { name: '清空记录' }))
        expect(screen.getByRole('button', { name: '确认清空' })).toBeVisible()
      } else {
        fireEvent.click(screen.getByRole('button', { name: '移除 旧记录商品' }))
        expect(screen.getByRole('button', { name: '确认移除' })).toBeVisible()
      }

      // Another device cleared & viewed a new product; window refocus reloads generation 1.
      act(() => { window.dispatchEvent(new Event('focus')) })
      expect(await screen.findByText('设备B新记录')).toBeVisible()
      expect(screen.queryByRole('button', { name: mode === 'clear' ? '确认清空' : '确认移除' })).not.toBeInTheDocument()
      expect(screen.getByText('浏览记录已在其他设备更新。请核对后再删除。')).toBeVisible()
      expect(remove).not.toHaveBeenCalled()
    },
  )

  it('account change drops previous DOM on that render and aborts/discards late results', async () => {
    let oldResolve!: (response: HistoryPage) => void
    list.mockResolvedValueOnce(page('旧账号已显示内容'))
      .mockImplementationOnce(() => new Promise<HistoryPage>(resolve => { oldResolve = resolve }))
      .mockResolvedValueOnce(page('新账号内容'))
    render(<MemoryRouter><BrowsingHistoryPage /></MemoryRouter>)
    await screen.findByText('旧账号已显示内容')
    fireEvent.click(screen.getByRole('button', { name: '刷新', exact: true }))
    const oldSignal = list.mock.calls[1][2] as AbortSignal
    act(() => account(2))
    expect(screen.queryByText('旧账号已显示内容')).not.toBeInTheDocument()
    expect(oldSignal.aborted).toBe(true)
    await act(async () => oldResolve(page('旧账号迟到内容')))
    expect(await screen.findByText('新账号内容')).toBeVisible()
    expect(screen.queryByText('旧账号迟到内容')).not.toBeInTheDocument()
  })

  it('does not probe history API when feature is off, loading, or accessed by admin (P1-04)', () => {
    setHistoryCapability(false, 'loading')
    const { rerender } = render(<MemoryRouter><BrowsingHistoryPage /></MemoryRouter>)
    act(() => { window.dispatchEvent(new Event('focus')) })
    expect(list).not.toHaveBeenCalled()

    act(() => { setHistoryCapability(false, 'ready') })
    rerender(<MemoryRouter><BrowsingHistoryPage /></MemoryRouter>)
    act(() => { window.dispatchEvent(new Event('focus')) })
    expect(screen.getByText('最近浏览功能暂未开放。')).toBeVisible()
    expect(screen.getAllByRole('link', { name: '返回我的' }).length).toBeGreaterThan(0)
    expect(list).not.toHaveBeenCalled()

    act(() => {
      account(9, 'admin')
      setHistoryCapability(true, 'ready')
    })
    rerender(<MemoryRouter><BrowsingHistoryPage /></MemoryRouter>)
    expect(screen.getByText('管理员账号暂不支持最近浏览记录。')).toBeVisible()
    expect(list).not.toHaveBeenCalled()
  })

  it.each([401, 403, 404] as const)(
    'clears displayed history and disables actions on %i revocation while keeping items on transient 503 (P2-01)',
    async (status) => {
      list
        .mockResolvedValueOnce(page('私密浏览商品', '0'))
        .mockRejectedValueOnce({ response: { status: 503, data: { error: { message: '服务暂不可用' } } } })
        .mockRejectedValueOnce({ response: { status, data: { error: { message: '访问已失效' } } } })
      render(<MemoryRouter><BrowsingHistoryPage /></MemoryRouter>)
      await screen.findByText('私密浏览商品')

      // Transient 503 preserves already-visible list with alert.
      act(() => { window.dispatchEvent(new Event('focus')) })
      expect(await screen.findByRole('alert')).toHaveTextContent('服务暂不可用')
      expect(screen.getByText('私密浏览商品')).toBeVisible()

      // Revocation immediately drops visible private items, disables Clear, clears cache, and stops focus retries.
      act(() => { window.dispatchEvent(new Event('focus')) })
      expect(await screen.findByRole('alert')).toHaveTextContent(
        status === 404 ? '最近浏览功能暂不可用。' : '访问已失效',
      )
      expect(screen.queryByText('私密浏览商品')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: '清空记录' })).toBeDisabled()
      expect(clearCache).toHaveBeenCalledTimes(1)

      act(() => { window.dispatchEvent(new Event('focus')) })
      expect(list).toHaveBeenCalledTimes(3)
    },
  )

  it('reloads on persisted BFCache pageshow and ignores non-persisted pageshow', async () => {
    list
      .mockResolvedValueOnce(page('初始浏览商品', '0', 'ctx-gen-0'))
      .mockResolvedValueOnce(page('恢复后最新商品', '1', 'ctx-gen-1'))
    render(<MemoryRouter><BrowsingHistoryPage /></MemoryRouter>)
    await screen.findByText('初始浏览商品')

    act(() => {
      const regular = new Event('pageshow')
      Object.defineProperty(regular, 'persisted', { value: false })
      window.dispatchEvent(regular)
    })
    expect(list).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: '清空记录' }))
    expect(screen.getByRole('button', { name: '确认清空' })).toBeVisible()

    act(() => {
      const bfcache = new Event('pageshow')
      Object.defineProperty(bfcache, 'persisted', { value: true })
      window.dispatchEvent(bfcache)
    })
    expect(await screen.findByText('恢复后最新商品')).toBeVisible()
    expect(screen.queryByRole('button', { name: '确认清空' })).not.toBeInTheDocument()
    expect(list).toHaveBeenCalledTimes(2)
  })
})
