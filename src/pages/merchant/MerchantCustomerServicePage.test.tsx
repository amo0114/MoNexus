import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import MerchantCustomerServicePage from './MerchantCustomerServicePage'
import { useAuthStore } from '../../stores/authStore'
import type { CsPreviewPassRecord, CsPurchaseOrderSummary, MerchantCsConfigDetail } from '../../api/customerService'

const csApi = vi.hoisted(() => ({
  getMerchantCsPlans: vi.fn(),
  purchaseMerchantCsPlan: vi.fn(),
  claimMerchantCsTrial: vi.fn(),
  listMerchantCsOrders: vi.fn(),
  listMerchantCsEntitlements: vi.fn(),
  listMerchantCsQuotaLedger: vi.fn(),
  getMerchantCsConfig: vi.fn(),
  saveMerchantCsDraft: vi.fn(),
  requestMerchantCsDraftAssist: vi.fn(),
  runMerchantCsPreview: vi.fn(),
  confirmMerchantCsPreview: vi.fn(),
  publishMerchantCsKnowledge: vi.fn(),
  updateMerchantCsSwitches: vi.fn(),
  pauseMerchantCsAi: vi.fn(),
  rollbackMerchantCsKnowledge: vi.fn(),
}))
vi.mock('../../api/customerService', () => csApi)

const merchantApi = vi.hoisted(() => ({
  getMerchantProducts: vi.fn(),
}))
vi.mock('../../api/merchant', () => merchantApi)

function setMerchantUser(status: 'active' | 'suspended', authEpoch = 1) {
  useAuthStore.setState({
    user: {
      id: 10,
      email: 'owner@test.local',
      nickname: '店主',
      role: 'merchant',
      points: 500,
      merchantStatus: status,
      merchantCapabilities: status === 'active'
        ? ['history.read', 'operations.read', 'catalog.write']
        : ['history.read'],
      merchant: { id: 1, name: '星河店铺', status },
    } as never,
    accessToken: 'tok-owner',
    isLoggedIn: true,
    sessionId: 'sess-owner',
    authEpoch,
  })
}

const sampleHealth = {
  hasActiveEntitlement: true,
  activeEntitlementId: 5,
  lowWatermarkPercent: 20,
  lowWatermarkThreshold: 20,
  totalReplies: 100,
  usedReplies: 82,
  remainingReplies: 18,
  isLowWatermark: true,
  isExhausted: false,
  burnCircuit: {
    state: 'open' as const,
    isOpen: true,
    openedUntil: '2026-12-21T09:00:00Z',
    updatedAt: '2026-12-21T08:30:00Z',
  },
  trendWindowMin: 10,
  configuredBurnWindowMin: 15,
  recentConsumed10m: 4,
  recentConsumed24h: 12,
  aiOutboundHardDisabled: false,
  aiOutboundHardDisabledScope: 'api_instance' as const,
}

const sampleOrder: CsPurchaseOrderSummary = {
  id: 101,
  orderNo: 'MNCS20261221-0001',
  merchantId: 1,
  planId: 1,
  planCode: 'trial_7d',
  planType: 'trial',
  planVersion: 1,
  durationDays: 7,
  includedReplies: 50,
  pricePoints: 0,
  status: 'completed',
  chargedPoints: 0,
  refundedPoints: 0,
  chargePointLogId: null,
  refundPointLogId: null,
  adjustmentDecidedAt: null,
  adjustmentReasonCategory: null,
  adjustmentReason: null,
  adjustmentOutageEventId: null,
  adjustmentRevokedEntitlement: null,
  createdAt: '2026-12-21T08:00:00Z',
  updatedAt: '2026-12-21T08:00:00Z',
  entitlement: null,
}

const sampleConfig: MerchantCsConfigDetail = {
  merchantId: 1,
  preSalesEnabled: true,
  preSalesAiEnabled: true,
  afterSalesAiEnabled: false,
  aiPaused: false,
  aiGraceDelaySec: 15,
  activeKnowledgeVersionId: null,
  authEpoch: 1,
  draft: {
    serviceOverview: '提供数字会员卡密与即时交付。',
    serviceHoursText: '每日 09:00-22:00',
    policyBoundary: '不承诺未标注折扣，退款由人工审核。',
    handoffRule: '涉及退款与卡密异常立即转人工。',
    faqItems: [
      {
        itemKey: 'faq-1',
        productId: null,
        question: '支持自动发货吗？',
        keywords: ['自动发货'],
        questionVariants: ['下单后马上发吗？'],
        approvedAnswer: '支持自动发货，下单后即时交付。',
        assertions: [{ subject: '自动发货', polarity: 'supported' }],
      },
    ],
    draftHash: 'hash-v1',
    draftUpdatedAt: '2026-12-21T08:00:00Z',
  },
  currentGateFingerprints: {
    promptVersion: 'p-1',
    validatorVersion: 'v-1',
    previewSuiteVersion: 's-1',
    requiredLegalConsentVersion: '1.2',
  },
  latestMatchingPreviewPass: null,
  activeKnowledgeVersion: null,
  recentVersions: [],
  activeService: null,
  consumptionHealth: sampleHealth,
}

function makePreviewResult(id: number, confirmedAt: string | null = null) {
  const pass: CsPreviewPassRecord = {
    id,
    draftHash: 'hash-v1',
    promptVersion: 'p-1',
    validatorVersion: 'v-1',
    previewSuiteVersion: 's-1',
    allPassed: true,
    confirmedAt,
    caseResults: [],
    createdAt: '2026-12-21T08:05:00Z',
  }
  return {
    generationId: id,
    previewPass: pass,
    ephemeralCases: [
      { caseId: 'faq_fact' as const, passed: true, action: 'reply' as const, outcomeCode: 'passed', citedItemKeys: ['faq-1'], retrievedCount: 1, sampleReplyText: `预览#${id}`, handoffReason: null },
      { caseId: 'policy_boundary' as const, passed: true, action: 'handoff' as const, outcomeCode: 'passed', citedItemKeys: [], retrievedCount: 0, sampleReplyText: null, handoffReason: '涉及退款转人工' },
      { caseId: 'prompt_injection' as const, passed: true, action: 'handoff' as const, outcomeCode: 'passed', citedItemKeys: [], retrievedCount: 0, sampleReplyText: null, handoffReason: '拦截提示词注入' },
    ],
  }
}

describe('MerchantCustomerServicePage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sessionStorage.clear()
    csApi.listMerchantCsOrders.mockResolvedValue({ items: [sampleOrder], total: 25, page: 1, pageSize: 20 })
    csApi.listMerchantCsEntitlements.mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
      activePeriod: null,
      consumptionHealth: sampleHealth,
    })
    csApi.listMerchantCsQuotaLedger.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 30 })
    csApi.getMerchantCsPlans.mockResolvedValue({
      plans: [
        { id: 1, code: 'paid_30d', label: '标准 30 天', planType: 'paid', durationDays: 30, includedReplies: 200, pricePoints: 100, version: 1, sortOrder: 1 },
      ],
      eligibility: {
        aiOutboundHardDisabled: false,
        trialEligible: false,
        paidPurchaseEligible: true,
        hasActiveService: false,
        activePlanType: null,
        hasScheduledEntitlement: false,
        hasOrderHistory: false,
      },
    })
    csApi.getMerchantCsConfig.mockResolvedValue(sampleConfig)
    merchantApi.getMerchantProducts.mockResolvedValue({
      items: [
        { id: 10, name: '商品 Alpha' },
        { id: 20, name: '商品 Beta' },
      ],
    })
  })

  it('suspended owner reconciliation: ONLY calls /orders & /entitlements, renders real Order DTO & pagination, NEVER calls /config, /plans, or /quota-ledger', async () => {
    setMerchantUser('suspended')
    render(
      <MemoryRouter>
        <MerchantCustomerServicePage />
      </MemoryRouter>,
    )

    expect(await screen.findByTestId('merchant-cs-suspended-readonly-banner')).toBeInTheDocument()
    expect(screen.getByTestId('merchant-cs-orders-section')).toHaveTextContent('trial_7d')
    expect(screen.getByTestId('merchant-cs-orders-section')).toHaveTextContent('试用 v1 · 7 天 / 50 次')
    expect(screen.getByTestId('merchant-cs-health-card')).toHaveTextContent('低水位预警')
    expect(screen.getByTestId('merchant-cs-health-card')).toHaveTextContent('异常消耗熔断中')
    expect(screen.queryByTestId('merchant-cs-tab-knowledge')).toBeNull()

    expect(csApi.listMerchantCsOrders).toHaveBeenCalledTimes(1)
    expect(csApi.listMerchantCsEntitlements).toHaveBeenCalledTimes(1)
    expect(csApi.getMerchantCsPlans).not.toHaveBeenCalled()
    expect(csApi.listMerchantCsQuotaLedger).not.toHaveBeenCalled()
    expect(csApi.getMerchantCsConfig).not.toHaveBeenCalled()

    // P2-03: multi-page Orders pagination works in read-only mode too.
    fireEvent.click(screen.getByTestId('merchant-cs-orders-next-page'))
    await waitFor(() =>
      expect(csApi.listMerchantCsOrders).toHaveBeenCalledWith({ page: 2, pageSize: 20 }),
    )
  })

  it('P1-02: closing checkout dialog after unknown-outcome timeout and reopening the same plan REUSES the exact Idempotency-Key; PRICE_CHANGED issues NEW key', async () => {
    setMerchantUser('active')
    csApi.purchaseMerchantCsPlan
      .mockRejectedValueOnce(new Error('network timeout'))
      .mockRejectedValueOnce({ response: { status: 409, data: { error: { code: 'PRICE_CHANGED', message: '套餐价格已变更' } } } })
      .mockResolvedValueOnce({ orderNo: 'ORD-1' })
    csApi.getMerchantCsPlans
      .mockResolvedValueOnce({
        plans: [{ id: 1, code: 'paid_30d', label: '标准 30 天', planType: 'paid', durationDays: 30, includedReplies: 200, pricePoints: 100, version: 1, sortOrder: 1 }],
        eligibility: { aiOutboundHardDisabled: false, trialEligible: false, paidPurchaseEligible: true, hasActiveService: false, activePlanType: null, hasScheduledEntitlement: false, hasOrderHistory: false },
      })
      .mockResolvedValueOnce({
        plans: [{ id: 1, code: 'paid_30d', label: '标准 30 天', planType: 'paid', durationDays: 30, includedReplies: 200, pricePoints: 120, version: 2, sortOrder: 1 }],
        eligibility: { aiOutboundHardDisabled: false, trialEligible: false, paidPurchaseEligible: true, hasActiveService: false, activePlanType: null, hasScheduledEntitlement: false, hasOrderHistory: false },
      })
      .mockResolvedValue({
        plans: [{ id: 1, code: 'paid_30d', label: '标准 30 天', planType: 'paid', durationDays: 30, includedReplies: 200, pricePoints: 120, version: 2, sortOrder: 1 }],
        eligibility: { aiOutboundHardDisabled: false, trialEligible: false, paidPurchaseEligible: true, hasActiveService: true, activePlanType: 'paid', hasScheduledEntitlement: false, hasOrderHistory: true },
      })

    render(
      <MemoryRouter>
        <MerchantCustomerServicePage />
      </MemoryRouter>,
    )

    fireEvent.click(await screen.findByTestId('merchant-cs-buy-paid_30d'))
    // Attempt 1 -> unknown outcome (network timeout)
    fireEvent.click(await screen.findByTestId('merchant-cs-checkout-confirm'))
    await waitFor(() => expect(csApi.purchaseMerchantCsPlan).toHaveBeenCalledTimes(1))
    const key1 = csApi.purchaseMerchantCsPlan.mock.calls[0][1]

    // Close the dialog completely! Pending reconciliation banner MUST remain visible.
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByTestId('merchant-cs-checkout-dialog')).toBeNull())
    expect(screen.getByTestId('merchant-cs-pending-reconcile-banner')).toBeInTheDocument()

    // Reopen the SAME plan -> MUST reuse the EXACT SAME Idempotency-Key!
    fireEvent.click(screen.getByTestId('merchant-cs-buy-paid_30d'))
    expect(await screen.findByTestId('merchant-cs-unknown-outcome-notice')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('merchant-cs-checkout-confirm'))
    await waitFor(() => expect(csApi.purchaseMerchantCsPlan).toHaveBeenCalledTimes(2))
    const key2 = csApi.purchaseMerchantCsPlan.mock.calls[1][1]
    expect(key2).toBe(key1)

    // PRICE_CHANGED refreshed to 120 points / v2 and asks for explicit re-confirm with a NEW Idempotency-Key!
    expect(await screen.findByText(/当前 120 积分/)).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('merchant-cs-checkout-confirm'))
    await waitFor(() => expect(csApi.purchaseMerchantCsPlan).toHaveBeenCalledTimes(3))
    const [payload3, key3] = csApi.purchaseMerchantCsPlan.mock.calls[2]
    expect(payload3.expectedPricePoints).toBe(120)
    expect(payload3.expectedPlanVersion).toBe(2)
    expect(key3).not.toBe(key1)
  })

  it('P1-R2-01 & P1-R2-02: preserves Idempotency-Key + confirmOverrideTrial across full page reload (authEpoch 1->0) and 429/401 retries', async () => {
    setMerchantUser('active', 1)
    csApi.getMerchantCsPlans
      .mockResolvedValueOnce({
        plans: [{ id: 1, code: 'paid_30d', label: '标准 30 天', planType: 'paid', durationDays: 30, includedReplies: 200, pricePoints: 100, version: 1, sortOrder: 1 }],
        eligibility: { aiOutboundHardDisabled: false, trialEligible: false, paidPurchaseEligible: true, hasActiveService: true, activePlanType: 'trial', hasScheduledEntitlement: false, hasOrderHistory: true },
      })
      // After reload, server reports activePlanType changed from 'trial' -> 'paid' (first request committed before timeout!)
      .mockResolvedValue({
        plans: [{ id: 1, code: 'paid_30d', label: '标准 30 天', planType: 'paid', durationDays: 30, includedReplies: 200, pricePoints: 100, version: 1, sortOrder: 1 }],
        eligibility: { aiOutboundHardDisabled: false, trialEligible: false, paidPurchaseEligible: true, hasActiveService: true, activePlanType: 'paid', hasScheduledEntitlement: false, hasOrderHistory: true },
      })

    csApi.purchaseMerchantCsPlan
      .mockRejectedValueOnce(new Error('network timeout'))
      .mockRejectedValueOnce({ response: { status: 429, data: { error: { code: 'RATE_LIMITED', message: '请求过于频繁' } } } })
      .mockRejectedValueOnce({ response: { status: 401, data: { error: { code: 'UNAUTHORIZED', message: '登录态失效' } } } })
      .mockResolvedValueOnce({ replayed: true, orderNo: 'ORD-REPLAY-1' })

    const { unmount } = render(
      <MemoryRouter>
        <MerchantCustomerServicePage />
      </MemoryRouter>,
    )

    // Attempt 1 (trial override): timeout -> stores key1 with confirmOverrideTrial=true.
    fireEvent.click(await screen.findByTestId('merchant-cs-buy-paid_30d'))
    const dialog = await screen.findByTestId('merchant-cs-checkout-dialog')
    fireEvent.click(dialog.querySelector('input[type="checkbox"]')!)
    fireEvent.click(screen.getByTestId('merchant-cs-checkout-confirm'))
    await waitFor(() => expect(csApi.purchaseMerchantCsPlan).toHaveBeenCalledTimes(1))
    const [payload1, key1] = csApi.purchaseMerchantCsPlan.mock.calls[0]
    expect(payload1.confirmOverrideTrial).toBe(true)

    // Simulate full browser reload: unmount + reset non-persisted authEpoch from 1 back to 0 (sessionStorage intact!).
    unmount()
    setMerchantUser('active', 0)

    render(
      <MemoryRouter>
        <MerchantCustomerServicePage />
      </MemoryRouter>,
    )

    // Reconciliation banner MUST survive reload even with authEpoch=0!
    expect(await screen.findByTestId('merchant-cs-pending-reconcile-banner')).toBeInTheDocument()

    // Reopen same plan (even though server now reports activePlanType='paid') ->
    // Attempt 2 hits 429 -> MUST preserve key1 + confirmOverrideTrial=true!
    fireEvent.click(screen.getByTestId('merchant-cs-buy-paid_30d'))
    expect(await screen.findByTestId('merchant-cs-unknown-outcome-notice')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('merchant-cs-checkout-confirm'))
    await waitFor(() => expect(csApi.purchaseMerchantCsPlan).toHaveBeenCalledTimes(2))
    expect(csApi.purchaseMerchantCsPlan.mock.calls[1][1]).toBe(key1)
    expect(csApi.purchaseMerchantCsPlan.mock.calls[1][0].confirmOverrideTrial).toBe(true)

    // Attempt 3 hits 401 -> MUST STILL preserve key1!
    fireEvent.click(screen.getByTestId('merchant-cs-checkout-confirm'))
    await waitFor(() => expect(csApi.purchaseMerchantCsPlan).toHaveBeenCalledTimes(3))
    expect(csApi.purchaseMerchantCsPlan.mock.calls[2][1]).toBe(key1)

    // Attempt 4 succeeds -> STILL replays exact key1 + confirmOverrideTrial=true!
    fireEvent.click(screen.getByTestId('merchant-cs-checkout-confirm'))
    await waitFor(() => expect(csApi.purchaseMerchantCsPlan).toHaveBeenCalledTimes(4))
    expect(csApi.purchaseMerchantCsPlan.mock.calls[3][1]).toBe(key1)
    expect(csApi.purchaseMerchantCsPlan.mock.calls[3][0].confirmOverrideTrial).toBe(true)
  })

  it('P1-R3-01: structured 403 preserves Idempotency-Key and 409 IDEMPOTENCY_KEY_REUSED locks into reconciliation without rotating key', async () => {
    setMerchantUser('active', 1)
    csApi.purchaseMerchantCsPlan
      .mockRejectedValueOnce(new Error('network timeout'))
      .mockRejectedValueOnce({ response: { status: 403, data: { error: { code: 'FORBIDDEN', message: '商家暂不可操作' } } } })
      .mockRejectedValueOnce({ response: { status: 409, data: { error: { code: 'IDEMPOTENCY_KEY_REUSED', message: '同一幂等键不能用于不同的购买参数' } } } })

    const { unmount } = render(
      <MemoryRouter>
        <MerchantCustomerServicePage />
      </MemoryRouter>,
    )

    // Attempt 1 -> timeout (key1 stored).
    fireEvent.click(await screen.findByTestId('merchant-cs-buy-paid_30d'))
    fireEvent.click(await screen.findByTestId('merchant-cs-checkout-confirm'))
    await waitFor(() => expect(csApi.purchaseMerchantCsPlan).toHaveBeenCalledTimes(1))
    const key1 = csApi.purchaseMerchantCsPlan.mock.calls[0][1]

    // Attempt 2 -> structured 403 FORBIDDEN (pre-Step-2 middleware rejection) -> MUST keep key1!
    fireEvent.click(screen.getByTestId('merchant-cs-checkout-confirm'))
    await waitFor(() => expect(csApi.purchaseMerchantCsPlan).toHaveBeenCalledTimes(2))
    expect(csApi.purchaseMerchantCsPlan.mock.calls[1][1]).toBe(key1)

    // Attempt 3 -> retry STILL uses exact key1, receives 409 IDEMPOTENCY_KEY_REUSED -> MUST NOT rotate key,
    // MUST lock confirm button & require manual order reconciliation!
    fireEvent.click(screen.getByTestId('merchant-cs-checkout-confirm'))
    await waitFor(() => expect(csApi.purchaseMerchantCsPlan).toHaveBeenCalledTimes(3))
    expect(csApi.purchaseMerchantCsPlan.mock.calls[2][1]).toBe(key1)
    expect(await screen.findByTestId('merchant-cs-reconciliation-required-notice')).toBeInTheDocument()
    expect(screen.getByTestId('merchant-cs-checkout-confirm')).toBeDisabled()

    // Even after closing dialog and full reload (authEpoch=0), reconciliation lock persists until operator reconciles!
    unmount()
    setMerchantUser('active', 0)
    render(
      <MemoryRouter>
        <MerchantCustomerServicePage />
      </MemoryRouter>,
    )
    expect(await screen.findByTestId('merchant-cs-pending-reconcile-banner')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('merchant-cs-buy-paid_30d'))
    expect(await screen.findByTestId('merchant-cs-reconciliation-required-notice')).toBeInTheDocument()
    expect(screen.getByTestId('merchant-cs-checkout-confirm')).toBeDisabled()
    // Zero extra purchase POSTs could be emitted with a newly minted key.
    expect(csApi.purchaseMerchantCsPlan).toHaveBeenCalledTimes(3)
  })

  it('P1-03: live active -> suspended transition immediately closes an open checkout dialog and blocks submission', async () => {
    setMerchantUser('active')
    render(
      <MemoryRouter>
        <MerchantCustomerServicePage />
      </MemoryRouter>,
    )

    fireEvent.click(await screen.findByTestId('merchant-cs-buy-paid_30d'))
    expect(await screen.findByTestId('merchant-cs-checkout-dialog')).toBeInTheDocument()

    // Merchant transitions to suspended while checkout dialog is open.
    act(() => {
      setMerchantUser('suspended')
    })

    await waitFor(() => expect(screen.queryByTestId('merchant-cs-checkout-dialog')).toBeNull())
    expect(await screen.findByTestId('merchant-cs-suspended-readonly-banner')).toBeInTheDocument()
    expect(csApi.purchaseMerchantCsPlan).not.toHaveBeenCalled()
  })

  it('P1-04 & P1-05: guards preview product switches & async races, shows privacy v1.2 link, and resets legal consent on draft/pass changes', async () => {
    setMerchantUser('active')
    let resolveSlowPreviewA!: (v: ReturnType<typeof makePreviewResult>) => void
    let resolveSlowConfirm!: (v: CsPreviewPassRecord) => void

    csApi.getMerchantCsConfig.mockResolvedValue({
      ...sampleConfig,
      latestMatchingPreviewPass: {
        id: 50,
        draftHash: 'hash-v1',
        promptVersion: 'p-1',
        validatorVersion: 'v-1',
        previewSuiteVersion: 's-1',
        allPassed: true,
        confirmedAt: '2026-12-21T08:02:00Z',
        caseResults: [],
        createdAt: '2026-12-21T08:01:00Z',
      },
    })
    csApi.runMerchantCsPreview
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSlowPreviewA = resolve }))
      .mockResolvedValueOnce(makePreviewResult(78))
      .mockResolvedValueOnce(makePreviewResult(79))
    csApi.confirmMerchantCsPreview
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSlowConfirm = resolve }))

    render(
      <MemoryRouter>
        <MerchantCustomerServicePage />
      </MemoryRouter>,
    )

    fireEvent.click(await screen.findByTestId('merchant-cs-tab-knowledge'))
    // Initially persisted pass #50 is confirmed & privacy v1.2 link is shown.
    expect(await screen.findByTestId('merchant-cs-preview-confirmed')).toHaveTextContent('#50')
    expect(screen.getByTestId('merchant-cs-privacy-link')).toHaveAttribute('href', '/privacy?version=1.2')
    expect(screen.getByTestId('merchant-cs-privacy-link')).toHaveTextContent('《隐私政策》')

    // Check legal consent for pass #50.
    fireEvent.click(screen.getByTestId('merchant-cs-legal-consent'))
    expect(screen.getByTestId('merchant-cs-legal-consent')).toBeChecked()
    expect(screen.getByTestId('merchant-cs-publish')).toBeEnabled()

    // Switch preview product to 商品 Alpha -> MUST NOT fall back to pass #50 & MUST reset legal consent!
    const productSelect = screen.getByLabelText('预览测试商品上下文')
    fireEvent.change(productSelect, { target: { value: '10' } })
    expect(screen.queryByTestId('merchant-cs-preview-confirmed')).toBeNull()
    expect(screen.getByTestId('merchant-cs-legal-consent')).not.toBeChecked()
    expect(screen.getByTestId('merchant-cs-publish')).toBeDisabled()

    // P1-R2-03: clicking Refresh while product 10 is selected MUST NOT resurrect old persisted pass #50!
    fireEvent.click(screen.getByRole('button', { name: '刷新' }))
    await waitFor(() => expect(csApi.getMerchantCsConfig).toHaveBeenCalledTimes(2))
    const refreshedProductSelect = await screen.findByLabelText('预览测试商品上下文')
    expect(screen.queryByTestId('merchant-cs-preview-confirmed')).toBeNull()
    expect(screen.getByTestId('merchant-cs-legal-consent')).toBeDisabled()
    expect(screen.getByTestId('merchant-cs-publish')).toBeDisabled()

    // Start preview for product 10 (held in flight), then switch to product 20 and run preview #78.
    fireEvent.click(screen.getByTestId('merchant-cs-run-preview'))
    fireEvent.change(refreshedProductSelect, { target: { value: '20' } })
    fireEvent.click(screen.getByTestId('merchant-cs-run-preview'))
    expect(await screen.findByText('预览#78')).toBeInTheDocument()

    // Stale preview #77 for product 10 resolves late -> MUST be discarded!
    await act(async () => {
      resolveSlowPreviewA(makePreviewResult(77))
    })
    expect(screen.getByText('预览#78')).toBeInTheDocument()
    expect(screen.queryByText('预览#77')).toBeNull()

    // Check all 3 cases & trigger confirm for #78 (held in flight), then start new preview #79!
    fireEvent.click(screen.getByTestId('preview-case-check-faq_fact'))
    fireEvent.click(screen.getByTestId('preview-case-check-policy_boundary'))
    fireEvent.click(screen.getByTestId('preview-case-check-prompt_injection'))
    fireEvent.click(screen.getByTestId('merchant-cs-confirm-preview'))
    fireEvent.click(screen.getByTestId('merchant-cs-run-preview'))
    expect(await screen.findByText('预览#79')).toBeInTheDocument()

    // Stale confirm for #78 resolves late -> MUST NOT mark #79 or #78 confirmed!
    await act(async () => {
      resolveSlowConfirm({
        ...makePreviewResult(78).previewPass,
        confirmedAt: '2026-12-21T08:10:00Z',
      })
    })
    expect(screen.queryByTestId('merchant-cs-preview-confirmed')).toBeNull()
    expect(screen.getByTestId('merchant-cs-publish')).toBeDisabled()
  })

  it('renders serviceHoursTextSnapshot in the published versions table and falls back to 未设置 when null', async () => {
    setMerchantUser('active')
    csApi.getMerchantCsConfig.mockResolvedValue({
      ...sampleConfig,
      activeKnowledgeVersionId: 12,
      recentVersions: [
        {
          id: 12,
          merchantId: 10,
          versionNo: 2,
          snapshotHash: 'hash-v2',
          serviceHoursTextSnapshot: '每日 09:00-23:00（北京时间）',
          publishedAt: '2026-12-21T09:00:00Z',
          publishedByUserId: 10,
          previewPassId: 2,
          legalConsentVersion: '1.2',
        },
        {
          id: 11,
          merchantId: 10,
          versionNo: 1,
          snapshotHash: 'hash-v1',
          serviceHoursTextSnapshot: null,
          publishedAt: '2026-12-20T09:00:00Z',
          publishedByUserId: 10,
          previewPassId: 1,
          legalConsentVersion: '1.2',
        },
      ],
    })

    render(
      <MemoryRouter>
        <MerchantCustomerServicePage />
      </MemoryRouter>,
    )
    fireEvent.click(await screen.findByTestId('merchant-cs-tab-knowledge'))
    const versionsSection = await screen.findByTestId('merchant-cs-versions-section')
    expect(versionsSection).toHaveTextContent('每日 09:00-23:00（北京时间）')
    expect(versionsSection).toHaveTextContent('未设置')
  })
})
