import { StrictMode } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import MerchantSupportJoinPage from './MerchantSupportJoinPage'
import { useAuthStore } from '../stores/authStore'
import { getAuthSessionScopeKey } from '../auth/sessionContext'
import {
  bindMerchantSupportInviteHandoffSession,
  clearMerchantSupportInviteToken,
  peekMerchantSupportInviteToken,
  stashMerchantSupportInviteToken,
} from '../utils/merchantSupportInviteHandoff'
import { joinShop } from '../api/merchantSupport'
import { fetchMeWithRoleHealing } from '../api/auth'

vi.mock('../api/merchantSupport', () => ({ joinShop: vi.fn() }))
vi.mock('../api/auth', () => ({ fetchMeWithRoleHealing: vi.fn() }))

function signInSession(userId = 11, sid = 'sid-join') {
  const payload = btoa(JSON.stringify({ userId, sid, role: 'user', exp: 4102444800 })).replace(/=+$/, '')
  const user = { id: userId, email: 'staff@example.invalid', role: 'user' as const, status: 'active', points: 0, merchant: null }
  vi.mocked(fetchMeWithRoleHealing).mockResolvedValue(user)
  useAuthStore.setState({
    user,
    accessToken: `h.${payload}.s`,
    sessionId: sid,
    isLoggedIn: true,
    authEpoch: 1,
  })
}

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
  clearMerchantSupportInviteToken()
  useAuthStore.setState(useAuthStore.getInitialState())
})

describe('MerchantSupportJoinPage invite token handoff', () => {
  it('reads a session-bound handoff under StrictMode without URL token and clears it on join', async () => {
    signInSession()
    const token = 'b'.repeat(64)
    const handoffId = stashMerchantSupportInviteToken(token, { sourceKey: 'join-1' })!
    bindMerchantSupportInviteHandoffSession(handoffId, getAuthSessionScopeKey(useAuthStore.getState()))
    vi.mocked(joinShop).mockResolvedValue({ merchantId: 3, merchantName: '测试小店' } as never)

    render(
      <StrictMode>
        <MemoryRouter initialEntries={[{ pathname: '/merchant-support/join', state: { inviteHandoffId: handoffId } }]}>
          <Routes>
            <Route path="/merchant-support/join" element={<MerchantSupportJoinPage />} />
            <Route path="/merchant-support" element={<p data-testid="support-workbench">workbench</p>} />
          </Routes>
        </MemoryRouter>
      </StrictMode>,
    )

    expect(joinShop).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '接受邀请' }))

    expect(await screen.findByTestId('support-workbench')).toBeInTheDocument()
    expect(joinShop).toHaveBeenCalledExactlyOnceWith(token)
    expect(peekMerchantSupportInviteToken(handoffId)).toBeNull()
  })

  it('refuses to pick up an abandoned stashed invite when visiting /merchant-support/join without matching handoffId', () => {
    signInSession()
    stashMerchantSupportInviteToken('a'.repeat(64), { sourceKey: 'abandoned' })

    render(
      <MemoryRouter initialEntries={['/merchant-support/join']}>
        <MerchantSupportJoinPage />
      </MemoryRouter>,
    )

    expect(screen.getByRole('alert')).toHaveTextContent('请重新打开邀请链接')
    expect(screen.queryByRole('button', { name: '接受邀请' })).not.toBeInTheDocument()
  })

  it('updates token cleanly when navigating from invite A to invite B', async () => {
    signInSession()
    const tokenA = 'a'.repeat(64)
    const tokenB = 'b'.repeat(64)
    vi.mocked(joinShop).mockResolvedValue({ merchantId: 9, merchantName: '店铺B' } as never)

    function Switcher() {
      const navigate = useNavigate()
      return (
        <>
          <button type="button" onClick={() => navigate(`/merchant-support/join?token=${tokenB}`)}>switch-b</button>
          <MerchantSupportJoinPage />
        </>
      )
    }

    render(
      <MemoryRouter initialEntries={[`/merchant-support/join?token=${tokenA}`]}>
        <Routes>
          <Route path="/merchant-support/join" element={<Switcher />} />
          <Route path="/merchant-support" element={<p data-testid="joined-b">done</p>} />
        </Routes>
      </MemoryRouter>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'switch-b' }))
    fireEvent.click(screen.getByRole('button', { name: '接受邀请' }))

    expect(await screen.findByTestId('joined-b')).toBeInTheDocument()
    expect(joinShop).toHaveBeenCalledExactlyOnceWith(tokenB)
  })

  it('re-validates handoff expiry at submit time and blocks joinShop when expired', async () => {
    signInSession()
    const now = Date.now()
    const token = 'd'.repeat(64)
    const handoffId = stashMerchantSupportInviteToken(token, { sourceKey: 'exp', now: now - 9 * 60 * 1000 })!
    bindMerchantSupportInviteHandoffSession(handoffId, getAuthSessionScopeKey(useAuthStore.getState()), now)

    render(
      <MemoryRouter initialEntries={[{ pathname: '/merchant-support/join', state: { inviteHandoffId: handoffId } }]}>
        <MerchantSupportJoinPage />
      </MemoryRouter>,
    )

    // Advance clock past TTL before user clicks Accept
    const dateSpy = vi.spyOn(Date, 'now').mockReturnValue(now + 5 * 60 * 1000)
    fireEvent.click(screen.getByRole('button', { name: '接受邀请' }))
    dateSpy.mockRestore()

    expect(joinShop).not.toHaveBeenCalled()
    expect(await screen.findByRole('alert')).toHaveTextContent('邀请链接已过期')
  })

  it('drops late error or success from invite A after switching to invite B', async () => {
    signInSession()
    const tokenA = 'a'.repeat(64)
    const tokenB = 'b'.repeat(64)
    let rejectA!: (err: unknown) => void
    vi.mocked(joinShop).mockImplementationOnce(() => new Promise((_res, rej) => { rejectA = rej }))

    function Switcher() {
      const navigate = useNavigate()
      return (
        <>
          <button type="button" onClick={() => navigate(`/merchant-support/join?token=${tokenB}`)}>switch-b</button>
          <MerchantSupportJoinPage />
        </>
      )
    }

    render(
      <MemoryRouter initialEntries={[`/merchant-support/join?token=${tokenA}`]}>
        <Routes>
          <Route path="/merchant-support/join" element={<Switcher />} />
          <Route path="/merchant-support" element={<p data-testid="joined-wrong">wrong</p>} />
        </Routes>
      </MemoryRouter>,
    )

    fireEvent.click(screen.getByRole('button', { name: '接受邀请' }))
    fireEvent.click(screen.getByRole('button', { name: 'switch-b' }))

    // Late rejection from invite A must not show error or disable/hide invite B's button
    rejectA(new Error('A failed'))
    await Promise.resolve()
    await Promise.resolve()

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '接受邀请' })).not.toBeDisabled()
    expect(screen.queryByTestId('joined-wrong')).not.toBeInTheDocument()
  })

  it('does not overwrite authStore user when invite A profile refresh settles after switching to invite B', async () => {
    signInSession()
    const tokenA = 'a'.repeat(64)
    const tokenB = 'b'.repeat(64)
    let resolveMeA!: (user: unknown) => void
    vi.mocked(joinShop).mockResolvedValueOnce({ merchantId: 3, merchantName: '店铺A' } as never)
    vi.mocked(fetchMeWithRoleHealing).mockImplementationOnce(
      () => new Promise((resolve) => { resolveMeA = resolve }) as never,
    )

    function Switcher() {
      const navigate = useNavigate()
      return (
        <>
          <button type="button" onClick={() => navigate(`/merchant-support/join?token=${tokenB}`)}>switch-b</button>
          <MerchantSupportJoinPage />
        </>
      )
    }

    render(
      <MemoryRouter initialEntries={[`/merchant-support/join?token=${tokenA}`]}>
        <Routes>
          <Route path="/merchant-support/join" element={<Switcher />} />
          <Route path="/merchant-support" element={<p data-testid="joined-wrong">wrong</p>} />
        </Routes>
      </MemoryRouter>,
    )

    fireEvent.click(screen.getByRole('button', { name: '接受邀请' }))
    await Promise.resolve()
    fireEvent.click(screen.getByRole('button', { name: 'switch-b' }))

    resolveMeA({
      id: 11,
      email: 'stale-a@example.invalid',
      role: 'user',
      status: 'active',
      points: 999,
      merchant: null,
    })
    await Promise.resolve()
    await Promise.resolve()

    expect(useAuthStore.getState().user?.email).toBe('staff@example.invalid')
    expect(screen.queryByTestId('joined-wrong')).not.toBeInTheDocument()
  })

  it('lets a stale staff projection recheck live eligibility without losing the invite token', async () => {
    signInSession()
    const baseUser = useAuthStore.getState().user!
    useAuthStore.setState({
      user: { ...baseUser, merchantStaff: { merchantId: 2, merchantName: '旧店铺' } },
    })
    const token = 'e'.repeat(64)
    vi.mocked(fetchMeWithRoleHealing).mockResolvedValueOnce({ ...baseUser, merchantStaff: null })
    vi.mocked(joinShop).mockResolvedValueOnce({ merchantId: 8, merchantName: '新店铺' } as never)

    render(
      <MemoryRouter initialEntries={[`/merchant-support/join?token=${token}`]}>
        <Routes>
          <Route path="/merchant-support/join" element={<MerchantSupportJoinPage />} />
          <Route path="/merchant-support" element={<p data-testid="joined-new">ok</p>} />
        </Routes>
      </MemoryRouter>,
    )

    expect(screen.queryByRole('button', { name: '接受邀请' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重新检查资格' }))
    const acceptBtn = await screen.findByRole('button', { name: '接受邀请' })
    fireEvent.click(acceptBtn)

    expect(await screen.findByTestId('joined-new')).toBeInTheDocument()
    expect(joinShop).toHaveBeenCalledExactlyOnceWith(token)
  })

  it('does not offer eligibility recheck for admins and drops stale recheck after session switch', async () => {
    signInSession()
    const baseUser = useAuthStore.getState().user!
    const token = 'f'.repeat(64)
    useAuthStore.setState({ user: { ...baseUser, role: 'admin' } })
    const { unmount } = render(
      <MemoryRouter initialEntries={[`/merchant-support/join?token=${token}`]}>
        <MerchantSupportJoinPage />
      </MemoryRouter>,
    )
    expect(screen.queryByRole('button', { name: '重新检查资格' })).not.toBeInTheDocument()
    unmount()

    let resolveRecheck!: (u: unknown) => void
    useAuthStore.setState({
      user: { ...baseUser, merchantStaff: { merchantId: 2, merchantName: '旧店铺' } },
      authEpoch: 1,
    })
    vi.mocked(fetchMeWithRoleHealing).mockImplementationOnce(() => new Promise((resolve) => { resolveRecheck = resolve }) as never)

    render(
      <MemoryRouter initialEntries={[`/merchant-support/join?token=${token}`]}>
        <MerchantSupportJoinPage />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByRole('button', { name: '重新检查资格' }))
    useAuthStore.setState({ authEpoch: 2 })
    resolveRecheck({ ...baseUser, merchantStaff: null })
    await Promise.resolve()
    await Promise.resolve()
    expect(useAuthStore.getState().user?.merchantStaff).toEqual({ merchantId: 2, merchantName: '旧店铺' })
  })
})
