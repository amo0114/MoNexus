import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAuthSessionScopeKey } from '../auth/sessionContext'
import { useAuthStore } from '../stores/authStore'
import type { AuthUser } from '../types/merchant'
import { useRecordBrowsingHistory } from './useBrowsingHistory'

const { warm, record } = vi.hoisted(() => ({ warm: vi.fn(), record: vi.fn() }))
vi.mock('../api/browsingHistory', () => ({
  warmHistoryContext: warm,
  recordDisplayedProduct: record,
}))

function setAccount(id: number | null) {
  useAuthStore.setState({
    isLoggedIn: id !== null,
    user: id === null ? null : { id, role: 'user' } as AuthUser,
    accessToken: id === null ? null : 'test-token-' + id,
    sessionId: 'session-' + id,
    authEpoch: id ?? 999,
  })
  return getAuthSessionScopeKey(useAuthStore.getState())
}

describe('记录仅在商品详情实际显示时触发', () => {
  let visibility: 'visible' | 'hidden'
  beforeEach(() => {
    visibility = 'visible'
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
    warm.mockReset().mockResolvedValue(true)
    record.mockReset()
  })
  afterEach(() => { setAccount(null); vi.restoreAllMocks() })
  it('warms during loading; only successful foreground content counts at most once per mounted visit', () => {
    const key = setAccount(1)
    const { rerender } = renderHook(({ id }: { id?: number }) => useRecordBrowsingHistory(id, key, true), { initialProps: {} })
    expect(warm).toHaveBeenCalledWith(key)
    expect(record).not.toHaveBeenCalled()
    rerender({ id: 16 })
    rerender({ id: undefined })
    rerender({ id: 16 })
    expect(record).toHaveBeenCalledExactlyOnceWith(key, 16)
  })
  it('waits for foreground but refuses a queued callback from a previous login', () => {
    const oldScope = setAccount(1)
    visibility = 'hidden'
    const old = renderHook(() => useRecordBrowsingHistory(16, oldScope, true))
    expect(record).not.toHaveBeenCalled()
    const newScope = setAccount(2)
    visibility = 'visible'
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(record).not.toHaveBeenCalled()
    old.unmount()
    renderHook(() => useRecordBrowsingHistory(20, newScope, true))
    expect(record).toHaveBeenCalledExactlyOnceWith(newScope, 20)
  })
  it('does not warm or record guests or excluded roles', () => {
    renderHook(() => useRecordBrowsingHistory(12, null, false))
    expect(warm).not.toHaveBeenCalled()
    expect(record).not.toHaveBeenCalled()
  })
})
