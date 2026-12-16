import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { applyMerchant } from '../api/merchant'
import { getMe } from '../api/auth'
import { getMyMerchantApplication } from '../api/governance'
import { leaveShop } from '../api/merchantSupport'
import type { GVMerchantApplication } from '../types/governance'
import { useAuthStore } from '../stores/authStore'
import { useAppStore } from '../stores/appStore'
import type { AuthUser, Merchant } from '../types/merchant'
import MerchantApplyPage from './MerchantApplyPage'

vi.mock('../api/merchant', () => ({ applyMerchant: vi.fn() }))
vi.mock('../api/auth', () => ({ getMe: vi.fn() }))
vi.mock('../api/governance', () => ({ getMyMerchantApplication: vi.fn(), resubmitMerchantApplication: vi.fn() }))
vi.mock('../api/merchantSupport', () => ({ leaveShop: vi.fn() }))

const eligibility: GVMerchantApplication = {
  merchantId: null, status: null, lifecycleVersion: 0, applicationVersion: 0,
  currentApplication: null, history: [], merchantCapabilities: [], allowedActions: ['submit'], blockers: [],
}

const user: AuthUser = { id: 1, email: 'apply@example.test', role: 'user', status: 'active', points: 10, merchant: null }
const application: Merchant = {
  id: 7, userId: 1, name: '接口返回的商家名', status: 'pending', commissionRate: '0.1',
  description: null, contactEmail: null, contactPhone: null, createdAt: '', updatedAt: '', approvedAt: null, approvedBy: null,
}
const pendingUser: AuthUser = { ...user, merchant: application }
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}
function LocationProbe() { return <output data-testid="route">{useLocation().pathname}{useLocation().search}</output> }
function renderPage(path = '/merchant/apply') {
  return render(<MemoryRouter initialEntries={[path]}><MerchantApplyPage /><LocationProbe /></MemoryRouter>)
}
async function submit() {
  fireEvent.change(await screen.findByLabelText(/商家名称/), { target: { value: '  提交的商家名  ' } })
  fireEvent.change(screen.getByLabelText('联系邮箱'), { target: { value: 'private@example.test' } })
  fireEvent.click(screen.getByRole('button', { name: '提交入驻申请' }))
}
beforeEach(() => {
  vi.resetAllMocks()
  vi.spyOn(window, 'matchMedia').mockImplementation(media => ({
    matches: media.includes('not all and (min-width: 768px)'),
    media,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }) as unknown as MediaQueryList)
  const token = `e30.${btoa(JSON.stringify({ userId: 1, sid: 'apply-session' }))}.test`
  useAuthStore.setState({ user, accessToken: token, sessionId: 'apply-session', authEpoch: 1, isLoggedIn: true })
  useAppStore.setState({ islandNoticeAvailable: true, islandNotice: null, islandQueue: [], modalDepth: 0, toasts: [] })
  vi.mocked(getMyMerchantApplication).mockResolvedValue(eligibility)
  vi.mocked(applyMerchant).mockResolvedValue(application)
  vi.mocked(getMe).mockResolvedValue(pendingUser)
})
afterEach(() => vi.restoreAllMocks())

it('uses the confirmed application and refreshes current status when its island action is followed', async () => {
  renderPage()
  await submit()
  await screen.findByRole('heading', { name: '商家申请审核中' })
  await waitFor(() => expect(screen.getByRole('button', { name: '刷新申请状态' })).toBeEnabled())
  expect(applyMerchant).toHaveBeenCalledWith(expect.objectContaining({ name: '提交的商家名' }))
  const notice = useAppStore.getState().islandNotice!
  expect(notice.title).toBe('入驻申请已提交，待审核')
  expect(notice.subtitle).toBe(application.name)
  expect(notice.groupKey).toBe('merchant-application:7')
  expect(JSON.stringify(notice)).not.toContain('private@example.test')
  vi.mocked(getMe).mockResolvedValue({ ...user, role: 'merchant', merchant: { ...application, status: 'active' } })
  act(() => notice.onAction?.())
  await screen.findByRole('heading', { name: '你已经是商家了' })
  expect(screen.getByTestId('route')).toHaveTextContent('/merchant/apply?view=status')
  expect(getMe).toHaveBeenCalledTimes(2)
  expect(applyMerchant).toHaveBeenCalledOnce()
})

it('keeps successful submission if account refresh fails and retries only the read', async () => {
  vi.mocked(getMe).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(pendingUser)
  renderPage()
  await submit()
  expect(await screen.findByRole('alert')).toHaveTextContent('暂时无法刷新申请状态')
  expect(screen.getByRole('heading', { name: '商家申请审核中' })).toBeVisible()
  expect(useAuthStore.getState().user?.merchant?.id).toBe(7)
  expect(useAppStore.getState().islandNotice?.title).toContain('已提交')
  expect(screen.queryByRole('button', { name: '提交入驻申请' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '刷新申请状态' }))
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  expect(getMe).toHaveBeenCalledTimes(2)
  expect(applyMerchant).toHaveBeenCalledOnce()
})

it('blocks repeated submission and preserves failed input for retry', async () => {
  const request = deferred<Merchant>()
  vi.mocked(applyMerchant).mockReturnValueOnce(request.promise)
  renderPage()
  await submit()
  const form = screen.getByLabelText(/商家名称/).closest('form')!
  fireEvent.submit(form)
  expect(applyMerchant).toHaveBeenCalledOnce()
  expect(useAppStore.getState().islandNotice).toBeNull()
  await act(async () => request.reject(new Error('offline')))
  expect(screen.getByRole('alert')).toHaveTextContent('入驻申请失败')
  expect(screen.getByLabelText('联系邮箱')).toHaveValue('private@example.test')
  expect(getMe).not.toHaveBeenCalled()
  fireEvent.submit(form)
  await screen.findByRole('heading', { name: '商家申请审核中' })
  expect(applyMerchant).toHaveBeenCalledTimes(2)
})

it('drops a late application after session replacement and resets the form', async () => {
  const request = deferred<Merchant>()
  vi.mocked(applyMerchant).mockReturnValue(request.promise)
  renderPage()
  await submit()
  act(() => useAuthStore.setState({ authEpoch: 2 }))
  expect(await screen.findByLabelText(/商家名称/)).toHaveValue('')
  await act(async () => request.resolve(application))
  expect(getMe).not.toHaveBeenCalled()
  expect(useAuthStore.getState().user?.merchant).toBeNull()
  expect(useAppStore.getState().islandNotice).toBeNull()
})

it('ignores an old status response after a session change', async () => {
  const request = deferred<AuthUser>()
  vi.mocked(getMe).mockReturnValueOnce(request.promise)
  renderPage()
  await submit()
  await screen.findByRole('heading', { name: '商家申请审核中' })
  act(() => useAuthStore.setState({ authEpoch: 2, user }))
  await act(async () => request.resolve(pendingUser))
  expect(useAuthStore.getState().user?.merchant).toBeNull()
  expect(await screen.findByLabelText(/商家名称/)).toHaveValue('')
})

it.each(['desktop', 'without-island'])('preserves inline success on %s', async mode => {
  if (mode === 'desktop') vi.mocked(window.matchMedia).mockReturnValue({ matches: false } as MediaQueryList)
  else useAppStore.setState({ islandNoticeAvailable: false })
  renderPage()
  await submit()
  await screen.findByRole('heading', { name: '商家申请审核中' })
  expect(useAppStore.getState().islandNotice).toBeNull()
  expect(useAppStore.getState().toasts).toHaveLength(0)
})

it('shows a rejected application without offering an unsupported repeat registration', () => {
  useAuthStore.setState({ user: { ...pendingUser, merchant: { ...application, status: 'rejected' } } })
  renderPage()
  expect(screen.getByRole('heading', { name: '商家申请未通过' })).toBeVisible()
  expect(screen.queryByRole('button', { name: '提交入驻申请' })).toBeNull()
  expect(applyMerchant).not.toHaveBeenCalled()
})

it('does not announce an unconfirmed response as a successful application', async () => {
  vi.mocked(applyMerchant).mockResolvedValue({ ...application, userId: 99 })
  vi.mocked(getMe).mockResolvedValue(user)
  renderPage()
  await submit()
  expect(await screen.findByRole('alert')).toHaveTextContent('申请结果待确认')
  expect(useAppStore.getState().islandNotice).toBeNull()
})


it('does not offer an application or call the application API for an administrator', () => {
  useAuthStore.setState({ user: { ...user, role: 'admin' } })
  renderPage()
  expect(screen.getByText('平台管理员不能申请成为商家。')).toBeVisible()
  expect(screen.queryByLabelText(/商家名称/)).toBeNull()
  expect(getMyMerchantApplication).not.toHaveBeenCalled()
})

it('shows the server staff blocker, and checks again only when requested', async () => {
  vi.mocked(getMyMerchantApplication).mockResolvedValueOnce({
    ...eligibility, allowedActions: [], blockers: [{
      code: 'MERCHANT_APPLICATION_STAFF_ACTIVE', message: '你仍是店铺在职客服，请先退出当前店铺的客服团队。',
    }],
  }).mockResolvedValue(eligibility)
  renderPage()
  expect(await screen.findByRole('link', { name: '前往客服工作台' })).toHaveAttribute('href', '/merchant-support')
  expect(screen.queryByLabelText(/商家名称/)).toBeNull()
  expect(applyMerchant).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '重新检查资格' }))
  expect(await screen.findByLabelText(/商家名称/)).toBeVisible()
})

it('keeps the form closed if live eligibility is temporarily unavailable', async () => {
  vi.mocked(getMyMerchantApplication).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(eligibility)
  renderPage()
  expect(await screen.findByText('暂时无法确认入驻资格')).toBeVisible()
  expect(screen.queryByLabelText(/商家名称/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  expect(await screen.findByLabelText(/商家名称/)).toBeVisible()
})

it('discards the pre-submit empty eligibility snapshot for governance-v1 users and shows real pending/rejected status', async () => {
  const govUser: AuthUser = { ...user, merchantStatus: null, merchantCapabilities: [] }
  const govPending: GVMerchantApplication = {
    merchantId: 7,
    status: 'pending',
    lifecycleVersion: 1,
    applicationVersion: 1,
    currentApplication: {
      id: 1,
      version: 1,
      name: '提交的商家名',
      description: '',
      contactEmail: 'private@example.test',
      contactPhone: '',
      submittedAt: '2026-12-16T00:00:00.000Z',
    },
    history: [{ id: 1, action: 'submit', fromStatus: null, toStatus: 'pending', reasonCode: 'submitted', note: '', actorUserId: 1, versionAfter: 1, createdAt: '2026-12-16T00:00:00.000Z' }],
    merchantCapabilities: ['application.read', 'history.read'],
    allowedActions: [],
    blockers: [],
  }
  const govRejected: GVMerchantApplication = {
    ...govPending,
    status: 'rejected',
    lifecycleVersion: 2,
    history: [
      ...govPending.history,
      { id: 2, action: 'reject', fromStatus: 'pending', toStatus: 'rejected', reasonCode: 'incomplete', note: '请补充联系方式', actorUserId: 9, versionAfter: 2, createdAt: '2026-12-16T00:05:00.000Z' },
    ],
    merchantCapabilities: ['application.read', 'application.resubmit', 'history.read'],
    allowedActions: ['resubmit'],
  }

  useAuthStore.setState({ user: govUser })
  const refreshDeferred = deferred<AuthUser>()
  vi.mocked(getMe).mockReturnValueOnce(refreshDeferred.promise)
  vi.mocked(getMyMerchantApplication)
    .mockResolvedValueOnce(eligibility)
    .mockResolvedValueOnce(govPending)
    .mockResolvedValueOnce(govRejected)

  renderPage()
  await submit()

  // Post-submit status must load fresh application details rather than reusing pre-submit `{ status: null }`.
  expect(await screen.findByText(/第 1 版资料/)).toBeVisible()
  expect(screen.getByTestId('merchant-application-status')).toHaveAttribute('data-status', 'pending')
  expect(getMyMerchantApplication).toHaveBeenCalledTimes(2)

  // If /auth/me resolves with a newer rejected status, status view reloads and shows rejection + resubmit.
  await act(async () => {
    refreshDeferred.resolve({
      ...govUser,
      merchantStatus: 'rejected',
      merchantCapabilities: ['application.read', 'application.resubmit', 'history.read'],
      merchant: { ...application, status: 'rejected' },
    })
  })
  expect(await screen.findByTestId('merchant-rejection')).toHaveTextContent('请补充联系方式')
  expect(screen.getByTestId('merchant-application-status')).toHaveAttribute('data-status', 'rejected')
  expect(screen.getByTestId('merchant-resubmit-start')).toBeVisible()
})

it('surfaces /auth/me sync failure and recovery on governance-v1 first submission', async () => {
  const govUser: AuthUser = { ...user, merchantStatus: null, merchantCapabilities: [] }
  const govPending: GVMerchantApplication = {
    merchantId: 7,
    status: 'pending',
    lifecycleVersion: 1,
    applicationVersion: 1,
    currentApplication: {
      id: 1,
      version: 1,
      name: '提交的商家名',
      description: '',
      contactEmail: 'private@example.test',
      contactPhone: '',
      submittedAt: '2026-12-16T00:00:00.000Z',
    },
    history: [],
    merchantCapabilities: ['application.read', 'history.read'],
    allowedActions: [],
    blockers: [],
  }
  useAuthStore.setState({ user: govUser })
  vi.mocked(getMyMerchantApplication).mockResolvedValueOnce(eligibility).mockResolvedValue(govPending)
  vi.mocked(getMe).mockRejectedValueOnce(new Error('offline')).mockResolvedValue({
    ...govUser,
    merchantStatus: 'pending',
    merchantCapabilities: ['application.read', 'history.read'],
    merchant: application,
  })

  renderPage()
  await submit()

  expect(await screen.findByTestId('merchant-application-status')).toHaveAttribute('data-status', 'pending')
  expect(await screen.findByText('账号状态待同步')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  await waitFor(() => expect(screen.queryByText('账号状态待同步')).toBeNull())
})

it('lets blocked active staff leave the shop directly from the apply page and unlocks the form', async () => {
  const staffUser: AuthUser = {
    ...user,
    merchantCapabilities: [],
    merchantStaff: { merchantId: 99, merchantName: '封禁店主小店' },
  }
  useAuthStore.setState({ user: staffUser })
  vi.mocked(leaveShop).mockResolvedValueOnce(undefined)
  vi.mocked(getMe).mockResolvedValueOnce({ ...staffUser, merchantStaff: null })
  vi.mocked(getMyMerchantApplication)
    .mockResolvedValueOnce({
      ...eligibility,
      allowedActions: [],
      blockers: [{ code: 'MERCHANT_APPLICATION_STAFF_ACTIVE', message: '你仍是店铺在职客服，请先退出当前店铺的客服团队。' }],
    })
    .mockResolvedValueOnce(eligibility)

  renderPage()
  fireEvent.click(await screen.findByRole('button', { name: '退出当前店铺客服团队' }))
  fireEvent.click(await screen.findByRole('button', { name: '确认退出' }))

  expect(await screen.findByLabelText(/商家名称/)).toBeVisible()
  expect(leaveShop).toHaveBeenCalledOnce()
  expect(useAuthStore.getState().user?.merchantStaff).toBeNull()
})
