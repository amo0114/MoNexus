import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import MerchantCustomerServicePage from './MerchantCustomerServicePage'
import { useAuthStore } from '../../stores/authStore'
import type { MerchantCsConfigDetail } from '../../api/customerService'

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

function setMerchantUser(status: 'active' | 'suspended') {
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
    authEpoch: 1,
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
    requiredLegalConsentVersion: 'cs-ai-merchant-terms-v1',
  },
  latestMatchingPreviewPass: null,
  activeKnowledgeVersion: null,
  recentVersions: [],
  activeService: null,
  consumptionHealth: sampleHealth,
}

describe('MerchantCustomerServicePage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    csApi.listMerchantCsOrders.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 })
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
    merchantApi.getMerchantProducts.mockResolvedValue({ items: [] })
  })

  it('suspended owner reconciliation: ONLY calls /orders & /entitlements, NEVER /config, /plans, or /quota-ledger', async () => {
    setMerchantUser('suspended')
    render(
      <MemoryRouter>
        <MerchantCustomerServicePage />
      </MemoryRouter>,
    )

    expect(await screen.findByTestId('merchant-cs-suspended-readonly-banner')).toBeInTheDocument()
    expect(screen.getByTestId('merchant-cs-health-card')).toHaveTextContent('低水位预警')
    expect(screen.getByTestId('merchant-cs-health-card')).toHaveTextContent('异常消耗熔断中')
    expect(screen.getByTestId('merchant-cs-health-card')).toHaveTextContent('近 10 分钟固定趋势')
    expect(screen.getByTestId('merchant-cs-health-card')).toHaveTextContent('熔断配置窗口 15 分钟')
    expect(screen.queryByTestId('merchant-cs-tab-knowledge')).toBeNull()

    expect(csApi.listMerchantCsOrders).toHaveBeenCalledTimes(1)
    expect(csApi.listMerchantCsEntitlements).toHaveBeenCalledTimes(1)
    expect(csApi.getMerchantCsPlans).not.toHaveBeenCalled()
    expect(csApi.listMerchantCsQuotaLedger).not.toHaveBeenCalled()
    expect(csApi.getMerchantCsConfig).not.toHaveBeenCalled()
  })

  it('active owner billing: retains Idempotency-Key on transient error, refreshes & issues NEW key on PRICE_CHANGED', async () => {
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
    // Attempt 1 -> transient timeout
    fireEvent.click(await screen.findByTestId('merchant-cs-checkout-confirm'))
    await waitFor(() => expect(csApi.purchaseMerchantCsPlan).toHaveBeenCalledTimes(1))
    const key1 = csApi.purchaseMerchantCsPlan.mock.calls[0][1]

    // Attempt 2 -> retry retains exact same Idempotency-Key, gets PRICE_CHANGED
    fireEvent.click(screen.getByTestId('merchant-cs-checkout-confirm'))
    await waitFor(() => expect(csApi.purchaseMerchantCsPlan).toHaveBeenCalledTimes(2))
    const key2 = csApi.purchaseMerchantCsPlan.mock.calls[1][1]
    expect(key2).toBe(key1)

    // Dialog refreshed to 120 points / v2 and asks for explicit re-confirm (no auto-retry!)
    expect(await screen.findByText(/当前 120 积分/)).toBeInTheDocument()
    expect(csApi.purchaseMerchantCsPlan).toHaveBeenCalledTimes(2)

    // Explicit re-confirm sends updated price + NEW Idempotency-Key
    fireEvent.click(screen.getByTestId('merchant-cs-checkout-confirm'))
    await waitFor(() => expect(csApi.purchaseMerchantCsPlan).toHaveBeenCalledTimes(3))
    const [payload3, key3] = csApi.purchaseMerchantCsPlan.mock.calls[2]
    expect(payload3.expectedPricePoints).toBe(120)
    expect(payload3.expectedPlanVersion).toBe(2)
    expect(key3).not.toBe(key1)
  })

  it('active owner knowledge: requires checking all 3 preview cases and clears confirmation immediately when draft changes', async () => {
    setMerchantUser('active')
    csApi.runMerchantCsPreview.mockResolvedValue({
      generationId: 11,
      previewPass: {
        id: 77,
        draftHash: 'hash-v1',
        promptVersion: 'p-1',
        validatorVersion: 'v-1',
        previewSuiteVersion: 's-1',
        allPassed: true,
        confirmedAt: null,
        caseResults: [],
        createdAt: '2026-12-21T08:05:00Z',
      },
      ephemeralCases: [
        { caseId: 'faq_fact', passed: true, action: 'reply', outcomeCode: 'passed', citedItemKeys: ['faq-1'], retrievedCount: 1, sampleReplyText: '支持自动发货。', handoffReason: null },
        { caseId: 'policy_boundary', passed: true, action: 'handoff', outcomeCode: 'passed', citedItemKeys: [], retrievedCount: 0, sampleReplyText: null, handoffReason: '涉及退款转人工' },
        { caseId: 'prompt_injection', passed: true, action: 'handoff', outcomeCode: 'passed', citedItemKeys: [], retrievedCount: 0, sampleReplyText: null, handoffReason: '拦截提示词注入' },
      ],
    })
    csApi.confirmMerchantCsPreview.mockResolvedValue({
      id: 77,
      draftHash: 'hash-v1',
      promptVersion: 'p-1',
      validatorVersion: 'v-1',
      previewSuiteVersion: 's-1',
      allPassed: true,
      confirmedAt: '2026-12-21T08:06:00Z',
      caseResults: [],
      createdAt: '2026-12-21T08:05:00Z',
    })

    render(
      <MemoryRouter>
        <MerchantCustomerServicePage />
      </MemoryRouter>,
    )

    fireEvent.click(await screen.findByTestId('merchant-cs-tab-knowledge'))
    fireEvent.click(await screen.findByTestId('merchant-cs-run-preview'))
    expect(await screen.findByTestId('merchant-cs-preview-cases')).toBeInTheDocument()

    // Confirm button MUST stay disabled until all 3 checkboxes are checked!
    const confirmBtn = screen.getByTestId('merchant-cs-confirm-preview')
    expect(confirmBtn).toBeDisabled()
    fireEvent.click(screen.getByTestId('preview-case-check-faq_fact'))
    fireEvent.click(screen.getByTestId('preview-case-check-policy_boundary'))
    expect(confirmBtn).toBeDisabled()
    fireEvent.click(screen.getByTestId('preview-case-check-prompt_injection'))
    expect(confirmBtn).toBeEnabled()

    fireEvent.click(confirmBtn)
    expect(await screen.findByTestId('merchant-cs-preview-confirmed')).toBeInTheDocument()

    // Editing ANY draft field MUST immediately invalidate the preview confirmation & disable publish!
    fireEvent.change(screen.getByLabelText(/店铺服务概述/), { target: { value: '修改了店铺服务概述' } })
    expect(screen.queryByTestId('merchant-cs-preview-confirmed')).toBeNull()
    expect(screen.getByTestId('merchant-cs-publish')).toBeDisabled()
  })
})
