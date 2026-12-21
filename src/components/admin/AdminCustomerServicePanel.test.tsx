import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import AdminCustomerServicePanel from './AdminCustomerServicePanel'
import type { AdminCsObservability, CsPurchaseOrderSummary } from '../../api/customerService'

let grantedActions = new Set<string>()
vi.mock('../../auth/adminAccess', () => ({
  useTabActions: () => (action: string) => grantedActions.has(action),
}))

const csApi = vi.hoisted(() => ({
  getAdminCsRollout: vi.fn(),
  updateAdminCsRollout: vi.fn(),
  listAdminCsMerchants: vi.fn(),
  setAdminCsMerchantPilot: vi.fn(),
  listAdminCsCircuitStates: vi.fn(),
  resetAdminCsCircuitState: vi.fn(),
  listAdminCsPlans: vi.fn(),
  createAdminCsPlan: vi.fn(),
  updateAdminCsPlan: vi.fn(),
  activateAdminCsPlan: vi.fn(),
  deactivateAdminCsPlan: vi.fn(),
  listAdminCsOrders: vi.fn(),
  applyAdminCsRefundAdjustment: vi.fn(),
  applyAdminCsOutageCompensation: vi.fn(),
  listAdminCsEntitlements: vi.fn(),
  listAdminCsQuotaLedger: vi.fn(),
  getAdminCsObservability: vi.fn(),
}))
vi.mock('../../api/customerService', () => csApi)

const aiApi = vi.hoisted(() => ({ getAdminAiSettings: vi.fn() }))
vi.mock('../../api/adminAi', () => aiApi)
const cfgApi = vi.hoisted(() => ({ getAdminConfig: vi.fn() }))
vi.mock('../../api/adminConfig', () => cfgApi)

// Real backend HTTP serializer DTO shape (`formatMerchantPurchaseOrder` in purchase.ts).
function makeRealOrder(overrides: Partial<CsPurchaseOrderSummary> = {}): CsPurchaseOrderSummary {
  return {
    id: 1,
    orderNo: 'MNCS-ORD-1',
    merchantId: 2,
    planId: 1,
    planCode: 'paid_30d',
    planType: 'paid',
    planVersion: 2,
    durationDays: 30,
    includedReplies: 200,
    pricePoints: 100,
    status: 'completed',
    chargedPoints: 100,
    refundedPoints: 0,
    chargePointLogId: 10,
    refundPointLogId: null,
    adjustmentDecidedAt: null,
    adjustmentReasonCategory: null,
    adjustmentReason: null,
    adjustmentOutageEventId: null,
    adjustmentRevokedEntitlement: null,
    createdAt: '2026-12-21T07:00:00Z',
    updatedAt: '2026-12-21T07:00:00Z',
    entitlement: {
      id: 11,
      merchantId: 2,
      periodGroupId: 5,
      purchaseOrderId: 1,
      planType: 'paid',
      status: 'active',
      startsAt: '2026-12-21T07:00:00Z',
      originalEndsAt: '2027-01-20T07:00:00Z',
      endsAt: '2027-01-20T07:00:00Z',
      endedAt: null,
      endReason: null,
      includedReplies: 200,
      bonusReplies: 0,
      usedReplies: 5,
      revokedReplies: 0,
      forfeitedReplies: 0,
      remainingReplies: 195,
      version: 1,
      createdAt: '2026-12-21T07:00:00Z',
      updatedAt: '2026-12-21T07:00:00Z',
    },
    ...overrides,
  }
}

function makeObservability(days: 1 | 7 | 30, overrides: Partial<AdminCsObservability> = {}): AdminCsObservability {
  return {
    window: { days, timeZone: 'Asia/Shanghai', startDate: '2026-12-15', endDate: '2026-12-21', startsAt: '', endsAt: '' },
    costAttribution: {
      totalCalls: days === 30 ? 50 : 5,
      knownUsageCalls: days === 30 ? 48 : 4,
      missingUsageCalls: days === 30 ? 2 : 1,
      knownInputTokens: days === 30 ? 12000 : 1200,
      knownOutputTokens: days === 30 ? 3200 : 320,
      outboundOutcomeUnknownTasks: 2,
      publishedBillableReplies: 3,
      freeClarifies: 1,
      preOutboundSuppressedTasks: 4,
      postGenerationInvalidatedOrRejectedTasks: 2,
      byFeature: [
        { feature: 'customer_service_reply', totalCalls: 5, knownUsageCalls: 4, missingUsageCalls: 1, knownInputTokens: 1200, knownOutputTokens: 320 },
      ],
    },
    topAnomalyBuyers: [
      {
        buyerUserId: days === 30 ? 99 : 42,
        preSalesTasks: 4,
        afterSalesTasks: 1,
        totalTasks: 5,
        suppressedCount: 2,
        dailyLimitHits: 1,
        rateLimitHits: 3,
        guardRejections: 1,
        anomalyScore: 16,
      },
    ],
    anomalyRule: {
      formula: 'suppressedCount * 2 + dailyLimitHits * 3 + rateLimitHits * 2 + guardRejections * 3',
      requiresPositiveAnomalyScore: true,
      maxItems: 20,
      coverageNote: '仅统计已落库 CustomerServiceAiTask 表的任务终态信号；未入队前的同步快速拒绝不计入本表。',
    },
    ...overrides,
  }
}

describe('AdminCustomerServicePanel permission isolation, real DTOs, pagination & races', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    grantedActions = new Set()
    csApi.getAdminCsRollout.mockResolvedValue({
      csPreSalesMode: 'pilot',
      csTrialMode: 'off',
      csPaidPurchaseMode: 'off',
      aiRuntime: {
        version: 1,
        enabled: true,
        apiKeyConfigured: true,
        credentialError: false,
        customerServiceAiEnabled: false,
        customerServiceAiReasoningMode: 'none',
        customerServiceAiAudience: 'pilot',
      },
      processRole: 'api',
      aiOutboundHardDisabled: false,
    })
    csApi.listAdminCsMerchants.mockResolvedValue({
      items: [
        {
          merchantId: 2,
          ownerUserId: 9,
          shopName: '极光旗舰店',
          status: 'active',
          customerServiceAiPilot: true,
          config: null,
          activeService: null,
        },
      ],
      total: 45,
      page: 1,
      pageSize: 30,
    })
    csApi.listAdminCsCircuitStates.mockResolvedValue([
      {
        scope: 'global',
        state: 'open',
        windowStartedAt: '2026-12-21T08:00:00Z',
        windowTotal: 10,
        windowFailures: 6,
        consecutiveFailures: 5,
        openedUntil: '2026-12-21T08:30:00Z',
        lastErrorCode: 'upstream_timeout',
        version: 2,
        updatedAt: '2026-12-21T08:15:00Z',
      },
    ])
    csApi.listAdminCsOrders.mockResolvedValue({
      items: [
        makeRealOrder(),
        makeRealOrder({
          id: 2,
          orderNo: 'MNCS-ORD-DECIDED',
          adjustmentDecidedAt: '2026-12-21T08:00:00Z',
          adjustmentReasonCategory: 'no_refund',
          adjustmentReason: '经核实不予退款',
        }),
        makeRealOrder({
          id: 3,
          orderNo: 'MNCS-ORD-TRIAL',
          planCode: 'trial_7d',
          planType: 'trial',
          planVersion: 1,
          durationDays: 7,
          includedReplies: 50,
          pricePoints: 0,
          chargedPoints: 0,
        }),
        makeRealOrder({
          id: 4,
          orderNo: 'MNCS-ORD-NO-ENT',
          entitlement: null,
        }),
      ],
      total: 45,
      page: 1,
      pageSize: 30,
    })
    csApi.getAdminCsObservability.mockImplementation(({ days }: { days?: 1 | 7 | 30 }) =>
      Promise.resolve(makeObservability(days ?? 7)),
    )
  })

  it('customer_service.read-only admin never calls /admin/ai/config or /admin/config and sees zero write buttons', async () => {
    render(<AdminCustomerServicePanel />)
    expect(await screen.findByText('极光旗舰店')).toBeInTheDocument()
    expect(screen.queryByTestId('admin-cs-save-rollout')).toBeNull()
    expect(screen.queryByTestId('admin-cs-pilot-toggle-2')).toBeNull()
    expect(screen.queryByTestId('admin-cs-reset-circuit-global')).toBeNull()

    // Audit tab: zero refund / compensation buttons, real DTO fields rendered accurately.
    fireEvent.click(screen.getByTestId('admin-cs-subtab-audit'))
    expect(await screen.findByText('MNCS-ORD-1')).toBeInTheDocument()
    expect(screen.getAllByText(/paid_30d（付费 v2 · 30天\/200次）/).length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText(/trial_7d（试用 v1 · 7天\/50次）/)).toBeInTheDocument()
    expect(screen.queryByTestId('admin-cs-refund-MNCS-ORD-1')).toBeNull()
    expect(screen.queryByTestId('admin-cs-comp-MNCS-ORD-1')).toBeNull()

    // Zero cross-permission requests!
    expect(aiApi.getAdminAiSettings).not.toHaveBeenCalled()
    expect(cfgApi.getAdminConfig).not.toHaveBeenCalled()
  })

  it('P1-01 & P2-03: real order DTO enables paid refund/comp buttons, disables decided/trial refunds, and supports multi-page pagination', async () => {
    grantedActions = new Set(['manage', 'adjustBilling'])
    render(<AdminCustomerServicePanel />)
    expect(await screen.findByText('极光旗舰店')).toBeInTheDocument()

    // Pilot merchants pagination (total=45, pageSize=30 -> next page calls page=2).
    fireEvent.click(screen.getByTestId('admin-cs-merchants-next-page'))
    await waitFor(() =>
      expect(csApi.listAdminCsMerchants).toHaveBeenCalledWith(expect.objectContaining({ page: 2, pageSize: 30 })),
    )

    // Billing Audit tab with real backend DTO fields:
    fireEvent.click(screen.getByTestId('admin-cs-subtab-audit'))
    expect(await screen.findByTestId('admin-cs-refund-MNCS-ORD-1')).toBeEnabled()
    expect(screen.getByTestId('admin-cs-comp-MNCS-ORD-1')).toBeEnabled()
    // Already decided one-time refund adjustment -> refund button disabled!
    expect(screen.getByTestId('admin-cs-refund-MNCS-ORD-DECIDED')).toBeDisabled()
    expect(screen.getByText('经核实不予退款')).toBeInTheDocument()
    // Trial order -> refund disabled, active entitlement compensation allowed.
    expect(screen.getByTestId('admin-cs-refund-MNCS-ORD-TRIAL')).toBeDisabled()
    expect(screen.getByTestId('admin-cs-comp-MNCS-ORD-TRIAL')).toBeEnabled()
    // P2-R2-04: missing entitlement (`entitlement: null`) -> outage compensation MUST be disabled!
    expect(screen.getByTestId('admin-cs-comp-MNCS-ORD-NO-ENT')).toBeDisabled()

    // P2-R2-03: switching refund category from `outage_refund` to `billing_error` clears & omits `outageEventId`.
    csApi.applyAdminCsRefundAdjustment.mockResolvedValue({ replayed: false })
    fireEvent.click(screen.getByTestId('admin-cs-refund-MNCS-ORD-1'))
    const categorySelect = await screen.findByDisplayValue('商家取消 (merchant_cancel)')
    fireEvent.change(categorySelect, { target: { value: 'outage_refund' } })
    fireEvent.change(screen.getByPlaceholderText(/OUTAGE-/), { target: { value: 'OUTAGE-TEST-01' } })
    fireEvent.change(categorySelect, { target: { value: 'billing_error' } })
    const reasonTextarea = document.querySelector('textarea')!
    fireEvent.change(reasonTextarea, { target: { value: '计费差错部分退款' } })
    fireEvent.click(screen.getByRole('button', { name: '确认执行退款调整' }))
    await waitFor(() => expect(csApi.applyAdminCsRefundAdjustment).toHaveBeenCalledTimes(1))
    const [, refundPayload] = csApi.applyAdminCsRefundAdjustment.mock.calls[0]
    expect(refundPayload.reasonCategory).toBe('billing_error')
    expect('outageEventId' in refundPayload).toBe(false)

    // Orders pagination -> page 2.
    fireEvent.click(screen.getByTestId('admin-cs-audit-orders-next-page'))
    await waitFor(() =>
      expect(csApi.listAdminCsOrders).toHaveBeenCalledWith(expect.objectContaining({ page: 2, pageSize: 30 })),
    )
  })

  it('P2-R2-02: delayed togglePilot completion refreshes using CURRENT search filter, never reverting to old filter', async () => {
    grantedActions = new Set(['manage'])
    let resolvePilot!: () => void
    csApi.setAdminCsMerchantPilot.mockImplementation(() => new Promise<void>((resolve) => { resolvePilot = resolve }))
    csApi.listAdminCsMerchants.mockImplementation(({ search }: { search?: string } = {}) =>
      Promise.resolve({
        items: [
          {
            merchantId: search === 'New' ? 99 : 2,
            ownerUserId: 9,
            shopName: search === 'New' ? 'New 店铺' : '极光旗舰店',
            status: 'active',
            customerServiceAiPilot: true,
            config: null,
            activeService: null,
          },
        ],
        total: 1,
        page: 1,
        pageSize: 30,
      }),
    )

    render(<AdminCustomerServicePanel />)
    expect(await screen.findByText('极光旗舰店')).toBeInTheDocument()

    // Click togglePilot (held in flight), then immediately search 'New' so search results load first.
    fireEvent.click(screen.getByTestId('admin-cs-pilot-toggle-2'))
    fireEvent.change(screen.getByPlaceholderText('搜索店铺名称'), { target: { value: 'New' } })
    expect(await screen.findByText('New 店铺')).toBeInTheDocument()

    // Now the older togglePilot POST resolves -> refresh MUST query with `search: 'New'`, NEVER reverting to empty search!
    await act(async () => {
      resolvePilot()
    })
    await waitFor(() => expect(csApi.listAdminCsMerchants).toHaveBeenCalledTimes(3))
    expect(csApi.listAdminCsMerchants.mock.calls[2][0]).toMatchObject({ search: 'New', page: 1 })
    expect(screen.getByText('New 店铺')).toBeInTheDocument()
  })

  it('P2-02 & P2-04: observability separates dailyLimitHits vs rateLimitHits, shows coverageNote, and ignores out-of-order responses', async () => {
    grantedActions = new Set(['manage'])
    let resolveSlow7d!: (v: AdminCsObservability) => void
    let callCount = 0
    csApi.getAdminCsObservability.mockImplementation(({ days }: { days?: 1 | 7 | 30 }) => {
      callCount += 1
      if (callCount === 1 && days === 7) {
        return new Promise<AdminCsObservability>((resolve) => { resolveSlow7d = resolve })
      }
      return Promise.resolve(makeObservability(days ?? 7))
    })

    render(<AdminCustomerServicePanel />)
    expect(await screen.findByTestId('admin-cs-save-rollout')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('admin-cs-subtab-observability'))

    // Rapidly switch 7d -> 30d while initial 7d request is still in flight.
    fireEvent.click(screen.getByRole('button', { name: '近 30 天' }))
    expect(await screen.findByTestId('admin-cs-top-anomaly-table')).toHaveTextContent('#99')
    expect(screen.getByTestId('admin-cs-top-anomaly-table')).toHaveTextContent('分钟频控命中')
    expect(screen.getByTestId('admin-cs-obs-coverage-note')).toHaveTextContent('CustomerServiceAiTask')
    expect(screen.getByTestId('admin-cs-obs-missing-usage-alert')).toHaveTextContent('NULL 严禁计为 0 成本')

    // Now the stale 7d request resolves late -> MUST NOT overwrite 30d data (#99 stays, #42 never appears)!
    await act(async () => {
      resolveSlow7d(makeObservability(7))
    })
    expect(screen.getByTestId('admin-cs-top-anomaly-table')).toHaveTextContent('#99')
    expect(screen.getByTestId('admin-cs-top-anomaly-table')).not.toHaveTextContent('#42')
  })
})
