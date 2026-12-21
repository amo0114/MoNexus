import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import AdminCustomerServicePanel from './AdminCustomerServicePanel'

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

describe('AdminCustomerServicePanel permission isolation & observability', () => {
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
      total: 1,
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
        {
          id: 1,
          orderNo: 'MNCS-ORD-1',
          merchantId: 2,
          planId: 1,
          planCodeSnapshot: 'paid_30d',
          planLabelSnapshot: '标准 30 天',
          planTypeSnapshot: 'paid',
          durationDaysSnapshot: 30,
          includedRepliesSnapshot: 200,
          chargedPoints: 100,
          refundedPoints: 0,
          status: 'completed',
          adjustmentDecisionKey: null,
          adjustmentReasonCategory: null,
          adjustmentOutageEventId: null,
          adjustmentRevokedEntitlement: null,
          adjustmentNote: null,
          adjustedAt: null,
          createdAt: '2026-12-21T07:00:00Z',
          entitlement: null,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 30,
    })
    csApi.getAdminCsObservability.mockResolvedValue({
      window: { days: 7, timeZone: 'Asia/Shanghai', startDate: '2026-12-15', endDate: '2026-12-21', startsAt: '', endsAt: '' },
      costAttribution: {
        totalCalls: 5,
        knownUsageCalls: 4,
        missingUsageCalls: 1,
        knownInputTokens: 1200,
        knownOutputTokens: 320,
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
          buyerUserId: 42,
          preSalesTasks: 4,
          afterSalesTasks: 1,
          totalTasks: 5,
          suppressedCount: 2,
          dailyLimitHits: 1,
          guardRejections: 1,
          anomalyScore: 10,
        },
      ],
      anomalyRule: {
        formula: 'suppressedCount*2 + dailyLimitHits*3 + guardRejections*3',
        requiresPositiveAnomalyScore: true,
        maxItems: 20,
      },
    })
  })

  it('customer_service.read-only admin never calls /admin/ai/config or /admin/config and sees zero write buttons', async () => {
    render(<AdminCustomerServicePanel />)
    expect(await screen.findByText('极光旗舰店')).toBeInTheDocument()
    expect(screen.queryByTestId('admin-cs-save-rollout')).toBeNull()
    expect(screen.queryByTestId('admin-cs-pilot-toggle-2')).toBeNull()
    expect(screen.queryByTestId('admin-cs-reset-circuit-global')).toBeNull()

    // Audit tab: zero refund / compensation buttons
    fireEvent.click(screen.getByTestId('admin-cs-subtab-audit'))
    expect(await screen.findByText('MNCS-ORD-1')).toBeInTheDocument()
    expect(screen.queryByTestId('admin-cs-refund-MNCS-ORD-1')).toBeNull()
    expect(screen.queryByTestId('admin-cs-comp-MNCS-ORD-1')).toBeNull()

    // Zero cross-permission requests!
    expect(aiApi.getAdminAiSettings).not.toHaveBeenCalled()
    expect(cfgApi.getAdminConfig).not.toHaveBeenCalled()
  })

  it('grants manage controls without billing adjust, and renders observability NULL usage warning + opt-in masked email', async () => {
    grantedActions = new Set(['manage'])
    render(<AdminCustomerServicePanel />)
    expect(await screen.findByTestId('admin-cs-save-rollout')).toBeInTheDocument()
    expect(screen.getByTestId('admin-cs-reset-circuit-global')).toBeEnabled()

    // Still NO billing adjustment buttons without customer_service.billing.adjust!
    fireEvent.click(screen.getByTestId('admin-cs-subtab-audit'))
    expect(await screen.findByText('MNCS-ORD-1')).toBeInTheDocument()
    expect(screen.queryByTestId('admin-cs-refund-MNCS-ORD-1')).toBeNull()

    // Observability tab: NULL usage & outboundOutcomeUnknown warning, maskedEmail opt-in
    fireEvent.click(screen.getByTestId('admin-cs-subtab-observability'))
    expect(await screen.findByTestId('admin-cs-obs-missing-usage-alert')).toHaveTextContent('NULL 严禁计为 0 成本')
    expect(screen.getByTestId('admin-cs-top-anomaly-table')).toHaveTextContent('#42')
    expect(csApi.getAdminCsObservability).toHaveBeenCalledWith({ days: 7, includeMaskedEmail: false })

    fireEvent.click(screen.getByTestId('admin-cs-obs-include-email'))
    await waitFor(() => expect(csApi.getAdminCsObservability).toHaveBeenLastCalledWith({ days: 7, includeMaskedEmail: true }))
  })
})
