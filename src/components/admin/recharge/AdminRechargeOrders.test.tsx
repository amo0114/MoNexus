import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { getAdminRechargeOrder, type AdminRechargeOrder } from '../../../api/adminRecharge'

const { listAdminRechargeOrders } = vi.hoisted(() => ({
  listAdminRechargeOrders: vi.fn(),
}))

vi.mock('../../../api/adminRecharge', () => ({
  listAdminRechargeOrders,
  getAdminRechargeOrder: vi.fn(),
  adminReconcileRechargeOrder: vi.fn(),
  adminRequestRechargeRefund: vi.fn(),
}))

import AdminRechargeOrders from './AdminRechargeOrders'
import { signInAdminWithPermissions } from '../../../test/adminAccess'

// Panels render standalone here; in the app AdminPage mounts them only after access settles.
beforeEach(() => signInAdminWithPermissions())

function order(overrides: Partial<AdminRechargeOrder> = {}): AdminRechargeOrder {
  return {
    orderId: '11111111-1111-4111-8111-111111111111',
    userId: 3,
    status: 'credited',
    currency: 'CNY',
    amountMinor: '1000',
    payableAmountMinor: '1000',
    totalPoints: '1000',
    provider: 'simulator',
    paymentMethod: 'card',
    adminSandbox: false,
    paidAt: '2026-08-20T00:00:00.000Z',
    creditedAt: '2026-08-20T00:00:01.000Z',
    cancelledAt: null,
    createdAt: '2026-08-20T00:00:00.000Z',
    updatedAt: '2026-08-20T00:00:02.000Z',
    creditId: 'credit-1',
    refundId: null,
    refundStatus: null,
    supportsRefunds: true,
    ...overrides,
  }
}

describe('AdminRechargeOrders refund gate', () => {
  beforeEach(() => {
    listAdminRechargeOrders.mockReset()
  })

  it('shows refund only when the provider supports refunds', async () => {
    listAdminRechargeOrders.mockResolvedValue({
      page: 1,
      pageSize: 20,
      total: 1,
      items: [order()],
    })
    render(<AdminRechargeOrders />)
    expect(await screen.findByRole('button', { name: '退款' })).toBeInTheDocument()
  })

  it('shows VMQFox on admin channel labels', async () => {
    listAdminRechargeOrders.mockResolvedValue({
      page: 1,
      pageSize: 20,
      total: 1,
      items: [order({ provider: 'vmqfox', paymentMethod: 'wechat', supportsRefunds: false })],
    })
    render(<AdminRechargeOrders />)
    expect(await screen.findByText('微信支付（VMQFox）')).toBeInTheDocument()
  })

  it('hides refund when supportsRefunds is false', async () => {
    listAdminRechargeOrders.mockResolvedValue({
      page: 1,
      pageSize: 20,
      total: 1,
      items: [order({ supportsRefunds: false })],
    })
    render(<AdminRechargeOrders />)
    expect(await screen.findByText('积分已入账')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '退款' })).not.toBeInTheDocument()
  })

  it('shows a credited successor and can open its detail', async () => {
    const source = order({ provider: 'vmqfox', paymentMethod: 'wechat', status: 'reconcile_required' })
    const successorId = '33333333-3333-4333-8333-333333333333'
    listAdminRechargeOrders.mockResolvedValue({ page: 1, pageSize: 20, total: 1, items: [source] })
    vi.mocked(getAdminRechargeOrder).mockResolvedValueOnce({
      ...source,
      paymentIntent: null,
      creditTask: null,
      disputes: [],
      switchTo: { id: successorId, status: 'credited', provider: 'stripe', paymentMethod: 'wechat_pay',
        paidAt: '2026-12-01T04:10:00Z', creditedAt: '2026-12-01T04:10:01Z', creditId: 'credit-1' },
    }).mockResolvedValueOnce({
      ...order({ orderId: successorId, provider: 'stripe', paymentMethod: 'wechat_pay' }),
      paymentIntent: null, creditTask: null, disputes: [],
    })
    render(<AdminRechargeOrders />)
    fireEvent.click(await screen.findByRole('button', { name: '11111111…' }))
    expect(await screen.findByText('后继订单')).toBeVisible()
    expect(screen.getByText(/入账 .*12:10:01/)).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: successorId }))
    await waitFor(() => expect(screen.queryByRole('button', { name: successorId })).not.toBeInTheDocument())
    expect(screen.getByText(successorId)).toBeVisible()
    expect(getAdminRechargeOrder).toHaveBeenLastCalledWith(successorId)
  })

  it('displays correct points label for credited vs refunded status in detail view', async () => {
    const refundedOrder = order({
      orderId: '22222222-2222-4222-8222-222222222222',
      status: 'refunded',
    })
    listAdminRechargeOrders.mockResolvedValue({
      page: 1,
      pageSize: 20,
      total: 1,
      items: [refundedOrder],
    })
    vi.mocked(getAdminRechargeOrder).mockResolvedValue({
      ...refundedOrder,
      order: refundedOrder,
      paymentIntent: null,
      refundRecords: [],
      reconciliationRuns: [],
    })

    render(<AdminRechargeOrders />)
    const detailBtn = await screen.findByRole('button', { name: '22222222…' })
    fireEvent.click(detailBtn)

    await waitFor(() => {
      expect(screen.getByText('原充值积分')).toBeInTheDocument()
    })
  })
})
