import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import RoleGuard from './RoleGuard'
import AdminAccessGate from './admin/AdminAccessGate'
import { useAuthStore } from '../stores/authStore'
import { useCapabilitiesStore } from '../stores/adminCapabilities'
import { getAdminCapabilities } from '../api/governance'
import { fx, httpError } from '../test/governanceFixtures'
import type { AuthUser } from '../types/merchant'

vi.mock('../api/governance', () => ({ getAdminCapabilities: vi.fn() }))

const baseUser: AuthUser = {
  id: 10,
  email: 'user@example.invalid',
  role: 'user',
  status: '正常',
  points: 0,
  merchant: null,
}

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
  useAuthStore.setState(useAuthStore.getInitialState())
  useCapabilitiesStore.setState({ identity: null, state: { status: 'idle' } })
})

describe('RoleGuard unified status pages and CTAs', () => {
  it('offers merchant application CTA when a regular user opens a merchant route', () => {
    useAuthStore.setState({ user: baseUser, isLoggedIn: true })
    render(
      <MemoryRouter>
        <RoleGuard allowedRoles={['merchant']} requireActiveMerchant merchantCapability="catalog.write">
          <div>secret</div>
        </RoleGuard>
      </MemoryRouter>,
    )

    expect(screen.getByTestId('forbidden-page')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '申请成为商家' })).toHaveAttribute('href', '/merchant/apply')
    expect(screen.getByRole('link', { name: '返回商城' })).toHaveAttribute('href', '/')
  })

  it('offers historical orders CTA for suspended merchants with history.read hitting a write route', () => {
    useAuthStore.setState({
      user: {
        ...baseUser,
        role: 'merchant',
        merchantStatus: 'suspended',
        merchantCapabilities: ['application.read', 'history.read'],
      },
      isLoggedIn: true,
    })
    render(
      <MemoryRouter>
        <RoleGuard allowedRoles={['merchant']} requireActiveMerchant merchantCapability="marketing.write">
          <div>promo</div>
        </RoleGuard>
      </MemoryRouter>,
    )

    expect(screen.getByTestId('forbidden-page')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '查看历史订单' })).toHaveAttribute('href', '/merchant/orders')
    expect(screen.getByRole('link', { name: '返回商城' })).toHaveAttribute('href', '/')
  })

  it('uses danger tone and storefront CTA for banned accounts', () => {
    useAuthStore.setState({
      user: {
        ...baseUser,
        role: 'merchant',
        accountStatus: 'banned',
        merchantCapabilities: [],
      },
      isLoggedIn: true,
    })
    render(
      <MemoryRouter>
        <RoleGuard allowedRoles={['merchant']} requireActiveMerchant merchantCapability="history.read">
          <div>orders</div>
        </RoleGuard>
      </MemoryRouter>,
    )

    expect(screen.getByTestId('forbidden-page')).toHaveAttribute('data-status-tone', 'danger')
    expect(screen.getByRole('link', { name: '返回商城' })).toHaveAttribute('href', '/')
  })

  it('offers application status CTA for pending merchants on legacy backends', () => {
    useAuthStore.setState({
      user: {
        ...baseUser,
        role: 'merchant',
        merchant: { id: 1, name: '店', status: 'pending', commissionRate: '0.1' },
      },
      isLoggedIn: true,
    })
    render(
      <MemoryRouter>
        <RoleGuard allowedRoles={['merchant']} requireActiveMerchant>
          <div>merchant</div>
        </RoleGuard>
      </MemoryRouter>,
    )

    expect(screen.getByText('你的商家入驻申请正在审核中')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '查看入驻进度' })).toHaveAttribute('href', '/merchant/apply')
  })
})

describe('AdminAccessGate states', () => {
  const adminUser: AuthUser = { ...baseUser, id: 1, role: 'admin' }

  it('shows accessible loading status, error retry, and unified ForbiddenPage when denied', async () => {
    useAuthStore.setState({ user: adminUser, sessionId: 's1', authEpoch: 1, isLoggedIn: true })
    vi.mocked(getAdminCapabilities)
      .mockRejectedValueOnce(httpError(500, { error: { message: '权限服务异常' } }))
      .mockResolvedValueOnce(fx.capabilitiesOperator())

    render(
      <MemoryRouter>
        <AdminAccessGate tab="products" action="edit">
          <div>product-editor</div>
        </AdminAccessGate>
      </MemoryRouter>,
    )

    expect(screen.getByRole('status', { name: '正在读取后台权限' })).toBeInTheDocument()

    expect(await screen.findByText('无法读取后台权限')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))

    expect(await screen.findByTestId('forbidden-page')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: '没有该操作的权限' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '返回商城' })).toHaveAttribute('href', '/')
    expect(screen.queryByText('product-editor')).not.toBeInTheDocument()
  })
})
