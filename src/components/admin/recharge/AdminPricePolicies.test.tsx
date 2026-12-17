import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { AdminPricePolicy } from '../../../api/adminRecharge'

const {
  listAdminPricePolicies,
  createAdminPricePolicy,
  activateAdminPricePolicy,
} = vi.hoisted(() => ({
  listAdminPricePolicies: vi.fn(),
  createAdminPricePolicy: vi.fn(),
  activateAdminPricePolicy: vi.fn(),
}))

vi.mock('../../../api/adminRecharge', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api/adminRecharge')>()
  return {
    ...actual,
    listAdminPricePolicies,
    createAdminPricePolicy,
    activateAdminPricePolicy,
  }
})

import AdminPricePolicies from './AdminPricePolicies'
import { RP_CNY_VMQFOX_V1_CREATE_EXAMPLE } from '../../../api/adminRecharge'
import { signInAdminWithPermissions } from '../../../test/adminAccess'

// Panels render standalone here; in the app AdminPage mounts them only after access settles.
beforeEach(() => signInAdminWithPermissions())

function policy(overrides: Partial<AdminPricePolicy> = {}): AdminPricePolicy {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    code: 'rp-cny-vmqfox-v1',
    version: 1,
    currency: 'CNY',
    adminSandbox: false,
    status: 'draft',
    currencyScale: 2,
    pointsNumerator: '1',
    pointsDenominator: '1',
    roundingMode: 'HALF_EVEN',
    minAmountMinor: '100',
    maxAmountMinor: '100000',
    amountStepMinor: '100',
    dailyLimitMinor: '200000',
    monthlyLimitMinor: '1000000',
    limitTimeZone: 'Asia/Shanghai',
    bonusRuleVersion: null,
    suggestedAmounts: RP_CNY_VMQFOX_V1_CREATE_EXAMPLE.suggestedAmounts,
    effectiveAt: '2026-09-01T00:00:00.000Z',
    createdAt: '2026-09-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('AdminPricePolicies', () => {
  beforeEach(() => {
    listAdminPricePolicies.mockReset()
    createAdminPricePolicy.mockReset()
    activateAdminPricePolicy.mockReset()
    listAdminPricePolicies.mockResolvedValue({ page: 1, pageSize: 50, total: 0, items: [] })
  })

  it('lists production policies and creates a draft from the VMQFox example', async () => {
    const created = policy()
    createAdminPricePolicy.mockResolvedValue(created)
    listAdminPricePolicies
      .mockResolvedValueOnce({ page: 1, pageSize: 50, total: 0, items: [] })
      .mockResolvedValueOnce({ page: 1, pageSize: 50, total: 1, items: [created] })
    render(<AdminPricePolicies />)
    expect(await screen.findByTestId('admin-price-policies')).toBeInTheDocument()
    await waitFor(() => expect(listAdminPricePolicies).toHaveBeenCalledWith(expect.objectContaining({ adminSandbox: false })))

    fireEvent.click(screen.getByTestId('admin-price-policy-create'))
    fireEvent.click(screen.getByTestId('admin-price-policy-fill-example'))
    expect(screen.getByTestId('admin-price-policy-rate-preview')).toHaveTextContent('每 1 分人民币兑换 1 积分')
    expect(screen.getByTestId('admin-price-policy-rate-preview')).toHaveTextContent('¥10.00 → 1000 积分')
    fireEvent.click(screen.getByTestId('admin-price-policy-submit'))
    await waitFor(() => expect(createAdminPricePolicy).toHaveBeenCalledWith(expect.objectContaining({
      ...RP_CNY_VMQFOX_V1_CREATE_EXAMPLE,
      adminSandbox: false,
    })))
    expect(await screen.findByTestId('admin-price-policy-row-rp-cny-vmqfox-v1')).toBeInTheDocument()
    expect(screen.getByText('草稿')).toBeInTheDocument()
  })

  it('activates a draft policy after confirmation and views details', async () => {
    const draft = policy()
    listAdminPricePolicies.mockResolvedValue({ page: 1, pageSize: 50, total: 1, items: [draft] })
    activateAdminPricePolicy.mockResolvedValue({ ...draft, status: 'active' })
    render(<AdminPricePolicies />)
    expect(await screen.findByText('每 1 分人民币兑换 1 积分')).toBeInTheDocument()
    expect(screen.getByText('¥10.00 → 1000 积分')).toBeInTheDocument()

    // Test detail dialog
    fireEvent.click(screen.getByTestId('admin-price-policy-detail-rp-cny-vmqfox-v1'))
    expect(await screen.findByText('价格政策详情')).toBeInTheDocument()
    expect(screen.getByText('Asia/Shanghai')).toBeInTheDocument()
    expect(screen.getByText('限额重置基准时区：')).toBeInTheDocument()
    expect(screen.getByText('取最接近的整数；恰好半积分时取偶数')).toBeInTheDocument()
    expect(screen.getByText('保留 2 位小数')).toBeInTheDocument()
    expect(screen.getByText('HALF_EVEN')).toBeInTheDocument()
    expect(screen.getAllByText(/（北京时间）/)).toHaveLength(2)
    fireEvent.click(screen.getByTestId('admin-price-policy-detail-close'))

    fireEvent.click(screen.getByTestId('admin-price-policy-activate-rp-cny-vmqfox-v1'))
    expect(screen.getByText('激活草稿 rp-cny-vmqfox-v1？')).toBeInTheDocument()
    expect(screen.getByText(/每 1 分人民币兑换 1 积分；¥10\.00 → 1000 积分/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '确认激活' }))
    await waitFor(() => expect(activateAdminPricePolicy).toHaveBeenCalledWith(draft.id))
  })

  it('activates a USD draft policy with correct USD currency labels in confirmation copy', async () => {
    const usdDraft = policy({
      id: '33333333-3333-4333-8333-333333333333',
      code: 'rp-usd-standard-v1',
      currency: 'USD',
      pointsNumerator: '3',
      pointsDenominator: '2',
      status: 'draft',
    })
    listAdminPricePolicies.mockResolvedValue({ page: 1, pageSize: 50, total: 1, items: [usdDraft] })
    render(<AdminPricePolicies />)
    expect(await screen.findByText('每 2 美分兑换 3 积分')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('admin-price-policy-activate-rp-usd-standard-v1'))
    expect(screen.getByText('激活草稿 rp-usd-standard-v1？')).toBeInTheDocument()
    expect(screen.getByText(/每 2 美分兑换 3 积分；\$10\.00 → 1500 积分/)).toBeInTheDocument()
  })

  it('does not show the draft activate control on retired policies', async () => {
    const retired = policy({
      id: '22222222-2222-4222-8222-222222222222',
      code: 'rp-cny-old-v1',
      status: 'retired',
    })
    listAdminPricePolicies.mockResolvedValue({
      page: 1,
      pageSize: 50,
      total: 2,
      items: [policy(), retired],
    })
    render(<AdminPricePolicies />)
    expect(await screen.findByTestId('admin-price-policy-activate-rp-cny-vmqfox-v1')).toBeInTheDocument()
    expect(screen.queryByTestId('admin-price-policy-activate-rp-cny-old-v1')).not.toBeInTheDocument()
    expect(screen.getByText('已退役')).toBeInTheDocument()
  })
})
