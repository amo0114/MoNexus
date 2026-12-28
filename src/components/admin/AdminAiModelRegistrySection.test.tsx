import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import AdminAiModelRegistrySection from './AdminAiModelRegistrySection'
import * as api from '../../api/adminAi'

vi.mock('../../api/adminAi', () => ({
  listAdminAiModelRegistry: vi.fn(),
  discoverAdminAiModelMetadata: vi.fn(),
  createAdminAiModelRegistry: vi.fn(),
  updateAdminAiModelRegistry: vi.fn(),
  verifyAdminAiModelRegistry: vi.fn(),
  disableAdminAiModelRegistry: vi.fn(),
  restoreBuiltinAdminAiModelRegistry: vi.fn(),
}))

const baseSettings: api.AdminAiSettings = {
  version: 7,
  source: 'database',
  enabled: true,
  productCopilotEnabled: true,
  merchantAgentEnabled: true,
  merchantAgentReasoningMode: 'default',
  merchantAgentAudience: 'pilot',
  merchantWorkbenchEnabled: true,
  customerServiceAiEnabled: false,
  customerServiceAiReasoningMode: 'none',
  customerServiceAiAudience: 'pilot',
  aiOutboundHardDisabled: false,
  apiKeyConfigured: true,
  apiKeyLast4: '9988',
  credentialError: false,
  encryptionReady: true,
  protocol: 'openai_chat',
  baseUrl: 'https://api.oai-o.com/v1',
  model: 'deepseek-v4.1-flash',
  outputMode: 'json_object',
  reasoningMode: 'none',
  chatTokenParameter: 'max_tokens',
}

const unknownResolution: api.AdminAiModelResolution = {
  status: 'unknown',
  source: 'unregistered',
  channelKey: 'openai_chat|https://api.oai-o.com/v1|deepseek-v4.1-flash',
  protocol: 'openai_chat',
  baseUrlNormalized: 'https://api.oai-o.com/v1',
  modelId: 'deepseek-v4.1-flash',
  registryId: null,
  capabilityRevision: 'unregistered',
  catalogVersion: 'builtin-v2-20261222',
  contextWindowTokens: null,
  maxInputTokens: null,
  maxOutputTokens: null,
  sourceKind: null,
  verifiedAt: null,
  hasPendingRevision: false,
  replyEligible: false,
  previewEligible: false,
  draftEligible: false,
  capabilityDeficits: [],
}

function makeListResponse(overrides: Partial<api.AdminAiModelRegistryListResponse> = {}): api.AdminAiModelRegistryListResponse {
  return {
    currentRuntime: {
      version: 7,
      source: 'database',
      enabled: true,
      customerServiceAiEnabled: false,
      protocol: 'openai_chat',
      baseUrl: 'https://api.oai-o.com/v1',
      model: 'deepseek-v4.1-flash',
      apiKeyConfigured: true,
      credentialError: false,
      aiOutboundHardDisabled: false,
      csConfigReady: false,
      csPreviewReady: false,
      csDraftReady: false,
    },
    currentResolution: unknownResolution,
    currentRegistryItem: null,
    activeSubscriptionCount: 0,
    items: [],
    pagination: { page: 1, pageSize: 20, total: 0 },
    ...overrides,
  }
}

function makeRow(overrides: Partial<api.AdminAiModelRegistryItem> = {}): api.AdminAiModelRegistryItem {
  return {
    id: 11,
    protocol: 'openai_chat',
    baseUrlNormalized: 'https://api.oai-o.com/v1',
    modelId: 'deepseek-v4.1-flash',
    status: 'pending',
    contextWindowTokens: null,
    maxInputTokens: null,
    maxOutputTokens: null,
    sourceKind: null,
    evidenceNote: null,
    verifiedAt: null,
    pendingRevision: 1,
    pendingCapabilities: {
      contextWindowTokens: 65536,
      maxInputTokens: null,
      maxOutputTokens: 4096,
    },
    pendingEvidence: {
      sourceKind: 'channel_models',
      evidenceNote: '渠道 /models 自动识别（2026-12-22）',
      discoveredAt: '2026-12-22T04:00:00.000Z',
      declaredMinContextTokens: 131072,
      truncationRule: 'conservative_tier_floor',
      discoveredRuntimeVersion: 7,
    },
    probeStatus: 'idle',
    probeRevision: 0,
    probeStartedAt: null,
    probeFinishedAt: null,
    probeErrorCode: null,
    probeInputTokens: null,
    probeOutputTokens: null,
    version: 1,
    capabilityRevision: 0,
    hasBuiltinDefault: false,
    builtinDefaultCapabilities: null,
    replyEligible: false,
    previewEligible: false,
    draftEligible: false,
    capabilityDeficits: [],
    createdBy: 1,
    updatedBy: 1,
    createdAt: '2026-12-22T04:00:00.000Z',
    updatedAt: '2026-12-22T04:00:00.000Z',
    ...overrides,
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(api.listAdminAiModelRegistry).mockResolvedValue(makeListResponse())
})

describe('AdminAiModelRegistrySection', () => {
  it('blocks one-click registration when runtime form has unsaved edits (dirty guard)', async () => {
    render(
      <AdminAiModelRegistrySection
        runtimeSettings={baseSettings}
        runtimeDirty={true}
        onRuntimeChanged={vi.fn()}
      />,
    )
    expect(await screen.findByTestId('runtime-dirty-registry-warning')).toHaveTextContent('先点击「保存 AI 配置」')
    expect(screen.getByTestId('btn-register-current-model')).toBeDisabled()
  })

  it('auto-discovers channel metadata, displays conflict & ambiguous max_tokens, saves pending, then verifies to enabled', async () => {
    const onRuntimeChanged = vi.fn()
    vi.mocked(api.discoverAdminAiModelMetadata).mockResolvedValue({
      runtimeVersion: 7,
      report: {
        status: 'matched',
        protocol: 'openai_chat',
        baseUrlNormalized: 'https://api.oai-o.com/v1',
        modelId: 'deepseek-v4.1-flash',
        discoveredAt: '2026-12-22T04:00:00.000Z',
        scannedCount: 42,
        matchedEntryCount: 1,
        aliasResolvedId: null,
        hasConflict: true,
        hasBelowMinimumDeclaration: false,
        evidences: [
          {
            field: 'context_length',
            semantic: 'context_window',
            value: 131072,
            source: 'channel_models',
            trustedForPrefill: true,
          },
          {
            field: 'max_tokens',
            semantic: 'ambiguous_max_tokens',
            value: 4096,
            source: 'channel_models',
            trustedForPrefill: false,
          },
        ],
        declaredMinContextTokens: 131072,
        suggestedContextWindowTokens: 65536,
        suggestedMaxInputTokens: null,
        suggestedMaxOutputTokens: 4096,
        truncationRule: 'conservative_tier_floor',
        officialReference: {
          vendor: 'deepseek',
          modelId: 'deepseek-chat',
          contextWindowTokens: 64000,
          maxInputTokens: null,
          maxOutputTokens: 8192,
          sameOfficialChannel: false,
          referenceOnly: true,
        },
      },
    })

    const pendingRow = makeRow()
    vi.mocked(api.createAdminAiModelRegistry).mockResolvedValue({ item: pendingRow })

    const enabledRow = makeRow({
      status: 'enabled',
      contextWindowTokens: 65536,
      maxOutputTokens: 4096,
      sourceKind: 'channel_models',
      evidenceNote: '渠道 /models 自动识别（2026-12-22）',
      verifiedAt: '2026-12-22T04:01:00.000Z',
      pendingCapabilities: null,
      pendingEvidence: null,
      probeStatus: 'passed',
      version: 3,
      capabilityRevision: 1,
      replyEligible: true,
      previewEligible: true,
      draftEligible: true,
    })

    const trustedResolution: api.AdminAiModelResolution = {
      ...unknownResolution,
      status: 'trusted',
      source: 'registry',
      registryId: 11,
      capabilityRevision: 'reg:11:1',
      contextWindowTokens: 65536,
      maxOutputTokens: 4096,
      sourceKind: 'channel_models',
      verifiedAt: '2026-12-22T04:01:00.000Z',
      replyEligible: true,
      previewEligible: true,
      draftEligible: true,
    }

    vi.mocked(api.listAdminAiModelRegistry)
      .mockResolvedValueOnce(makeListResponse())
      .mockResolvedValueOnce(
        makeListResponse({
          currentResolution: { ...unknownResolution, status: 'pending', source: 'pending_registration', registryId: 11 },
          items: [pendingRow],
        }),
      )
      .mockResolvedValueOnce(
        makeListResponse({
          currentResolution: trustedResolution,
          items: [enabledRow],
        }),
      )

    vi.mocked(api.verifyAdminAiModelRegistry).mockResolvedValue({
      ok: true,
      promoted: true,
      probeErrorCode: null,
      latencyMs: 320,
      item: enabledRow,
      currentResolution: trustedResolution,
      downgradedCsPaidPurchaseMode: null,
      downgradedCsTrialMode: null,
    })

    render(
      <AdminAiModelRegistrySection
        runtimeSettings={baseSettings}
        runtimeDirty={false}
        onRuntimeChanged={onRuntimeChanged}
      />,
    )

    expect(await screen.findByTestId('admin-ai-model-resolution-banner')).toHaveTextContent('未登记模型（安全拒绝）')
    fireEvent.click(screen.getByTestId('btn-register-current-model'))

    await screen.findByTestId('admin-ai-discovery-report')
    expect(screen.getByTestId('discovery-conflict-warning')).toBeInTheDocument()
    expect(screen.getByText(/仅展示，不参与自动预填/)).toBeInTheDocument()
    expect(screen.getByTestId('discovery-official-reference')).toHaveTextContent('非本渠道规格，仅参考，未自动预填')
    expect(screen.getByLabelText(/受信任上下文窗口/)).toHaveValue(65536)
    expect(screen.getByLabelText(/最大输出上限/)).toHaveValue(4096)

    fireEvent.click(screen.getByTestId('btn-save-registry-entry'))
    await waitFor(() =>
      expect(api.createAdminAiModelRegistry).toHaveBeenCalledWith(
        expect.objectContaining({
          expectedRuntimeVersion: 7,
          protocol: 'openai_chat',
          baseUrl: 'https://api.oai-o.com/v1',
          modelId: 'deepseek-v4.1-flash',
          contextWindowTokens: 65536,
          maxOutputTokens: 4096,
          sourceKind: 'channel_models',
        }),
      ),
    )

    const verifyBtn = await screen.findByTestId('btn-banner-verify-current')
    fireEvent.click(verifyBtn)
    await waitFor(() =>
      expect(api.verifyAdminAiModelRegistry).toHaveBeenCalledWith(11, {
        expectedVersion: 1,
        expectedRuntimeVersion: 7,
      }),
    )

    expect(await screen.findByTestId('admin-ai-probe-feedback')).toHaveTextContent('验证通过并已启用')
    expect(await screen.findByTestId('admin-ai-model-resolution-banner')).toHaveTextContent('管理员登记已核验')
    expect(onRuntimeChanged).toHaveBeenCalled()
  })

  it('requires manual confirmation checkbox for manual entries and does not auto-prefill cross-channel official reference (R19/R29)', async () => {
    vi.mocked(api.listAdminAiModelRegistry).mockResolvedValue(
      makeListResponse({
        currentRuntime: {
          ...makeListResponse().currentRuntime,
          model: 'gpt-4o-mini',
        },
        currentResolution: {
          ...unknownResolution,
          channelKey: 'openai_chat|https://api.oai-o.com/v1|gpt-4o-mini',
          modelId: 'gpt-4o-mini',
        },
      }),
    )
    vi.mocked(api.discoverAdminAiModelMetadata).mockResolvedValue({
      runtimeVersion: 7,
      report: {
        status: 'metadata_missing',
        protocol: 'openai_chat',
        baseUrlNormalized: 'https://api.oai-o.com/v1',
        modelId: 'gpt-4o-mini',
        discoveredAt: '2026-12-22T04:00:00.000Z',
        scannedCount: 10,
        matchedEntryCount: 1,
        aliasResolvedId: null,
        hasConflict: false,
        hasBelowMinimumDeclaration: false,
        evidences: [],
        declaredMinContextTokens: null,
        suggestedContextWindowTokens: null,
        suggestedMaxInputTokens: null,
        suggestedMaxOutputTokens: null,
        truncationRule: null,
        officialReference: {
          vendor: 'openai',
          modelId: 'gpt-4o-mini',
          contextWindowTokens: 128000,
          maxInputTokens: null,
          maxOutputTokens: 16384,
          sameOfficialChannel: false,
          referenceOnly: true,
        },
      },
    })

    render(
      <AdminAiModelRegistrySection
        runtimeSettings={{ ...baseSettings, model: 'gpt-4o-mini' }}
        runtimeDirty={false}
        onRuntimeChanged={vi.fn()}
      />,
    )

    await screen.findByTestId('btn-register-current-model')
    fireEvent.click(screen.getByTestId('btn-register-current-model'))
    await screen.findByTestId('discovery-official-reference')

    // Cross-channel official reference MUST NOT auto-prefill contextWindowTokens.
    expect(screen.getByLabelText(/受信任上下文窗口/)).toHaveValue(null)
    fireEvent.change(screen.getByLabelText(/受信任上下文窗口/), { target: { value: '32768' } })
    fireEvent.change(screen.getByLabelText(/最大输出上限/), { target: { value: '4096' } })
    fireEvent.change(screen.getByLabelText(/来源说明/), { target: { value: '中转站文档 2026-12-22 核实' } })

    // Submitting without checking manualConfirmed must show validation error and NOT call API.
    fireEvent.click(screen.getByTestId('btn-save-registry-entry'))
    expect(await screen.findByText(/手动填写模式必须勾选确认/)).toBeInTheDocument()
    expect(api.createAdminAiModelRegistry).not.toHaveBeenCalled()

    // Check confirmation and submit.
    vi.mocked(api.createAdminAiModelRegistry).mockResolvedValue({ item: makeRow({ modelId: 'gpt-4o-mini' }) })
    fireEvent.click(screen.getByTestId('mr-manual-confirmed-checkbox'))
    fireEvent.click(screen.getByTestId('btn-save-registry-entry'))
    await waitFor(() =>
      expect(api.createAdminAiModelRegistry).toHaveBeenCalledWith(
        expect.objectContaining({
          sourceKind: 'manual',
          manualConfirmed: true,
          contextWindowTokens: 32768,
          maxOutputTokens: 4096,
        }),
      ),
    )
  })

  it('shows active subscription impact warning on disable and requires explicit checkbox for restore-builtin', async () => {
    const officialRow = makeRow({
      id: 22,
      protocol: 'openai_responses',
      baseUrlNormalized: 'https://api.openai.com/v1',
      modelId: 'gpt-4o-mini',
      status: 'enabled',
      contextWindowTokens: 65536,
      maxOutputTokens: 4096,
      pendingCapabilities: null,
      pendingEvidence: null,
      hasBuiltinDefault: true,
      builtinDefaultCapabilities: {
        vendor: 'openai',
        contextWindowTokens: 128000,
        maxInputTokens: null,
        maxOutputTokens: 16384,
      },
      replyEligible: true,
      previewEligible: true,
      draftEligible: true,
      version: 2,
    })

    const officialResolution: api.AdminAiModelResolution = {
      ...unknownResolution,
      status: 'trusted',
      source: 'registry',
      protocol: 'openai_responses',
      baseUrlNormalized: 'https://api.openai.com/v1',
      modelId: 'gpt-4o-mini',
      registryId: 22,
      contextWindowTokens: 65536,
      maxOutputTokens: 4096,
      replyEligible: true,
      previewEligible: true,
      draftEligible: true,
    }

    vi.mocked(api.listAdminAiModelRegistry).mockResolvedValue(
      makeListResponse({
        currentRuntime: {
          ...makeListResponse().currentRuntime,
          protocol: 'openai_responses',
          baseUrl: 'https://api.openai.com/v1',
          model: 'gpt-4o-mini',
        },
        currentResolution: officialResolution,
        activeSubscriptionCount: 5,
        items: [officialRow],
      }),
    )
    vi.mocked(api.disableAdminAiModelRegistry).mockResolvedValue({
      item: { ...officialRow, status: 'disabled', version: 3 },
      currentResolution: { ...officialResolution, status: 'blocked', source: 'disabled', replyEligible: false },
      downgradedCsPaidPurchaseMode: { from: 'all', to: 'off' },
      downgradedCsTrialMode: null,
    })
    vi.mocked(api.restoreBuiltinAdminAiModelRegistry).mockResolvedValue({
      restoredId: 22,
      currentResolution: { ...officialResolution, source: 'builtin', registryId: null, contextWindowTokens: 128000 },
      downgradedCsPaidPurchaseMode: null,
      downgradedCsTrialMode: null,
    })

    render(
      <AdminAiModelRegistrySection
        runtimeSettings={{
          ...baseSettings,
          protocol: 'openai_responses',
          baseUrl: 'https://api.openai.com/v1',
          model: 'gpt-4o-mini',
        }}
        runtimeDirty={false}
        onRuntimeChanged={vi.fn()}
      />,
    )

    await screen.findByTestId('registry-row-22')
    fireEvent.click(screen.getByTestId('btn-disable-row-22'))
    expect(await screen.findByTestId('disable-confirm-panel')).toHaveTextContent('当前有 5 个活跃付费客服订阅')
    fireEvent.click(screen.getByTestId('btn-confirm-disable'))
    await waitFor(() =>
      expect(api.disableAdminAiModelRegistry).toHaveBeenCalledWith(22, {
        expectedVersion: 2,
        expectedRuntimeVersion: 7,
      }),
    )

    // Restore builtin requires checkbox confirmation.
    fireEvent.click(screen.getByTestId('btn-restore-builtin-row-22'))
    await screen.findByTestId('restore-builtin-confirm-panel')
    expect(screen.getByTestId('btn-confirm-restore-builtin')).toBeDisabled()
    fireEvent.click(screen.getByTestId('restore-builtin-checkbox'))
    expect(screen.getByTestId('btn-confirm-restore-builtin')).not.toBeDisabled()
    fireEvent.click(screen.getByTestId('btn-confirm-restore-builtin'))
    await waitFor(() =>
      expect(api.restoreBuiltinAdminAiModelRegistry).toHaveBeenCalledWith(22, {
        expectedVersion: 2,
        expectedRuntimeVersion: 7,
        confirmRestoreBuiltin: true,
      }),
    )
  })

  it('P1-01 & P2-01: hides discovery for non-current channel, discards stale in-flight discovery on editor switch, and forces manual confirmation when prefilled values are edited', async () => {
    const otherChannelRow = makeRow({
      id: 99,
      protocol: 'openai_chat',
      baseUrlNormalized: 'https://other.example/v1',
      modelId: 'other-model',
      status: 'pending',
      pendingCapabilities: { contextWindowTokens: 32768, maxInputTokens: null, maxOutputTokens: 2048 },
      pendingEvidence: {
        sourceKind: 'manual',
        evidenceNote: '备用渠道说明',
        discoveredAt: null,
        declaredMinContextTokens: null,
        truncationRule: null,
      },
    })

    vi.mocked(api.listAdminAiModelRegistry).mockResolvedValue(
      makeListResponse({
        currentResolution: unknownResolution,
        currentRegistryItem: null,
        items: [otherChannelRow],
        pagination: { page: 1, pageSize: 20, total: 1 },
      }),
    )

    let resolveDiscoveryA!: (v: { runtimeVersion: number; report: api.AdminAiDiscoveryReport }) => void
    vi.mocked(api.discoverAdminAiModelMetadata).mockImplementation(
      () => new Promise(resolve => { resolveDiscoveryA = resolve }),
    )

    render(
      <AdminAiModelRegistrySection
        runtimeSettings={baseSettings}
        runtimeDirty={false}
        onRuntimeChanged={vi.fn()}
      />,
    )

    // 1. Open register for current channel A (starts discovery A), then immediately switch to editing non-current channel B!
    await screen.findByTestId('registry-row-99')
    fireEvent.click(screen.getByTestId('btn-register-current-model'))
    fireEvent.click(screen.getByTestId('btn-edit-row-99'))

    // Non-current channel B MUST NOT show the discovery button!
    expect(screen.queryByTestId('btn-run-discovery')).not.toBeInTheDocument()
    expect(screen.getByLabelText(/受信任上下文窗口/)).toHaveValue(32768)

    // Resolve stale discovery A with 131072 -> MUST be discarded and NOT overwrite channel B's 32768!
    resolveDiscoveryA({
      runtimeVersion: 7,
      report: {
        status: 'matched',
        protocol: 'openai_chat',
        baseUrlNormalized: 'https://api.oai-o.com/v1',
        modelId: 'deepseek-v4.1-flash',
        discoveredAt: '2026-12-22T04:00:00.000Z',
        scannedCount: 5,
        matchedEntryCount: 1,
        aliasResolvedId: null,
        hasConflict: false,
        hasBelowMinimumDeclaration: false,
        evidences: [],
        declaredMinContextTokens: 131072,
        suggestedContextWindowTokens: 131072,
        suggestedMaxInputTokens: null,
        suggestedMaxOutputTokens: 4096,
        truncationRule: 'conservative_tier_floor',
        officialReference: null,
      },
    })
    await waitFor(() => expect(screen.getByLabelText(/受信任上下文窗口/)).toHaveValue(32768))

    // 2. P2-01: Open current channel A with matched discovery prefill, then manually increase contextWindow ->
    // MUST automatically switch sourceKind display to 管理员手动填写 and require confirmation checkbox!
    vi.mocked(api.discoverAdminAiModelMetadata).mockResolvedValue({
      runtimeVersion: 7,
      report: {
        status: 'matched',
        protocol: 'openai_chat',
        baseUrlNormalized: 'https://api.oai-o.com/v1',
        modelId: 'deepseek-v4.1-flash',
        discoveredAt: '2026-12-22T04:00:00.000Z',
        scannedCount: 5,
        matchedEntryCount: 1,
        aliasResolvedId: null,
        hasConflict: false,
        hasBelowMinimumDeclaration: false,
        evidences: [],
        declaredMinContextTokens: 65536,
        suggestedContextWindowTokens: 65536,
        suggestedMaxInputTokens: null,
        suggestedMaxOutputTokens: 4096,
        truncationRule: 'conservative_tier_floor',
        officialReference: null,
      },
    })
    fireEvent.click(screen.getByTestId('btn-register-current-model'))
    await waitFor(() => expect(screen.getByTestId('mr-source-kind-display')).toHaveValue('渠道 /models 自动识别'))
    expect(screen.queryByTestId('mr-manual-confirmed-checkbox')).not.toBeInTheDocument()

    // Manually change contextWindow from 65536 -> 131072: MUST auto-flip to manual + show checkbox!
    fireEvent.change(screen.getByLabelText(/受信任上下文窗口/), { target: { value: '131072' } })
    expect(screen.getByTestId('mr-source-kind-display')).toHaveValue('管理员手动填写')
    expect(screen.getByTestId('mr-manual-confirmed-checkbox')).toBeInTheDocument()
  })

  it('P2-03 & P2-02: resolves currentRegistryItem independently of filtered page, supports pagination, and distinguishes health-check failure on enabled row', async () => {
    const enabledCurrent = makeRow({
      id: 77,
      status: 'enabled',
      contextWindowTokens: 65536,
      maxOutputTokens: 4096,
      pendingCapabilities: null,
      pendingEvidence: null,
      replyEligible: true,
      previewEligible: true,
      draftEligible: true,
      version: 3,
    })
    const trustedRes: api.AdminAiModelResolution = {
      ...unknownResolution,
      status: 'trusted',
      source: 'registry',
      registryId: 77,
      contextWindowTokens: 65536,
      maxOutputTokens: 4096,
      replyEligible: true,
      previewEligible: true,
      draftEligible: true,
    }
    vi.mocked(api.listAdminAiModelRegistry).mockResolvedValue(
      makeListResponse({
        currentResolution: trustedRes,
        currentRegistryItem: enabledCurrent,
        // Current row is NOT in filtered page `items` (e.g., user filtered status=disabled), yet currentRegistryItem knows it!
        items: [enabledCurrent],
        pagination: { page: 1, pageSize: 20, total: 25 },
      }),
    )
    vi.mocked(api.verifyAdminAiModelRegistry).mockResolvedValue({
      ok: false,
      promoted: false,
      probeErrorCode: 'timeout',
      latencyMs: 15000,
      item: { ...enabledCurrent, probeStatus: 'failed', probeErrorCode: 'timeout', version: 4 },
      currentResolution: trustedRes,
      downgradedCsPaidPurchaseMode: null,
      downgradedCsTrialMode: null,
    })

    render(
      <AdminAiModelRegistrySection
        runtimeSettings={baseSettings}
        runtimeDirty={false}
        onRuntimeChanged={vi.fn()}
      />,
    )

    expect(await screen.findByTestId('btn-register-current-model')).toHaveTextContent('编辑当前模型登记')
    expect(screen.getByTestId('mr-pagination')).toHaveTextContent('第 1 / 2 页 · 共 25 条')

    // Health check failure on enabled row must show distinct copy preserving active snapshot
    fireEvent.click(screen.getByTestId('btn-verify-row-77'))
    expect(await screen.findByTestId('admin-ai-probe-feedback')).toHaveTextContent('健康检查失败')
    expect(screen.getByTestId('admin-ai-probe-feedback')).toHaveTextContent('原已启用快照仍保持不变')

    // Pagination next page triggers page=2 query
    fireEvent.click(screen.getByTestId('btn-mr-next-page'))
    await waitFor(() =>
      expect(api.listAdminAiModelRegistry).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2, pageSize: 20 })),
    )
  })

  it('P1-R2-02: invalidates open create_current editor and discards stale v7 discovery when runtime switches to v8', async () => {
    let resolveDiscoveryV7!: (v: { runtimeVersion: number; report: api.AdminAiDiscoveryReport }) => void
    vi.mocked(api.discoverAdminAiModelMetadata).mockImplementation(
      () => new Promise(resolve => { resolveDiscoveryV7 = resolve }),
    )

    const { rerender } = render(
      <AdminAiModelRegistrySection
        runtimeSettings={{ ...baseSettings, version: 7, model: 'deepseek-v4.1-flash' }}
        runtimeDirty={false}
        onRuntimeChanged={vi.fn()}
      />,
    )

    await screen.findByTestId('btn-register-current-model')
    fireEvent.click(screen.getByTestId('btn-register-current-model'))
    expect(screen.getByTestId('admin-ai-model-registry-editor')).toBeInTheDocument()

    // Runtime switches from v7 -> v8 with a new model BEFORE v7 discovery returns!
    const v8Resolution: api.AdminAiModelResolution = {
      ...unknownResolution,
      channelKey: 'openai_chat|https://api.oai-o.com/v1|deepseek-v4.2-pro',
      modelId: 'deepseek-v4.2-pro',
    }
    vi.mocked(api.listAdminAiModelRegistry).mockResolvedValue(
      makeListResponse({
        currentRuntime: { ...makeListResponse().currentRuntime, version: 8, model: 'deepseek-v4.2-pro' },
        currentResolution: v8Resolution,
      }),
    )

    rerender(
      <AdminAiModelRegistrySection
        runtimeSettings={{ ...baseSettings, version: 8, model: 'deepseek-v4.2-pro', modelResolution: v8Resolution }}
        runtimeDirty={false}
        onRuntimeChanged={vi.fn()}
      />,
    )

    // Old v7 create_current editor MUST be closed automatically and stale v7 discovery MUST be discarded!
    await waitFor(() => expect(screen.queryByTestId('admin-ai-model-registry-editor')).not.toBeInTheDocument())
    resolveDiscoveryV7({
      runtimeVersion: 7,
      report: {
        status: 'matched',
        protocol: 'openai_chat',
        baseUrlNormalized: 'https://api.oai-o.com/v1',
        modelId: 'deepseek-v4.1-flash',
        discoveredAt: '2026-12-22T04:00:00.000Z',
        scannedCount: 5,
        matchedEntryCount: 1,
        aliasResolvedId: null,
        hasConflict: false,
        hasBelowMinimumDeclaration: false,
        evidences: [],
        declaredMinContextTokens: 131072,
        suggestedContextWindowTokens: 131072,
        suggestedMaxInputTokens: null,
        suggestedMaxOutputTokens: 4096,
        truncationRule: 'conservative_tier_floor',
        officialReference: null,
      },
    })
    await waitFor(() => expect(screen.queryByTestId('admin-ai-model-registry-editor')).not.toBeInTheDocument())
  })

  it('P1-R2-03: official channel returning lower max_input/max_output without total context window NEVER inflates via builtin_ref', async () => {
    const officialSettings: api.AdminAiSettings = {
      ...baseSettings,
      protocol: 'openai_responses',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
    }
    const officialUnreg: api.AdminAiModelResolution = {
      ...unknownResolution,
      protocol: 'openai_responses',
      baseUrlNormalized: 'https://api.openai.com/v1',
      modelId: 'gpt-4o-mini',
      channelKey: 'openai_responses|https://api.openai.com/v1|gpt-4o-mini',
    }
    vi.mocked(api.listAdminAiModelRegistry).mockResolvedValue(
      makeListResponse({
        currentRuntime: {
          ...makeListResponse().currentRuntime,
          protocol: 'openai_responses',
          baseUrl: 'https://api.openai.com/v1',
          model: 'gpt-4o-mini',
        },
        currentResolution: officialUnreg,
      }),
    )
    vi.mocked(api.discoverAdminAiModelMetadata).mockResolvedValue({
      runtimeVersion: 7,
      report: {
        status: 'matched',
        protocol: 'openai_responses',
        baseUrlNormalized: 'https://api.openai.com/v1',
        modelId: 'gpt-4o-mini',
        discoveredAt: '2026-12-22T04:00:00.000Z',
        scannedCount: 1,
        matchedEntryCount: 1,
        aliasResolvedId: null,
        hasConflict: false,
        hasBelowMinimumDeclaration: false,
        evidences: [
          { field: 'max_input_tokens', semantic: 'max_input', value: 4096, source: 'channel_models', trustedForPrefill: true },
          { field: 'max_output_tokens', semantic: 'max_output', value: 512, source: 'channel_models', trustedForPrefill: true },
        ],
        declaredMinContextTokens: null,
        suggestedContextWindowTokens: null,
        suggestedMaxInputTokens: 4096,
        suggestedMaxOutputTokens: 512,
        truncationRule: null,
        officialReference: {
          vendor: 'openai',
          modelId: 'gpt-4o-mini',
          contextWindowTokens: 128000,
          maxInputTokens: null,
          maxOutputTokens: 16384,
          sameOfficialChannel: true,
          referenceOnly: true,
        },
      },
    })

    render(
      <AdminAiModelRegistrySection
        runtimeSettings={officialSettings}
        runtimeDirty={false}
        onRuntimeChanged={vi.fn()}
      />,
    )

    await screen.findByTestId('btn-register-current-model')
    fireEvent.click(screen.getByTestId('btn-register-current-model'))
    await screen.findByTestId('discovery-official-reference')

    // MUST NOT inflate to 128000 / null / 16384 or mark `builtin_ref`!
    expect(screen.getByLabelText(/受信任上下文窗口/)).toHaveValue(null)
    expect(screen.getByLabelText(/最大输入上限/)).toHaveValue(4096)
    expect(screen.getByLabelText(/最大输出上限/)).toHaveValue(512)
    expect(screen.getByTestId('mr-source-kind-display')).toHaveValue('管理员手动填写')
    expect(screen.getByTestId('mr-manual-confirmed-checkbox')).toBeInTheDocument()
  })

  it('P2-R2-01 & P2-R2-03: disabled channel_models row defaults to manual confirmation for resubmission, and shrinking last page auto-clamps back to valid page', async () => {
    const disabledAutoRow = makeRow({
      id: 88,
      status: 'disabled',
      contextWindowTokens: 65536,
      maxInputTokens: null,
      maxOutputTokens: 4096,
      sourceKind: 'channel_models',
      evidenceNote: '曾自动识别并启用后停用',
      pendingCapabilities: null,
      pendingEvidence: null,
      version: 5,
    })
    const page2Row = makeRow({
      id: 89,
      status: 'enabled',
      modelId: 'page-2-only-model',
      contextWindowTokens: 65536,
      maxOutputTokens: 4096,
      pendingCapabilities: null,
      pendingEvidence: null,
      version: 2,
    })

    vi.mocked(api.listAdminAiModelRegistry)
      // 1) Initial mount (page 1, total=21)
      .mockResolvedValueOnce(
        makeListResponse({
          items: [disabledAutoRow],
          pagination: { page: 1, pageSize: 20, total: 21 },
        }),
      )
      // 2) Reload right after P2-R2-01 save (still page 1, total=21)
      .mockResolvedValueOnce(
        makeListResponse({
          items: [disabledAutoRow],
          pagination: { page: 1, pageSize: 20, total: 21 },
        }),
      )
      // 3) User clicks Next Page -> page 2, total=21, containing single row #89
      .mockResolvedValueOnce(
        makeListResponse({
          items: [page2Row],
          pagination: { page: 2, pageSize: 20, total: 21 },
        }),
      )
      // 4) After disabling the only item on page 2, backend reports total=20 and page 2 empty -> MUST auto-clamp to page 1!
      .mockResolvedValueOnce(
        makeListResponse({
          items: [],
          pagination: { page: 2, pageSize: 20, total: 20 },
        }),
      )
      // 5) Auto-clamped page 1 reload (total=20)
      .mockResolvedValueOnce(
        makeListResponse({
          items: [disabledAutoRow],
          pagination: { page: 1, pageSize: 20, total: 20 },
        }),
      )

    vi.mocked(api.updateAdminAiModelRegistry).mockResolvedValue({
      item: { ...disabledAutoRow, version: 6 },
    })
    vi.mocked(api.disableAdminAiModelRegistry).mockResolvedValue({
      item: { ...page2Row, status: 'disabled', version: 3 },
      currentResolution: unknownResolution,
      downgradedCsPaidPurchaseMode: null,
      downgradedCsTrialMode: null,
    })

    render(
      <AdminAiModelRegistrySection
        runtimeSettings={baseSettings}
        runtimeDirty={false}
        onRuntimeChanged={vi.fn()}
      />,
    )

    // P2-R2-01: Opening disabled channel_models row (pendingEvidence=null) defaults to manual with confirmation checkbox
    await screen.findByTestId('registry-row-88')
    fireEvent.click(screen.getByTestId('btn-edit-row-88'))
    expect(screen.getByTestId('mr-source-kind-display')).toHaveValue('管理员手动填写')
    expect(screen.getByTestId('mr-manual-confirmed-checkbox')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('mr-manual-confirmed-checkbox'))
    fireEvent.click(screen.getByTestId('btn-save-registry-entry'))
    await waitFor(() =>
      expect(api.updateAdminAiModelRegistry).toHaveBeenCalledWith(
        88,
        expect.objectContaining({
          sourceKind: 'manual',
          manualConfirmed: true,
          contextWindowTokens: 65536,
          maxOutputTokens: 4096,
        }),
      ),
    )

    // P2-R2-03: Navigate to page 2 (total=21), disable the single row on page 2 -> total drops to 20 -> auto-clamps to page 1!
    fireEvent.click(screen.getByTestId('btn-mr-next-page'))
    await screen.findByTestId('registry-row-89')
    fireEvent.click(screen.getByTestId('btn-disable-row-89'))
    fireEvent.click(await screen.findByTestId('btn-confirm-disable'))
    await waitFor(() =>
      expect(api.listAdminAiModelRegistry).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, pageSize: 20 })),
    )
    expect(await screen.findByTestId('registry-row-88')).toBeInTheDocument()
  })

  it('P1-R3-01 & P1-R3-02: blocks direct verify of stale-runtime pending candidate and preserves lower limits across subsequent 429/timeout/unavailable discovery failures', async () => {
    // --- P1-R3-01: Pending `channel_models` row saved at runtime v7 on a page now at runtime v8 ---
    const stalePendingRow = makeRow({
      id: 91,
      status: 'pending',
      pendingCapabilities: { contextWindowTokens: 16384, maxInputTokens: 8192, maxOutputTokens: 2048 },
      pendingEvidence: {
        sourceKind: 'channel_models',
        evidenceNote: 'v7 自动识别候选',
        discoveredAt: '2026-12-22T04:00:00.000Z',
        declaredMinContextTokens: 16384,
        truncationRule: 'conservative_tier_floor',
        discoveredRuntimeVersion: 7,
      },
      version: 1,
    })
    const pendingRes: api.AdminAiModelResolution = {
      ...unknownResolution,
      status: 'pending',
      source: 'pending_registration',
      registryId: 91,
      hasPendingRevision: true,
    }
    vi.mocked(api.listAdminAiModelRegistry).mockResolvedValue(
      makeListResponse({
        currentRuntime: { ...makeListResponse().currentRuntime, version: 8 },
        currentResolution: pendingRes,
        currentRegistryItem: stalePendingRow,
        items: [stalePendingRow],
        pagination: { page: 1, pageSize: 20, total: 1 },
      }),
    )

    const { unmount } = render(
      <AdminAiModelRegistrySection
        runtimeSettings={{ ...baseSettings, version: 8 }}
        runtimeDirty={false}
        onRuntimeChanged={vi.fn()}
      />,
    )

    await screen.findByTestId('registry-row-91')
    // Direct verify buttons MUST be disabled when pending auto-evidence belongs to older runtime v7 (< v8)!
    expect(screen.getByTestId('btn-banner-verify-current')).toBeDisabled()
    expect(screen.getByTestId('btn-verify-row-91')).toBeDisabled()
    expect(api.verifyAdminAiModelRegistry).not.toHaveBeenCalled()

    // Editing the stale pending row MUST fall back to manual confirmation mode instead of reusing v7 `channel_models`!
    fireEvent.click(screen.getByTestId('btn-edit-row-91'))
    expect(screen.getByTestId('mr-source-kind-display')).toHaveValue('管理员手动填写')
    expect(screen.getByTestId('mr-manual-confirmed-checkbox')).toBeInTheDocument()
    unmount()

    // --- P1-R3-02: Official channel returns lower 4096/512 first, then subsequent 429 / timeout / unavailable ---
    const officialSettings: api.AdminAiSettings = {
      ...baseSettings,
      version: 9,
      protocol: 'openai_responses',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
    }
    const officialUnreg: api.AdminAiModelResolution = {
      ...unknownResolution,
      protocol: 'openai_responses',
      baseUrlNormalized: 'https://api.openai.com/v1',
      modelId: 'gpt-4o-mini',
      channelKey: 'openai_responses|https://api.openai.com/v1|gpt-4o-mini',
    }
    vi.mocked(api.listAdminAiModelRegistry).mockResolvedValue(
      makeListResponse({
        currentRuntime: {
          ...makeListResponse().currentRuntime,
          version: 9,
          protocol: 'openai_responses',
          baseUrl: 'https://api.openai.com/v1',
          model: 'gpt-4o-mini',
        },
        currentResolution: officialUnreg,
        currentRegistryItem: null,
        items: [],
      }),
    )
    vi.mocked(api.discoverAdminAiModelMetadata)
      .mockResolvedValueOnce({
        runtimeVersion: 9,
        report: {
          status: 'matched',
          protocol: 'openai_responses',
          baseUrlNormalized: 'https://api.openai.com/v1',
          modelId: 'gpt-4o-mini',
          discoveredAt: '2026-12-22T04:00:00.000Z',
          scannedCount: 1,
          matchedEntryCount: 1,
          aliasResolvedId: null,
          hasConflict: false,
          hasBelowMinimumDeclaration: false,
          evidences: [
            { field: 'max_input_tokens', semantic: 'max_input', value: 4096, source: 'channel_models', trustedForPrefill: true },
            { field: 'max_output_tokens', semantic: 'max_output', value: 512, source: 'channel_models', trustedForPrefill: true },
          ],
          declaredMinContextTokens: null,
          suggestedContextWindowTokens: null,
          suggestedMaxInputTokens: 4096,
          suggestedMaxOutputTokens: 512,
          truncationRule: null,
          officialReference: {
            vendor: 'openai',
            modelId: 'gpt-4o-mini',
            contextWindowTokens: 128000,
            maxInputTokens: null,
            maxOutputTokens: 16384,
            sameOfficialChannel: true,
            referenceOnly: true,
          },
        },
      })
      .mockResolvedValueOnce({
        runtimeVersion: 9,
        report: {
          status: 'rate_limited',
          protocol: 'openai_responses',
          baseUrlNormalized: 'https://api.openai.com/v1',
          modelId: 'gpt-4o-mini',
          discoveredAt: '2026-12-22T04:00:05.000Z',
          scannedCount: 0,
          matchedEntryCount: 0,
          aliasResolvedId: null,
          hasConflict: false,
          hasBelowMinimumDeclaration: false,
          evidences: [],
          declaredMinContextTokens: null,
          suggestedContextWindowTokens: null,
          suggestedMaxInputTokens: null,
          suggestedMaxOutputTokens: null,
          truncationRule: null,
          officialReference: {
            vendor: 'openai',
            modelId: 'gpt-4o-mini',
            contextWindowTokens: 128000,
            maxInputTokens: null,
            maxOutputTokens: 16384,
            sameOfficialChannel: true,
            referenceOnly: true,
          },
        },
      })
      .mockResolvedValueOnce({
        runtimeVersion: 9,
        report: {
          status: 'timeout',
          protocol: 'openai_responses',
          baseUrlNormalized: 'https://api.openai.com/v1',
          modelId: 'gpt-4o-mini',
          discoveredAt: '2026-12-22T04:00:10.000Z',
          scannedCount: 0,
          matchedEntryCount: 0,
          aliasResolvedId: null,
          hasConflict: false,
          hasBelowMinimumDeclaration: false,
          evidences: [],
          declaredMinContextTokens: null,
          suggestedContextWindowTokens: null,
          suggestedMaxInputTokens: null,
          suggestedMaxOutputTokens: null,
          truncationRule: null,
          officialReference: {
            vendor: 'openai',
            modelId: 'gpt-4o-mini',
            contextWindowTokens: 128000,
            maxInputTokens: null,
            maxOutputTokens: 16384,
            sameOfficialChannel: true,
            referenceOnly: true,
          },
        },
      })
      .mockResolvedValueOnce({
        runtimeVersion: 9,
        report: {
          status: 'unavailable',
          protocol: 'openai_responses',
          baseUrlNormalized: 'https://api.openai.com/v1',
          modelId: 'gpt-4o-mini',
          discoveredAt: '2026-12-22T04:00:15.000Z',
          scannedCount: 0,
          matchedEntryCount: 0,
          aliasResolvedId: null,
          hasConflict: false,
          hasBelowMinimumDeclaration: false,
          evidences: [],
          declaredMinContextTokens: null,
          suggestedContextWindowTokens: null,
          suggestedMaxInputTokens: null,
          suggestedMaxOutputTokens: null,
          truncationRule: null,
          officialReference: {
            vendor: 'openai',
            modelId: 'gpt-4o-mini',
            contextWindowTokens: 128000,
            maxInputTokens: null,
            maxOutputTokens: 16384,
            sameOfficialChannel: true,
            referenceOnly: true,
          },
        },
      })

    render(
      <AdminAiModelRegistrySection
        runtimeSettings={officialSettings}
        runtimeDirty={false}
        onRuntimeChanged={vi.fn()}
      />,
    )

    fireEvent.click(await screen.findByTestId('btn-register-current-model'))
    await waitFor(() => expect(screen.getByLabelText(/最大输入上限/)).toHaveValue(4096))
    expect(screen.getByLabelText(/最大输出上限/)).toHaveValue(512)
    expect(screen.getByTestId('mr-source-kind-display')).toHaveValue('管理员手动填写')
    expect(screen.getByTestId('mr-manual-confirmed-checkbox')).toBeInTheDocument()

    // Re-running discovery hitting 429, timeout, and unavailable MUST preserve 4096/512 & manual confirmation!
    for (const expectedLabel of ['渠道触发限流（429）', '自动识别超时（10 秒）', '渠道鉴权失败或暂不可达']) {
      fireEvent.click(screen.getByTestId('btn-run-discovery'))
      await waitFor(() =>
        expect(screen.getByTestId('admin-ai-discovery-report')).toHaveTextContent(expectedLabel),
      )
      expect(screen.getByLabelText(/受信任上下文窗口/)).toHaveValue(null)
      expect(screen.getByLabelText(/最大输入上限/)).toHaveValue(4096)
      expect(screen.getByLabelText(/最大输出上限/)).toHaveValue(512)
      expect(screen.getByTestId('mr-source-kind-display')).toHaveValue('管理员手动填写')
      expect(screen.getByTestId('mr-manual-confirmed-checkbox')).toBeInTheDocument()
    }
  })

  it('P2-R4-01 & P2-R4-02: opening existing current pending row does not implicitly re-discover, and null discoveredRuntimeVersion disables direct verify', async () => {
    const existingFreshPending = makeRow({
      id: 95,
      status: 'pending',
      pendingEvidence: {
        sourceKind: 'channel_models',
        evidenceNote: '已有自动识别待验证记录',
        discoveredAt: '2026-12-22T04:00:00.000Z',
        declaredMinContextTokens: 131072,
        truncationRule: 'conservative_tier_floor',
        discoveredRuntimeVersion: 7,
      },
    })
    const missingVersionBuiltinPending = makeRow({
      id: 96,
      status: 'pending',
      modelId: 'gpt-4o',
      protocol: 'openai_responses',
      baseUrlNormalized: 'https://api.openai.com/v1',
      hasBuiltinDefault: true,
      builtinDefaultCapabilities: {
        vendor: 'openai',
        contextWindowTokens: 128000,
        maxInputTokens: null,
        maxOutputTokens: 16384,
      },
      pendingCapabilities: { contextWindowTokens: 128000, maxInputTokens: null, maxOutputTokens: 16384 },
      pendingEvidence: {
        sourceKind: 'builtin_ref',
        evidenceNote: '缺少识别版本的内置来源候选',
        discoveredAt: null,
        declaredMinContextTokens: null,
        truncationRule: null,
        discoveredRuntimeVersion: null,
      },
    })

    // Part 1 (P2-R4-01): Clicking "编辑当前模型登记" on existing pending row MUST NOT auto-call `/discover`!
    vi.mocked(api.listAdminAiModelRegistry).mockResolvedValue(
      makeListResponse({
        currentResolution: { ...unknownResolution, status: 'pending', source: 'pending_registration', registryId: 95, hasPendingRevision: true },
        currentRegistryItem: existingFreshPending,
        items: [existingFreshPending],
      }),
    )
    const { unmount } = render(
      <AdminAiModelRegistrySection
        runtimeSettings={baseSettings}
        runtimeDirty={false}
        onRuntimeChanged={vi.fn()}
      />,
    )
    fireEvent.click(await screen.findByTestId('btn-register-current-model'))
    expect(await screen.findByTestId('admin-ai-model-registry-editor')).toBeInTheDocument()
    expect(api.discoverAdminAiModelMetadata).not.toHaveBeenCalled()
    unmount()

    // Part 2 (P2-R4-02): Pending `builtin_ref` with `discoveredRuntimeVersion: null` MUST disable verify & edit as manual!
    const officialPendingRes: api.AdminAiModelResolution = {
      ...unknownResolution,
      protocol: 'openai_responses',
      baseUrlNormalized: 'https://api.openai.com/v1',
      modelId: 'gpt-4o',
      channelKey: 'openai_responses|https://api.openai.com/v1|gpt-4o',
      status: 'pending',
      source: 'pending_registration',
      registryId: 96,
      hasPendingRevision: true,
    }
    vi.mocked(api.listAdminAiModelRegistry).mockResolvedValue(
      makeListResponse({
        currentRuntime: {
          ...makeListResponse().currentRuntime,
          version: 1,
          protocol: 'openai_responses',
          baseUrl: 'https://api.openai.com/v1',
          model: 'gpt-4o',
        },
        currentResolution: officialPendingRes,
        currentRegistryItem: missingVersionBuiltinPending,
        items: [missingVersionBuiltinPending],
      }),
    )
    render(
      <AdminAiModelRegistrySection
        runtimeSettings={{
          ...baseSettings,
          version: 1,
          protocol: 'openai_responses',
          baseUrl: 'https://api.openai.com/v1',
          model: 'gpt-4o',
        }}
        runtimeDirty={false}
        onRuntimeChanged={vi.fn()}
      />,
    )
    await screen.findByTestId('registry-row-96')
    expect(screen.getByTestId('btn-banner-verify-current')).toBeDisabled()
    expect(screen.getByTestId('btn-verify-row-96')).toBeDisabled()
    fireEvent.click(screen.getByTestId('btn-edit-row-96'))
    expect(screen.getByTestId('mr-source-kind-display')).toHaveValue('管理员手动填写')
    expect(screen.getByTestId('mr-manual-confirmed-checkbox')).toBeInTheDocument()
  })

  it('displays structured probe error category, HTTP status, and sanitized upstream detail distinguishing auth, balance, and parameters', async () => {
    const pendingRow = makeRow({
      id: 98,
      status: 'pending',
      contextWindowTokens: null,
      maxOutputTokens: null,
      verifiedAt: null,
      pendingRevision: 1,
      pendingCapabilities: { contextWindowTokens: 65536, maxInputTokens: null, maxOutputTokens: 4096 },
      pendingEvidence: {
        sourceKind: 'manual',
        evidenceNote: '结构化探针前端测试',
        discoveredAt: null,
        declaredMinContextTokens: null,
        truncationRule: null,
        discoveredRuntimeVersion: null,
      },
      version: 1,
    })
    const pendingRes: api.AdminAiModelResolution = {
      ...unknownResolution,
      status: 'pending',
      source: 'pending_registration',
      registryId: 98,
      hasPendingRevision: true,
    }
    vi.mocked(api.listAdminAiModelRegistry)
      .mockResolvedValueOnce(
        makeListResponse({
          currentResolution: pendingRes,
          currentRegistryItem: pendingRow,
          items: [pendingRow],
        }),
      )
      .mockResolvedValueOnce(
        makeListResponse({
          currentResolution: pendingRes,
          currentRegistryItem: { ...pendingRow, probeStatus: 'failed', probeErrorCode: 'insufficient_balance', version: 2 },
          items: [{ ...pendingRow, probeStatus: 'failed', probeErrorCode: 'insufficient_balance', version: 2 }],
        }),
      )
      .mockResolvedValueOnce(
        makeListResponse({
          currentResolution: pendingRes,
          currentRegistryItem: { ...pendingRow, probeStatus: 'failed', probeErrorCode: 'invalid_parameters', version: 3 },
          items: [{ ...pendingRow, probeStatus: 'failed', probeErrorCode: 'invalid_parameters', version: 3 }],
        }),
      )
      .mockResolvedValueOnce(
        makeListResponse({
          currentResolution: pendingRes,
          currentRegistryItem: { ...pendingRow, probeStatus: 'failed', probeErrorCode: 'unauthorized', version: 4 },
          items: [{ ...pendingRow, probeStatus: 'failed', probeErrorCode: 'unauthorized', version: 4 }],
        }),
      )

    vi.mocked(api.verifyAdminAiModelRegistry)
      .mockResolvedValueOnce({
        ok: false,
        promoted: false,
        probeErrorCode: 'insufficient_balance',
        probeError: {
          code: 'insufficient_balance',
          category: 'balance',
          httpStatus: 402,
          upstreamCode: 'insufficient_balance',
          upstreamSummary: 'Account balance is insufficient.',
        },
        latencyMs: 210,
        item: { ...pendingRow, probeStatus: 'failed', probeErrorCode: 'insufficient_balance', version: 2 },
        currentResolution: pendingRes,
        downgradedCsPaidPurchaseMode: null,
        downgradedCsTrialMode: null,
      })
      .mockResolvedValueOnce({
        ok: false,
        promoted: false,
        probeErrorCode: 'invalid_parameters',
        probeError: {
          code: 'invalid_parameters',
          category: 'parameters',
          httpStatus: 422,
          upstreamCode: 'extra_forbidden',
          upstreamSummary: 'body.response_format: json_schema is not supported',
        },
        latencyMs: 185,
        item: { ...pendingRow, probeStatus: 'failed', probeErrorCode: 'invalid_parameters', version: 3 },
        currentResolution: pendingRes,
        downgradedCsPaidPurchaseMode: null,
        downgradedCsTrialMode: null,
      })
      .mockResolvedValueOnce({
        ok: false,
        promoted: false,
        probeErrorCode: 'unauthorized',
        probeError: {
          code: 'unauthorized',
          category: 'auth',
          httpStatus: 401,
          upstreamCode: 'invalid_api_key',
          upstreamSummary: 'Incorrect API key provided: [REDACTED]',
        },
        latencyMs: 140,
        item: { ...pendingRow, probeStatus: 'failed', probeErrorCode: 'unauthorized', version: 4 },
        currentResolution: pendingRes,
        downgradedCsPaidPurchaseMode: null,
        downgradedCsTrialMode: null,
      })
      .mockResolvedValueOnce({
        ok: false,
        promoted: false,
        probeErrorCode: 'rate_limited',
        probeError: {
          code: 'rate_limited',
          category: 'rate_limit',
          httpStatus: 400,
          upstreamCode: 'rate_limit_exceeded',
          upstreamSummary: 'Too many requests from gateway',
        },
        latencyMs: 120,
        item: { ...pendingRow, probeStatus: 'failed', probeErrorCode: 'rate_limited', version: 5 },
        currentResolution: pendingRes,
        downgradedCsPaidPurchaseMode: null,
        downgradedCsTrialMode: null,
      })

    render(
      <AdminAiModelRegistrySection
        runtimeSettings={baseSettings}
        runtimeDirty={false}
        onRuntimeChanged={vi.fn()}
      />,
    )

    // 1. 402 Balance failure
    fireEvent.click(await screen.findByTestId('btn-verify-row-98'))
    expect(await screen.findByTestId('admin-ai-probe-error-category')).toHaveTextContent('余额/额度问题')
    expect(screen.getByTestId('admin-ai-probe-http-status')).toHaveTextContent('HTTP 402')
    expect(screen.getByTestId('admin-ai-probe-upstream-detail')).toHaveTextContent(
      '[insufficient_balance] Account balance is insufficient.',
    )
    expect(screen.getByTestId('registry-row-98')).toHaveTextContent('余额/额度不足 (insufficient_balance)')

    // 2. 422 Parameters failure
    fireEvent.click(screen.getByTestId('btn-verify-row-98'))
    await waitFor(() => expect(screen.getByTestId('admin-ai-probe-error-category')).toHaveTextContent('参数/协议问题'))
    expect(screen.getByTestId('admin-ai-probe-http-status')).toHaveTextContent('HTTP 422')
    expect(screen.getByTestId('admin-ai-probe-upstream-detail')).toHaveTextContent(
      '[extra_forbidden] body.response_format: json_schema is not supported',
    )
    expect(screen.getByTestId('registry-row-98')).toHaveTextContent('参数/协议不兼容 (invalid_parameters)')

    // 3. 401 Auth failure
    fireEvent.click(screen.getByTestId('btn-verify-row-98'))
    await waitFor(() => expect(screen.getByTestId('admin-ai-probe-error-category')).toHaveTextContent('鉴权问题'))
    expect(screen.getByTestId('admin-ai-probe-http-status')).toHaveTextContent('HTTP 401')
    expect(screen.getByTestId('admin-ai-probe-upstream-detail')).toHaveTextContent(
      '[invalid_api_key] Incorrect API key provided: [REDACTED]',
    )
    expect(screen.getByTestId('registry-row-98')).toHaveTextContent('鉴权失败 (unauthorized)')

    // 4. R4 P2-03: 400 rate_limit_exceeded MUST show HTTP 400 without conflicting hardcoded 429 copy
    fireEvent.click(screen.getByTestId('btn-verify-row-98'))
    await waitFor(() => expect(screen.getByTestId('admin-ai-probe-error-category')).toHaveTextContent('上游限流'))
    expect(screen.getByTestId('admin-ai-probe-http-status')).toHaveTextContent('HTTP 400')
    expect(screen.getByTestId('admin-ai-probe-feedback')).toHaveTextContent('上游触发限流，请稍后重试。')
    expect(screen.getByTestId('admin-ai-probe-feedback')).not.toHaveTextContent('429')
  })
})
