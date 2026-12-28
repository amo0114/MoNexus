import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import {
  createAdminAiModelRegistry,
  disableAdminAiModelRegistry,
  discoverAdminAiModelMetadata,
  listAdminAiModelRegistry,
  restoreBuiltinAdminAiModelRegistry,
  updateAdminAiModelRegistry,
  verifyAdminAiModelRegistry,
  type AdminAiDiscoveryReport,
  type AdminAiModelProbeError,
  type AdminAiModelRegistryItem,
  type AdminAiModelRegistryListResponse,
  type AdminAiModelResolution,
  type AdminAiSettings,
  type AiModelCapabilityDeficit,
  type AiModelProbeErrorCategory,
  type AiModelRegistryStatus,
  type AiModelSourceKind,
  type AiProtocol,
  type VerifyAdminAiModelRegistryResponse,
} from '../../api/adminAi'
import { getApiErrorMessage } from '../../api/error'
import { useAppStore } from '../../stores/appStore'
import { formatDateTime as formatBusinessDateTime } from '../../utils/datetime'

type Props = {
  runtimeSettings: AdminAiSettings
  runtimeDirty: boolean
  onRuntimeChanged: () => void | Promise<void>
}

type TrustedPrefillSnapshot = {
  sourceKind: 'channel_models' | 'builtin_ref'
  contextWindow: string
  maxInput: string
  maxOutput: string
}

const PAGE_SIZE = 20

const PROTOCOL_LABELS: Record<AiProtocol, string> = {
  openai_responses: 'OpenAI Responses',
  openai_chat: 'OpenAI Chat Completions',
  anthropic_messages: 'Anthropic Messages',
}

const SOURCE_KIND_LABELS: Record<string, string> = {
  channel_models: '渠道 /models 自动识别',
  builtin_ref: '官方直连规格参考',
  manual: '管理员手动填写',
}

const DEFICIT_LABELS: Record<AiModelCapabilityDeficit, string> = {
  context_window_below_cs_minimum: '上下文窗口低于客服最低要求（9,728 tokens）',
  max_input_below_cs_minimum: '输入上限低于客服最低要求（8,192 tokens）',
  max_output_unverified: '未登记受信任输出上限（回复/预览需 ≥1,024，起草需 ≥2,048）',
  max_output_below_reply_minimum: '输出上限低于自动回复与预览最低要求（1,024 tokens）',
  max_output_below_draft_minimum: '输出上限低于免费知识起草最低要求（2,048 tokens）',
}

const DISCOVERY_STATUS_LABELS: Record<AdminAiDiscoveryReport['status'], { label: string; hint: string }> = {
  matched: {
    label: '已从渠道识别元数据',
    hint: '已按保守最小值与档位向下取整预填，请核对后保存为待验证并执行探针。',
  },
  metadata_missing: {
    label: '渠道列出该模型但未返回可用窗口字段',
    hint: '标准 OpenAI 兼容接口通常不返回 context_length，或返回了低于登记下限的数值；请参考文档手动填写并附来源说明。',
  },
  not_listed: {
    label: '渠道 /models 列表未返回该模型 ID',
    hint: '请核实模型 ID 大小写与渠道支持情况；若确认可用，可手动填写并保存后通过探针验证。',
  },
  partial_catalog: {
    label: '渠道模型列表超过 5,000 条（仅扫描前 5,000 条未命中）',
    hint: '为控制内存与超时已截断扫描，请手动核实并填写该模型窗口与输出上限。',
  },
  response_too_large: {
    label: '渠道 /models 响应超过 2 MiB 安全上限',
    hint: '已按流式字节上限中止读取，请手动填写并附来源说明。',
  },
  unsupported: {
    label: '当前渠道不支持 /models 元数据查询',
    hint: '请根据服务商文档手动填写上下文窗口与输出上限，并附可追溯来源说明。',
  },
  rate_limited: {
    label: '渠道触发限流（429）',
    hint: '请稍后重试自动识别，或手动填写后执行探针验证。',
  },
  timeout: {
    label: '自动识别超时（10 秒）',
    hint: '请检查渠道网络延迟或手动填写。',
  },
  unavailable: {
    label: '渠道鉴权失败或暂不可达',
    hint: '请先在上方确认 Base URL 与 API Key 有效，或手动填写后再验证。',
  },
  hard_disabled: {
    label: '已开启 AI_OUTBOUND_HARD_DISABLED 硬熔断',
    hint: '外呼已由环境变量阻断，无法发起自动识别与在线探针。',
  },
}

const PROBE_ERROR_LABELS: Record<string, string> = {
  hard_disabled: '已开启 AI_OUTBOUND_HARD_DISABLED 硬熔断，探针未发出。',
  timeout: '探针请求超时，请检查上游响应速度。',
  rate_limited: '上游触发限流（429），请稍后重试。',
  unauthorized: '鉴权失败：API Key 无效、已过期或无权认证，请检查并更换密钥。',
  insufficient_balance: '余额/额度不足：上游账户欠费或配额已用尽，请检查服务商账单与余额。',
  model_unavailable: '模型不可用：上游返回模型不存在或当前密钥无权访问该模型。',
  invalid_parameters: '参数或协议不兼容：上游拒绝当前协议、结构化输出或推理参数组合，请调整配置后重试。',
  bad_request: '上游拒绝当前探针请求，请检查协议、地址、模型 ID 或参数组合。',
  refused: '上游模型拒绝响应探针请求。',
  output_unparseable: '上游返回内容不符合严格结构化 JSON 约束，请检查结构化输出模式或模型能力。',
  unavailable: '上游服务暂不可达或返回服务端错误，无法完成结构化生成。',
}

const PROBE_ERROR_CATEGORY_LABELS: Record<AiModelProbeErrorCategory, string> = {
  auth: '鉴权问题',
  balance: '余额/额度问题',
  parameters: '参数/协议问题',
  model: '模型不可用',
  rate_limit: '上游限流',
  output: '输出格式异常',
  network: '网络/服务异常',
  policy: '硬熔断阻断',
}

const PROBE_ERROR_SHORT_LABELS: Record<string, string> = {
  unauthorized: '鉴权失败',
  insufficient_balance: '余额/额度不足',
  invalid_parameters: '参数/协议不兼容',
  bad_request: '请求参数异常',
  model_unavailable: '模型不可用',
  rate_limited: '上游限流',
  timeout: '请求超时',
  output_unparseable: '输出格式不符',
  refused: '模型拒答',
  unavailable: '服务不可达',
  hard_disabled: '硬熔断',
}

function inferProbeErrorCategory(
  probeError: AdminAiModelProbeError | null | undefined,
  code: string | null | undefined,
): AiModelProbeErrorCategory | null {
  if (probeError?.category) return probeError.category
  switch (code) {
    case 'unauthorized':
      return 'auth'
    case 'insufficient_balance':
      return 'balance'
    case 'invalid_parameters':
    case 'bad_request':
      return 'parameters'
    case 'model_unavailable':
      return 'model'
    case 'rate_limited':
      return 'rate_limit'
    case 'refused':
    case 'output_unparseable':
      return 'output'
    case 'hard_disabled':
      return 'policy'
    case 'timeout':
    case 'unavailable':
      return 'network'
    default:
      return null
  }
}

function formatTokens(value: number | null | undefined): string {
  if (value === null || value === undefined) return '未设置'
  return `${value.toLocaleString('zh-CN')} tokens`
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  return formatBusinessDateTime(iso)
}

function normalizeBaseUrlClient(raw: string): string {
  return raw.trim().replace(/\/+$/, '')
}

function isSameTriple(
  item: { protocol: AiProtocol; baseUrlNormalized: string; modelId: string },
  resolution: { protocol: AiProtocol; baseUrlNormalized: string; modelId: string } | null | undefined,
): boolean {
  if (!resolution) return false
  return (
    item.protocol === resolution.protocol
    && item.baseUrlNormalized === resolution.baseUrlNormalized
    && item.modelId === resolution.modelId
  )
}

function isPendingAutoProvenanceStale(item: AdminAiModelRegistryItem, runtimeVersion: number): boolean {
  const ev = item.pendingEvidence
  if (!ev || ev.sourceKind === 'manual') return false
  // P2-R4-02: Missing/null `discoveredRuntimeVersion` on a non-manual pending candidate is treated
  // identically to a mismatched older version (must re-discover or manually confirm).
  return ev.discoveredRuntimeVersion !== runtimeVersion
}

function FeaturePill({ label, ok }: { label: string; ok: boolean }) {
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${
        ok
          ? 'border-[var(--color-success-border)] bg-[var(--color-success-bg)] text-[var(--color-success-text)]'
          : 'border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-muted)]'
      }`}
    >
      {label}：{ok ? '可用' : '不可用'}
    </span>
  )
}

function ResolutionStatusBadge({ resolution }: { resolution: AdminAiModelResolution }) {
  if (resolution.status === 'trusted' && resolution.replyEligible) {
    return (
      <span className="inline-flex items-center rounded-full border border-[var(--color-success-border)] bg-[var(--color-success-bg)] px-2.5 py-0.5 text-xs font-semibold text-[var(--color-success-text)]">
        {resolution.source === 'builtin' ? '官方直连已核验' : '管理员登记已核验'}
      </span>
    )
  }
  if (resolution.status === 'trusted' && !resolution.replyEligible) {
    return (
      <span className="inline-flex items-center rounded-full border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] px-2.5 py-0.5 text-xs font-semibold text-[var(--color-warning-text)]">
        已登记但能力不足
      </span>
    )
  }
  if (resolution.status === 'pending') {
    return (
      <span className="inline-flex items-center rounded-full border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] px-2.5 py-0.5 text-xs font-semibold text-[var(--color-warning-text)]">
        待验证（尚未启用）
      </span>
    )
  }
  if (resolution.status === 'blocked') {
    return (
      <span className="inline-flex items-center rounded-full border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-2.5 py-0.5 text-xs font-semibold text-[var(--color-danger-text)]">
        已显式停用（不回落内置表）
      </span>
    )
  }
  return (
    <span className="inline-flex items-center rounded-full border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] px-2.5 py-0.5 text-xs font-semibold text-[var(--color-warning-text)]">
      未登记模型（安全拒绝）
    </span>
  )
}

function RowStatusBadge({ item }: { item: AdminAiModelRegistryItem }) {
  if (item.status === 'enabled') {
    return (
      <span className="inline-flex items-center rounded-full border border-[var(--color-success-border)] bg-[var(--color-success-bg)] px-2 py-0.5 text-xs font-medium text-[var(--color-success-text)]">
        已启用
      </span>
    )
  }
  if (item.status === 'pending') {
    return (
      <span className="inline-flex items-center rounded-full border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] px-2 py-0.5 text-xs font-medium text-[var(--color-warning-text)]">
        待验证
      </span>
    )
  }
  return (
    <span className="inline-flex items-center rounded-full border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-2 py-0.5 text-xs font-medium text-[var(--color-danger-text)]">
      已停用
    </span>
  )
}

type EditorMode =
  | { kind: 'closed' }
  | { kind: 'create_current' }
  | { kind: 'create_custom' }
  | { kind: 'edit'; item: AdminAiModelRegistryItem }

export default function AdminAiModelRegistrySection({
  runtimeSettings,
  runtimeDirty,
  onRuntimeChanged,
}: Props) {
  const showToast = useAppStore(s => s.showToast)

  const [listData, setListData] = useState<AdminAiModelRegistryListResponse | null>(null)
  const [loadingList, setLoadingList] = useState(false)
  const [listError, setListError] = useState('')
  const [statusFilter, setStatusFilter] = useState<AiModelRegistryStatus | 'all'>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [appliedSearch, setAppliedSearch] = useState('')
  const [page, setPage] = useState(1)

  const [editorMode, setEditorMode] = useState<EditorMode>({ kind: 'closed' })
  const [formProtocol, setFormProtocol] = useState<AiProtocol>(runtimeSettings.protocol)
  const [formBaseUrl, setFormBaseUrl] = useState(runtimeSettings.baseUrl)
  const [formModelId, setFormModelId] = useState(runtimeSettings.model)
  const [formContextWindow, setFormContextWindow] = useState('')
  const [formMaxInput, setFormMaxInput] = useState('')
  const [formMaxOutput, setFormMaxOutput] = useState('')
  const [formSourceKind, setFormSourceKind] = useState<AiModelSourceKind>('manual')
  const [formEvidenceNote, setFormEvidenceNote] = useState('')
  const [formManualConfirmed, setFormManualConfirmed] = useState(false)
  const [formDiscoveredAt, setFormDiscoveredAt] = useState<string | null>(null)
  const [formDeclaredMinContext, setFormDeclaredMinContext] = useState<number | null>(null)
  const [formTruncationRule, setFormTruncationRule] = useState<'conservative_tier_floor' | null>(null)
  // P2-01: Track exact server-backed prefill snapshot; any manual numeric edit forces `manual` + confirmation.
  const [trustedPrefill, setTrustedPrefill] = useState<TrustedPrefillSnapshot | null>(null)
  // P1-R2-02: Bind open editor / discovery provenance strictly to the runtime version when it was captured.
  const [editorRuntimeVersion, setEditorRuntimeVersion] = useState<number | null>(null)
  const [discoveryRuntimeVersion, setDiscoveryRuntimeVersion] = useState<number | null>(null)

  const [discovering, setDiscovering] = useState(false)
  const [discoveryReport, setDiscoveryReport] = useState<AdminAiDiscoveryReport | null>(null)
  const [discoveryError, setDiscoveryError] = useState('')

  const [savingEntry, setSavingEntry] = useState(false)
  const [editorError, setEditorError] = useState('')
  const [recentlySavedId, setRecentlySavedId] = useState<number | null>(null)

  const [verifyingId, setVerifyingId] = useState<number | null>(null)
  const [verifyFeedback, setVerifyFeedback] = useState<VerifyAdminAiModelRegistryResponse | null>(null)
  const [actionError, setActionError] = useState('')

  const [disableTarget, setDisableTarget] = useState<AdminAiModelRegistryItem | null>(null)
  const [disablingId, setDisablingId] = useState<number | null>(null)

  const [restoreTarget, setRestoreTarget] = useState<AdminAiModelRegistryItem | null>(null)
  const [restoreConfirmed, setRestoreConfirmed] = useState(false)
  const [restoringId, setRestoringId] = useState<number | null>(null)

  const loadSeq = useRef(0)
  // P1-01: Monotonic editor session generation — invalidates any in-flight discovery response on close/switch.
  const editorSessionSeq = useRef(0)

  const loadRegistry = useCallback(async () => {
    const seq = ++loadSeq.current
    setLoadingList(true)
    setListError('')
    try {
      const resp = await listAdminAiModelRegistry({
        page,
        pageSize: PAGE_SIZE,
        ...(statusFilter !== 'all' ? { status: statusFilter } : {}),
        ...(appliedSearch.trim() ? { q: appliedSearch.trim() } : {}),
      })
      if (seq === loadSeq.current) {
        setListData(resp)
        // P2-R2-03: If the filtered/paginated last page shrinks (e.g. 21 -> 20 while on page 2),
        // automatically clamp back to the last valid page so the table never strands empty without controls.
        const respTotalPages = Math.max(1, Math.ceil(resp.pagination.total / resp.pagination.pageSize))
        if (page > respTotalPages) {
          setPage(respTotalPages)
        }
      }
    } catch (err) {
      if (seq === loadSeq.current) setListError(getApiErrorMessage(err, '加载模型渠道登记列表失败'))
    } finally {
      if (seq === loadSeq.current) setLoadingList(false)
    }
  }, [page, statusFilter, appliedSearch])

  useEffect(() => {
    void loadRegistry()
    return () => {
      loadSeq.current++
    }
  }, [loadRegistry, runtimeSettings.version, runtimeSettings.protocol, runtimeSettings.baseUrl, runtimeSettings.model])

  // P1-R2-02: Prefer live `runtimeSettings` props immediately whenever parent runtime switches
  // (before `listData` finishes refetching), while preserving fresher `listData` right after child mutations.
  const listIsCurrentOrNewer =
    listData !== null
    && listData.currentRuntime.version >= runtimeSettings.version
    && (listData.currentRuntime.version > runtimeSettings.version
      || (listData.currentRuntime.protocol === runtimeSettings.protocol
        && normalizeBaseUrlClient(listData.currentRuntime.baseUrl) === normalizeBaseUrlClient(runtimeSettings.baseUrl)
        && listData.currentRuntime.model.trim() === runtimeSettings.model.trim()))

  const currentResolution = listIsCurrentOrNewer
    ? listData.currentResolution
    : (runtimeSettings.modelResolution ?? null)
  const currentRuntimeVersion = listIsCurrentOrNewer
    ? listData.currentRuntime.version
    : runtimeSettings.version
  const currentRuntimeSource = listIsCurrentOrNewer
    ? listData.currentRuntime.source
    : runtimeSettings.source
  const currentActiveTriple = {
    protocol: currentResolution?.protocol ?? runtimeSettings.protocol,
    baseUrlNormalized: currentResolution?.baseUrlNormalized ?? normalizeBaseUrlClient(runtimeSettings.baseUrl),
    modelId: currentResolution?.modelId ?? runtimeSettings.model.trim(),
  }
  const activeRuntimeSnapshotKey = `${currentRuntimeVersion}|${currentActiveTriple.protocol}|${currentActiveTriple.baseUrlNormalized}|${currentActiveTriple.modelId}`
  const liveRuntimeRef = useRef({
    version: currentRuntimeVersion,
    ...currentActiveTriple,
  })
  liveRuntimeRef.current = {
    version: currentRuntimeVersion,
    ...currentActiveTriple,
  }
  const prevActiveRuntimeKeyRef = useRef(activeRuntimeSnapshotKey)

  useEffect(() => {
    if (prevActiveRuntimeKeyRef.current === activeRuntimeSnapshotKey) return
    prevActiveRuntimeKeyRef.current = activeRuntimeSnapshotKey
    // P1-R2-02: Active runtime version or channel triple changed — invalidate any in-flight discovery
    // and prevent old runtime's automatic evidence or `create_current` draft from carrying over.
    ++editorSessionSeq.current
    setDiscovering(false)
    setDiscoveryReport(null)
    setDiscoveryError('')
    setDiscoveryRuntimeVersion(null)
    setEditorMode(prev => {
      if (prev.kind === 'create_current') {
        setTrustedPrefill(null)
        setEditorRuntimeVersion(null)
        setActionError('检测到当前 AI 运行时配置已切换，已自动关闭旧渠道的自动登记草稿，请重新点击「一键登记当前模型」。')
        return { kind: 'closed' }
      }
      return prev
    })
    if (formSourceKind === 'channel_models') {
      setTrustedPrefill(null)
      setFormSourceKind('manual')
      setFormManualConfirmed(false)
      setFormDiscoveredAt(null)
      setFormDeclaredMinContext(null)
      setFormTruncationRule(null)
    }
  }, [activeRuntimeSnapshotKey, formSourceKind])

  const activeSubscriptionCount = listData?.activeSubscriptionCount ?? 0
  const items = listData?.items ?? []
  const pagination = listData?.pagination ?? { page: 1, pageSize: PAGE_SIZE, total: 0 }
  const totalPages = Math.max(1, Math.ceil(pagination.total / pagination.pageSize))

  // P2-03: Always resolve active runtime channel's registry row independently of table filters & pagination.
  const currentChannelRow =
    (listIsCurrentOrNewer ? listData.currentRegistryItem : null)
    ?? items.find(item => isSameTriple(item, currentActiveTriple))
    ?? null
  const currentRowKnownRegistered = currentChannelRow !== null || (currentResolution?.registryId ?? null) !== null

  // P1-07: Discovery & online probe strictly require a persisted DB runtime config (`source === 'database'`).
  const canCallUpstreamNow =
    !runtimeDirty
    && currentRuntimeSource === 'database'
    && currentRuntimeVersion >= 1
    && runtimeSettings.apiKeyConfigured
    && !runtimeSettings.credentialError
    && !runtimeSettings.aiOutboundHardDisabled

  const isEditingCurrentChannel =
    (editorMode.kind === 'create_current'
      && editorRuntimeVersion === currentRuntimeVersion
      && isSameTriple(
        {
          protocol: formProtocol,
          baseUrlNormalized: normalizeBaseUrlClient(formBaseUrl),
          modelId: formModelId.trim(),
        },
        currentActiveTriple,
      ))
    || (editorMode.kind === 'edit' && isSameTriple(editorMode.item, currentActiveTriple))

  function syncSourceKindOnNumericChange(nextWindow: string, nextInput: string, nextOutput: string) {
    if (
      trustedPrefill
      && nextWindow.trim() === trustedPrefill.contextWindow
      && nextInput.trim() === trustedPrefill.maxInput
      && nextOutput.trim() === trustedPrefill.maxOutput
    ) {
      setFormSourceKind(trustedPrefill.sourceKind)
      setFormManualConfirmed(false)
      return
    }
    if (formSourceKind !== 'manual') {
      setFormSourceKind('manual')
      setFormManualConfirmed(false)
    }
  }

  async function runDiscoveryForCurrent(
    prefillForm: boolean,
    targetTriple: { protocol: AiProtocol; baseUrlNormalized: string; modelId: string },
    sessionId: number,
  ) {
    if (runtimeDirty || !canCallUpstreamNow) return
    const expectedVersion = currentRuntimeVersion
    setDiscovering(true)
    setDiscoveryError('')
    try {
      const { runtimeVersion, report } = await discoverAdminAiModelMetadata(expectedVersion)
      const liveRt = liveRuntimeRef.current
      // P1-01 & P1-R2-02: Discard stale or cross-channel / cross-version discovery results strictly!
      if (
        editorSessionSeq.current !== sessionId
        || runtimeVersion !== expectedVersion
        || liveRt.version !== runtimeVersion
        || liveRt.protocol !== report.protocol
        || liveRt.baseUrlNormalized !== report.baseUrlNormalized
        || liveRt.modelId !== report.modelId
        || report.protocol !== targetTriple.protocol
        || report.baseUrlNormalized !== targetTriple.baseUrlNormalized
        || report.modelId !== targetTriple.modelId
      ) {
        return
      }
      setDiscoveryReport(report)
      setDiscoveryRuntimeVersion(runtimeVersion)
      if (prefillForm) {
        const isNonAuthoritativeFailure =
          report.status === 'rate_limited'
          || report.status === 'timeout'
          || report.status === 'unavailable'
          || report.status === 'response_too_large'
          || report.status === 'partial_catalog'
          || report.status === 'hard_disabled'
        // P1-R3-02: Non-authoritative failures (429 / timeout / unavailable / truncated) MUST NEVER
        // overwrite previously observed lower limits or flip the form into `builtin_ref` auto-prefill!
        if (isNonAuthoritativeFailure) {
          return
        }
        setFormDiscoveredAt(report.discoveredAt)
        setFormDeclaredMinContext(report.declaredMinContextTokens)
        setFormTruncationRule(report.truncationRule)
        const hasChannelLimitEvidence = report.evidences.some(ev => ev.semantic !== 'ambiguous_max_tokens')
        if (!report.hasBelowMinimumDeclaration && report.suggestedContextWindowTokens !== null) {
          const nextWin = String(report.suggestedContextWindowTokens)
          const nextIn = report.suggestedMaxInputTokens !== null ? String(report.suggestedMaxInputTokens) : ''
          const nextOut = report.suggestedMaxOutputTokens !== null ? String(report.suggestedMaxOutputTokens) : ''
          setFormContextWindow(nextWin)
          setFormMaxInput(nextIn)
          setFormMaxOutput(nextOut)
          setFormSourceKind('channel_models')
          setTrustedPrefill({
            sourceKind: 'channel_models',
            contextWindow: nextWin,
            maxInput: nextIn,
            maxOutput: nextOut,
          })
          setFormManualConfirmed(false)
          const dateTag = report.discoveredAt.slice(0, 10)
          setFormEvidenceNote(
            `渠道 /models 自动识别（${dateTag}，声明最小 ${report.declaredMinContextTokens ?? report.suggestedContextWindowTokens}，按保守档位预填）`,
          )
        } else if (
          report.status === 'metadata_missing'
          && !report.hasBelowMinimumDeclaration
          && !hasChannelLimitEvidence
          && report.officialReference?.sameOfficialChannel
          && !report.officialReference.referenceOnly
        ) {
          const nextWin = String(report.officialReference.contextWindowTokens)
          const nextIn =
            report.officialReference.maxInputTokens !== null ? String(report.officialReference.maxInputTokens) : ''
          const nextOut = String(report.officialReference.maxOutputTokens)
          setFormContextWindow(nextWin)
          setFormMaxInput(nextIn)
          setFormMaxOutput(nextOut)
          setFormSourceKind('builtin_ref')
          setTrustedPrefill({
            sourceKind: 'builtin_ref',
            contextWindow: nextWin,
            maxInput: nextIn,
            maxOutput: nextOut,
          })
          setFormManualConfirmed(false)
          setFormEvidenceNote(`官方直连内置规格参考（${report.officialReference.vendor}/${report.officialReference.modelId}）`)
        } else {
          // P1-R2-03 / R19 / P1-02: Partial channel declarations (e.g. max_input/max_output without total
          // context window), below-minimum declarations, or cross-channel references NEVER auto-prefill
          // `builtin_ref`. Preserve any lower valid channel input/output bounds in manual mode.
          setTrustedPrefill(null)
          setFormSourceKind('manual')
          setFormManualConfirmed(false)
          if (!report.hasBelowMinimumDeclaration && hasChannelLimitEvidence) {
            setFormContextWindow('')
            setFormMaxInput(report.suggestedMaxInputTokens !== null ? String(report.suggestedMaxInputTokens) : '')
            setFormMaxOutput(report.suggestedMaxOutputTokens !== null ? String(report.suggestedMaxOutputTokens) : '')
          }
        }
      }
    } catch (err) {
      if (editorSessionSeq.current === sessionId) {
        setDiscoveryError(getApiErrorMessage(err, '自动识别渠道模型元数据失败'))
      }
    } finally {
      if (editorSessionSeq.current === sessionId) {
        setDiscovering(false)
      }
    }
  }

  function openRegisterCurrent() {
    if (currentChannelRow) {
      // P2-R4-01: Do NOT implicitly invoke `/discover` merely from opening an existing entry's editor;
      // the admin has an explicit "自动识别渠道 /models" button inside the editor if they want to re-run it.
      openEditItem(currentChannelRow, false)
      return
    }
    if ((currentResolution?.registryId ?? null) !== null) {
      // Registry ID exists on backend but not yet loaded locally — refresh instead of opening duplicate create form (P2-03).
      void loadRegistry()
      return
    }

    const sessionId = ++editorSessionSeq.current
    setDiscovering(false)
    setEditorError('')
    setVerifyFeedback(null)
    setActionError('')
    setDiscoveryReport(null)
    setDiscoveryError('')
    setRecentlySavedId(null)
    setTrustedPrefill(null)

    const targetProtocol = currentActiveTriple.protocol
    const targetBaseUrl = currentActiveTriple.baseUrlNormalized
    const targetModelId = currentActiveTriple.modelId

    setEditorMode({ kind: 'create_current' })
    setEditorRuntimeVersion(currentRuntimeVersion)
    setDiscoveryRuntimeVersion(null)
    setFormProtocol(targetProtocol)
    setFormBaseUrl(targetBaseUrl)
    setFormModelId(targetModelId)
    setFormContextWindow('')
    setFormMaxInput('')
    setFormMaxOutput('')
    setFormSourceKind('manual')
    setFormEvidenceNote('')
    setFormManualConfirmed(false)
    setFormDiscoveredAt(null)
    setFormDeclaredMinContext(null)
    setFormTruncationRule(null)

    if (canCallUpstreamNow) {
      void runDiscoveryForCurrent(
        true,
        { protocol: targetProtocol, baseUrlNormalized: targetBaseUrl, modelId: targetModelId },
        sessionId,
      )
    }
  }

  function openCreateCustom() {
    ++editorSessionSeq.current
    setDiscovering(false)
    setEditorError('')
    setVerifyFeedback(null)
    setActionError('')
    setDiscoveryReport(null)
    setDiscoveryError('')
    setRecentlySavedId(null)
    setTrustedPrefill(null)

    setEditorMode({ kind: 'create_custom' })
    setEditorRuntimeVersion(null)
    setDiscoveryRuntimeVersion(null)
    setFormProtocol(runtimeSettings.protocol)
    setFormBaseUrl('')
    setFormModelId('')
    setFormContextWindow('')
    setFormMaxInput('')
    setFormMaxOutput('')
    setFormSourceKind('manual')
    setFormEvidenceNote('')
    setFormManualConfirmed(false)
    setFormDiscoveredAt(null)
    setFormDeclaredMinContext(null)
    setFormTruncationRule(null)
  }

  function openEditItem(item: AdminAiModelRegistryItem, triggerDiscoveryIfActive = false) {
    const sessionId = ++editorSessionSeq.current
    setDiscovering(false)
    setEditorError('')
    setVerifyFeedback(null)
    setActionError('')
    setDiscoveryReport(null)
    setDiscoveryError('')
    setRecentlySavedId(null)

    const caps = item.pendingCapabilities ?? {
      contextWindowTokens: item.contextWindowTokens ?? 0,
      maxInputTokens: item.maxInputTokens,
      maxOutputTokens: item.maxOutputTokens,
    }
    const ev = item.pendingEvidence

    const winStr = caps.contextWindowTokens > 0 ? String(caps.contextWindowTokens) : ''
    const inStr = caps.maxInputTokens !== null && caps.maxInputTokens !== undefined ? String(caps.maxInputTokens) : ''
    const outStr = caps.maxOutputTokens !== null && caps.maxOutputTokens !== undefined ? String(caps.maxOutputTokens) : ''
    const rawSk = (ev?.sourceKind ?? item.sourceKind ?? 'manual') as AiModelSourceKind

    // P2-R2-01: Preserve non-manual source ONLY when verifiable provenance actually exists or when an
    // already-enabled entry without pending changes can take the note-only fast path.
    // Disabled entries whose `pendingEvidence` was cleared on earlier promotion default to `manual`
    // so admins can immediately re-confirm original values (or re-run discovery on the active channel).
    const canNoteOnlyOnEnabled = item.status === 'enabled' && item.pendingCapabilities === null
    // P2-R4-02: Non-manual pending revisions MUST carry an exact matching non-null `discoveredRuntimeVersion`.
    const pendingRuntimeFresh = ev?.discoveredRuntimeVersion === currentRuntimeVersion
    const hasVerifiablePendingDiscovery =
      ev?.sourceKind === 'channel_models'
      && Boolean(ev.discoveredAt)
      && ev.truncationRule === 'conservative_tier_floor'
      && typeof ev.declaredMinContextTokens === 'number'
      && pendingRuntimeFresh
      && isSameTriple(item, currentActiveTriple)
    const matchesOfficialBuiltin =
      rawSk === 'builtin_ref'
      && pendingRuntimeFresh
      && item.hasBuiltinDefault
      && item.builtinDefaultCapabilities !== null
      && caps.contextWindowTokens === item.builtinDefaultCapabilities.contextWindowTokens
      && (caps.maxInputTokens ?? null) === (item.builtinDefaultCapabilities.maxInputTokens ?? null)
      && (caps.maxOutputTokens ?? null) === item.builtinDefaultCapabilities.maxOutputTokens

    const initialSource: AiModelSourceKind =
      canNoteOnlyOnEnabled && (rawSk === 'channel_models' || rawSk === 'builtin_ref')
        ? rawSk
        : hasVerifiablePendingDiscovery
          ? 'channel_models'
          : matchesOfficialBuiltin
            ? 'builtin_ref'
            : 'manual'

    setEditorMode({ kind: 'edit', item })
    setEditorRuntimeVersion(currentRuntimeVersion)
    setDiscoveryRuntimeVersion(hasVerifiablePendingDiscovery ? currentRuntimeVersion : null)
    setFormProtocol(item.protocol)
    setFormBaseUrl(item.baseUrlNormalized)
    setFormModelId(item.modelId)
    setFormContextWindow(winStr)
    setFormMaxInput(inStr)
    setFormMaxOutput(outStr)
    setFormSourceKind(initialSource)
    setTrustedPrefill(
      initialSource === 'channel_models' || initialSource === 'builtin_ref'
        ? { sourceKind: initialSource, contextWindow: winStr, maxInput: inStr, maxOutput: outStr }
        : null,
    )
    setFormEvidenceNote(ev?.evidenceNote ?? item.evidenceNote ?? '')
    setFormManualConfirmed(false)
    setFormDiscoveredAt(initialSource === 'channel_models' ? (ev?.discoveredAt ?? null) : null)
    setFormDeclaredMinContext(initialSource === 'channel_models' ? (ev?.declaredMinContextTokens ?? null) : null)
    setFormTruncationRule(initialSource === 'channel_models' ? (ev?.truncationRule ?? null) : null)

    if (triggerDiscoveryIfActive && canCallUpstreamNow && isSameTriple(item, currentActiveTriple)) {
      void runDiscoveryForCurrent(
        false,
        { protocol: item.protocol, baseUrlNormalized: item.baseUrlNormalized, modelId: item.modelId },
        sessionId,
      )
    }
  }

  function closeEditor() {
    ++editorSessionSeq.current
    setDiscovering(false)
    setEditorMode({ kind: 'closed' })
    setEditorRuntimeVersion(null)
    setDiscoveryRuntimeVersion(null)
    setEditorError('')
    setDiscoveryError('')
    setTrustedPrefill(null)
  }

  async function handleSaveEntry(event: FormEvent) {
    event.preventDefault()
    if (savingEntry) return
    setEditorError('')

    const contextWindowTokens = Number(formContextWindow.trim())
    if (!Number.isInteger(contextWindowTokens) || contextWindowTokens < 4096 || contextWindowTokens > 2_000_000) {
      setEditorError('上下文窗口须为 4,096 至 2,000,000 之间的整数。')
      return
    }
    let maxInputTokens: number | null = null
    if (formMaxInput.trim() !== '') {
      const parsed = Number(formMaxInput.trim())
      if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 2_000_000) {
        setEditorError('输入上限须为 1,024 至 2,000,000 之间的整数，或留空。')
        return
      }
      if (parsed > contextWindowTokens) {
        setEditorError('输入上限不能大于上下文窗口。')
        return
      }
      maxInputTokens = parsed
    }
    let maxOutputTokens: number | null = null
    if (formMaxOutput.trim() !== '') {
      const parsed = Number(formMaxOutput.trim())
      if (!Number.isInteger(parsed) || parsed < 256 || parsed > 1_000_000) {
        setEditorError('输出上限须为 256 至 1,000,000 之间的整数，或留空。')
        return
      }
      if (parsed > contextWindowTokens) {
        setEditorError('输出上限不能大于上下文窗口。')
        return
      }
      maxOutputTokens = parsed
    }
    const evidenceNote = formEvidenceNote.trim()
    if (evidenceNote.length < 4 || evidenceNote.length > 500) {
      setEditorError('来源说明必填，长度需在 4 至 500 个字符之间。')
      return
    }
    if (formSourceKind === 'manual' && !formManualConfirmed) {
      setEditorError('手动填写模式必须勾选确认，表示您已核实该渠道文档或实测依据。')
      return
    }

    setSavingEntry(true)
    try {
      const boundRuntimeVersion =
        formSourceKind === 'channel_models'
          ? (discoveryRuntimeVersion ?? editorRuntimeVersion ?? currentRuntimeVersion)
          : currentRuntimeVersion
      let saved: AdminAiModelRegistryItem
      if (editorMode.kind === 'edit') {
        const res = await updateAdminAiModelRegistry(editorMode.item.id, {
          expectedVersion: editorMode.item.version,
          expectedRuntimeVersion: boundRuntimeVersion,
          contextWindowTokens,
          maxInputTokens,
          maxOutputTokens,
          sourceKind: formSourceKind,
          evidenceNote,
          manualConfirmed: formSourceKind === 'manual' ? true : undefined,
          discoveredAt: formSourceKind === 'channel_models' ? formDiscoveredAt : null,
          declaredMinContextTokens: formSourceKind === 'channel_models' ? formDeclaredMinContext : null,
          truncationRule: formSourceKind === 'channel_models' ? formTruncationRule : null,
        })
        saved = res.item
      } else {
        const res = await createAdminAiModelRegistry({
          expectedRuntimeVersion: boundRuntimeVersion,
          protocol: formProtocol,
          baseUrl: formBaseUrl.trim(),
          modelId: formModelId.trim(),
          contextWindowTokens,
          maxInputTokens,
          maxOutputTokens,
          sourceKind: formSourceKind,
          evidenceNote,
          manualConfirmed: formSourceKind === 'manual' ? true : undefined,
          discoveredAt: formSourceKind === 'channel_models' ? formDiscoveredAt : null,
          declaredMinContextTokens: formSourceKind === 'channel_models' ? formDeclaredMinContext : null,
          truncationRule: formSourceKind === 'channel_models' ? formTruncationRule : null,
        })
        saved = res.item
      }

      if (saved.status === 'pending' || saved.pendingCapabilities !== null) {
        setRecentlySavedId(saved.id)
        showToast('已保存为待验证（pending），请点击「验证并启用」执行生成探针')
      } else {
        setRecentlySavedId(null)
        showToast('来源说明已更新')
      }
      closeEditor()
      await loadRegistry()
      await onRuntimeChanged()
    } catch (err) {
      setEditorError(getApiErrorMessage(err, '保存模型渠道登记失败'))
    } finally {
      setSavingEntry(false)
    }
  }

  async function handleVerify(item: AdminAiModelRegistryItem) {
    if (verifyingId !== null || runtimeDirty || !canCallUpstreamNow) return
    const hasPending = item.status === 'pending' || item.pendingCapabilities !== null
    if (hasPending && isPendingAutoProvenanceStale(item, currentRuntimeVersion)) {
      const verDesc =
        item.pendingEvidence?.discoveredRuntimeVersion != null
          ? `旧配置版本 v${item.pendingEvidence.discoveredRuntimeVersion}`
          : '缺少有效配置版本依据'
      setActionError(
        `待验证候选 #${item.id} 的自动识别依据属于${verDesc}（当前为 v${currentRuntimeVersion}），请先点击「编辑」重新自动识别或改为人工确认后再验证。`,
      )
      return
    }
    setVerifyingId(item.id)
    setActionError('')
    setVerifyFeedback(null)
    try {
      const res = await verifyAdminAiModelRegistry(item.id, {
        expectedVersion: item.version,
        expectedRuntimeVersion: currentRuntimeVersion,
      })
      setVerifyFeedback(res)
      if (res.ok) {
        showToast(res.promoted ? '探针验证通过，模型渠道能力已启用' : '健康检查通过')
        setRecentlySavedId(null)
      } else {
        showToast(res.item.status === 'enabled' ? '健康检查未通过，请排查上游状态' : '探针验证未通过，记录保持待验证状态')
      }
      await loadRegistry()
      await onRuntimeChanged()
    } catch (err) {
      setActionError(getApiErrorMessage(err, '执行验证探针失败'))
    } finally {
      setVerifyingId(null)
    }
  }

  async function handleConfirmDisable() {
    if (!disableTarget || disablingId !== null) return
    setDisablingId(disableTarget.id)
    setActionError('')
    try {
      const res = await disableAdminAiModelRegistry(disableTarget.id, {
        expectedVersion: disableTarget.version,
        expectedRuntimeVersion: currentRuntimeVersion,
      })
      setDisableTarget(null)
      const downgradeParts: string[] = []
      if (res.downgradedCsPaidPurchaseMode) downgradeParts.push('已自动关闭付费开通')
      if (res.downgradedCsTrialMode) downgradeParts.push('已自动关闭试用开通')
      showToast(
        downgradeParts.length > 0
          ? `模型渠道已显式停用（${downgradeParts.join('、')}）`
          : '模型渠道已显式停用，不会回落至内置表',
      )
      await loadRegistry()
      await onRuntimeChanged()
    } catch (err) {
      setActionError(getApiErrorMessage(err, '停用模型渠道失败'))
    } finally {
      setDisablingId(null)
    }
  }

  async function handleConfirmRestoreBuiltin() {
    if (!restoreTarget || restoringId !== null || !restoreConfirmed) return
    setRestoringId(restoreTarget.id)
    setActionError('')
    try {
      await restoreBuiltinAdminAiModelRegistry(restoreTarget.id, {
        expectedVersion: restoreTarget.version,
        expectedRuntimeVersion: currentRuntimeVersion,
        confirmRestoreBuiltin: true,
      })
      setRestoreTarget(null)
      setRestoreConfirmed(false)
      showToast('已删除自定义覆盖并恢复官方直连内置规格（商业开关保持现态）')
      await loadRegistry()
      await onRuntimeChanged()
    } catch (err) {
      setActionError(getApiErrorMessage(err, '恢复内置规则失败'))
    } finally {
      setRestoringId(null)
    }
  }

  const pendingVerifyItem =
    currentChannelRow && (currentChannelRow.status === 'pending' || currentChannelRow.pendingCapabilities !== null)
      ? currentChannelRow
      : recentlySavedId !== null
        ? items.find(i => i.id === recentlySavedId) ?? null
        : null

  return (
    <section
      className="mb-6 space-y-4 rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] p-4"
      aria-label="客服模型渠道登记与能力核验"
      data-testid="admin-ai-model-registry-section"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h4 className="font-bold text-[var(--color-text)]">客服 AI 模型渠道登记</h4>
          <p className="text-xs text-[var(--color-text-muted)] mt-1">
            按「协议 + 规范化 Base URL + 精确模型 ID（区分大小写）」三元组登记受信任窗口与输出上限。中转站模型不继承官方直连规格，未登记模型默认安全拒绝，经极小生成探针验证通过后才生效。商品 Copilot 与经营助手不受此表限制。
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="btn-primary btn-sm"
            disabled={runtimeDirty || discovering || savingEntry}
            onClick={openRegisterCurrent}
            data-testid="btn-register-current-model"
          >
            {currentRowKnownRegistered ? '编辑当前模型登记' : '一键登记当前模型'}
          </button>
          <button
            type="button"
            className="btn-secondary btn-sm"
            disabled={savingEntry}
            onClick={openCreateCustom}
            data-testid="btn-add-other-channel-model"
          >
            登记其他渠道模型
          </button>
        </div>
      </div>

      {runtimeDirty && (
        <p
          role="alert"
          data-testid="runtime-dirty-registry-warning"
          className="rounded-lg border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] px-3 py-2 text-xs text-[var(--color-warning-text)]"
        >
          上方 AI 配置有未保存修改。请先点击「保存 AI 配置」落库，再对当前生效模型执行自动识别、一键登记或探针验证。
        </p>
      )}

      {!runtimeDirty && currentRuntimeSource !== 'database' && (
        <p
          role="alert"
          data-testid="runtime-env-source-warning"
          className="rounded-lg border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] px-3 py-2 text-xs text-[var(--color-warning-text)]"
        >
          当前 AI 配置来自部署环境变量回退，尚未在管理后台落库。请先点击上方「保存 AI 配置」保存持久化凭据后再执行自动识别或在线探针验证。
        </p>
      )}

      {/* Current active model resolution banner */}
      {currentResolution && (
        <div
          data-testid="admin-ai-model-resolution-banner"
          className={`rounded-lg border p-3 space-y-2 ${
            currentResolution.status === 'trusted' && currentResolution.replyEligible
              ? 'border-[var(--color-success-border)] bg-[var(--color-success-bg)]'
              : currentResolution.status === 'blocked'
                ? 'border-[var(--color-danger-border)] bg-[var(--color-danger-bg)]'
                : 'border-[var(--color-warning-border)] bg-[var(--color-warning-bg)]'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-[var(--color-text)]">当前生效模型：</span>
              <code className="rounded bg-[var(--color-surface)] px-1.5 py-0.5 text-xs font-mono text-[var(--color-text)] border border-[var(--color-border)]">
                {currentResolution.modelId}
              </code>
              <span className="text-xs text-[var(--color-text-muted)]">
                {PROTOCOL_LABELS[currentResolution.protocol]} · {currentResolution.baseUrlNormalized}
              </span>
            </div>
            <ResolutionStatusBadge resolution={currentResolution} />
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <FeaturePill label="自动回复" ok={currentResolution.replyEligible} />
            <FeaturePill label="3 类知识预览" ok={currentResolution.previewEligible} />
            <FeaturePill label="免费知识起草" ok={currentResolution.draftEligible} />
            <span className="text-[var(--color-text-muted)]">
              上下文：{formatTokens(currentResolution.contextWindowTokens)} · 输入上限：
              {formatTokens(currentResolution.maxInputTokens)} · 输出上限：
              {formatTokens(currentResolution.maxOutputTokens)}
            </span>
          </div>

          {currentResolution.hasPendingRevision && (
            <p className="text-xs text-[var(--color-warning-text)]">
              存在尚未验证的新修订（pending），在通过探针验证前继续沿用当前已核验版本。
            </p>
          )}

          {currentResolution.status === 'unknown' && (
            <p className="text-xs text-[var(--color-warning-text)]">
              该渠道模型尚未登记受信任窗口（不提供 32k 假定兜底）。请点击「一键登记当前模型」自动识别或填写后执行探针验证，再开启付费客服 AI。
            </p>
          )}

          {currentResolution.capabilityDeficits.length > 0 && currentResolution.status === 'trusted' && (
            <ul className="list-disc pl-5 text-xs text-[var(--color-warning-text)] space-y-0.5">
              {currentResolution.capabilityDeficits.map(d => (
                <li key={d}>{DEFICIT_LABELS[d]}</li>
              ))}
            </ul>
          )}

          {pendingVerifyItem && isSameTriple(pendingVerifyItem, currentActiveTriple) && (() => {
            const staleAutoEvidence = isPendingAutoProvenanceStale(pendingVerifyItem, currentRuntimeVersion)
            return (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[var(--color-border)]">
                <span className="text-xs text-[var(--color-text)]">
                  {staleAutoEvidence
                    ? `待验证登记（#${pendingVerifyItem.id}）的自动识别依据${
                        pendingVerifyItem.pendingEvidence?.discoveredRuntimeVersion != null
                          ? `属于旧配置版本 v${pendingVerifyItem.pendingEvidence.discoveredRuntimeVersion}`
                          : '缺少有效配置版本依据'
                      }（当前 v${currentRuntimeVersion}），请先点击「编辑当前模型登记」重新识别或人工确认后再验证。`
                    : `当前模型有待验证登记（#${pendingVerifyItem.id}），需通过极小结构化生成探针后才能启用。`}
                </span>
                <button
                  type="button"
                  className="btn-primary btn-sm"
                  disabled={runtimeDirty || verifyingId !== null || !canCallUpstreamNow || staleAutoEvidence}
                  onClick={() => void handleVerify(pendingVerifyItem)}
                  data-testid="btn-banner-verify-current"
                >
                  {verifyingId === pendingVerifyItem.id ? '正在验证探针…' : '验证并启用（极小生成探针）'}
                </button>
              </div>
            )
          })()}
        </div>
      )}

      {/* Probe verify feedback banner */}
      {verifyFeedback && (() => {
        const probeErr = verifyFeedback.probeError ?? null
        const errCode = probeErr?.code ?? verifyFeedback.probeErrorCode ?? 'unavailable'
        const errCategory = !verifyFeedback.ok ? inferProbeErrorCategory(probeErr, errCode) : null
        const httpStatus = probeErr?.httpStatus ?? null
        const hasUpstreamDetail = Boolean(probeErr?.upstreamCode || probeErr?.upstreamSummary)
        return (
          <div
            role="status"
            data-testid="admin-ai-probe-feedback"
            className={`rounded-lg border px-3 py-2 text-xs space-y-1 ${
              verifyFeedback.ok
                ? 'border-[var(--color-success-border)] bg-[var(--color-success-bg)] text-[var(--color-success-text)]'
                : 'border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger-text)]'
            }`}
          >
            <div className="flex flex-wrap items-center gap-1.5 font-semibold">
              <span>
                {verifyFeedback.ok
                  ? verifyFeedback.promoted
                    ? `验证通过并已启用（耗时 ${verifyFeedback.latencyMs} ms）`
                    : `健康检查通过（耗时 ${verifyFeedback.latencyMs} ms）`
                  : verifyFeedback.item.status === 'enabled' && !verifyFeedback.item.pendingCapabilities
                    ? `健康检查失败（${errCode}，耗时 ${verifyFeedback.latencyMs} ms）`
                    : `探针验证失败（${errCode}，耗时 ${verifyFeedback.latencyMs} ms）`}
              </span>
              {!verifyFeedback.ok && errCategory && (
                <span
                  data-testid="admin-ai-probe-error-category"
                  className="inline-flex items-center rounded border border-[var(--color-danger-border)] px-1.5 py-0.5 text-[11px] font-medium"
                >
                  {PROBE_ERROR_CATEGORY_LABELS[errCategory]}
                </span>
              )}
              {!verifyFeedback.ok && httpStatus !== null && (
                <span
                  data-testid="admin-ai-probe-http-status"
                  className="inline-flex items-center rounded border border-[var(--color-danger-border)] px-1.5 py-0.5 font-mono text-[11px] font-medium"
                >
                  HTTP {httpStatus}
                </span>
              )}
            </div>
            {!verifyFeedback.ok && (
              <p>
                {PROBE_ERROR_LABELS[errCode] ?? '上游未通过结构化生成验证。'}
                {verifyFeedback.item.status === 'enabled'
                  ? '原已启用快照仍保持不变，请及时排查上游渠道或执行显式停用。'
                  : verifyFeedback.item.status === 'disabled'
                    ? '记录仍保持「已停用」，未开放客服能力。'
                    : '记录仍保持「待验证」，未开放客服能力。'}
              </p>
            )}
            {!verifyFeedback.ok && hasUpstreamDetail && (
              <p
                data-testid="admin-ai-probe-upstream-detail"
                className="font-mono text-[11px] break-words opacity-90"
              >
                上游返回（已脱敏）：
                {probeErr?.upstreamCode ? `[${probeErr.upstreamCode}] ` : ''}
                {probeErr?.upstreamSummary ?? ''}
              </p>
            )}
            {(verifyFeedback.downgradedCsPaidPurchaseMode || verifyFeedback.downgradedCsTrialMode) && (
              <p>
                因能力变更，已自动关闭商业新开通/试用入口（付费开通：
                {verifyFeedback.downgradedCsPaidPurchaseMode?.to ?? '未变'}，试用：
                {verifyFeedback.downgradedCsTrialMode?.to ?? '未变'}）。
              </p>
            )}
          </div>
        )
      })()}

      {actionError && (
        <p role="alert" className="text-xs text-[var(--color-danger)]">
          {actionError}
        </p>
      )}

      {/* One-click Discover & Register / Edit form */}
      {editorMode.kind !== 'closed' && (
        <form
          onSubmit={handleSaveEntry}
          data-testid="admin-ai-model-registry-editor"
          className="rounded-lg border border-[var(--color-primary-border-subtle)] bg-[var(--color-surface)] p-4 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h5 className="text-sm font-bold text-[var(--color-text)]">
              {editorMode.kind === 'edit'
                ? `编辑模型渠道登记 #${editorMode.item.id}`
                : editorMode.kind === 'create_current'
                  ? '一键识别并登记当前生效模型'
                  : '手动登记其他渠道模型（待验证）'}
            </h5>
            <div className="flex gap-2">
              {/* P1-01: Discovery button ONLY rendered for the exact active runtime triple! */}
              {isEditingCurrentChannel && (
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  disabled={discovering || !canCallUpstreamNow}
                  onClick={() =>
                    void runDiscoveryForCurrent(
                      true,
                      {
                        protocol: formProtocol,
                        baseUrlNormalized: normalizeBaseUrlClient(formBaseUrl),
                        modelId: formModelId.trim(),
                      },
                      editorSessionSeq.current,
                    )
                  }
                  data-testid="btn-run-discovery"
                >
                  {discovering ? '正在识别渠道元数据…' : '自动识别渠道 /models'}
                </button>
              )}
              <button type="button" className="btn-secondary btn-sm" onClick={closeEditor}>
                取消
              </button>
            </div>
          </div>

          {!isEditingCurrentChannel && (
            <p className="text-[11px] text-[var(--color-text-muted)]">
              当前编辑的是非运行时生效渠道，不可使用当前保存的 API Key 执行自动识别；请依据该渠道文档手动填写并勾选确认。
            </p>
          )}

          {discoveryError && (
            <p role="alert" className="text-xs text-[var(--color-danger)]">
              {discoveryError}
            </p>
          )}

          {discoveryReport && (
            <div
              data-testid="admin-ai-discovery-report"
              className="rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] p-3 space-y-2 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-[var(--color-text)]">
                  自动识别结果：{DISCOVERY_STATUS_LABELS[discoveryReport.status].label}
                </span>
                <span className="text-[var(--color-text-muted)]">
                  扫描 {discoveryReport.scannedCount} 条 · 命中 {discoveryReport.matchedEntryCount} 条
                  {discoveryReport.aliasResolvedId ? ` · 别名命中：${discoveryReport.aliasResolvedId}` : ''}
                </span>
              </div>
              <p className="text-[var(--color-text-muted)]">
                {DISCOVERY_STATUS_LABELS[discoveryReport.status].hint}
              </p>

              {discoveryReport.hasBelowMinimumDeclaration && (
                <p
                  data-testid="discovery-below-minimum-warning"
                  className="rounded border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-2.5 py-1.5 text-[var(--color-danger-text)]"
                >
                  渠道返回了低于系统最低可登记下限的能力声明（窗口 &lt; 4,096 / 输入 &lt; 1,024 / 输出 &lt; 256），已阻止自动预填以防误授信。
                </p>
              )}

              {discoveryReport.hasConflict && (
                <p
                  data-testid="discovery-conflict-warning"
                  className="rounded border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] px-2.5 py-1.5 text-[var(--color-warning-text)]"
                >
                  检测到渠道返回多个不同窗口/上限字段或重复条目：系统已按同渠道最小值并套用保守档位向下取整，请人工核对后再保存。
                </p>
              )}

              {discoveryReport.evidences.length > 0 && (
                <div className="space-y-1">
                  <div className="font-medium text-[var(--color-text)]">渠道字段证据：</div>
                  <ul className="space-y-0.5 pl-4 list-disc text-[var(--color-text-muted)]">
                    {discoveryReport.evidences.map((ev, idx) => (
                      <li key={`${ev.field}-${idx}`}>
                        <code>{ev.field}</code> = <strong>{ev.value.toLocaleString('zh-CN')}</strong>
                        {ev.semantic === 'ambiguous_max_tokens'
                          ? '（语义歧义，仅展示，不参与自动预填）'
                          : ev.trustedForPrefill
                            ? `（${ev.semantic}，已参与预填）`
                            : `（${ev.semantic}，未参与自动预填）`}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {discoveryReport.suggestedContextWindowTokens !== null && (
                <p className="text-[var(--color-success-text)]">
                  保守预填建议：上下文 {formatTokens(discoveryReport.suggestedContextWindowTokens)}
                  （原始声明最小 {formatTokens(discoveryReport.declaredMinContextTokens)}，已按保守档位向下取整）
                  {discoveryReport.suggestedMaxOutputTokens !== null
                    ? ` · 建议输出上限 ${formatTokens(discoveryReport.suggestedMaxOutputTokens)}`
                    : ''}
                </p>
              )}

              {discoveryReport.officialReference && (
                <div
                  data-testid="discovery-official-reference"
                  className="rounded border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-[var(--color-text-muted)]"
                >
                  <span className="font-medium text-[var(--color-text)]">
                    官方直连参考（{discoveryReport.officialReference.vendor}/{discoveryReport.officialReference.modelId}）：
                  </span>
                  窗口 {formatTokens(discoveryReport.officialReference.contextWindowTokens)}，输出上限{' '}
                  {formatTokens(discoveryReport.officialReference.maxOutputTokens)}。
                  {discoveryReport.officialReference.referenceOnly ? (
                    <strong className="text-[var(--color-warning-text)] ml-1">
                      {discoveryReport.officialReference.sameOfficialChannel
                        ? discoveryReport.status === 'matched' || discoveryReport.hasBelowMinimumDeclaration
                          ? '渠道已返回独立能力限制声明，官方规格仅作参考、未自动预填，不得覆盖渠道下限。'
                          : '渠道元数据未完成权威读取，官方规格仅作参考、未自动预填。'
                        : '非本渠道规格，仅参考，未自动预填。'}
                    </strong>
                  ) : (
                    <span className="text-[var(--color-success-text)] ml-1">与当前官方直连渠道一致。</span>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor="mr-protocol" className="block text-xs font-semibold mb-1">
                接口协议
              </label>
              <select
                id="mr-protocol"
                className="input w-full text-sm"
                value={formProtocol}
                disabled={editorMode.kind !== 'create_custom' || savingEntry}
                onChange={e => setFormProtocol(e.target.value as AiProtocol)}
              >
                <option value="openai_responses">OpenAI Responses</option>
                <option value="openai_chat">OpenAI Chat Completions</option>
                <option value="anthropic_messages">Anthropic Messages</option>
              </select>
            </div>
            <div>
              <label htmlFor="mr-base-url" className="block text-xs font-semibold mb-1">
                渠道 Base URL
              </label>
              <input
                id="mr-base-url"
                type="url"
                required
                className="input w-full text-sm"
                placeholder="https://api.example.com/v1"
                value={formBaseUrl}
                disabled={editorMode.kind !== 'create_custom' || savingEntry}
                onChange={e => setFormBaseUrl(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="mr-model-id" className="block text-xs font-semibold mb-1">
                精确模型 ID（区分大小写）
              </label>
              <input
                id="mr-model-id"
                type="text"
                required
                className="input w-full text-sm font-mono"
                placeholder="deepseek-v4.1-flash"
                value={formModelId}
                disabled={editorMode.kind !== 'create_custom' || savingEntry}
                onChange={e => setFormModelId(e.target.value)}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor="mr-context-window" className="block text-xs font-semibold mb-1">
                受信任上下文窗口（tokens，必填）
              </label>
              <input
                id="mr-context-window"
                type="number"
                required
                min={4096}
                max={2000000}
                step={1}
                className="input w-full text-sm"
                placeholder="例如 65536"
                value={formContextWindow}
                disabled={savingEntry}
                onChange={e => {
                  const next = e.target.value
                  setFormContextWindow(next)
                  syncSourceKindOnNumericChange(next, formMaxInput, formMaxOutput)
                }}
              />
              <p className="text-[11px] text-[var(--color-text-muted)] mt-0.5">
                客服自动回复最低要求 9,728 tokens。
              </p>
            </div>
            <div>
              <label htmlFor="mr-max-input" className="block text-xs font-semibold mb-1">
                最大输入上限（tokens，可选）
              </label>
              <input
                id="mr-max-input"
                type="number"
                min={1024}
                max={2000000}
                step={1}
                className="input w-full text-sm"
                placeholder="留空则按窗口推算"
                value={formMaxInput}
                disabled={savingEntry}
                onChange={e => {
                  const next = e.target.value
                  setFormMaxInput(next)
                  syncSourceKindOnNumericChange(formContextWindow, next, formMaxOutput)
                }}
              />
            </div>
            <div>
              <label htmlFor="mr-max-output" className="block text-xs font-semibold mb-1">
                最大输出上限（tokens，推荐必填）
              </label>
              <input
                id="mr-max-output"
                type="number"
                min={256}
                max={1000000}
                step={1}
                className="input w-full text-sm"
                placeholder="例如 4096 或 8192"
                value={formMaxOutput}
                disabled={savingEntry}
                onChange={e => {
                  const next = e.target.value
                  setFormMaxOutput(next)
                  syncSourceKindOnNumericChange(formContextWindow, formMaxInput, next)
                }}
              />
              <p className="text-[11px] text-[var(--color-text-muted)] mt-0.5">
                回复/预览需 ≥1,024；免费起草需 ≥2,048；留空不可开启客服。
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor="mr-source-kind" className="block text-xs font-semibold mb-1">
                数据来源（由识别状态自动判定）
              </label>
              <input
                id="mr-source-kind"
                type="text"
                readOnly
                className="input w-full text-sm bg-[var(--color-background)]"
                value={SOURCE_KIND_LABELS[formSourceKind] ?? formSourceKind}
                data-testid="mr-source-kind-display"
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="mr-evidence-note" className="block text-xs font-semibold mb-1">
                来源说明（必填，4–500 字，严禁填写密钥）
              </label>
              <input
                id="mr-evidence-note"
                type="text"
                required
                minLength={4}
                maxLength={500}
                className="input w-full text-sm"
                placeholder="例如：中转站文档 2026-12-22 核实支持 128k 窗口、8k 输出"
                value={formEvidenceNote}
                disabled={savingEntry}
                onChange={e => setFormEvidenceNote(e.target.value)}
              />
            </div>
          </div>

          {formSourceKind === 'manual' && (
            <label className="flex items-start gap-2 text-xs text-[var(--color-text)]">
              <input
                type="checkbox"
                checked={formManualConfirmed}
                disabled={savingEntry}
                onChange={e => setFormManualConfirmed(e.target.checked)}
                data-testid="mr-manual-confirmed-checkbox"
              />
              <span>
                我已核实该渠道文档或实测依据，确认上述上下文窗口与输出上限适用于当前中转/直连渠道（高估窗口可能导致超长请求失败）。
              </span>
            </label>
          )}

          {editorError && (
            <p role="alert" className="text-xs text-[var(--color-danger)]">
              {editorError}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="text-[11px] text-[var(--color-text-muted)]">
              保存后进入「待验证」状态，须执行 1 次极小结构化生成探针（{`{"ok": true}`}，不发送业务数据、不实测上下文窗口上限）通过后才启用。
            </span>
            <button
              type="submit"
              className="btn-primary btn-sm"
              disabled={savingEntry}
              data-testid="btn-save-registry-entry"
            >
              {savingEntry ? '保存中…' : '保存为待验证'}
            </button>
          </div>
        </form>
      )}

      {/* Disable confirmation panel */}
      {disableTarget && (
        <div
          role="alertdialog"
          aria-label="确认停用模型渠道"
          data-testid="disable-confirm-panel"
          className="rounded-lg border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] p-3 space-y-2 text-xs text-[var(--color-danger-text)]"
        >
          <p className="font-semibold">
            确认显式停用模型渠道「{disableTarget.modelId}」（{disableTarget.baseUrlNormalized}）？
          </p>
          <p>
            停用后该渠道三元组将立即失去客服 AI 资格，且<strong>绝不会回落至内置表</strong>。
            {isSameTriple(disableTarget, currentActiveTriple) && activeSubscriptionCount > 0
              ? ` 当前有 ${activeSubscriptionCount} 个活跃付费客服订阅：停用生效模型将阻断新自动回复并自动关闭付费开通与试用开关！`
              : ''}
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              className="btn-danger btn-sm"
              disabled={disablingId !== null}
              onClick={() => void handleConfirmDisable()}
              data-testid="btn-confirm-disable"
            >
              {disablingId === disableTarget.id ? '正在停用…' : '确认停用'}
            </button>
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={disablingId !== null}
              onClick={() => setDisableTarget(null)}
            >
              取消
            </button>
          </div>
        </div>
      )}

      {/* Restore builtin confirmation panel */}
      {restoreTarget && (
        <div
          role="alertdialog"
          aria-label="确认恢复内置规则"
          data-testid="restore-builtin-confirm-panel"
          className="rounded-lg border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] p-3 space-y-2 text-xs text-[var(--color-warning-text)]"
        >
          <p className="font-semibold">
            确认删除「{restoreTarget.modelId}」的自定义登记并恢复官方直连内置规格？
          </p>
          {restoreTarget.builtinDefaultCapabilities && (
            <p>
              恢复后将采用内置规格：上下文 {formatTokens(restoreTarget.builtinDefaultCapabilities.contextWindowTokens)}、
              输出上限 {formatTokens(restoreTarget.builtinDefaultCapabilities.maxOutputTokens)}。
              操作不会自动重新开启已关闭的商业付费/试用开关。
            </p>
          )}
          <label className="flex items-center gap-2 text-[var(--color-text)]">
            <input
              type="checkbox"
              checked={restoreConfirmed}
              disabled={restoringId !== null}
              onChange={e => setRestoreConfirmed(e.target.checked)}
              data-testid="restore-builtin-checkbox"
            />
            <span>我已知悉此操作将恢复官方直连内置规格，并确认不会自动重开商业开关</span>
          </label>
          <div className="flex gap-2">
            <button
              type="button"
              className="btn-primary btn-sm"
              disabled={!restoreConfirmed || restoringId !== null}
              onClick={() => void handleConfirmRestoreBuiltin()}
              data-testid="btn-confirm-restore-builtin"
            >
              {restoringId === restoreTarget.id ? '恢复中…' : '确认恢复内置规则'}
            </button>
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={restoringId !== null}
              onClick={() => {
                setRestoreTarget(null)
                setRestoreConfirmed(false)
              }}
            >
              取消
            </button>
          </div>
        </div>
      )}

      {/* Registry table header, filter & search (P2-03) */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label htmlFor="mr-status-filter" className="font-medium text-[var(--color-text-muted)]">
            状态筛选：
          </label>
          <select
            id="mr-status-filter"
            className="input text-xs py-1"
            value={statusFilter}
            onChange={e => {
              setStatusFilter(e.target.value as AiModelRegistryStatus | 'all')
              setPage(1)
            }}
          >
            <option value="all">全部</option>
            <option value="enabled">已启用</option>
            <option value="pending">待验证</option>
            <option value="disabled">已停用</option>
          </select>
          <input
            type="search"
            aria-label="搜索模型 ID 或渠道地址"
            placeholder="搜索模型 ID 或地址"
            className="input text-xs py-1 w-44"
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                e.preventDefault()
                setAppliedSearch(searchQuery)
                setPage(1)
              }
            }}
            data-testid="mr-search-input"
          />
          <button
            type="button"
            className="btn-secondary btn-sm"
            onClick={() => {
              setAppliedSearch(searchQuery)
              setPage(1)
            }}
            data-testid="btn-mr-search"
          >
            搜索
          </button>
        </div>
        <button
          type="button"
          className="btn-secondary btn-sm"
          disabled={loadingList}
          onClick={() => void loadRegistry()}
        >
          {loadingList ? '刷新中…' : '刷新列表'}
        </button>
      </div>

      {listError && (
        <p role="alert" className="text-xs text-[var(--color-danger)]">
          {listError}
        </p>
      )}

      {/* Registry list */}
      <div className="overflow-x-auto" data-testid="admin-ai-model-registry-table">
        {items.length === 0 ? (
          <p className="text-xs text-[var(--color-text-muted)] py-3">
            {loadingList ? '正在加载模型渠道登记…' : '暂无符合条件的模型渠道登记记录。官方直连内置模型无需登记即可生效；中转站模型请点击上方「一键登记当前模型」。'}
          </p>
        ) : (
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-[var(--color-border)] text-[var(--color-text-muted)]">
                <th className="py-2 pr-3 font-semibold">渠道与模型</th>
                <th className="py-2 pr-3 font-semibold">状态</th>
                <th className="py-2 pr-3 font-semibold">已核验能力 / 待验证修订</th>
                <th className="py-2 pr-3 font-semibold">来源与最近探针</th>
                <th className="py-2 font-semibold">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--color-border)]">
              {items.map(item => {
                const isActive = isSameTriple(item, currentActiveTriple)
                const hasPending = item.status === 'pending' || item.pendingCapabilities !== null
                const staleAutoEvidence = hasPending && isPendingAutoProvenanceStale(item, currentRuntimeVersion)
                const showVerifyBtn = item.status !== 'disabled' || item.pendingCapabilities !== null
                const canVerifyThis = isActive && canCallUpstreamNow && showVerifyBtn && !staleAutoEvidence
                return (
                  <tr key={item.id} data-testid={`registry-row-${item.id}`}>
                    <td className="py-2.5 pr-3 align-top">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <code className="font-mono font-semibold text-[var(--color-text)]">{item.modelId}</code>
                        {isActive && (
                          <span className="rounded bg-[var(--color-primary-tint)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--color-primary)]">
                            当前生效
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-[var(--color-text-muted)] mt-0.5 break-all">
                        {PROTOCOL_LABELS[item.protocol]} · {item.baseUrlNormalized}
                      </div>
                    </td>
                    <td className="py-2.5 pr-3 align-top space-y-1">
                      <RowStatusBadge item={item} />
                      {item.status !== 'pending' && item.pendingCapabilities && (
                        <div className="text-[11px] text-[var(--color-warning-text)]">含待验证修订</div>
                      )}
                    </td>
                    <td className="py-2.5 pr-3 align-top space-y-1">
                      <div>
                        窗口：{formatTokens(item.contextWindowTokens)} · 输入：{formatTokens(item.maxInputTokens)} · 输出：
                        {formatTokens(item.maxOutputTokens)}
                      </div>
                      {item.pendingCapabilities && (
                        <div className="text-[11px] text-[var(--color-warning-text)]">
                          待验证：窗口 {formatTokens(item.pendingCapabilities.contextWindowTokens)} · 输入{' '}
                          {formatTokens(item.pendingCapabilities.maxInputTokens)} · 输出{' '}
                          {formatTokens(item.pendingCapabilities.maxOutputTokens)}
                        </div>
                      )}
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        <FeaturePill label="回复" ok={item.replyEligible} />
                        <FeaturePill label="预览" ok={item.previewEligible} />
                        <FeaturePill label="起草" ok={item.draftEligible} />
                      </div>
                    </td>
                    <td className="py-2.5 pr-3 align-top space-y-0.5 text-[var(--color-text-muted)]">
                      <div>
                        {SOURCE_KIND_LABELS[item.sourceKind ?? item.pendingEvidence?.sourceKind ?? ''] ?? '—'}
                      </div>
                      <div className="max-w-xs break-words text-[var(--color-text)]">
                        {item.evidenceNote ?? item.pendingEvidence?.evidenceNote ?? '—'}
                      </div>
                      <div>核验时间：{formatDateTime(item.verifiedAt)}</div>
                      <div>
                        探针：{item.probeStatus}
                        {item.probeErrorCode
                          ? ` · ${PROBE_ERROR_SHORT_LABELS[item.probeErrorCode] ?? item.probeErrorCode} (${item.probeErrorCode})`
                          : ''}
                      </div>
                    </td>
                    <td className="py-2.5 align-top">
                      <div className="flex flex-wrap gap-1.5">
                        {showVerifyBtn && (
                          <button
                            type="button"
                            className={hasPending ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'}
                            disabled={!canVerifyThis || verifyingId !== null}
                            title={
                              !isActive
                                ? '仅当前生效的 AI 渠道模型可执行在线探针'
                                : staleAutoEvidence
                                  ? `待验证自动识别依据${
                                      item.pendingEvidence?.discoveredRuntimeVersion != null
                                        ? `来自旧配置版本 v${item.pendingEvidence.discoveredRuntimeVersion}`
                                        : '缺少有效配置版本依据'
                                    }，请先编辑重新识别或改为人工确认`
                                  : runtimeDirty
                                    ? '请先保存上方 AI 配置'
                                    : currentRuntimeSource !== 'database'
                                      ? '请先保存 AI 配置落库后再验证'
                                      : undefined
                            }
                            onClick={() => void handleVerify(item)}
                            data-testid={`btn-verify-row-${item.id}`}
                          >
                            {verifyingId === item.id
                              ? '验证中…'
                              : hasPending
                                ? '验证并启用'
                                : '健康检查'}
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn-secondary btn-sm"
                          onClick={() => openEditItem(item, false)}
                          data-testid={`btn-edit-row-${item.id}`}
                        >
                          编辑
                        </button>
                        {item.status !== 'disabled' && (
                          <button
                            type="button"
                            className="btn-secondary btn-sm text-[var(--color-danger)]"
                            onClick={() => {
                              setRestoreTarget(null)
                              setDisableTarget(item)
                            }}
                            data-testid={`btn-disable-row-${item.id}`}
                          >
                            停用
                          </button>
                        )}
                        {item.hasBuiltinDefault && (
                          <button
                            type="button"
                            className="btn-secondary btn-sm"
                            onClick={() => {
                              setDisableTarget(null)
                              setRestoreConfirmed(false)
                              setRestoreTarget(item)
                            }}
                            data-testid={`btn-restore-builtin-row-${item.id}`}
                          >
                            恢复内置规则
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Pagination footer (P2-03 & P2-R2-03) */}
      {(pagination.total > pagination.pageSize || page > 1 || pagination.page > 1) && (
        <div
          className="flex items-center justify-between text-xs text-[var(--color-text-muted)] pt-1"
          data-testid="mr-pagination"
        >
          <span>
            第 {Math.min(pagination.page, page)} / {totalPages} 页 · 共 {pagination.total} 条
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={(page <= 1 && pagination.page <= 1) || loadingList}
              onClick={() => setPage(p => Math.max(1, Math.min(p - 1, totalPages)))}
              data-testid="btn-mr-prev-page"
            >
              上一页
            </button>
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={page >= totalPages || loadingList}
              onClick={() => setPage(p => p + 1)}
              data-testid="btn-mr-next-page"
            >
              下一页
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
