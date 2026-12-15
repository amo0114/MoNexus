import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CheckoutPreview } from '../api/orders'

const { getCheckoutPreview } = vi.hoisted(() => ({
  getCheckoutPreview: vi.fn(),
}))

const {
  confirmProvisionEmailCode,
  getProvisionEmailStatus,
  sendProvisionEmailCode,
} = vi.hoisted(() => ({
  confirmProvisionEmailCode: vi.fn(),
  getProvisionEmailStatus: vi.fn(),
  sendProvisionEmailCode: vi.fn(),
}))

vi.mock('./purchaseConfirmArm', () => ({ CONFIRM_ARM_MS: 0 }))
vi.mock('../api/orders', () => ({
  getCheckoutPreview,
}))

vi.mock('../api/fakaBridge', () => ({
  confirmProvisionEmailCode,
  getProvisionEmailStatus,
  sendProvisionEmailCode,
}))

import PurchaseModal, { type ConfirmOutcome } from './PurchaseModal'

function preview(overrides: Partial<CheckoutPreview> = {}): CheckoutPreview {
  return {
    productId: 42,
    productName: '条款商品',
    offerId: 7,
    offerName: '默认规格',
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
    productContentVersion: 1,
    assuranceGrantId: null,
    ...overrides,
  }
}

describe('PurchaseModal checkout preview terms', () => {
  it('lets the buyer explicitly recover from a stale URL account without editing the URL', async () => {
    getCheckoutPreview.mockImplementation(async (_product, _offer, query) => {
      if (query?.xboardAccountLinkId === 'stale') throw new Error('套餐账号已失效')
      return preview({ fulfillmentProvider: 'faka_bridge', purchasable: false, xboardPaidReset: { accounts: [{ id: 'owned', maskedEmail: 'o***@panel.test' }],
        selectedAccountLinkId: null, targetVersion: null, eligible: false, blockReason: '请选择套餐账号' } })
    })
    const selection = vi.fn()
    render(<PurchaseModal productId={42} initialPreviewQuery={{ xboardAccountLinkId: 'stale' }} onPreviewQueryChange={selection} onClose={vi.fn()} onConfirm={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: '重新选择账号' }))
    expect(await screen.findByTestId('paid-reset-account')).toHaveValue('')
    expect(selection).toHaveBeenCalledWith({})
    expect(screen.getByRole('button', { name: '确认支付' })).toBeDisabled()
    expect(getCheckoutPreview).toHaveBeenLastCalledWith(42, undefined, {})
  })
  it('selects a stable account, skips OTP, and uses a new intent only when the target changes', async () => {
    const accounts = [{ id: 'a', maskedEmail: 'a***@panel.test' }, { id: 'b', maskedEmail: 'b***@panel.test' }]
    getCheckoutPreview.mockImplementation(async (_product, _offer, query) => {
      const id = query?.xboardAccountLinkId
      return preview({
      fulfillmentProvider: 'faka_bridge', chargeType: 'hold', purchasable: Boolean(id), requiresProvisionEmailProof: false,
      xboardPaidReset: { accounts, selectedAccountLinkId: id ?? null, targetVersion: id ? `${id}-version` : null,
        eligible: Boolean(id), blockReason: id ? null : '请选择套餐账号' },
    })
    })
    const onConfirm = vi.fn().mockResolvedValue('failed'), selection = vi.fn()
    render(<PurchaseModal productId={42} onClose={vi.fn()} onConfirm={onConfirm} onPreviewQueryChange={selection} validityDays={30} />)
    const select = await screen.findByTestId('paid-reset-account')
    expect(screen.getByRole('button', { name: '确认支付' })).toBeDisabled()
    fireEvent.change(select, { target: { value: 'a' } })
    await waitFor(() => expect(screen.getByTestId('paid-reset-account')).toHaveValue('a'))
    fireEvent.click(screen.getByRole('button', { name: '确认支付' }))
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1))
    const firstKey = onConfirm.mock.calls[0][1]
    expect(onConfirm.mock.calls[0][5]).toEqual({ xboardAccountLinkId: 'a', expectedXboardTargetVersion: 'a-version' })
    expect(screen.queryByTestId('provision-email-proof')).not.toBeInTheDocument()
    expect(screen.queryByTestId('preview-validity-days')).not.toBeInTheDocument()
    expect(getProvisionEmailStatus).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '确认支付' }))
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(2))
    expect(onConfirm.mock.calls[1][1]).toBe(firstKey)
    fireEvent.change(screen.getByTestId('paid-reset-account'), { target: { value: 'b' } })
    await waitFor(() => expect(screen.getByTestId('paid-reset-account')).toHaveValue('b'))
    fireEvent.click(screen.getByRole('button', { name: '确认支付' }))
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(3))
    expect(onConfirm.mock.calls[2][1]).not.toBe(firstKey)
    expect(onConfirm.mock.calls[2][5]).toMatchObject({ xboardAccountLinkId: 'b' })
    expect(selection).toHaveBeenCalledWith({ xboardAccountLinkId: 'b' })
  })

  it('preserves a URL-selected account when re-quoting changed checkout details', async () => {
    const reset = { accounts: [{ id: 'chosen', maskedEmail: 'a***@panel.test' }],
      selectedAccountLinkId: 'chosen', targetVersion: 'target-version', eligible: true, blockReason: null }
    getCheckoutPreview.mockResolvedValue(preview({ fulfillmentProvider: 'faka_bridge', xboardPaidReset: reset }))
    const onConfirm = vi.fn().mockResolvedValueOnce('price_changed').mockResolvedValue('failed')
    render(<PurchaseModal productId={42} offerId={7} initialPreviewQuery={{ xboardAccountLinkId: 'chosen' }} onClose={vi.fn()} onConfirm={onConfirm} />)
    await screen.findByTestId('paid-reset-account')
    fireEvent.click(screen.getByRole('button', { name: '确认支付' }))
    await waitFor(() => expect(getCheckoutPreview).toHaveBeenCalledTimes(2))
    expect(getCheckoutPreview.mock.calls.every(call => call[2]?.xboardAccountLinkId === 'chosen')).toBe(true)
    expect(await screen.findByTestId('paid-reset-account')).toHaveValue('chosen')
  })

  it('ignores a stale quote that resolves after a different product was requested', async () => {
    let finish!: (value: CheckoutPreview) => void
    getCheckoutPreview.mockImplementation((productId) => productId === 42
      ? new Promise<CheckoutPreview>(resolve => { finish = resolve })
      : Promise.resolve(preview({ productId: 43, productName: '新商品' })))
    const props = { onClose: vi.fn(), onConfirm: vi.fn() }
    const view = render(<PurchaseModal productId={42} {...props} />)
    await waitFor(() => expect(getCheckoutPreview).toHaveBeenCalledTimes(1))
    view.rerender(<PurchaseModal productId={43} {...props} />)
    expect(await screen.findByText('新商品')).toBeInTheDocument()
    finish(preview({ productName: '过时商品' }))
    await waitFor(() => expect(screen.queryByText('过时商品')).not.toBeInTheDocument())
    expect(screen.getByText('新商品')).toBeInTheDocument()
  })
  beforeEach(() => {
    vi.clearAllMocks()
    getCheckoutPreview.mockResolvedValue(preview())
  })

  it('describes reservation as freezing, not an unpaid or already-paid order', async () => {
    getCheckoutPreview.mockResolvedValue(preview({ chargeType: 'hold', deliveryMode: 'manual_service' }))
    render(<PurchaseModal productId={42} onClose={vi.fn()} onConfirm={vi.fn()} />)
    expect(await screen.findByText('本次冻结积分')).toBeInTheDocument()
    expect(screen.getByText('冻结后可用余额')).toBeInTheDocument()
    expect(screen.getByTestId('hold-explain')).toHaveTextContent('外部开通确认成功后转为支付扣款')
    expect(screen.queryByText('本次待支付')).not.toBeInTheDocument()
  })

  it('passes productContentVersion and null assuranceGrantId from the loaded preview to onConfirm', async () => {
    const onConfirm = vi.fn()
    onConfirm.mockResolvedValue('success' as ConfirmOutcome)

    render(
      <PurchaseModal
        productId={42}
        offerId={7}
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />,
    )

    await screen.findByTestId('preview-price')
    fireEvent.click(screen.getByRole('button', { name: '确认支付' }))

    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1))
    const [confirmed] = onConfirm.mock.calls[0]
    expect(confirmed.productContentVersion).toBe(1)
    expect(confirmed.assuranceGrantId).toBeNull()
  })

  it('uses the latest preview values after a refetch before confirm', async () => {
    const onConfirm = vi.fn()
    onConfirm
      .mockResolvedValueOnce('price_changed' as ConfirmOutcome)
      .mockResolvedValueOnce('success' as ConfirmOutcome)

    getCheckoutPreview
      .mockResolvedValueOnce(preview({ productContentVersion: 1, assuranceGrantId: null }))
      .mockResolvedValueOnce(preview({ productContentVersion: 2, assuranceGrantId: 9 }))

    render(
      <PurchaseModal
        productId={42}
        offerId={7}
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />,
    )

    await screen.findByTestId('preview-price')
    fireEvent.click(screen.getByRole('button', { name: '确认支付' }))
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1))
    expect(onConfirm.mock.calls[0][0]).toMatchObject({
      productContentVersion: 1,
      assuranceGrantId: null,
    })

    await screen.findByTestId('price-changed-notice')
    await screen.findByTestId('preview-price')
    fireEvent.click(screen.getByRole('button', { name: '确认支付' }))

    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(2))
    expect(onConfirm.mock.calls[1][0]).toMatchObject({
      productContentVersion: 2,
      assuranceGrantId: 9,
    })
  })

  it('enforces agreement validation timing: no warning on open, intercepts on submit, clears on check', async () => {
    const onConfirm = vi.fn().mockResolvedValue('success' as ConfirmOutcome)
    getCheckoutPreview.mockResolvedValue(
      preview({
        legalRequirement: {
          enforcement: 'enforce',
          required: [{ document: 'terms', version: '2026-v1', title: '用户协议' }],
        },
      }),
    )

    render(
      <PurchaseModal
        productId={42}
        offerId={7}
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />,
    )

    await screen.findByTestId('preview-price')

    // 1. On open, agreement warning must NOT be shown (no early red warning)
    expect(screen.queryByTestId('agreement-warning')).toBeNull()

    // 2. Click confirm without checking agreement -> intercepts, displays warning, does NOT call onConfirm
    fireEvent.click(screen.getByRole('button', { name: '确认支付' }))
    expect(onConfirm).not.toHaveBeenCalled()
    expect(screen.getByTestId('agreement-warning')).toHaveTextContent('请先阅读并勾选同意相关协议后再支付')

    // 3. Check agreement -> warning is immediately dismissed
    const checkbox = screen.getByLabelText('我已阅读并同意相关协议')
    fireEvent.click(checkbox)
    expect(screen.queryByTestId('agreement-warning')).toBeNull()

    // 4. Click confirm again -> passes agreementVersions and succeeds
    fireEvent.click(screen.getByRole('button', { name: '确认支付' }))
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1))
    expect(onConfirm.mock.calls[0][4]).toEqual({ terms: '2026-v1' })
  })

  it('renders dynamic purchase form fields (text, date, select) and validates required inputs', async () => {
    const onConfirm = vi.fn().mockResolvedValue('success' as ConfirmOutcome)
    getCheckoutPreview.mockResolvedValue(
      preview({
        purchaseForm: [
          { key: 'username', label: '开通账号', type: 'text', required: true, placeholder: '请输入账号' },
          { key: 'tier', label: '节点等级', type: 'select', required: true, options: ['基础版', '旗舰版'] },
          { key: 'startDate', label: '生效日期', type: 'date', required: false, minDaysAhead: 1, maxDaysAhead: 15 },
        ],
      }),
    )

    render(
      <PurchaseModal
        productId={42}
        offerId={7}
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />,
    )

    await screen.findByTestId('preview-price')

    // Submit button is disabled because required fields are empty
    const submitBtn = screen.getByRole('button', { name: '确认支付' })
    expect(submitBtn).toBeDisabled()

    // Fill in text field
    const textInput = screen.getByTestId('purchase-field-username')
    fireEvent.change(textInput, { target: { value: 'user123' } })

    // Still disabled because select field is missing
    expect(submitBtn).toBeDisabled()

    // Select an option
    const select = screen.getByTestId('purchase-field-tier')
    fireEvent.change(select, { target: { value: '旗舰版' } })

    // Now all required fields are filled -> submit button becomes enabled
    expect(submitBtn).not.toBeDisabled()

    // Verify date input attributes
    const dateInput = screen.getByTestId('purchase-form-date-startDate')
    expect(dateInput).toHaveAttribute('type', 'date')
    expect(dateInput).toHaveAttribute('min')
    expect(dateInput).toHaveAttribute('max')

    // Submit and verify form answers are passed to onConfirm
    fireEvent.click(submitBtn)
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1))
    expect(onConfirm.mock.calls[0][2]).toEqual({
      username: 'user123',
      tier: '旗舰版',
    })
  })

  it('handles stale agreements by unchecking and showing notice on agreement_stale outcome', async () => {
    const onConfirm = vi.fn()
      .mockResolvedValueOnce('agreement_stale' as ConfirmOutcome)
      .mockResolvedValueOnce('success' as ConfirmOutcome)

    getCheckoutPreview.mockResolvedValue(
      preview({
        legalRequirement: {
          enforcement: 'enforce',
          required: [{ document: 'terms', version: '2026-v2', title: '用户协议' }],
        },
      }),
    )

    render(
      <PurchaseModal
        productId={42}
        offerId={7}
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />,
    )

    await screen.findByTestId('preview-price')

    const checkbox = screen.getByLabelText('我已阅读并同意相关协议')
    fireEvent.click(checkbox)
    expect(checkbox).toBeChecked()

    fireEvent.click(screen.getByRole('button', { name: '确认支付' }))
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1))

    // Stale notice shown and checkbox unchecked
    await screen.findByTestId('agreement-stale-notice')
    expect(screen.getByLabelText('我已阅读并同意相关协议')).not.toBeChecked()

    // Re-check agreement and confirm again
    fireEvent.click(screen.getByLabelText('我已阅读并同意相关协议'))
    fireEvent.click(screen.getByRole('button', { name: '确认支付' }))

    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(2))
  })

  it('requires password confirmation when requiresVerification is true', async () => {
    const onConfirm = vi.fn().mockResolvedValue('success' as ConfirmOutcome)
    getCheckoutPreview.mockResolvedValue(
      preview({
        requiresVerification: true,
      }),
    )

    render(
      <PurchaseModal
        productId={42}
        offerId={7}
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />,
    )

    await screen.findByTestId('preview-price')
    const submitBtn = screen.getByRole('button', { name: '确认支付' })
    expect(submitBtn).toBeDisabled()

    const pwdInput = screen.getByTestId('purchase-verify-password')
    fireEvent.change(pwdInput, { target: { value: 'secretPass123' } })

    expect(submitBtn).not.toBeDisabled()
    fireEvent.click(submitBtn)

    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1))
    expect(onConfirm.mock.calls[0][3]).toBe('secretPass123')
  })

  it('disables submit button and shows loading spinner when submitting is true', async () => {
    render(
      <PurchaseModal
        productId={42}
        offerId={7}
        submitting={true}
        onClose={vi.fn()}
        onConfirm={vi.fn()}
      />,
    )

    await screen.findByTestId('preview-price')
    const submitBtn = screen.getByRole('button', { name: '支付中…' })
    expect(submitBtn).toBeDisabled()
  })

  it('handles Xboard email flow: send code, error code, success code, and email change reset', async () => {
    const onConfirm = vi.fn().mockResolvedValue('success' as ConfirmOutcome)
    getProvisionEmailStatus.mockResolvedValue({ trusted: false, source: 'none' })
    sendProvisionEmailCode.mockResolvedValue({ alreadyTrusted: false, email: 'xboard@example.com' })
    confirmProvisionEmailCode
      .mockRejectedValueOnce({ response: { data: { error: { message: '验证码错误或已过期' } } } })
      .mockResolvedValueOnce({ success: true })

    getCheckoutPreview.mockResolvedValue(
      preview({
        fulfillmentProvider: 'faka_bridge',
        requiresProvisionEmailProof: true,
        purchaseForm: [
          { key: 'xboardEmail', label: '开通邮箱', type: 'text', required: true },
        ],
      }),
    )

    render(
      <PurchaseModal
        productId={42}
        offerId={7}
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />,
    )

    await screen.findByTestId('preview-price')
    const submitBtn = screen.getByRole('button', { name: '确认支付' })
    expect(submitBtn).toBeDisabled()

    // 1. Enter email
    const emailInput = screen.getByTestId('purchase-field-xboardEmail')
    fireEvent.change(emailInput, { target: { value: 'xboard@example.com' } })

    // Wait for debounce status probe
    await waitFor(() => expect(getProvisionEmailStatus).toHaveBeenCalledWith('xboard@example.com'))

    // 2. Click send code
    const sendBtn = await screen.findByTestId('provision-send-code')
    fireEvent.click(sendBtn)
    await waitFor(() => expect(sendProvisionEmailCode).toHaveBeenCalledWith('xboard@example.com'))

    // 3. Enter wrong 6-digit code and submit -> error displayed, trusted is false, submit remains disabled
    const codeInput = await screen.findByTestId('provision-code-input')
    fireEvent.change(codeInput, { target: { value: '111111' } })
    const confirmCodeBtn = screen.getByTestId('provision-confirm-code')
    fireEvent.click(confirmCodeBtn)

    await screen.findByTestId('provision-error')
    expect(screen.getByTestId('provision-error')).toHaveTextContent('验证码错误或已过期')
    expect(submitBtn).toBeDisabled()

    // 4. Enter correct 6-digit code and submit -> success badge displayed, submit enabled
    fireEvent.change(codeInput, { target: { value: '654321' } })
    fireEvent.click(confirmCodeBtn)

    await screen.findByTestId('provision-trusted')
    expect(submitBtn).not.toBeDisabled()

    // 5. Change email input -> trusted is reset, code is cleared, requires re-verification
    fireEvent.change(emailInput, { target: { value: 'newemail@example.com' } })
    await waitFor(() => {
      expect(screen.queryByTestId('provision-trusted')).toBeNull()
      expect(submitBtn).toBeDisabled()
    })
  })

  it('recovers from 409 PRICE_CHANGED: refreshes preview, rotates idempotency key, and re-confirms with updated terms', async () => {
    let callCount = 0
    const keysPassed: string[] = []
    const onConfirm = vi.fn(async (confirmedPreview, idempotencyKey) => {
      callCount++
      keysPassed.push(idempotencyKey)
      if (callCount === 1) return 'price_changed' as ConfirmOutcome
      return 'success' as ConfirmOutcome
    })

    // Initial preview terms
    getCheckoutPreview
      .mockResolvedValueOnce(preview({
        price: 100,
        checkoutVersion: 'co-v1',
        productContentVersion: 1,
        assuranceGrantId: null,
      }))
      // Refetched preview terms after 409
      .mockResolvedValueOnce(preview({
        price: 139,
        checkoutVersion: 'co-v2',
        productContentVersion: 2,
        assuranceGrantId: 88,
      }))

    render(
      <PurchaseModal
        productId={42}
        offerId={7}
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />,
    )

    await screen.findByTestId('preview-price')
    expect(screen.getByTestId('preview-price')).toHaveTextContent('100')

    // First attempt -> returns price_changed
    fireEvent.click(screen.getByRole('button', { name: '确认支付' }))
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1))
    expect(onConfirm.mock.calls[0][0].price).toBe(100)

    // Notice is displayed and refetched preview is loaded
    await screen.findByTestId('price-changed-notice')
    expect(await screen.findByTestId('preview-price')).toHaveTextContent('139')

    // Confirm second attempt -> passes updated preview and a DIFFERENT, freshly rotated idempotency key
    fireEvent.click(screen.getByRole('button', { name: '确认支付' }))
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(2))

    const [confirmedSecond] = onConfirm.mock.calls[1]
    expect(confirmedSecond.price).toBe(139)
    expect(confirmedSecond.checkoutVersion).toBe('co-v2')
    expect(confirmedSecond.productContentVersion).toBe(2)
    expect(confirmedSecond.assuranceGrantId).toBe(88)

    // Idempotency key must have rotated between attempts
    expect(keysPassed.length).toBe(2)
    expect(keysPassed[0]).not.toBe(keysPassed[1])
  })

  it('recovers from 409 CHECKOUT_CHANGED: refetches preview with updated checkoutVersion, preserves entered form answers, rotates idempotency key, and re-confirms with updated terms', async () => {
    let callCount = 0
    const keysPassed: string[] = []
    const answersPassed: Record<string, string>[] = []
    const onConfirm = vi.fn(async (confirmedPreview, idempotencyKey, answers) => {
      callCount++
      keysPassed.push(idempotencyKey)
      answersPassed.push({ ...answers })
      if (callCount === 1) return 'price_changed' as ConfirmOutcome
      return 'success' as ConfirmOutcome
    })

    getCheckoutPreview
      .mockResolvedValueOnce(preview({
        price: 100,
        checkoutVersion: 'co-v1',
        productContentVersion: 1,
        purchaseForm: [{ key: 'note', label: '备注信息', type: 'text', required: true }],
      }))
      .mockResolvedValueOnce(preview({
        price: 100,
        checkoutVersion: 'co-v2',
        productContentVersion: 2,
        purchaseForm: [{ key: 'note', label: '备注信息', type: 'text', required: true }],
        assuranceGrantId: 99,
      }))

    render(
      <PurchaseModal
        productId={42}
        offerId={7}
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />,
    )

    await screen.findByTestId('preview-price')
    const noteInput = screen.getByTestId('purchase-field-note')
    fireEvent.change(noteInput, { target: { value: 'buyer-important-note' } })

    // First attempt -> onConfirm returns price_changed (representing 409 CHECKOUT_CHANGED from API)
    fireEvent.click(screen.getByRole('button', { name: '确认支付' }))
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1))
    expect(onConfirm.mock.calls[0][0].checkoutVersion).toBe('co-v1')
    expect(answersPassed[0].note).toBe('buyer-important-note')

    // Price changed / terms notice is displayed, price stays 100, preview reloaded
    await screen.findByTestId('price-changed-notice')
    expect(screen.getByTestId('preview-price')).toHaveTextContent('100')

    // Form input value is PRESERVED
    expect(screen.getByTestId('purchase-field-note')).toHaveValue('buyer-important-note')

    // Confirm second attempt -> sends updated checkoutVersion and rotated idempotency key, retaining input
    fireEvent.click(screen.getByRole('button', { name: '确认支付' }))
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(2))

    const [confirmedSecond] = onConfirm.mock.calls[1]
    expect(confirmedSecond.checkoutVersion).toBe('co-v2')
    expect(confirmedSecond.productContentVersion).toBe(2)
    expect(confirmedSecond.assuranceGrantId).toBe(99)
    expect(answersPassed[1].note).toBe('buyer-important-note')

    // Idempotency key rotated between attempts
    expect(keysPassed.length).toBe(2)
    expect(keysPassed[0]).not.toBe(keysPassed[1])
  })

  it('protects against double clicks in flight and reuses identical idempotency key on failure retry', async () => {
    let resolveFirstConfirm: ((res: ConfirmOutcome) => void) | null = null
    const keysPassed: string[] = []
    const onConfirm = vi.fn(async (_preview, idempotencyKey) => {
      keysPassed.push(idempotencyKey)
      return new Promise<ConfirmOutcome>((resolve) => {
        resolveFirstConfirm = resolve
      })
    })

    getCheckoutPreview.mockResolvedValue(preview({ price: 100 }))

    render(
      <PurchaseModal
        productId={42}
        offerId={7}
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />,
    )

    await screen.findByTestId('preview-price')
    const submitBtn = screen.getByRole('button', { name: '确认支付' })

    // First click initiates in-flight submission
    fireEvent.click(submitBtn)
    expect(onConfirm).toHaveBeenCalledTimes(1)

    // Second click while in flight must NOT invoke onConfirm again (double-click protection)
    fireEvent.click(submitBtn)
    expect(onConfirm).toHaveBeenCalledTimes(1)

    // First attempt fails with generic 'failed'
    resolveFirstConfirm!('failed')

    // User retries clicking confirm
    await waitFor(() => expect(submitBtn).not.toBeDisabled())
    fireEvent.click(submitBtn)
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(2))

    // Retry must reuse the SAME idempotency key for server-side idempotency
    expect(keysPassed.length).toBe(2)
    expect(keysPassed[0]).toBe(keysPassed[1])
  })
})

it('discloses HTTP fields in quote order and requires a new renewal confirmation after the revision changes', async () => {
  const httpFulfillment = { providerId: 'http_game', label: '游戏供应商', revisionId: 'old', forwardedFields: [
    { key: 'server', label: '服务器' }, { key: 'account', label: '账号' },
  ] }
  getCheckoutPreview.mockReset().mockResolvedValueOnce(preview({ httpFulfillment, requiresVerification: true }))
    .mockResolvedValueOnce(preview({ httpFulfillment: { ...httpFulfillment, revisionId: 'new', forwardedFields: [] }, requiresVerification: true }))
  const confirm = vi.fn().mockResolvedValueOnce('fulfillment_changed').mockResolvedValue('failed')
  render(<PurchaseModal productId={42} renewMode onClose={vi.fn()} onConfirm={confirm} />)
  await screen.findByText('游戏供应商')
  expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual(['服务器', '账号'])
  fireEvent.change(screen.getByTestId('purchase-verify-password'), { target: { value: 'password' } })
  fireEvent.click(screen.getByRole('button', { name: '确认支付' }))
  expect(await screen.findByTestId('fulfillment-changed-notice')).toHaveTextContent('履约条款已变更')
  expect(await screen.findByText('本次开通不会向外部履约商发送任何购买表单答案。')).toBeInTheDocument()
  expect(screen.getByTestId('purchase-verify-password')).toHaveValue('')
  expect(screen.getByRole('button', { name: '确认支付' })).toBeDisabled()
  fireEvent.change(screen.getByTestId('purchase-verify-password'), { target: { value: 'password-again' } })
  fireEvent.click(screen.getByRole('button', { name: '确认支付' }))
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2))
  expect(confirm.mock.calls[1][0].httpFulfillment.revisionId).toBe('new')
  expect(confirm.mock.calls[1][1]).not.toBe(confirm.mock.calls[0][1])
})

it('resets confirmation and warns when a price_changed reload also alters HTTP fulfillment disclosure', async () => {
  const initial = { providerId: 'http_game', label: '游戏供应商', revisionId: 'rev-1', forwardedFields: [] }
  const updated = { providerId: 'http_game', label: '游戏供应商', revisionId: 'rev-2', forwardedFields: [{ key: 'email', label: '邮箱' }] }
  getCheckoutPreview.mockReset()
    .mockResolvedValueOnce(preview({ price: 20, httpFulfillment: initial, requiresVerification: true }))
    .mockResolvedValueOnce(preview({ price: 30, httpFulfillment: updated, requiresVerification: true }))
  const confirm = vi.fn().mockResolvedValueOnce('price_changed')
  render(<PurchaseModal productId={42} onClose={vi.fn()} onConfirm={confirm} />)
  await screen.findByText('本次开通不会向外部履约商发送任何购买表单答案。')
  fireEvent.change(screen.getByTestId('purchase-verify-password'), { target: { value: 'secret-pass' } })
  fireEvent.click(screen.getByRole('button', { name: '确认支付' }))
  expect(await screen.findByTestId('price-changed-notice')).toBeInTheDocument()
  expect(await screen.findByTestId('fulfillment-changed-notice')).toBeInTheDocument()
  expect(screen.getByRole('listitem')).toHaveTextContent('邮箱')
  expect(screen.getByTestId('purchase-verify-password')).toHaveValue('')
})

it('renders dual-bucket checkout split, toggles useCheckinPoints, and shows general shortfall when total balance is high', async () => {
  getCheckoutPreview.mockReset().mockImplementation(async (_product, _offer, query) => {
    const useCheckin = query?.useCheckinPoints !== 'false'
    return preview({
      price: 100,
      balanceBefore: 250,
      balanceAfter: 150,
      generalBalanceBefore: 50,
      checkinBalanceBefore: 200,
      checkinCapBps: 2000,
      maxCheckinDeductible: 20,
      useCheckinPoints: useCheckin,
      checkinPointsUsed: useCheckin ? 20 : 0,
      generalPointsUsed: useCheckin ? 80 : 100,
      generalShortfall: useCheckin ? 30 : 50,
      sufficient: false,
    })
  })
  render(<PurchaseModal productId={42} onClose={vi.fn()} onConfirm={vi.fn()} />)
  expect(await screen.findByTestId('preview-bucket-split')).toBeInTheDocument()
  expect(screen.getByTestId('preview-bucket-balances')).toHaveTextContent('纽粒')
  expect(screen.getByTestId('preview-bucket-split')).toHaveTextContent('使用纽粒抵扣（签到获得，最高抵 20%）')
  expect(screen.getByTestId('preview-checkin-used')).toHaveTextContent('−20')
  expect(screen.getByTestId('preview-general-used')).toHaveTextContent('80')
  expect(screen.queryByTestId('balance-after')).not.toBeInTheDocument()
  expect(screen.getByTestId('insufficient-notice')).toHaveTextContent('还差 30 通用积分')
  expect(screen.getByTestId('insufficient-notice')).toHaveTextContent('纽粒抵扣')
  expect(screen.getByRole('button', { name: '确认支付' })).toBeDisabled()

  fireEvent.click(screen.getByTestId('toggle-use-checkin-points'))
  await waitFor(() => {
    expect(getCheckoutPreview).toHaveBeenLastCalledWith(42, undefined, { useCheckinPoints: 'false' })
  })
  expect(await screen.findByTestId('preview-checkin-used')).toHaveTextContent('0')
  expect(screen.getByTestId('preview-general-used')).toHaveTextContent('100')
  expect(screen.getByTestId('insufficient-notice')).toHaveTextContent('还差 50 通用积分')
  expect(screen.queryByTestId('balance-after')).not.toBeInTheDocument()
})

it('exposes exact numeric before/after testids for both general points and NexuDot when sufficient', async () => {
  getCheckoutPreview.mockReset().mockResolvedValue(preview({
    price: 100,
    balanceBefore: 250,
    balanceAfter: 150,
    generalBalanceBefore: 200,
    checkinBalanceBefore: 50,
    generalBalanceAfter: 120,
    checkinBalanceAfter: 30,
    checkinCapBps: 2000,
    maxCheckinDeductible: 20,
    useCheckinPoints: true,
    checkinPointsUsed: 20,
    generalPointsUsed: 80,
    generalShortfall: 0,
    sufficient: true,
  }))
  render(<PurchaseModal productId={42} onClose={vi.fn()} onConfirm={vi.fn()} />)
  expect(await screen.findByTestId('general-balance-before')).toHaveTextContent('200')
  expect(screen.getByTestId('checkin-balance-before')).toHaveTextContent('50')
  expect(screen.getByTestId('general-balance-after')).toHaveTextContent('120')
  expect(screen.getByTestId('checkin-balance-after')).toHaveTextContent('30')
})

it('hides the impossible remainder when disabling NexuDot and restores the exact hold balances on re-quote', async () => {
  getCheckoutPreview.mockReset().mockImplementation(async (_product, _offer, query) => {
    const enabled = query?.useCheckinPoints !== 'false'
    return preview({
      price: 1000, chargeType: 'hold', deliveryMode: 'manual_service',
      balanceBefore: 1450, balanceAfter: 450,
      generalBalanceBefore: 850, checkinBalanceBefore: 600,
      generalBalanceAfter: enabled ? 50 : -150, checkinBalanceAfter: enabled ? 400 : 600,
      checkinCapBps: 2000, maxCheckinDeductible: 200, useCheckinPoints: enabled,
      generalPointsUsed: enabled ? 800 : 1000, checkinPointsUsed: enabled ? 200 : 0,
      generalShortfall: enabled ? 0 : 150, sufficient: enabled,
    })
  })
  const confirm = vi.fn()
  render(<PurchaseModal productId={42} onClose={vi.fn()} onConfirm={confirm} />)
  fireEvent.click(await screen.findByTestId('toggle-use-checkin-points'))
  expect(await screen.findByTestId('insufficient-notice')).toHaveTextContent('还差 150 通用积分')
  expect(screen.queryByTestId('balance-after')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: '确认支付' })).toBeDisabled()
  fireEvent.click(screen.getByTestId('toggle-use-checkin-points'))
  expect(await screen.findByTestId('balance-after')).toHaveTextContent('冻结后可用余额')
  expect(screen.getByTestId('general-balance-after')).toHaveTextContent(/^50$/)
  expect(screen.getByTestId('checkin-balance-after')).toHaveTextContent(/^400$/)
  expect(confirm).not.toHaveBeenCalled()
})

it('uses the quoted general shortfall and limits the optional deduction to the available balance', async () => {
  getCheckoutPreview.mockReset().mockResolvedValue(preview({
    price: 100, balanceBefore: 58, balanceAfter: -42, sufficient: false,
    generalBalanceBefore: 50, checkinBalanceBefore: 8, checkinCapBps: 3000,
    maxCheckinDeductible: 30, checkinPointsUsed: 0, generalPointsUsed: 100,
    generalShortfall: 50, useCheckinPoints: false,
  }))
  render(<PurchaseModal productId={42} onClose={vi.fn()} onConfirm={vi.fn()} />)
  expect(await screen.findByTestId('insufficient-notice')).toHaveTextContent('还差 50 通用积分')
  expect(screen.getByTestId('preview-bucket-split')).toHaveTextContent('最多 8')
  expect(screen.queryByTestId('balance-after')).not.toBeInTheDocument()
})

it('shows only the legacy gap when an old single-balance quote is insufficient', async () => {
  getCheckoutPreview.mockReset().mockResolvedValue(preview({ balanceBefore: 50, balanceAfter: -50, sufficient: false }))
  render(<PurchaseModal productId={42} onClose={vi.fn()} onConfirm={vi.fn()} />)
  expect(await screen.findByTestId('insufficient-notice')).toHaveTextContent('还差 50 积分')
  expect(screen.queryByTestId('balance-after')).not.toBeInTheDocument()
  expect(screen.queryByTestId('preview-bucket-split')).not.toBeInTheDocument()
})
