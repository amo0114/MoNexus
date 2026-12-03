import { act, fireEvent, render as rtlRender, screen, waitFor } from '@testing-library/react'
import { useState, type ReactElement } from 'react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CheckoutPreview } from '../api/orders'
import type { UserOrderDetail } from '../types/order'
import { useAuthStore } from '../stores/authStore'
import { useAppStore } from '../stores/appStore'

const { createOrder, getCheckoutPreview, renewOrder, disputeOrder, closeOrder, cancelOrder, fileOverdueComplaint, answerRemedy } = vi.hoisted(() => ({
  createOrder: vi.fn(),
  getCheckoutPreview: vi.fn(),
  renewOrder: vi.fn(),
  disputeOrder: vi.fn(),
  closeOrder: vi.fn(),
  cancelOrder: vi.fn(),
  fileOverdueComplaint: vi.fn(),
  answerRemedy: vi.fn(),
}))

vi.mock('./purchaseConfirmArm', () => ({ CONFIRM_ARM_MS: 0 }))
vi.mock('../api/orders', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/orders')>()
  return {
    ...actual,
    createOrder,
    getCheckoutPreview,
    renewOrder,
    disputeOrder,
    closeOrder,
    cancelOrder,
    fileOverdueComplaint,
    answerRemedy,
    getOrderAttentionCount: vi.fn().mockResolvedValue(0),
    getOrderDetail: vi.fn(),
  }
})

import OrderDetailModal from './OrderDetailModal'

const render = (ui: ReactElement) => rtlRender(<MemoryRouter>{ui}</MemoryRouter>)
afterEach(() => vi.restoreAllMocks())

const ORDER: UserOrderDetail = {
  id: 50,
  price: 100,
  status: 'delivered',
  deliveryMode: 'instant_inventory',
  createdAt: '2026-09-01T00:00:00.000Z',
  merchant: null,
  product: {
    id: 42,
    name: '订阅商品',
    type: '网络节点',
    icon: 'box',
    imageUrl: null,
    deliveryMode: 'instant_inventory',
  },
  delivery: {
    status: 'delivered',
    content: 'secret-credentials-token',
    expiresAt: '2026-10-01T00:00:00.000Z',
    expired: false,
  },
  timeline: [],
}

function preview(overrides: Partial<CheckoutPreview> = {}): CheckoutPreview {
  return {
    productId: 42,
    productName: '订阅商品',
    offerId: 11,
    offerName: '月卡',
    price: 100,
    deliveryMode: 'instant_inventory',
    chargeType: 'debit',
    balanceBefore: 500,
    balanceAfter: 400,
    sufficient: true,
    purchasable: true,
    purchaseForm: [],
    purchaseFormVersion: 'pf-v1',
    checkoutVersion: 'co-v1',
    requiresVerification: false,
    autoProvision: false,
    productContentVersion: 4,
    assuranceGrantId: null,
    ...overrides,
  }
}

describe('OrderDetailModal', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    disputeOrder.mockReset().mockResolvedValue(undefined)
    closeOrder.mockReset().mockResolvedValue(undefined)
    useAppStore.setState({ toasts: [], feedbackQueue: [], islandNotice: null, islandQueue: [], islandNoticeAvailable: false, modalDepth: 0 })
    useAuthStore.setState({
      user: {
        id: 1,
        email: 'buyer@test.local',
        role: 'user',
        status: 'active',
        points: 500,
        merchant: null,
      },
      accessToken: `e30.${btoa(JSON.stringify({ userId: 1, sid: 'renewal-test' }))}.sig`,
      isLoggedIn: true,
    })
    renewOrder.mockResolvedValue({
      productId: 42,
      offerId: 11,
      offerName: '月卡',
      price: 100,
      validityDays: 30,
      currentExpiresAt: '2026-10-01T00:00:00.000Z',
    })
    getCheckoutPreview.mockResolvedValue(preview())
    createOrder.mockResolvedValue({
      orderId: 88,
      productName: '订阅商品',
      price: 100,
      status: 'delivered',
      deliveryMode: 'instant_inventory',
      balanceAfter: 400,
      merchantId: null,
      merchantName: null,
    })
  })

  describe('renewal term fields', () => {
    it('sends expectedProductContentVersion and expectedAssuranceGrantId from the confirmed renewal preview, including null grant id', async () => {
      render(<OrderDetailModal order={ORDER} onClose={vi.fn()} />)

      fireEvent.click(screen.getByTestId('order-renew-button'))
      await screen.findByTestId('purchase-modal')
      await screen.findByTestId('preview-price')
      fireEvent.click(screen.getByRole('button', { name: '确认支付' }))

      await waitFor(() => expect(createOrder).toHaveBeenCalledTimes(1))
      expect(createOrder).toHaveBeenCalledWith(42, expect.objectContaining({
        expectedPrice: 100,
        offerId: 11,
        renewalOfOrderId: 50,
        expectedPurchaseFormVersion: 'pf-v1',
        expectedCheckoutVersion: 'co-v1',
        expectedProductContentVersion: 4,
        expectedAssuranceGrantId: null,
      }))
      const options = createOrder.mock.calls[0][1]
      expect(Object.prototype.hasOwnProperty.call(options, 'expectedAssuranceGrantId')).toBe(true)
      expect(await screen.findByTestId('success-modal-title')).toHaveTextContent('续费成功')
    })
  })

  describe('mobile renewal island', () => {
    beforeEach(() => {
      vi.spyOn(window, 'matchMedia').mockImplementation((media) => ({ matches: media.includes('not all and (min-width: 768px)'), media, addEventListener() {}, removeEventListener() {} }) as MediaQueryList)
      useAppStore.setState({ islandNoticeAvailable: true })
    })

    async function submit() {
      fireEvent.click(screen.getByTestId('order-renew-button'))
      await screen.findByTestId('preview-price')
      fireEvent.click(screen.getByRole('button', { name: '确认支付' }))
      await waitFor(() => expect(createOrder).toHaveBeenCalledOnce())
    }

    it('hides both overlays during submission, then opens the NEW order from the result', async () => {
      let resolve!: (data: unknown) => void
      createOrder.mockImplementation(() => new Promise((r) => { resolve = r }))
      function Host() {
        const [open, setOpen] = useState(true)
        const location = useLocation()
        return <>{open && <OrderDetailModal order={ORDER} onClose={() => setOpen(false)} />}<span data-testid="destination">{location.pathname}{location.search}</span></>
      }
      render(<Host />)
      await submit()
      await waitFor(() => expect(useAppStore.getState().modalDepth).toBe(0))
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(useAppStore.getState().islandNotice?.kind).toBe('order_processing')
      await act(async () => resolve({ orderId: 88, balanceAfter: 400, provisionPending: true }))
      expect(useAppStore.getState().islandNotice?.title).toBe('续费订单已创建，开通中')
      expect(screen.queryByRole('dialog')).toBeNull()
      act(() => useAppStore.getState().islandNotice?.onAction?.())
      expect(screen.getByTestId('destination')).toHaveTextContent('/orders?focus=88')
      expect(useAuthStore.getState().user?.points).toBe(400)
    })

    it('restores checkout after a password failure and never shows a success island', async () => {
      let reject!: (error: unknown) => void
      createOrder.mockImplementation(() => new Promise((_, r) => { reject = r }))
      render(<OrderDetailModal order={ORDER} onClose={vi.fn()} />)
      await submit()
      await waitFor(() => expect(useAppStore.getState().modalDepth).toBe(0))
      await act(async () => reject({ response: { data: { error: { code: 'VERIFICATION_FAILED', message: '密码错误' } } } }))
      await screen.findByTestId('purchase-modal')
      expect(useAppStore.getState().islandNotice).toBeNull()
      expect(useAppStore.getState().feedbackQueue.some((t) => t.type === 'error')).toBe(true)
      expect(screen.getByRole('button', { name: '确认支付' })).toBeEnabled()
    })

    it('ignores the result if the session changes while renewal is pending', async () => {
      let resolve!: (data: unknown) => void
      createOrder.mockImplementation(() => new Promise((r) => { resolve = r }))
      const close = vi.fn()
      render(<OrderDetailModal order={ORDER} onClose={close} />)
      await submit()
      act(() => useAuthStore.setState({ authEpoch: useAuthStore.getState().authEpoch + 1 }))
      await act(async () => resolve({ orderId: 88, balanceAfter: 400 }))
      expect(useAppStore.getState().islandNotice).toBeNull()
      expect(close).not.toHaveBeenCalled()
      expect(useAuthStore.getState().user?.points).toBe(500)
    })
  })

  describe('order action completion feedback', () => {
    beforeEach(() => {
      vi.spyOn(window, 'matchMedia').mockImplementation((media) => ({ matches: media.includes('not all and (min-width: 768px)'), media, addEventListener() {}, removeEventListener() {} }) as MediaQueryList)
      useAppStore.setState({ islandNoticeAvailable: true })
    })

    function confirm(action: 'close' | 'dispute') {
      fireEvent.click(screen.getByTestId(`order-${action}-button`))
      fireEvent.click(screen.getByTestId(action === 'close' ? 'close-order-dialog-confirm' : 'dispute-dialog-confirm'))
    }

    it.each([
      ['instant_inventory', 'delivered', 'close', '已确认收货'],
      ['instant_inventory', 'delivered', 'dispute', '争议已提交'],
      ['manual_service', 'delivered', 'close', '验收已通过'],
      ['manual_service', 'delivered', 'dispute', '验收异议已提交'],
    ] as const)('shows %s/%s/%s completion and reopens the exact order', async (deliveryMode, status, action, title) => {
      const updated = vi.fn()
      function Host() {
        const [open, setOpen] = useState(true)
        const location = useLocation()
        return <>{open && <OrderDetailModal order={{ ...ORDER, deliveryMode, status }} onClose={() => setOpen(false)} onUpdated={updated} />}<span data-testid="destination">{location.pathname}{location.search}</span></>
      }
      render(<Host />)
      confirm(action)
      await waitFor(() => expect(useAppStore.getState().modalDepth).toBe(0))
      expect(action === 'close' ? closeOrder : disputeOrder).toHaveBeenCalledExactlyOnceWith(50)
      expect(updated).toHaveBeenCalledOnce()
      const notice = useAppStore.getState().islandNotice
      expect(notice).toMatchObject({ title, subtitle: '订单 #50 · 订阅商品', actionLabel: '查看订单', groupKey: 'buyer:order:50', priority: 'completion' })
      expect(JSON.stringify(notice)).not.toContain('secret-credentials-token')
      expect(useAppStore.getState().toasts).toHaveLength(0)
      act(() => notice?.onAction?.())
      expect(screen.getByTestId('destination')).toHaveTextContent('/orders?focus=50')
    })

    it('offers no close action while disputed: closing would silently settle to the merchant', () => {
      render(<OrderDetailModal order={{ ...ORDER, deliveryMode: 'manual_service', status: 'disputed', disputeRespondBy: '2026-11-10T08:00:00.000Z' } as UserOrderDetail} onClose={vi.fn()} />)
      expect(screen.queryByTestId('order-close-button')).toBeNull()
      expect(screen.getByTestId('order-stage-card')).toHaveTextContent('争议处理中，等待商家回应')
    })

    it('requires confirmation, waits for success and prevents conflicting actions while pending', async () => {
      let resolve!: () => void
      closeOrder.mockImplementation(() => new Promise<void>((r) => { resolve = r }))
      const close = vi.fn()
      render(<OrderDetailModal order={ORDER} onClose={close} />)
      fireEvent.click(screen.getByTestId('order-close-button'))
      expect(screen.getByTestId('close-order-dialog')).toHaveTextContent('之后不可再发起争议')
      expect(closeOrder).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: '再想想', exact: true }))
      expect(closeOrder).not.toHaveBeenCalled()
      confirm('close')
      expect(screen.getByTestId('order-close-button')).toBeDisabled()
      expect(screen.getByTestId('order-dispute-button')).toBeDisabled()
      fireEvent.click(screen.getByTestId('order-dispute-button'))
      expect(disputeOrder).not.toHaveBeenCalled()
      expect(useAppStore.getState().islandNotice).toBeNull()
      expect(close).not.toHaveBeenCalled()
      await act(async () => resolve())
      expect(closeOrder).toHaveBeenCalledOnce()
      expect(close).toHaveBeenCalledOnce()
      expect(useAppStore.getState().islandNotice?.title).toBe('已确认收货')
    })

    it.each([
      ['cancelled', '订单已取消，积分已退还'],
      ['pending', '取消处理中，等待核对履约结果'],
    ] as const)('cancels an unaccepted order (%s)', async (result, title) => {
      cancelOrder.mockResolvedValueOnce(result)
      const close = vi.fn()
      const pendingOrder = { ...ORDER, status: 'pending', deliveryMode: 'manual_service', holdingPoints: 100, acceptBy: '2026-11-09T08:00:00.000Z' } as UserOrderDetail
      render(<OrderDetailModal order={pendingOrder} onClose={close} />)
      expect(screen.getByTestId('order-accept-deadline')).toHaveTextContent('前开始处理，超时将自动取消并退还积分')
      fireEvent.click(screen.getByTestId('order-cancel-button'))
      fireEvent.click(screen.getByTestId('cancel-order-dialog-confirm'))
      await waitFor(() => expect(close).toHaveBeenCalledOnce())
      expect(cancelOrder).toHaveBeenCalledExactlyOnceWith(50)
      expect(useAppStore.getState().islandNotice?.title).toBe(title)
    })

    it('tells the buyer when a delivered order will be accepted automatically', () => {
      render(<OrderDetailModal order={{ ...ORDER, acceptanceBy: '2026-11-15T08:00:00.000Z' } as UserOrderDetail} onClose={vi.fn()} />)
      expect(screen.getByTestId('order-acceptance-deadline')).toHaveTextContent('逾期将自动完成订单并结算给商家')
    })

    it('lets the buyer complain about an overdue order', async () => {
      fileOverdueComplaint.mockResolvedValueOnce(undefined)
      const close = vi.fn()
      const overdue = { ...ORDER, delivery: null, status: 'processing', deliveryMode: 'manual_service', fulfillmentDeadline: '2026-01-01T00:00:00.000Z' } as UserOrderDetail
      render(<OrderDetailModal order={overdue} onClose={close} />)
      fireEvent.click(screen.getByTestId('order-complain-button'))
      fireEvent.click(screen.getByTestId('complain-dialog-confirm'))
      await waitFor(() => expect(close).toHaveBeenCalledOnce())
      expect(fileOverdueComplaint).toHaveBeenCalledExactlyOnceWith(50)
      expect(useAppStore.getState().islandNotice?.title).toBe('投诉已提交，等待商家回应')
    })

    it.each([
      ['accept_remedy', true, '已接受补救方案'],
      ['reject_remedy', false, '已提交平台裁决'],
    ] as const)('answers a remedy proposal (%s)', async (action, accept, title) => {
      answerRemedy.mockResolvedValueOnce(undefined)
      const close = vi.fn()
      const disputed = {
        ...ORDER, status: 'disputed', remedyNote: '明天补发', remedyProposedAt: '2026-11-08T08:00:00.000Z', remedyRespondBy: '2026-11-10T08:00:00.000Z',
      } as UserOrderDetail
      render(<OrderDetailModal order={disputed} onClose={close} />)
      expect(screen.getByTestId('order-remedy-note')).toHaveTextContent('明天补发')
      fireEvent.click(screen.getByTestId(action === 'accept_remedy' ? 'order-accept-remedy' : 'order-reject-remedy'))
      fireEvent.click(screen.getByTestId(`${action}-dialog-confirm`))
      await waitFor(() => expect(close).toHaveBeenCalledOnce())
      expect(answerRemedy).toHaveBeenCalledExactlyOnceWith(50, accept)
      expect(useAppStore.getState().islandNotice?.title).toBe(title)
    })

    it('R2-13: offers cancellation for legacy pending orders, hiding it while cancellation is requested', () => {
      const legacy = { ...ORDER, status: 'pending', deliveryMode: 'manual_service', holdingPoints: 100, acceptBy: null } as UserOrderDetail
      const { unmount } = render(<OrderDetailModal order={legacy} onClose={vi.fn()} />)
      expect(screen.getByTestId('order-cancel-button')).toBeInTheDocument()
      unmount()
      const requested = { ...legacy, acceptBy: '2026-11-09T08:00:00.000Z', cancelRequestedAt: '2026-11-08T08:00:00.000Z' } as UserOrderDetail
      render(<OrderDetailModal order={requested} onClose={vi.fn()} />)
      expect(screen.queryByTestId('order-cancel-button')).toBeNull()
      expect(screen.getByTestId('order-accept-deadline')).toHaveTextContent('取消处理中')
    })

    it('R2-01: a delivered remedy in processing can immediately return to platform arbitration', async () => {
      fileOverdueComplaint.mockResolvedValue({})
      render(<OrderDetailModal order={{ ...ORDER, status: 'processing', deliveryMode: 'manual_service',
        delivery: { id: 1, status: 'delivered', content: 'previous delivery' }, fulfillmentDeadline: '2099-01-01T00:00:00Z' } as UserOrderDetail} onClose={vi.fn()} />)
      expect(screen.getByTestId('order-complain-button')).toHaveTextContent('申请平台裁决')
      fireEvent.click(screen.getByTestId('order-complain-button'))
      expect(screen.getByText('本单已有交付记录。对补救履约有异议时，可重新提交争议，由平台裁决退款或继续履约。')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('complain-dialog-confirm'))
      await waitFor(() => expect(fileOverdueComplaint).toHaveBeenCalledWith(50))
    })

    it('keeps the order and error visible on failure and permits a confirmed retry', async () => {
      disputeOrder.mockRejectedValueOnce({ response: { data: { error: { message: '当前状态无法发起争议' } } } })
      const close = vi.fn()
      const updated = vi.fn()
      render(<OrderDetailModal order={ORDER} onClose={close} onUpdated={updated} />)
      confirm('dispute')
      await waitFor(() => expect(screen.getByTestId('order-dispute-button')).toBeEnabled())
      expect(close).not.toHaveBeenCalled()
      expect(updated).not.toHaveBeenCalled()
      expect(useAppStore.getState().islandNotice).toBeNull()
      expect(useAppStore.getState().toasts).toEqual([expect.objectContaining({ message: '当前状态无法发起争议', type: 'error' })])
      confirm('dispute')
      await waitFor(() => expect(close).toHaveBeenCalledOnce())
      expect(disputeOrder).toHaveBeenCalledTimes(2)
      expect(useAppStore.getState().islandNotice?.title).toBe('争议已提交')
    })

    it('discards completion from a previous session', async () => {
      let resolve!: () => void
      closeOrder.mockImplementation(() => new Promise<void>((r) => { resolve = r }))
      const close = vi.fn()
      const updated = vi.fn()
      render(<OrderDetailModal order={ORDER} onClose={close} onUpdated={updated} />)
      confirm('close')
      act(() => useAuthStore.setState({ authEpoch: useAuthStore.getState().authEpoch + 1 }))
      await act(async () => resolve())
      expect(close).not.toHaveBeenCalled()
      expect(updated).not.toHaveBeenCalled()
      expect(useAppStore.getState().islandNotice).toBeNull()
      expect(useAppStore.getState().toasts).toHaveLength(0)
    })

    it.each(['desktop', 'unavailable island'])('retains the original completion toast on %s', async (mode) => {
      if (mode === 'desktop') vi.mocked(window.matchMedia).mockImplementation((media) => ({ matches: false, media, addEventListener() {}, removeEventListener() {} }) as MediaQueryList)
      else useAppStore.setState({ islandNoticeAvailable: false })
      function Host() {
        const [open, setOpen] = useState(true)
        return open ? <OrderDetailModal order={ORDER} onClose={() => setOpen(false)} /> : null
      }
      render(<Host />)
      confirm('close')
      await waitFor(() => expect(useAppStore.getState().toasts).toEqual([expect.objectContaining({ message: '操作成功', type: 'success' })]))
      expect(useAppStore.getState().islandNotice).toBeNull()
    })
  })

  describe('real DTO status decoupling and fulfillment views', () => {
    it('disables file download when order is disputed while preserving historical delivery text', () => {
      const disputedOrder: UserOrderDetail = {
        ...ORDER,
        status: 'disputed',
        delivery: {
          status: 'delivered',
          content: 'HISTORICAL_SECRET_KEY',
          file: { fileName: 'software-v1.tar.gz', size: 10240, status: 'uploaded' },
          expiresAt: null,
          expired: false,
        },
      }

      render(<OrderDetailModal order={disputedOrder} onClose={vi.fn()} />)

      // Status badge is disputed
      const statusBadge = screen.getByTestId('order-detail-status')
      expect(statusBadge).toHaveAttribute('data-order-status', 'disputed')

      // File download is disabled
      const downloadBtn = screen.getByTestId('file-delivery-download')
      expect(downloadBtn).toBeDisabled()
      expect(downloadBtn).toHaveTextContent('下载已暂停')
      expect(screen.getByTestId('file-delivery-disputed-notice')).toHaveTextContent('争议处理中，文件下载已暂停')

      // Historical delivered text remains visible
      expect(screen.getByTestId('delivery-text-content')).toHaveTextContent('HISTORICAL_SECRET_KEY')
    })

    it('disables file download and displays refund notice when order is refunded', () => {
      const refundedOrder: UserOrderDetail = {
        ...ORDER,
        status: 'refunded',
        holdingPoints: 100,
        delivery: {
          status: 'delivered',
          content: 'HISTORICAL_KEY',
          file: { fileName: 'package.zip', size: 512, status: 'uploaded' },
          expiresAt: null,
          expired: false,
        },
      }

      render(<OrderDetailModal order={refundedOrder} onClose={vi.fn()} />)

      const statusBadge = screen.getByTestId('order-detail-status')
      expect(statusBadge).toHaveAttribute('data-order-status', 'refunded')

      // Download button disabled
      const downloadBtn = screen.getByTestId('file-delivery-download')
      expect(downloadBtn).toBeDisabled()
      expect(downloadBtn).toHaveTextContent('下载已关闭')
      expect(screen.getByTestId('file-delivery-refunded-notice')).toHaveTextContent('订单已全额退款，文件下载授权已关闭')

      // Holding points refund notice is shown
      expect(screen.getByTestId('order-holding-points')).toHaveTextContent('订单已退款结束。冻结积分已按规则退还')
    })
  })

  describe('real clipboard feedback and copy actions', () => {
    it('copies content on resolved promise and switches to Check icon feedback', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined)
      vi.stubGlobal('navigator', { clipboard: { writeText } })

      render(<OrderDetailModal order={ORDER} onClose={vi.fn()} />)

      const copyBtn = screen.getByTestId('order-detail-copy')
      expect(copyBtn).toBeInTheDocument()
      expect(copyBtn).toHaveTextContent('复制内容')

      fireEvent.click(copyBtn)

      await waitFor(() => {
        expect(writeText).toHaveBeenCalledWith('secret-credentials-token')
      })
      expect(copyBtn).toHaveTextContent('已复制')
      expect(useAppStore.getState().toasts[0]?.message).toBe('发货信息已复制')
    })

    it('shows error toast when clipboard write rejects', async () => {
      const writeText = vi.fn().mockRejectedValue(new Error('Permission denied'))
      vi.stubGlobal('navigator', { clipboard: { writeText } })

      render(<OrderDetailModal order={ORDER} onClose={vi.fn()} />)

      const copyBtn = screen.getByTestId('order-detail-copy')
      fireEvent.click(copyBtn)

      await waitFor(() => {
        expect(writeText).toHaveBeenCalledWith('secret-credentials-token')
      })
      expect(copyBtn).not.toHaveTextContent('已复制')
      expect(useAppStore.getState().toasts[0]?.message).toContain('复制失败，请长按或手动选中文本复制')
    })

    it('does not render bottom copy button when content is empty or masked', () => {
      const maskedOrder: UserOrderDetail = {
        ...ORDER,
        delivery: {
          status: 'delivered',
          content: null,
          contentMasked: true,
          expiresAt: '2026-09-01T00:00:00.000Z',
          expired: true,
        },
      }

      render(<OrderDetailModal order={maskedOrder} onClose={vi.fn()} />)

      // Copy button is omitted per "无有效可复制内容时，不渲染复制操作"
      expect(screen.queryByTestId('order-detail-copy')).not.toBeInTheDocument()
      // Masked placeholder is present
      expect(screen.getByTestId('delivery-masked')).toBeInTheDocument()
    })

    it('distinguishes generic validity from subscription while retaining renewal button for backend precheck adjudication', () => {
      const genericVoucherOrder: UserOrderDetail = {
        id: 51,
        price: 80,
        status: 'delivered',
        deliveryMode: 'instant_inventory',
        createdAt: '2026-09-01T00:00:00.000Z',
        merchant: null,
        product: {
          id: 43,
          name: '月度兑换码卡密',
          type: '卡密激活码',
          icon: 'ticket',
          imageUrl: null,
          deliveryMode: 'instant_inventory',
        },
        delivery: {
          status: 'delivered',
          content: 'CARD-PIN-12345',
          expiresAt: '2026-10-01T00:00:00.000Z',
          expired: false,
        },
        timeline: [],
      }

      render(<OrderDetailModal order={genericVoucherOrder} onClose={vi.fn()} />)

      // Uses generic validity label, not subscription wording
      expect(screen.getByTestId('subscription-expiry')).toHaveTextContent(/^有效期至/)
      expect(screen.queryByText(/订阅有效期/)).not.toBeInTheDocument()

      // Retains renewal entry so backend precheck (expiresAt, status, renewals) adjudicates eligibility
      expect(screen.getByTestId('order-renew-button')).toBeInTheDocument()
    })
  })
})
