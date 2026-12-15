import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthUser } from '../types/merchant'
import type { HistoryPage } from '../api/browsingHistory'
import { useAuthStore } from '../stores/authStore'
import BrowsingHistoryPage from './BrowsingHistoryPage'

const { list, remove, remember } = vi.hoisted(() => ({ list: vi.fn(), remove: vi.fn(), remember: vi.fn() }))
vi.mock('../api/browsingHistory', () => ({ listBrowsingHistory: list, deleteBrowsingHistory: remove, rememberHistoryContext: remember }))

function account(id: number) {
  useAuthStore.setState({
    user: { id, role: 'user' } as AuthUser, accessToken: 'test-token-' + id,
    sessionId: 'session-' + id, isLoggedIn: true, authEpoch: id,
  })
}

function page(name?: string): HistoryPage {
  return {
    context: 'first-context', generation: '0', nextCursor: null,
    items: name ? [{
      product: { id: 42, name, hasPriceRange: false, price: 330, imageUrl: null, availability: { status: 'available' } },
      lastViewedAt: '2026-12-15T01:00:00Z',
    }] : [],
  }
}

describe('浏览历史页面', () => {
  beforeEach(() => {
    list.mockReset(); remove.mockReset(); remember.mockReset()
    account(1)
  })

  it('clearing requires confirmation; only sends account-scoped removal after confirmation', async () => {
    list.mockResolvedValueOnce(page('测试商品')).mockResolvedValueOnce(page())
    remove.mockResolvedValue({ context: 'next-context', generation: '1' })
    render(<MemoryRouter><BrowsingHistoryPage /></MemoryRouter>)
    await screen.findByText('测试商品')
    fireEvent.click(screen.getByRole('button', { name: '清空记录' }))
    expect(remove).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '确认清空' }))
    await waitFor(() => expect(remove).toHaveBeenCalledWith(expect.stringContaining('1'), 'first-context', undefined, expect.any(AbortSignal)))
    expect(await screen.findByText('还没有浏览记录')).toBeVisible()
  })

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
})
