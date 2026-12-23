import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import MobilePurchaseBar from './MobilePurchaseBar'
import type { SharedPreSalesEntryController } from '../../../../hooks/usePreSalesEntry'

function makeController(overrides: Partial<SharedPreSalesEntryController> = {}): SharedPreSalesEntryController {
  return {
    entry: {
      available: true,
      merchantId: 7,
      merchantName: '墨缘精选商家',
      serviceHoursText: '每日 09:00-23:00',
      aiEnabled: true,
      aiDisclosureVersion: '1.2',
      requiresLogin: false,
      requiresEmailVerification: false,
      canStart: true,
      existingConversationNo: null,
    },
    status: 'ready',
    loading: false,
    available: true,
    aiEnabled: true,
    resolvedConvNo: null,
    openPreSales: vi.fn(),
    product: { id: 42, name: '测试商品', imageUrl: null, price: 600 },
    ...overrides,
  }
}

const baseProps = {
  favorite: false,
  onToggleFavorite: vi.fn(),
  offers: [{ id: 1, name: '月卡' }],
  activeOffer: { id: 1, name: '月卡' },
  shortfall: 0,
  pointSummary: null,
  price: 600,
  money: (v: number) => `${v} 积分`,
  redeemLabel: '立即兑换',
  purchaseDisabled: false,
  onBuy: vi.fn(),
  onOpenSupport: vi.fn(),
  onChangeOffer: vi.fn(),
  changeOfferRef: { current: null },
}

describe('MobilePurchaseBar Slot-1 customer service entry & swap guard', () => {
  it('renders fallback support guidance button with data-pdp-support when pre-sales is unavailable', () => {
    const unavailable = makeController({ available: false, entry: null, aiEnabled: false })
    render(<MobilePurchaseBar {...baseProps} preSalesEntry={unavailable} />)

    const supportBtn = screen.getByRole('button', { name: '客服与售后指引' })
    expect(supportBtn).toHaveAttribute('data-pdp-support', '')
    expect(screen.queryByTestId('presales-entry-button')).toBeNull()
  })

  it('upgrades Slot-1 to customer service without data-pdp-support when pre-sales is available', () => {
    const ctrl = makeController()
    render(<MobilePurchaseBar {...baseProps} preSalesEntry={ctrl} />)

    const csBtn = screen.getByTestId('presales-entry-button')
    expect(csBtn).toHaveAttribute('aria-label', '客服，售前咨询')
    expect(csBtn).not.toHaveAttribute('data-pdp-support')
    expect(csBtn).toHaveTextContent('客服')
    expect(csBtn).toHaveTextContent('AI')

    fireEvent.click(csBtn)
    expect(ctrl.openPreSales).toHaveBeenCalledTimes(1)
  })

  it('defers swapping Slot-1 while focused, pointer-pressed, or while supportModalOpen is true', () => {
    const unavailable = makeController({ available: false, entry: null, aiEnabled: false })
    const available = makeController()

    const { rerender } = render(
      <MobilePurchaseBar {...baseProps} preSalesEntry={unavailable} supportModalOpen={false} />,
    )

    const supportBtn = screen.getByRole('button', { name: '客服与售后指引' })
    // User focuses Slot-1 before entry probe resolves.
    fireEvent.focus(supportBtn)
    rerender(<MobilePurchaseBar {...baseProps} preSalesEntry={available} supportModalOpen={false} />)
    expect(screen.getByRole('button', { name: '客服与售后指引' })).toBeInTheDocument()
    expect(screen.queryByTestId('presales-entry-button')).toBeNull()

    // Even after blur, if the support modal is open, keep Slot-1 stable until modal closes.
    rerender(<MobilePurchaseBar {...baseProps} preSalesEntry={available} supportModalOpen={true} />)
    fireEvent.blur(supportBtn)
    expect(screen.queryByTestId('presales-entry-button')).toBeNull()

    // Once modal closes and interaction ends, Slot-1 cleanly upgrades.
    rerender(<MobilePurchaseBar {...baseProps} preSalesEntry={available} supportModalOpen={false} />)
    expect(screen.getByTestId('presales-entry-button')).toBeInTheDocument()
  })

  it('P1-05: freezes Slot-1 action across touch pointerdown -> pointerup -> click without focus, and recovers when released outside', () => {
    vi.useFakeTimers()
    try {
      const onOpenSupport = vi.fn()
      const openPreSales = vi.fn()
      const unavailable = makeController({ available: false, entry: null, aiEnabled: false, openPreSales })
      const available = makeController({ openPreSales })

      const { rerender } = render(
        <MobilePurchaseBar {...baseProps} onOpenSupport={onOpenSupport} preSalesEntry={unavailable} supportModalOpen={false} />,
      )

      const supportBtn = screen.getByRole('button', { name: '客服与售后指引' })
      // Touch tap WITHOUT focus: pointerdown -> probe becomes available -> pointerup -> click.
      fireEvent.pointerDown(supportBtn)
      rerender(
        <MobilePurchaseBar {...baseProps} onOpenSupport={onOpenSupport} preSalesEntry={available} supportModalOpen={false} />,
      )
      fireEvent.pointerUp(window)
      // Must STILL stay support button until click finishes!
      expect(screen.getByRole('button', { name: '客服与售后指引' })).toBeInTheDocument()
      expect(screen.queryByTestId('presales-entry-button')).toBeNull()

      fireEvent.click(supportBtn)
      expect(onOpenSupport).toHaveBeenCalledTimes(1)
      expect(openPreSales).not.toHaveBeenCalled()

      // Immediately after click finishes, Slot-1 cleanly upgrades to 客服.
      expect(screen.getByTestId('presales-entry-button')).toBeInTheDocument()

      // Second scenario: pointerdown on supportBtn, drag outside & release on window without click -> recovers cleanly!
      rerender(
        <MobilePurchaseBar {...baseProps} onOpenSupport={onOpenSupport} preSalesEntry={unavailable} supportModalOpen={false} />,
      )
      const supportBtn2 = screen.getByRole('button', { name: '客服与售后指引' })
      fireEvent.pointerDown(supportBtn2)
      rerender(
        <MobilePurchaseBar {...baseProps} onOpenSupport={onOpenSupport} preSalesEntry={available} supportModalOpen={false} />,
      )
      fireEvent.pointerUp(window)
      act(() => {
        vi.runAllTimers()
      })
      expect(screen.getByTestId('presales-entry-button')).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('renders a neutral fixed-width skeleton while probing and transitions directly to 客服 AI without flashing 售后指引', () => {
    const loadingCtrl = makeController({
      entry: null,
      status: 'loading',
      loading: true,
      available: false,
      aiEnabled: false,
    })
    const availableCtrl = makeController()

    const { rerender } = render(
      <MobilePurchaseBar {...baseProps} preSalesEntry={loadingCtrl} supportModalOpen={false} />,
    )

    // Neutral placeholder during probe: NEVER shows 售后指引 or 客服 prematurely.
    expect(screen.getByTestId('presales-entry-skeleton')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '客服与售后指引' })).toBeNull()
    expect(screen.queryByText(/售后/)).toBeNull()
    expect(screen.queryByTestId('presales-entry-button')).toBeNull()

    // Synchronously transitions directly from skeleton -> 客服 AI with zero intermediate 售后指引 render.
    rerender(
      <MobilePurchaseBar {...baseProps} preSalesEntry={availableCtrl} supportModalOpen={false} />,
    )
    expect(screen.queryByTestId('presales-entry-skeleton')).toBeNull()
    expect(screen.queryByRole('button', { name: '客服与售后指引' })).toBeNull()
    const csBtn = screen.getByTestId('presales-entry-button')
    expect(csBtn).toHaveTextContent('客服')
    expect(csBtn).toHaveTextContent('AI')
  })

  it('transitions cleanly from loading skeleton to 售后指引 when pre-sales is unavailable', () => {
    const loadingCtrl = makeController({
      entry: null,
      status: 'loading',
      loading: true,
      available: false,
      aiEnabled: false,
    })
    const unavailableCtrl = makeController({
      entry: null,
      status: 'ready',
      loading: false,
      available: false,
      aiEnabled: false,
    })

    const { rerender } = render(
      <MobilePurchaseBar {...baseProps} preSalesEntry={loadingCtrl} supportModalOpen={false} />,
    )
    expect(screen.getByTestId('presales-entry-skeleton')).toBeInTheDocument()

    rerender(
      <MobilePurchaseBar {...baseProps} preSalesEntry={unavailableCtrl} supportModalOpen={false} />,
    )
    expect(screen.queryByTestId('presales-entry-skeleton')).toBeNull()
    expect(screen.getByRole('button', { name: '客服与售后指引' })).toBeInTheDocument()
  })

  it('P1-05: locks settled Slot-1 when support modal opens from mid-page trigger without focusing Slot-1, while keeping loading skeleton unfrozen', () => {
    const unavailable = makeController({ entry: null, status: 'ready', loading: false, available: false, aiEnabled: false })
    const available = makeController()

    const { rerender } = render(
      <MobilePurchaseBar {...baseProps} preSalesEntry={unavailable} supportModalOpen={false} />,
    )
    expect(screen.getByRole('button', { name: '客服与售后指引' })).toBeInTheDocument()

    // Mid-page support trigger opens modal without focusing or pressing Slot-1.
    rerender(
      <MobilePurchaseBar {...baseProps} preSalesEntry={unavailable} supportModalOpen={true} />,
    )
    // Entry flips to available while support modal is still open -> Slot-1 stays locked on 售后指引!
    rerender(
      <MobilePurchaseBar {...baseProps} preSalesEntry={available} supportModalOpen={true} />,
    )
    expect(screen.getByRole('button', { name: '客服与售后指引' })).toBeInTheDocument()
    expect(screen.queryByTestId('presales-entry-button')).toBeNull()

    // Once modal closes, Slot-1 cleanly upgrades to 客服 AI.
    rerender(
      <MobilePurchaseBar {...baseProps} preSalesEntry={available} supportModalOpen={false} />,
    )
    expect(screen.getByTestId('presales-entry-button')).toBeInTheDocument()

    // Independent case: modal opens while initial entry is still loading skeleton -> settles straight to 客服 AI!
    const loadingCtrl = makeController({ entry: null, status: 'loading', loading: true, available: false, aiEnabled: false })
    rerender(
      <MobilePurchaseBar {...baseProps} preSalesEntry={loadingCtrl} supportModalOpen={false} />,
    )
    rerender(
      <MobilePurchaseBar {...baseProps} preSalesEntry={loadingCtrl} supportModalOpen={true} />,
    )
    expect(screen.getByTestId('presales-entry-skeleton')).toBeInTheDocument()
    rerender(
      <MobilePurchaseBar {...baseProps} preSalesEntry={available} supportModalOpen={true} />,
    )
    expect(screen.queryByTestId('presales-entry-skeleton')).toBeNull()
    expect(screen.getByTestId('presales-entry-button')).toBeInTheDocument()
  })

  it('R2-05: keeps settled presales Slot-1 visually frozen and disabled during temporary loading while support modal is open', () => {
    const openPreSales = vi.fn()
    const onOpenSupport = vi.fn()
    const available = makeController({ openPreSales })
    const reprobing = makeController({
      entry: null,
      status: 'loading',
      loading: true,
      available: false,
      aiEnabled: false,
      openPreSales,
    })

    const { rerender } = render(
      <MobilePurchaseBar
        {...baseProps}
        onOpenSupport={onOpenSupport}
        preSalesEntry={available}
        supportModalOpen={false}
      />,
    )
    expect(screen.getByTestId('presales-entry-button')).toBeEnabled()

    // Mid-page button opens support modal while settled on presales.
    rerender(
      <MobilePurchaseBar
        {...baseProps}
        onOpenSupport={onOpenSupport}
        preSalesEntry={available}
        supportModalOpen={true}
      />,
    )
    // Controller enters temporary loading re-probe while modal is still open -> stays presales visually (disabled, no skeleton flash!).
    rerender(
      <MobilePurchaseBar
        {...baseProps}
        onOpenSupport={onOpenSupport}
        preSalesEntry={reprobing}
        supportModalOpen={true}
      />,
    )
    expect(screen.queryByTestId('presales-entry-skeleton')).toBeNull()
    const frozenBtn = screen.getByTestId('presales-entry-button')
    expect(frozenBtn).toBeDisabled()
    expect(frozenBtn).toHaveTextContent('客服')
    expect(frozenBtn).toHaveTextContent('AI')
    fireEvent.click(frozenBtn)
    expect(openPreSales).not.toHaveBeenCalled()
    expect(onOpenSupport).not.toHaveBeenCalled()

    // Once re-probe finishes available again, button re-enables cleanly.
    rerender(
      <MobilePurchaseBar
        {...baseProps}
        onOpenSupport={onOpenSupport}
        preSalesEntry={available}
        supportModalOpen={false}
      />,
    )
    expect(screen.getByTestId('presales-entry-button')).toBeEnabled()
  })

  it('R3-04: locks first settlement inside an open modal and preserves AI badge when modal open + loading happen on the same render', () => {
    const openPreSales = vi.fn()
    const loadingCtrl = makeController({
      entry: null,
      status: 'loading',
      loading: true,
      available: false,
      aiEnabled: false,
      openPreSales,
    })
    const availableAi = makeController({ aiEnabled: true, openPreSales })

    // Sequence 1: initial loading -> open modal -> settles to presales AI inside modal -> temporary loading again.
    const { rerender, unmount } = render(
      <MobilePurchaseBar {...baseProps} preSalesEntry={loadingCtrl} supportModalOpen={false} />,
    )
    rerender(<MobilePurchaseBar {...baseProps} preSalesEntry={loadingCtrl} supportModalOpen={true} />)
    expect(screen.getByTestId('presales-entry-skeleton')).toBeInTheDocument()

    rerender(<MobilePurchaseBar {...baseProps} preSalesEntry={availableAi} supportModalOpen={true} />)
    expect(screen.getByTestId('presales-entry-button')).toHaveTextContent('AI')

    rerender(<MobilePurchaseBar {...baseProps} preSalesEntry={loadingCtrl} supportModalOpen={true} />)
    expect(screen.queryByTestId('presales-entry-skeleton')).toBeNull()
    const lockedAfterSettle = screen.getByTestId('presales-entry-button')
    expect(lockedAfterSettle).toBeDisabled()
    expect(lockedAfterSettle).toHaveTextContent('AI')
    unmount()

    // Sequence 2: settled presales AI -> modal opens AND loading starts on the EXACT SAME render.
    const view2 = render(
      <MobilePurchaseBar {...baseProps} preSalesEntry={availableAi} supportModalOpen={false} />,
    )
    expect(screen.getByTestId('presales-entry-button')).toHaveTextContent('AI')

    view2.rerender(
      <MobilePurchaseBar {...baseProps} preSalesEntry={loadingCtrl} supportModalOpen={true} />,
    )
    expect(screen.queryByTestId('presales-entry-skeleton')).toBeNull()
    const sameRenderLocked = screen.getByTestId('presales-entry-button')
    expect(sameRenderLocked).toBeDisabled()
    expect(sameRenderLocked).toHaveTextContent('客服')
    expect(sameRenderLocked).toHaveTextContent('AI')

    // Definitively losing eligibility inside the open modal advances to support and never resurrects presales on later loading.
    const unavailable = makeController({
      entry: null,
      status: 'ready',
      loading: false,
      available: false,
      aiEnabled: false,
      openPreSales,
    })
    view2.rerender(
      <MobilePurchaseBar {...baseProps} preSalesEntry={unavailable} supportModalOpen={true} />,
    )
    expect(screen.getByRole('button', { name: '客服与售后指引' })).toBeInTheDocument()
    view2.rerender(
      <MobilePurchaseBar {...baseProps} preSalesEntry={loadingCtrl} supportModalOpen={true} />,
    )
    expect(screen.getByRole('button', { name: '客服与售后指引' })).toBeInTheDocument()
    expect(screen.queryByTestId('presales-entry-button')).toBeNull()
  })
})
