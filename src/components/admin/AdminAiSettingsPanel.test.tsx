import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { StrictMode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import AdminAiSettingsPanel from './AdminAiSettingsPanel'
import * as api from '../../api/adminAi'

vi.mock('../../api/adminAi', () => ({
  getAdminAiSettings: vi.fn(),
  updateAdminAiSettings: vi.fn(),
  testAdminAiConnection: vi.fn(),
  listAdminAiModelRegistry: vi.fn(),
  discoverAdminAiModelMetadata: vi.fn(),
  createAdminAiModelRegistry: vi.fn(),
  updateAdminAiModelRegistry: vi.fn(),
  verifyAdminAiModelRegistry: vi.fn(),
  disableAdminAiModelRegistry: vi.fn(),
  restoreBuiltinAdminAiModelRegistry: vi.fn(),
}))

const initial: api.AdminAiSettings = {
  chatTokenParameter: 'max_tokens', protocol: 'openai_responses', outputMode: 'json_schema', reasoningMode: 'none',
  version: 4, source: 'database', enabled: false, productCopilotEnabled: false,
  merchantAgentEnabled: false, merchantAgentReasoningMode: 'default', merchantAgentAudience: 'pilot', merchantWorkbenchEnabled: false,
  apiKeyConfigured: true, apiKeyLast4: '1234', credentialError: false, encryptionReady: true, model: 'gpt-6-luna', baseUrl: 'https://api.openai.com/v1',
}
const KEY = 'sk-ui-SECRET_SENTINEL_123456'

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(api.getAdminAiSettings).mockResolvedValue(initial)
  vi.mocked(api.updateAdminAiSettings).mockResolvedValue({ ...initial, version: 5 })
  vi.mocked(api.listAdminAiModelRegistry).mockResolvedValue({
    currentRuntime: {
      version: initial.version,
      source: initial.source,
      enabled: initial.enabled,
      customerServiceAiEnabled: false,
      protocol: initial.protocol,
      baseUrl: initial.baseUrl,
      model: initial.model,
      apiKeyConfigured: initial.apiKeyConfigured,
      credentialError: initial.credentialError,
      aiOutboundHardDisabled: false,
      csConfigReady: false,
      csPreviewReady: false,
      csDraftReady: false,
    },
    currentResolution: {
      status: 'unknown',
      source: 'unregistered',
      channelKey: `${initial.protocol}|${initial.baseUrl}|${initial.model}`,
      protocol: initial.protocol,
      baseUrlNormalized: initial.baseUrl,
      modelId: initial.model,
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
    },
    currentRegistryItem: null,
    activeSubscriptionCount: 0,
    items: [],
    pagination: { page: 1, pageSize: 50, total: 0 },
  })
})

async function mount() {
  render(<AdminAiSettingsPanel />)
  await screen.findByLabelText('API Key')
}

describe('Admin AI settings', () => {
  it('exposes the token parameter only for Chat and saves the chosen wire field', async () => {
    await mount()
    expect(screen.queryByLabelText('输出长度参数（Chat）')).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('接口协议'), { target: { value: 'openai_chat' } })
    fireEvent.change(screen.getByLabelText('输出长度参数（Chat）'), { target: { value: 'max_completion_tokens' } })
    fireEvent.click(screen.getByRole('button', { name: '保存 AI 配置' }))
    await waitFor(() => expect(api.updateAdminAiSettings).toHaveBeenCalledWith(expect.objectContaining({
      protocol: 'openai_chat', chatTokenParameter: 'max_completion_tokens', model: initial.model, baseUrl: initial.baseUrl,
    })))
  })
  it.each(['openai_chat', 'anthropic_messages'] as const)('saves %s without substituting the gateway or model alias', async protocol => {
    await mount()
    fireEvent.change(screen.getByLabelText('接口协议'), { target: { value: protocol } })
    fireEvent.change(screen.getByLabelText('结构化输出'), { target: { value: 'json_object' } })
    fireEvent.change(screen.getByLabelText('模型名称'), { target: { value: 'my-gateway/deepseek-flash-custom' } })
    expect(screen.getByLabelText('API 地址（Base URL）')).toHaveValue(initial.baseUrl)
    expect(screen.getByLabelText('推理参数')).toHaveValue('default')
    expect(screen.getByRole('button', { name: '测试已保存的连接' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '保存 AI 配置' }))
    await waitFor(() => expect(api.updateAdminAiSettings).toHaveBeenCalledWith({
      expectedVersion: 4, chatTokenParameter: 'max_tokens', protocol, outputMode: 'json_object', reasoningMode: 'default', baseUrl: initial.baseUrl,
      model: 'my-gateway/deepseek-flash-custom', enabled: false, productCopilotEnabled: false,
      merchantAgentEnabled: false, merchantAgentReasoningMode: 'default', merchantAgentAudience: 'pilot',
    }))
  })
  it('shows only the suffix, preserves an untouched key, and sends the current version', async () => {
    await mount()
    expect(screen.getByLabelText('API Key')).toHaveValue('')
    expect(screen.getByText(/已配置 · ••••1234/)).toBeInTheDocument()
    fireEvent.click(screen.getByLabelText('AI 总开关'))
    fireEvent.click(screen.getByLabelText('商品 Copilot（新建与说明整理）'))
    fireEvent.click(screen.getByRole('button', { name: '保存 AI 配置' }))
    await waitFor(() => expect(api.updateAdminAiSettings).toHaveBeenCalledWith({ chatTokenParameter: 'max_tokens', protocol: 'openai_responses', outputMode: 'json_schema', reasoningMode: 'none', merchantAgentEnabled: false, merchantAgentReasoningMode: 'default', merchantAgentAudience: 'pilot', expectedVersion: 4, baseUrl: initial.baseUrl, model: initial.model, enabled: true, productCopilotEnabled: true }))
  })

  it('replaces a key without persisting it locally and clears the field after saving', async () => {
    await mount()
    const local = vi.spyOn(Storage.prototype, 'setItem')
    fireEvent.change(screen.getByLabelText('API Key'), { target: { value: KEY } })
    expect(screen.getByRole('button', { name: '测试已保存的连接' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '保存 AI 配置' }))
    await waitFor(() => expect(api.updateAdminAiSettings).toHaveBeenCalledWith({ chatTokenParameter: 'max_tokens', protocol: 'openai_responses', outputMode: 'json_schema', reasoningMode: 'none', merchantAgentEnabled: false, merchantAgentReasoningMode: 'default', merchantAgentAudience: 'pilot', expectedVersion: 4, baseUrl: initial.baseUrl, model: initial.model, enabled: false, productCopilotEnabled: false, apiKey: KEY }))
    await waitFor(() => expect(screen.getByLabelText('API Key')).toHaveValue(''))
    expect(local.mock.calls.some(call => call.some(value => String(value).includes(KEY)))).toBe(false)
    local.mockRestore()
  })

  it('clears a configured key explicitly and disables both flags in the same save', async () => {
    vi.mocked(api.getAdminAiSettings).mockResolvedValue({ ...initial, enabled: true, productCopilotEnabled: true })
    await mount()
    fireEvent.click(screen.getByLabelText('清除已保存密钥，同时关闭 AI'))
    expect(screen.getByLabelText('AI 总开关')).not.toBeChecked()
    expect(screen.getByLabelText('商品 Copilot（新建与说明整理）')).not.toBeChecked()
    fireEvent.click(screen.getByRole('button', { name: '保存 AI 配置' }))
    await waitFor(() => expect(api.updateAdminAiSettings).toHaveBeenCalledWith({ chatTokenParameter: 'max_tokens', protocol: 'openai_responses', outputMode: 'json_schema', reasoningMode: 'none', merchantAgentEnabled: false, merchantAgentReasoningMode: 'default', merchantAgentAudience: 'pilot', expectedVersion: 4, baseUrl: initial.baseUrl, model: initial.model, enabled: false, productCopilotEnabled: false, apiKey: null }))
  })

  it('tests the saved version once, shows the result and prevents concurrent saves', async () => {
    let finish!: (value: api.AdminAiTestResult) => void
    vi.mocked(api.testAdminAiConnection).mockImplementation(() => new Promise(resolve => { finish = resolve }))
    await mount()
    fireEvent.click(screen.getByRole('button', { name: '测试已保存的连接' }))
    expect(screen.getByRole('button', { name: '正在测试…' })).toBeDisabled()
    expect(screen.getByLabelText('AI 总开关')).toBeDisabled()
    expect(api.testAdminAiConnection).toHaveBeenCalledExactlyOnceWith(4)
    finish({ ok: false, code: 'unauthorized', message: 'API Key 无效或已失效，请更换密钥。', testedVersion: 4, latencyMs: 120 })
    await screen.findByText(/API Key 无效或已失效/)
  })

  it('displays structured category and HTTP status badges on connection test failures (R1 P2)', async () => {
    vi.mocked(api.testAdminAiConnection)
      .mockResolvedValueOnce({
        ok: false,
        code: 'rate_limited',
        category: 'rate_limit',
        httpStatus: 429,
        message: 'AI 服务暂时限制请求，请稍后重试。',
        testedVersion: 4,
        latencyMs: 95,
      })
      .mockResolvedValueOnce({
        ok: false,
        code: 'insufficient_balance',
        category: 'balance',
        httpStatus: 402,
        message: '上游账户余额或额度不足（HTTP 402），请检查服务商账单与配额。',
        testedVersion: 4,
        latencyMs: 110,
      })

    await mount()
    fireEvent.click(screen.getByRole('button', { name: '测试已保存的连接' }))
    expect(await screen.findByTestId('admin-ai-test-category')).toHaveTextContent('上游限流')
    expect(screen.getByTestId('admin-ai-test-http-status')).toHaveTextContent('HTTP 429')

    fireEvent.click(screen.getByRole('button', { name: '测试已保存的连接' }))
    await waitFor(() => expect(screen.getByTestId('admin-ai-test-category')).toHaveTextContent('余额/额度问题'))
    expect(screen.getByTestId('admin-ai-test-http-status')).toHaveTextContent('HTTP 402')
  })

  it('keeps a conflict visible, clears submitted credentials and permits a reload', async () => {
    vi.mocked(api.updateAdminAiSettings).mockRejectedValue({ response: { data: { error: { code: 'CONFLICT', message: 'AI 配置已更新，请重新加载' } } } })
    await mount()
    fireEvent.change(screen.getByLabelText('API Key'), { target: { value: KEY } })
    fireEvent.click(screen.getByRole('button', { name: '保存 AI 配置' }))
    await screen.findByText('AI 配置已更新，请重新加载')
    expect(screen.getByLabelText('API Key')).toHaveValue('')
    vi.mocked(api.getAdminAiSettings).mockResolvedValue({ ...initial, version: 8 })
    fireEvent.click(screen.getByRole('button', { name: '重新加载 AI 配置' }))
    await waitFor(() => expect(screen.queryByText('AI 配置已更新，请重新加载')).not.toBeInTheDocument())
  })

  it('blocks credential writes without server encryption and can retry a failed load', async () => {
    vi.mocked(api.getAdminAiSettings).mockRejectedValueOnce(new Error('offline'))
    render(<AdminAiSettingsPanel />)
    await screen.findByText('AI 配置加载失败')
    vi.mocked(api.getAdminAiSettings).mockResolvedValue({ ...initial, encryptionReady: false })
    fireEvent.click(screen.getByRole('button', { name: '重新加载 AI 配置' }))
    await screen.findByText(/服务器需先配置加密主密钥/)
    expect(screen.getByLabelText('API Key')).toBeDisabled()
  })

  it('requires a replacement key when changing the endpoint and saves the custom model', async () => {
    await mount()
    fireEvent.change(screen.getByLabelText('API 地址（Base URL）'), { target: { value: 'https://gateway.example/v1' } })
    fireEvent.change(screen.getByLabelText('模型名称'), { target: { value: 'vendor/model' } })
    fireEvent.click(screen.getByRole('button', { name: '保存 AI 配置' }))
    await screen.findByText('更换 API 地址时，请同时填写该服务的 API Key，或清除旧密钥。')
    expect(api.updateAdminAiSettings).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('API Key'), { target: { value: KEY } })
    fireEvent.click(screen.getByRole('button', { name: '保存 AI 配置' }))
    await waitFor(() => expect(api.updateAdminAiSettings).toHaveBeenCalledWith({
      chatTokenParameter: 'max_tokens', protocol: 'openai_responses', outputMode: 'json_schema', reasoningMode: 'none', merchantAgentEnabled: false, merchantAgentReasoningMode: 'default', merchantAgentAudience: 'pilot', expectedVersion: 4, baseUrl: 'https://gateway.example/v1', model: 'vendor/model', enabled: false, productCopilotEnabled: false, apiKey: KEY,
      merchantAgentEnabled: false, merchantAgentReasoningMode: 'default', merchantAgentAudience: 'pilot',
    }))
  })
})

describe('merchant operations agent settings', () => {
  it('saves the agent switch and its own reasoning mode, and drops the agent when AI is turned off', async () => {
    const loaded = { ...initial, enabled: true, merchantWorkbenchEnabled: true }
    vi.mocked(api.getAdminAiSettings).mockResolvedValue(loaded)
    vi.mocked(api.updateAdminAiSettings).mockResolvedValue({ ...loaded, version: 5, merchantAgentEnabled: true, merchantAgentReasoningMode: 'none' })
    render(<AdminAiSettingsPanel />)
    const agent = await screen.findByLabelText('商家经营助手')
    expect(screen.getByTestId('admin-ai-agent-dependency')).toHaveTextContent('当前已开启')
    fireEvent.click(agent)
    fireEvent.change(screen.getByLabelText('经营助手推理参数'), { target: { value: 'none' } })
    fireEvent.change(screen.getByLabelText('经营助手开放范围'), { target: { value: 'all' } })
    expect(screen.getByLabelText('推理参数')).toHaveValue('none')
    fireEvent.click(screen.getByRole('button', { name: '保存 AI 配置' }))
    await waitFor(() => expect(api.updateAdminAiSettings).toHaveBeenLastCalledWith(expect.objectContaining({
      enabled: true, productCopilotEnabled: false, reasoningMode: 'none', merchantAgentEnabled: true, merchantAgentReasoningMode: 'none', merchantAgentAudience: 'all',
    })))

    await waitFor(() => expect(screen.getByLabelText('商家经营助手')).toBeChecked())
    fireEvent.click(screen.getByLabelText('AI 总开关'))
    expect(screen.getByLabelText('商家经营助手')).not.toBeChecked()
    expect(screen.getByLabelText('商家经营助手')).toBeDisabled()
  })

  it('states that the workbench dependency is off and needs a backend restart', async () => {
    render(<AdminAiSettingsPanel />)
    expect(await screen.findByTestId('admin-ai-agent-dependency')).toHaveTextContent('当前未开启')
    expect(screen.getByTestId('admin-ai-agent-dependency')).toHaveTextContent('重启后端')
    expect(screen.getByLabelText('商家经营助手')).toBeDisabled()
  })
  it('keeps user input when a stale StrictMode load resolves after the form became editable', async () => {
    const pending: Array<(v: api.AdminAiSettings) => void> = []
    vi.mocked(api.getAdminAiSettings).mockImplementation(() => new Promise(resolve => { pending.push(resolve) }))
    render(<StrictMode><AdminAiSettingsPanel /></StrictMode>)
    await waitFor(() => expect(pending).toHaveLength(2))

    await act(async () => { pending[1](initial) })
    const input = await screen.findByLabelText('API 地址（Base URL）')
    fireEvent.change(input, { target: { value: 'https://gateway.example.invalid/v1' } })
    await act(async () => { pending[0]({ ...initial, baseUrl: 'https://stale.example.invalid/v1' }) })

    expect(screen.getByLabelText('API 地址（Base URL）')).toHaveValue('https://gateway.example.invalid/v1')
  })

  it('P2-02: preserves unsaved main-form edits and probe feedback when child registry verification refreshes metadata', async () => {
    const pendingRow: api.AdminAiModelRegistryItem = {
      id: 41,
      protocol: initial.protocol,
      baseUrlNormalized: initial.baseUrl,
      modelId: initial.model,
      status: 'pending',
      contextWindowTokens: null,
      maxInputTokens: null,
      maxOutputTokens: null,
      sourceKind: null,
      evidenceNote: null,
      verifiedAt: null,
      pendingRevision: 1,
      pendingCapabilities: { contextWindowTokens: 65536, maxInputTokens: null, maxOutputTokens: 4096 },
      pendingEvidence: {
        sourceKind: 'manual',
        evidenceNote: '人工核实 2026-12-22',
        discoveredAt: null,
        declaredMinContextTokens: null,
        truncationRule: null,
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
    }
    const baseList = {
      currentRuntime: {
        version: initial.version,
        source: initial.source,
        enabled: initial.enabled,
        customerServiceAiEnabled: false,
        protocol: initial.protocol,
        baseUrl: initial.baseUrl,
        model: initial.model,
        apiKeyConfigured: initial.apiKeyConfigured,
        credentialError: initial.credentialError,
        aiOutboundHardDisabled: false,
        csConfigReady: false,
        csPreviewReady: false,
        csDraftReady: false,
      },
      currentResolution: {
        status: 'pending' as const,
        source: 'pending_registration' as const,
        channelKey: `${initial.protocol}|${initial.baseUrl}|${initial.model}`,
        protocol: initial.protocol,
        baseUrlNormalized: initial.baseUrl,
        modelId: initial.model,
        registryId: 41,
        capabilityRevision: 'registry:41:pending:r1',
        catalogVersion: 'builtin-v2-20261222',
        contextWindowTokens: null,
        maxInputTokens: null,
        maxOutputTokens: null,
        sourceKind: null,
        verifiedAt: null,
        hasPendingRevision: true,
        replyEligible: false,
        previewEligible: false,
        draftEligible: false,
        capabilityDeficits: [],
      },
      currentRegistryItem: pendingRow,
      activeSubscriptionCount: 0,
      items: [pendingRow],
      pagination: { page: 1, pageSize: 20, total: 1 },
    }
    vi.mocked(api.listAdminAiModelRegistry).mockResolvedValue(baseList)

    let resolveVerify!: (v: api.VerifyAdminAiModelRegistryResponse) => void
    vi.mocked(api.verifyAdminAiModelRegistry).mockImplementation(
      () => new Promise(resolve => { resolveVerify = resolve }),
    )

    await mount()
    const verifyBtn = await screen.findByTestId('btn-banner-verify-current')
    fireEvent.click(verifyBtn)

    // User edits main-form model input while probe is still in flight!
    fireEvent.change(screen.getByLabelText('模型名称'), { target: { value: 'edited-in-flight-model' } })

    await act(async () => {
      resolveVerify({
        ok: false,
        promoted: false,
        probeErrorCode: 'output_unparseable',
        latencyMs: 145,
        item: { ...pendingRow, probeStatus: 'failed', probeErrorCode: 'output_unparseable', version: 2 },
        currentResolution: baseList.currentResolution,
        downgradedCsPaidPurchaseMode: null,
        downgradedCsTrialMode: null,
      })
    })

    expect(await screen.findByTestId('admin-ai-probe-feedback')).toHaveTextContent('探针验证失败')
    expect(screen.getByLabelText('模型名称')).toHaveValue('edited-in-flight-model')
  })

  it('P1-R2-01: background metadata refresh never advances draft expectedVersion over dirty edits and warns on concurrent update', async () => {
    const v4 = { ...initial, version: 4, enabled: false, apiKeyConfigured: true, apiKeyLast4: '9988', model: 'm-v4' }
    const v5 = { ...initial, version: 5, enabled: true, apiKeyConfigured: true, apiKeyLast4: '9988', model: 'm-v4' }
    vi.mocked(api.getAdminAiSettings)
      .mockResolvedValueOnce(v4)
      .mockResolvedValueOnce(v5)
      .mockResolvedValueOnce(v5)
    vi.mocked(api.updateAdminAiSettings).mockRejectedValueOnce(new Error('AI 配置版本已变化'))

    const pendingRow = {
      id: 42,
      protocol: v4.protocol,
      baseUrlNormalized: v4.baseUrl,
      modelId: v4.model,
      status: 'pending' as const,
      contextWindowTokens: null,
      maxInputTokens: null,
      maxOutputTokens: null,
      sourceKind: null,
      evidenceNote: null,
      verifiedAt: null,
      pendingRevision: 1,
      pendingCapabilities: { contextWindowTokens: 65536, maxInputTokens: null, maxOutputTokens: 4096 },
      pendingEvidence: {
        sourceKind: 'manual' as const,
        evidenceNote: '人工核实',
        discoveredAt: null,
        declaredMinContextTokens: null,
        truncationRule: null,
      },
      probeStatus: 'idle' as const,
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
    }
    const listV4 = {
      currentRuntime: {
        version: 4,
        source: 'database' as const,
        enabled: false,
        customerServiceAiEnabled: false,
        protocol: v4.protocol,
        baseUrl: v4.baseUrl,
        model: v4.model,
        apiKeyConfigured: true,
        credentialError: false,
        aiOutboundHardDisabled: false,
        csConfigReady: false,
        csPreviewReady: false,
        csDraftReady: false,
      },
      currentResolution: {
        status: 'pending' as const,
        source: 'pending_registration' as const,
        channelKey: `${v4.protocol}|${v4.baseUrl}|${v4.model}`,
        protocol: v4.protocol,
        baseUrlNormalized: v4.baseUrl,
        modelId: v4.model,
        registryId: 42,
        capabilityRevision: 'registry:42:pending:r1',
        catalogVersion: 'builtin-v2-20261222',
        contextWindowTokens: null,
        maxInputTokens: null,
        maxOutputTokens: null,
        sourceKind: null,
        verifiedAt: null,
        hasPendingRevision: true,
        replyEligible: false,
        previewEligible: false,
        draftEligible: false,
        capabilityDeficits: [],
      },
      currentRegistryItem: pendingRow,
      activeSubscriptionCount: 0,
      items: [pendingRow],
      pagination: { page: 1, pageSize: 20, total: 1 },
    }
    vi.mocked(api.listAdminAiModelRegistry).mockResolvedValue(listV4)

    let resolveVerify!: (v: api.VerifyAdminAiModelRegistryResponse) => void
    vi.mocked(api.verifyAdminAiModelRegistry).mockImplementation(
      () => new Promise(resolve => { resolveVerify = resolve }),
    )

    await mount()
    fireEvent.click(await screen.findByTestId('btn-banner-verify-current'))
    fireEvent.change(screen.getByLabelText('模型名称'), { target: { value: 'draft-from-v4' } })

    await act(async () => {
      resolveVerify({
        ok: false,
        promoted: false,
        probeErrorCode: 'timeout',
        latencyMs: 50,
        item: { ...pendingRow, probeStatus: 'failed', probeErrorCode: 'timeout', version: 2 },
        currentResolution: listV4.currentResolution,
        downgradedCsPaidPurchaseMode: null,
        downgradedCsTrialMode: null,
      })
    })

    // Background sync saw v5 (enabled=true) while draft is based on v4 (enabled=false): MUST warn AND keep expectedVersion=4!
    expect(await screen.findByTestId('admin-ai-concurrent-version-warning')).toHaveTextContent('v5')
    expect(screen.getByTestId('admin-ai-concurrent-version-warning')).toHaveTextContent('v4')
    fireEvent.click(screen.getByRole('button', { name: '保存 AI 配置' }))
    await waitFor(() =>
      expect(api.updateAdminAiSettings).toHaveBeenCalledWith(
        expect.objectContaining({ expectedVersion: 4, enabled: false, model: 'draft-from-v4' }),
      ),
    )

    // Clicking explicit reload syncs cleanly to v5 and clears the conflict banner
    fireEvent.click(screen.getByTestId('btn-reload-ai-settings-conflict'))
    await waitFor(() => expect(screen.queryByTestId('admin-ai-concurrent-version-warning')).not.toBeInTheDocument())
    expect(screen.getByLabelText('AI 总开关')).toBeChecked()
  })
})
