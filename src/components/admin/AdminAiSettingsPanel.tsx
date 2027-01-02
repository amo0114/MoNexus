import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  getAdminAiSettings, updateAdminAiSettings, testAdminAiConnection,
  type AdminAiSettings, type AdminAiTestResult, type UpdateAdminAiSettings, type AiProtocol, type AiOutputMode, type AiReasoningMode,
} from '../../api/adminAi'
import { getApiErrorMessage } from '../../api/error'
import { useAppStore } from '../../stores/appStore'
import AdminAiModelRegistrySection from './AdminAiModelRegistrySection'
import { inferProbeErrorCategoryFromCode, PROBE_ERROR_CATEGORY_LABELS } from './aiProbeErrorLabels'

export default function AdminAiSettingsPanel() {
  const showToast = useAppStore(s => s.showToast)
  const [settings, setSettings] = useState<AdminAiSettings | null>(null)
  // P1-R2-01: Keep the base snapshot that the local form draft was edited from separate
  // from live background metadata refreshes so `expectedVersion` NEVER silently advances over dirty edits.
  const [draftBase, setDraftBase] = useState<AdminAiSettings | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [enabled, setEnabled] = useState(false)
  const [copilotEnabled, setCopilotEnabled] = useState(false)
  const [agentEnabled, setAgentEnabled] = useState(false)
  const [agentReasoningMode, setAgentReasoningMode] = useState<AiReasoningMode>('default')
  const [agentAudience, setAgentAudience] = useState<AdminAiSettings['merchantAgentAudience']>('pilot')
  const [csAiEnabled, setCsAiEnabled] = useState(false)
  const [csAiReasoningMode, setCsAiReasoningMode] = useState<AiReasoningMode>('none')
  const [csAiAudience, setCsAiAudience] = useState<'pilot' | 'all'>('pilot')
  const [baseUrl, setBaseUrl] = useState('')
  const [model, setModel] = useState('')
  const [chatTokenParameter, setChatTokenParameter] = useState<AdminAiSettings['chatTokenParameter']>('max_tokens')
  const [protocol, setProtocol] = useState<AiProtocol>('openai_responses')
  const [outputMode, setOutputMode] = useState<AiOutputMode>('json_schema')
  const [reasoningMode, setReasoningMode] = useState<AiReasoningMode>('none')
  // Credentials live only in this form's memory, never in persistent or shared state.
  const [apiKey, setApiKey] = useState('')
  const [clearKey, setClearKey] = useState(false)
  const [busy, setBusy] = useState<'save' | 'test' | null>(null)
  const busyRef = useRef(false)
  const [error, setError] = useState('')
  const [testResult, setTestResult] = useState<AdminAiTestResult | null>(null)

  function acceptSettings(value: AdminAiSettings) {
    setSettings(value)
    setDraftBase(value)
    setEnabled(value.enabled)
    setCopilotEnabled(value.productCopilotEnabled)
    setAgentEnabled(value.merchantAgentEnabled)
    setAgentReasoningMode(value.merchantAgentReasoningMode)
    setAgentAudience(value.merchantAgentAudience)
    setCsAiEnabled(Boolean(value.customerServiceAiEnabled))
    setCsAiReasoningMode(value.customerServiceAiReasoningMode ?? 'none')
    setCsAiAudience(value.customerServiceAiAudience ?? 'pilot')
    setBaseUrl(value.baseUrl)
    setModel(value.model)
    setChatTokenParameter(value.chatTokenParameter)
    setProtocol(value.protocol)
    setOutputMode(value.outputMode)
    setReasoningMode(value.reasoningMode)
    setApiKey('')
    setClearKey(false)
    setError('')
    setTestResult(null)
  }

  // Only the newest load may write the form: a StrictMode remount or a reload
  // fires a second GET, and the older response must not overwrite user input.
  const loadSeq = useRef(0)
  const dirtyRef = useRef(false)
  async function load() {
    const seq = ++loadSeq.current
    setLoading(true)
    setLoadError(false)
    try {
      const value = await getAdminAiSettings()
      if (seq === loadSeq.current) acceptSettings(value)
    } catch {
      if (seq === loadSeq.current) setLoadError(true)
    } finally {
      if (seq === loadSeq.current) setLoading(false)
    }
  }

  // P2-02 & P1-R2-01: Background metadata refresh for child model-registry actions.
  // Never sets `loading=true` (so the registry section stays mounted and preserves probe feedback).
  // When `dirtyRef.current` is true, updates live status metadata (`settings`) ONLY and NEVER advances
  // `draftBase` (preserving the original `expectedVersion` so concurrent admin edits cannot be silently overwritten).
  async function syncSettingsMetadata() {
    const seq = ++loadSeq.current
    try {
      const value = await getAdminAiSettings()
      if (seq !== loadSeq.current) return
      if (dirtyRef.current) {
        setSettings(value)
      } else {
        acceptSettings(value)
      }
    } catch {
      // Keep current view intact on transient background refresh error.
    }
  }

  useEffect(() => {
    void load()
    return () => { loadSeq.current++ }
  }, [])

  async function save(event: FormEvent) {
    event.preventDefault()
    const base = draftBase ?? settings
    if (!settings || !base || busyRef.current) return
    const key = apiKey.trim()
    if (key && !/^[A-Za-z0-9_-]{16,512}$/.test(key)) {
      setError('请输入完整的 API Key，不能填写掩码。')
      return
    }
    if (enabled && !clearKey && !key && (!base.apiKeyConfigured || base.credentialError)) {
      setError('请先填写可用的 API Key。')
      return
    }
    if (baseUrl.trim().replace(/\/+$/, '') !== base.baseUrl && base.apiKeyConfigured && !clearKey && !key) {
      setError('更换 API 地址时，请同时填写该服务的 API Key，或清除旧密钥。')
      return
    }
    busyRef.current = true
    setBusy('save')
    setError('')
    const csAiManaged = base.customerServiceAiEnabled !== undefined
      || csAiEnabled !== Boolean(base.customerServiceAiEnabled)
      || csAiReasoningMode !== (base.customerServiceAiReasoningMode ?? 'none')
      || csAiAudience !== (base.customerServiceAiAudience ?? 'pilot')
    const input: UpdateAdminAiSettings = {
      expectedVersion: base.version,
      enabled: clearKey ? false : enabled,
      productCopilotEnabled: clearKey ? false : copilotEnabled,
      merchantAgentEnabled: clearKey ? false : agentEnabled,
      merchantAgentReasoningMode: agentReasoningMode,
      merchantAgentAudience: agentAudience,
      ...(csAiManaged ? {
        customerServiceAiEnabled: clearKey ? false : csAiEnabled,
        customerServiceAiReasoningMode: csAiReasoningMode,
        customerServiceAiAudience: csAiAudience,
      } : {}),
      baseUrl: baseUrl.trim(),
      model: model.trim(),
      protocol, outputMode, reasoningMode, chatTokenParameter,
      ...(clearKey ? { apiKey: null } : key ? { apiKey: key } : {}),
    }
    try {
      acceptSettings(await updateAdminAiSettings(input))
      showToast('AI 配置已保存，新请求立即生效')
    } catch (err) {
      setError(getApiErrorMessage(err, '保存 AI 配置失败'))
    } finally {
      // Also clear failed submissions so a secret does not linger after a request.
      setApiKey('')
      busyRef.current = false
      setBusy(null)
    }
  }

  async function testConnection() {
    if (!settings || busyRef.current) return
    busyRef.current = true
    setBusy('test')
    setError('')
    setTestResult(null)
    try { setTestResult(await testAdminAiConnection(settings.version)) }
    catch (err) { setError(getApiErrorMessage(err, '连接测试失败')) }
    finally { busyRef.current = false; setBusy(null) }
  }

  if (loading) return <p className="text-sm text-[var(--color-text-muted)] mb-6">正在加载 AI 配置…</p>
  if (loadError || !settings) return (
    <div className="mb-6" role="alert">
      AI 配置加载失败
      <button type="button" className="btn-secondary btn-sm ml-3" onClick={() => void load()}>重新加载 AI 配置</button>
    </div>
  )

  const base = draftBase ?? settings
  const dirty = apiKey.length > 0 || clearKey || enabled !== base.enabled || copilotEnabled !== base.productCopilotEnabled
    || agentEnabled !== base.merchantAgentEnabled || agentReasoningMode !== base.merchantAgentReasoningMode
    || agentAudience !== base.merchantAgentAudience
    || csAiEnabled !== Boolean(base.customerServiceAiEnabled)
    || csAiReasoningMode !== (base.customerServiceAiReasoningMode ?? 'none')
    || csAiAudience !== (base.customerServiceAiAudience ?? 'pilot')
    || baseUrl !== base.baseUrl || model !== base.model
    || chatTokenParameter !== base.chatTokenParameter || protocol !== base.protocol || outputMode !== base.outputMode || reasoningMode !== base.reasoningMode
  dirtyRef.current = dirty
  const hasConcurrentVersionConflict = settings.version !== base.version
  return (
    <div className="mb-6 space-y-6">
    <form onSubmit={save} className="space-y-4" aria-label="AI 服务配置">
      <div>
        <h4 className="font-bold text-[var(--color-text)]">AI 服务</h4>
        <p className="text-xs text-[var(--color-text-muted)] mt-1">
          配置支持 OpenAI 或 Anthropic 协议的服务，开启 AI 辅助新建商品与说明整理。保存后对新请求立即生效；每日配额在下方分别设置。
        </p>
      </div>
      <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] p-4 space-y-4">
        <dl className="text-sm space-y-1">
          <div>配置来源：{settings.source === 'database' ? '管理后台' : '部署环境（首次保存后由后台管理）'}</div>
          <div>密钥状态：{settings.apiKeyConfigured ? `已配置 · ••••${settings.apiKeyLast4 ?? ''}` : '未配置'}</div>
        </dl>
        {!settings.encryptionReady && <p role="alert" className="text-sm text-[var(--color-danger)]">
          服务器需先配置加密主密钥 AI_CREDENTIALS_ENC_KEY，才能保存 API Key。请联系部署管理员完成一次性配置。
        </p>}
        {settings.credentialError && <p role="alert" className="text-sm text-[var(--color-danger)]">
          已保存的密钥无法解密，AI 暂不可用。请恢复服务器加密主密钥，或重新填写 API Key。
        </p>}
        <div>
          <label htmlFor="admin-ai-protocol" className="block text-sm font-semibold mb-1">接口协议</label>
          <select id="admin-ai-protocol" className="input w-full" value={protocol} disabled={busy !== null} onChange={e => {
            setProtocol(e.target.value as AiProtocol); setReasoningMode('default'); setTestResult(null)
          }}>
            <option value="openai_responses">OpenAI Responses</option>
            <option value="openai_chat">OpenAI Chat Completions</option>
            <option value="anthropic_messages">Anthropic Messages</option>
          </select>
          <p className="text-xs text-[var(--color-text-muted)] mt-1">按服务商支持的协议选择；协议不绑定厂商、地址或模型名。</p>
        </div>
        <div>
          <label htmlFor="admin-ai-base-url" className="block text-sm font-semibold mb-1">API 地址（Base URL）</label>
          <input id="admin-ai-base-url" type="url" required maxLength={2048} className="input w-full"
            placeholder="https://api.example.com/v1" value={baseUrl} disabled={busy !== null}
            onChange={e => { setBaseUrl(e.target.value); setTestResult(null) }} />
          <p className="text-xs text-[var(--color-text-muted)] mt-1">填写服务商提供的 HTTPS 基础地址，保留 /v1 等路径前缀，不含具体接口名。当前会追加 {protocol === 'openai_responses' ? '/responses' : protocol === 'openai_chat' ? '/chat/completions' : '/messages'}。更换地址时须同时填写对应密钥。</p>
        </div>
        <div>
          <label htmlFor="admin-ai-model" className="block text-sm font-semibold mb-1">模型名称</label>
          <input id="admin-ai-model" type="text" required maxLength={200} className="input w-full"
            value={model} disabled={busy !== null} onChange={e => { setModel(e.target.value); setTestResult(null) }} />
          <p className="text-xs text-[var(--color-text-muted)] mt-1">填写第三方服务商实际提供的 model ID 或别名，不要求官方型号。更换后请用相同商品样本对比质量和耗时。</p>
        </div>
        <div>
          <label htmlFor="admin-ai-output" className="block text-sm font-semibold mb-1">结构化输出</label>
          <select id="admin-ai-output" className="input w-full" value={outputMode} disabled={busy !== null} onChange={e => { setOutputMode(e.target.value as AiOutputMode); setTestResult(null) }}>
            <option value="json_schema">严格 JSON Schema（服务商与模型须支持）</option>
            <option value="json_object">JSON 兼容模式</option>
          </select>
          <p className="text-xs text-[var(--color-text-muted)] mt-1">{outputMode === 'json_schema'
            ? '由接口约束输出结构，服务端仍会核实内容。'
            : protocol === 'anthropic_messages' ? '通过提示要求 JSON，不发送 output_config；结构和内容由服务端校验，格式失败率可能升高。' : '使用接口 JSON mode，并在提示中提供结构要求；结构和内容由服务端校验。'}</p>
        </div>
        <div>
          <label htmlFor="admin-ai-reasoning" className="block text-sm font-semibold mb-1">推理参数</label>
          <select id="admin-ai-reasoning" className="input w-full" value={reasoningMode} disabled={busy !== null} onChange={e => { setReasoningMode(e.target.value as AiReasoningMode); setTestResult(null) }}>
            <option value="default">使用服务商默认值（不发送推理参数）</option>
            <option value="none">显式关闭推理（服务商须支持）</option>
          </select>
          <p className="text-xs text-[var(--color-text-muted)] mt-1">不支持推理参数时选默认值。默认值由服务商决定，可能影响响应时间和用量。</p>
        </div>
        {protocol === 'openai_chat' && <div>
          <label htmlFor="admin-ai-token-parameter" className="block text-sm font-semibold mb-1">输出长度参数（Chat）</label>
          <select id="admin-ai-token-parameter" className="input w-full" value={chatTokenParameter} disabled={busy !== null} onChange={e => { setChatTokenParameter(e.target.value as AdminAiSettings['chatTokenParameter']); setTestResult(null) }}>
            <option value="max_tokens">max_tokens（兼容接口常用）</option>
            <option value="max_completion_tokens">max_completion_tokens（部分新模型要求）</option>
          </select>
          <p className="text-xs text-[var(--color-text-muted)] mt-1">按第三方接口文档选择，仅发送所选参数，不根据模型名推测。</p>
        </div>}
        <div>
          <label htmlFor="admin-ai-api-key" className="block text-sm font-semibold mb-1">API Key</label>
          <input id="admin-ai-api-key" type="password" autoComplete="new-password" spellCheck={false}
            className="input w-full" placeholder={settings.apiKeyConfigured ? '留空保留当前密钥；填写新密钥以更换' : '填写 API Key'}
            value={apiKey} disabled={busy !== null || clearKey || !settings.encryptionReady} maxLength={512}
            onChange={e => { setApiKey(e.target.value); setTestResult(null) }} />
          <p className="text-xs text-[var(--color-text-muted)] mt-1">密钥加密保存，保存后不会显示完整内容。</p>
        </div>
        {settings.apiKeyConfigured && <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={clearKey} disabled={busy !== null} onChange={e => {
            setClearKey(e.target.checked); setApiKey(''); setTestResult(null)
            if (e.target.checked) { setEnabled(false); setCopilotEnabled(false); setAgentEnabled(false); setCsAiEnabled(false) }
          }} />清除已保存密钥，同时关闭 AI
        </label>}
        <label className="flex items-center gap-2 text-sm font-semibold">
          <input type="checkbox" checked={enabled} disabled={busy !== null || clearKey} onChange={e => {
            setEnabled(e.target.checked)
            if (!e.target.checked) { setCopilotEnabled(false); setAgentEnabled(false); setCsAiEnabled(false) }
          }} />AI 总开关
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={copilotEnabled} disabled={busy !== null || !enabled || clearKey}
            onChange={e => setCopilotEnabled(e.target.checked)} />商品 Copilot（新建与说明整理）
        </label>
        <p className="text-xs text-[var(--color-text-muted)]">两个开关均开启且对应角色的配额大于 0 时，新建页显示 AI 辅助创建；已选择形态的商品编辑页显示 AI 整理。两种操作共用每日额度。</p>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={agentEnabled} disabled={busy !== null || !enabled || clearKey}
            onChange={e => setAgentEnabled(e.target.checked)} />商家经营助手
        </label>
        <div>
          <label htmlFor="admin-ai-agent-audience" className="block text-sm font-semibold mb-1">经营助手开放范围</label>
          <select id="admin-ai-agent-audience" className="input w-full" value={agentAudience} disabled={busy !== null}
            onChange={e => setAgentAudience(e.target.value as AdminAiSettings['merchantAgentAudience'])}>
            <option value="pilot">仅试点商家（在「商家管理」中逐个加入）</option>
            <option value="all">全部已激活商家</option>
          </select>
        </div>
        <div>
          <label htmlFor="admin-ai-agent-reasoning" className="block text-sm font-semibold mb-1">经营助手推理参数</label>
          <select id="admin-ai-agent-reasoning" className="input w-full" value={agentReasoningMode} disabled={busy !== null}
            onChange={e => setAgentReasoningMode(e.target.value as AiReasoningMode)}>
            <option value="default">使用服务商默认值（不发送推理参数）</option>
            <option value="none">显式关闭推理（服务商须支持）</option>
          </select>
          <p className="text-xs text-[var(--color-text-muted)] mt-1">只用于经营助手，不影响商品 Copilot。更换后须对新组合重新评测。</p>
        </div>
        <p className="text-xs text-[var(--color-text-muted)]" data-testid="admin-ai-agent-dependency">
          经营助手另需商家每日次数大于 0，并依赖商家待办工作台数据（服务器环境变量 MERCHANT_WORKBENCH_ENABLED，当前{settings.merchantWorkbenchEnabled ? '已开启' : '未开启'}）。该环境变量修改后需重启后端才生效；本页开关保存后对新请求立即生效。
        </p>

        <div className="border-t border-[var(--color-border)] pt-3 space-y-3">
          {settings.aiOutboundHardDisabled && (
            <p
              role="alert"
              data-testid="admin-ai-outbound-hard-disabled"
              className="rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_35%,transparent)] bg-[var(--color-danger-bg)] px-3 py-2 text-xs text-[var(--color-danger-text)]"
            >
              当前 API 实例已设置环境变量 AI_OUTBOUND_HARD_DISABLED=true（硬关闭所有客服 AI 外呼，仅作用于当前实例，独立 worker 副本须单独检查环境变量）。
            </p>
          )}
          <label className="flex items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              checked={csAiEnabled}
              disabled={busy !== null || !enabled || clearKey}
              onChange={e => setCsAiEnabled(e.target.checked)}
            />
            付费客服 AI（售前/售后自动补位、起草与预览）
          </label>
          <div>
            <label htmlFor="admin-ai-cs-audience" className="block text-sm font-semibold mb-1">付费客服 AI 开放范围</label>
            <select
              id="admin-ai-cs-audience"
              className="input w-full"
              value={csAiAudience}
              disabled={busy !== null}
              onChange={e => setCsAiAudience(e.target.value as 'pilot' | 'all')}
            >
              <option value="pilot">仅试点商家（在「付费客服」面板管理试点白名单）</option>
              <option value="all">全部已开通付费客服的商家</option>
            </select>
          </div>
          <div>
            <label htmlFor="admin-ai-cs-reasoning" className="block text-sm font-semibold mb-1">付费客服 AI 推理参数</label>
            <select
              id="admin-ai-cs-reasoning"
              className="input w-full"
              value={csAiReasoningMode}
              disabled={busy !== null}
              onChange={e => setCsAiReasoningMode(e.target.value as AiReasoningMode)}
            >
              <option value="none">显式关闭推理（推荐 · 降低客服延迟与成本）</option>
              <option value="default">使用服务商默认值（不发送推理参数）</option>
            </select>
          </div>
        </div>
      </div>
      {hasConcurrentVersionConflict && (
        <div
          role="alert"
          data-testid="admin-ai-concurrent-version-warning"
          className="rounded-lg border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] px-3 py-2 text-xs text-[var(--color-warning-text)] flex flex-wrap items-center justify-between gap-2"
        >
          <span>
            后台 AI 配置已更新至版本 v{settings.version}，当前未保存草稿仍基于旧版本 v{base.version}。为防覆盖其他管理员的修改，保存时将按 v{base.version} 校验并拒绝，请先重新加载最新配置。
          </span>
          <button
            type="button"
            className="btn-secondary btn-sm"
            disabled={busy !== null}
            onClick={() => void load()}
            data-testid="btn-reload-ai-settings-conflict"
          >
            重新加载最新配置
          </button>
        </div>
      )}
      {error && <div role="alert" className="text-sm text-[var(--color-danger)]">{error}
        <button type="button" className="btn-secondary btn-sm ml-2" disabled={busy !== null} onClick={() => void load()}>重新加载 AI 配置</button>
      </div>}
      <div className="flex flex-wrap gap-3">
        <button type="submit" className="btn-primary btn-sm" disabled={busy !== null || !dirty}>{busy === 'save' ? '保存中…' : '保存 AI 配置'}</button>
        <button type="button" className="btn-secondary btn-sm" onClick={() => void testConnection()}
          disabled={busy !== null || dirty || hasConcurrentVersionConflict || !settings.apiKeyConfigured || settings.credentialError}>{busy === 'test' ? '正在测试…' : '测试已保存的连接'}</button>
      </div>
      <p className="text-xs text-[var(--color-text-muted)]">连接测试检查连接、鉴权与模型信息，不发送商品内容、不扣每日配额。它不验证生成权限、质量和账户余额。</p>
      {testResult && (() => {
        const testCategory = !testResult.ok
          ? (testResult.category ?? inferProbeErrorCategoryFromCode(testResult.code))
          : null
        const testHttpStatus = !testResult.ok && typeof testResult.httpStatus === 'number'
          ? testResult.httpStatus
          : null
        return (
          <div
            role="status"
            data-testid="admin-ai-test-result"
            className={`text-sm space-y-1 ${testResult.ok ? 'text-[var(--color-text)]' : 'text-[var(--color-danger)]'}`}
          >
            {!testResult.ok && (testCategory || testHttpStatus !== null) && (
              <div className="flex flex-wrap items-center gap-1.5">
                {testCategory && (
                  <span
                    data-testid="admin-ai-test-category"
                    className="inline-flex items-center rounded border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--color-danger-text)]"
                  >
                    {PROBE_ERROR_CATEGORY_LABELS[testCategory]}
                  </span>
                )}
                {testHttpStatus !== null && (
                  <span
                    data-testid="admin-ai-test-http-status"
                    className="inline-flex items-center rounded border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--color-danger-text)]"
                  >
                    HTTP {testHttpStatus}
                  </span>
                )}
              </div>
            )}
            <p>
              {testResult.message}（{testResult.latencyMs} 毫秒）
            </p>
          </div>
        )
      })()}
    </form>
    <AdminAiModelRegistrySection
      runtimeSettings={settings}
      runtimeDirty={dirty}
      onRuntimeChanged={syncSettingsMetadata}
    />
    </div>
  )
}
