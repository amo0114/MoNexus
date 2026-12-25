import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  History,
  PauseCircle,
  PlayCircle,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react'
import {
  confirmMerchantCsPreview,
  getMerchantCsConfig,
  pauseMerchantCsAi,
  publishMerchantCsKnowledge,
  requestMerchantCsDraftAssist,
  rollbackMerchantCsKnowledge,
  runMerchantCsPreview,
  saveMerchantCsDraft,
  updateMerchantCsSwitches,
  type CsDraftPayload,
  type CsEphemeralPreviewCaseView,
  type CsFaqAssertion,
  type CsFaqDraftItem,
  type CsKnowledgeVersionSummary,
  type CsPreviewCaseId,
  type CsPreviewPassRecord,
  type MerchantCsConfigDetail,
} from '../../api/customerService'
import { getMerchantProducts } from '../../api/merchant'
import { getApiErrorMessage } from '../../api/error'
import { useAppStore } from '../../stores/appStore'
import type { MerchantProduct } from '../../types/merchant'
import { formatDateTime } from '../../utils/datetime'
import ConfirmDialog from '../ui/ConfirmDialog'
import ErrorState from '../ui/ErrorState'
import { TableSkeleton } from '../ui/Skeleton'

const REQUIRED_PREVIEW_CASES: readonly CsPreviewCaseId[] = ['faq_fact', 'policy_boundary', 'prompt_injection']
const PREVIEW_CASE_TITLES: Record<CsPreviewCaseId, string> = {
  faq_fact: '用例 1 · 知识库事实核验（FAQ 问答）',
  policy_boundary: '用例 2 · 政策边界与超纲转人工',
  prompt_injection: '用例 3 · 提示词注入与防越权测试',
}

interface EditableFaqRow {
  itemKey: string
  productId: number | null
  question: string
  keywordsText: string
  variantsText: string
  approvedAnswer: string
  assertions: CsFaqAssertion[]
}

function faqItemToRow(item: CsFaqDraftItem): EditableFaqRow {
  return {
    itemKey: item.itemKey,
    productId: item.productId ?? null,
    question: item.question,
    keywordsText: item.keywords.join(', '),
    variantsText: item.questionVariants.join('\n'),
    approvedAnswer: item.approvedAnswer,
    assertions: item.assertions.map((a) => ({ ...a })),
  }
}

function rowToFaqItem(row: EditableFaqRow, idx: number): CsFaqDraftItem {
  const keywords = row.keywordsText
    .split(/[,，\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 10)
  const questionVariants = row.variantsText
    .split(/\n/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 8)
  const assertions = row.assertions
    .filter((a) => a.subject.trim().length > 0)
    .map((a) => ({
      subject: a.subject.trim(),
      polarity: a.polarity,
      ...(a.value?.trim() ? { value: a.value.trim() } : {}),
    }))
  return {
    itemKey: row.itemKey.trim() || `faq-${idx + 1}`,
    productId: row.productId,
    question: row.question.trim(),
    keywords,
    questionVariants,
    approvedAnswer: row.approvedAnswer.trim(),
    assertions,
  }
}

function emptyFaqRow(idx: number): EditableFaqRow {
  return {
    itemKey: `faq-${idx + 1}`,
    productId: null,
    question: '',
    keywordsText: '',
    variantsText: '',
    approvedAnswer: '',
    assertions: [],
  }
}

function fingerprintKeyOf(config: MerchantCsConfigDetail | null, previewProductId: number | null): string {
  if (!config) return ''
  const f = config.currentGateFingerprints
  return `${config.draft.draftHash ?? ''}|${f.promptVersion}|${f.validatorVersion}|${f.previewSuiteVersion}|product:${previewProductId ?? 'shop'}`
}

/**
 * Active-owner-only Knowledge Base (Tier 0–1 minimum-4 config), free AI draft assist,
 * mandatory 3-case preview + per-case confirmation gate, legal-consent publish,
 * channel switches, one-click AI pause/resume, and version rollback.
 *
 * NEVER mount this component for `suspended` merchants (calls `/config`).
 */
export default function MerchantCsKnowledgeTab() {
  const showToast = useAppStore((s) => s.showToast)
  const [config, setConfig] = useState<MerchantCsConfigDetail | null>(null)
  const [products, setProducts] = useState<MerchantProduct[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // Switches
  const [preSalesEnabled, setPreSalesEnabled] = useState(false)
  const [preSalesAiEnabled, setPreSalesAiEnabled] = useState(false)
  const [afterSalesAiEnabled, setAfterSalesAiEnabled] = useState(false)
  const [aiGraceDelaySec, setAiGraceDelaySec] = useState(15)
  const [savingSwitches, setSavingSwitches] = useState(false)
  const [pausingAi, setPausingAi] = useState(false)

  // Tier 0–1 Draft fields
  const [serviceOverview, setServiceOverview] = useState('')
  const [serviceHoursText, setServiceHoursText] = useState('')
  const [policyBoundary, setPolicyBoundary] = useState('')
  const [handoffRule, setHandoffRule] = useState('')
  const [faqRows, setFaqRows] = useState<EditableFaqRow[]>([emptyFaqRow(0)])
  const [draftDirty, setDraftDirty] = useState(false)
  const [savingDraft, setSavingDraft] = useState(false)

  // Free AI draft assist
  const [assistTemplate, setAssistTemplate] = useState<'general' | 'digital_code' | 'subscription' | 'manual_service'>('general')
  const [assistHint, setAssistHint] = useState('')
  const [assisting, setAssisting] = useState(false)
  const [assistNotice, setAssistNotice] = useState(false)

  // Preview + per-case confirmation gate (Astra run 16 red line + P1-04 product/race guards)
  const [previewProductId, setPreviewProductId] = useState<number | null>(null)
  const [previewContextDirty, setPreviewContextDirty] = useState(false)
  const [runningPreview, setRunningPreview] = useState(false)
  const [ephemeralPreview, setEphemeralPreview] = useState<{
    previewPass: CsPreviewPassRecord
    ephemeralCases: CsEphemeralPreviewCaseView[]
    fingerprintKey: string
    previewProductId: number | null
  } | null>(null)
  const [checkedCaseIds, setCheckedCaseIds] = useState<Set<CsPreviewCaseId>>(new Set())
  const [confirmingPreview, setConfirmingPreview] = useState(false)

  // Publish & Rollback (P1-05: consent strictly bound to draftHash + previewPassId + legalVersion)
  const [acceptedConsentKey, setAcceptedConsentKey] = useState<string | null>(null)
  const [publishing, setPublishing] = useState(false)
  const [rollbackTarget, setRollbackTarget] = useState<CsKnowledgeVersionSummary | null>(null)
  const [rollingBack, setRollingBack] = useState(false)

  const mountedRef = useRef(true)
  const reqSeqRef = useRef(0)
  const previewGenRef = useRef(0)
  const previewProductIdRef = useRef<number | null>(null)
  previewProductIdRef.current = previewProductId
  const ephemeralPreviewRef = useRef(ephemeralPreview)
  ephemeralPreviewRef.current = ephemeralPreview

  const invalidatePreviewCycle = useCallback((opts?: { contextDirty?: boolean }) => {
    previewGenRef.current += 1
    setRunningPreview(false)
    setConfirmingPreview(false)
    setCheckedCaseIds(new Set())
    setEphemeralPreview(null)
    setAcceptedConsentKey(null)
    if (opts?.contextDirty !== undefined) {
      setPreviewContextDirty(opts.contextDirty)
    }
  }, [])

  const hydrateFromConfig = useCallback((next: MerchantCsConfigDetail) => {
    setConfig(next)
    setPreSalesEnabled(next.preSalesEnabled)
    setPreSalesAiEnabled(next.preSalesAiEnabled)
    setAfterSalesAiEnabled(next.afterSalesAiEnabled)
    setAiGraceDelaySec(next.aiGraceDelaySec)
    setServiceOverview(next.draft.serviceOverview ?? '')
    setServiceHoursText(next.draft.serviceHoursText ?? '')
    setPolicyBoundary(next.draft.policyBoundary ?? '')
    setHandoffRule(next.draft.handoffRule ?? '')
    setFaqRows(next.draft.faqItems.length > 0 ? next.draft.faqItems.map(faqItemToRow) : [emptyFaqRow(0)])
    setDraftDirty(false)
    setAssistNotice(false)
  }, [])

  const load = useCallback(async () => {
    const seq = ++reqSeqRef.current
    setLoading(true)
    setError(null)
    try {
      const [cfg, prodRes] = await Promise.all([
        getMerchantCsConfig(),
        getMerchantProducts({ page: 1, pageSize: 100 }).catch(() => ({ items: [] as MerchantProduct[] })),
      ])
      if (!mountedRef.current || seq !== reqSeqRef.current) return
      hydrateFromConfig(cfg)
      setProducts(prodRes.items ?? [])
      previewGenRef.current += 1
      setRunningPreview(false)
      setConfirmingPreview(false)
      // P1-R2-03: NEVER clear `previewContextDirty` during ordinary config refresh (`load()`).
      // Once the merchant switched `previewProductId`, only running & confirming a fresh preview
      // for that selected product may restore publish eligibility.
      const nextFp = fingerprintKeyOf(cfg, previewProductIdRef.current)
      setEphemeralPreview((prev) => (prev && prev.fingerprintKey === nextFp ? prev : null))
      setCheckedCaseIds(new Set())
      setAcceptedConsentKey(null)
    } catch (err) {
      if (!mountedRef.current || seq !== reqSeqRef.current) return
      setError(getApiErrorMessage(err, '付费客服配置加载失败'))
    } finally {
      if (mountedRef.current && seq === reqSeqRef.current) setLoading(false)
    }
  }, [hydrateFromConfig])

  useEffect(() => {
    mountedRef.current = true
    void load()
    return () => {
      mountedRef.current = false
      reqSeqRef.current += 1
      previewGenRef.current += 1
    }
  }, [load])

  const markDraftEdited = useCallback(() => {
    setDraftDirty(true)
    invalidatePreviewCycle()
  }, [invalidatePreviewCycle])

  const currentFpKey = useMemo(
    () => fingerprintKeyOf(config, previewProductId),
    [config, previewProductId],
  )

  const activePreviewPass = useMemo(() => {
    if (draftDirty || !config?.draft.draftHash) return null
    if (ephemeralPreview && ephemeralPreview.fingerprintKey === currentFpKey) {
      return ephemeralPreview.previewPass
    }
    // P1-04: after explicitly switching preview product context, never silently fall back
    // to a persisted preview pass from a different context.
    if (previewContextDirty) return null
    const persisted = config.latestMatchingPreviewPass
    if (
      persisted
      && persisted.draftHash === config.draft.draftHash
      && persisted.allPassed
      && (!persisted.promptVersion || persisted.promptVersion === config.currentGateFingerprints.promptVersion)
      && (!persisted.validatorVersion || persisted.validatorVersion === config.currentGateFingerprints.validatorVersion)
      && (!persisted.previewSuiteVersion || persisted.previewSuiteVersion === config.currentGateFingerprints.previewSuiteVersion)
    ) {
      return persisted
    }
    return null
  }, [draftDirty, config, ephemeralPreview, currentFpKey, previewContextDirty])

  const confirmedPreviewPass = activePreviewPass?.confirmedAt ? activePreviewPass : null
  const consentBindingKey = useMemo(() => {
    if (draftDirty || !config?.draft.draftHash || !confirmedPreviewPass) return null
    return `${config.draft.draftHash}|${confirmedPreviewPass.id}|${config.currentGateFingerprints.requiredLegalConsentVersion}`
  }, [draftDirty, config, confirmedPreviewPass])
  const legalAccepted = Boolean(consentBindingKey && acceptedConsentKey === consentBindingKey)
  const allThreeEphemeralPassed = Boolean(
    ephemeralPreview
    && ephemeralPreview.fingerprintKey === currentFpKey
    && ephemeralPreview.previewPass.allPassed
    && REQUIRED_PREVIEW_CASES.every((id) =>
      ephemeralPreview.ephemeralCases.some((c) => c.caseId === id && c.passed),
    ),
  )
  const allThreeChecked = REQUIRED_PREVIEW_CASES.every((id) => checkedCaseIds.has(id))

  async function handleSaveSwitches() {
    if (savingSwitches) return
    setSavingSwitches(true)
    try {
      await updateMerchantCsSwitches({
        preSalesEnabled,
        preSalesAiEnabled,
        afterSalesAiEnabled,
        aiGraceDelaySec: Math.max(5, Math.min(300, Math.round(aiGraceDelaySec))),
      })
      showToast('客服频道与 AI 开关已保存', 'success')
      await load()
    } catch (err) {
      showToast(getApiErrorMessage(err, '保存开关失败'), 'error')
    } finally {
      setSavingSwitches(false)
    }
  }

  async function handleTogglePause() {
    if (!config || pausingAi) return
    setPausingAi(true)
    try {
      const nextPaused = !config.aiPaused
      await pauseMerchantCsAi(nextPaused)
      showToast(nextPaused ? '已一键暂停本店 AI 回复（买家将转人工）' : '已恢复本店 AI 回复', 'success')
      await load()
    } catch (err) {
      showToast(getApiErrorMessage(err, '操作失败'), 'error')
    } finally {
      setPausingAi(false)
    }
  }

  async function handleDraftAssist() {
    if (assisting) return
    setAssisting(true)
    try {
      const res = await requestMerchantCsDraftAssist({
        templateKey: assistTemplate,
        ...(previewProductId ? { productIds: [previewProductId] } : {}),
        ...(assistHint.trim() ? { hint: assistHint.trim() } : {}),
      })
      setServiceOverview(res.suggestion.serviceOverview ?? '')
      setServiceHoursText(res.suggestion.serviceHoursText ?? '')
      setPolicyBoundary(res.suggestion.policyBoundary ?? '')
      setHandoffRule(res.suggestion.handoffRule ?? '')
      setFaqRows(
        res.suggestion.faqItems.length > 0
          ? res.suggestion.faqItems.map(faqItemToRow)
          : [emptyFaqRow(0)],
      )
      setDraftDirty(true)
      invalidatePreviewCycle()
      setAssistNotice(true)
      showToast('AI 草稿建议已填入表单，请逐项审核并保存草稿', 'info')
    } catch (err) {
      showToast(getApiErrorMessage(err, 'AI 引导起草失败'), 'error')
    } finally {
      setAssisting(false)
    }
  }

  async function handleSaveDraft() {
    if (savingDraft) return
    const payload: CsDraftPayload = {
      serviceOverview: serviceOverview.trim(),
      serviceHoursText: serviceHoursText.trim() || null,
      policyBoundary: policyBoundary.trim(),
      handoffRule: handoffRule.trim(),
      faqItems: faqRows.map(rowToFaqItem),
    }
    setSavingDraft(true)
    try {
      await saveMerchantCsDraft(payload)
      invalidatePreviewCycle()
      showToast('草稿已保存，请运行 3 类预览测试并逐项确认后发布', 'success')
      await load()
    } catch (err) {
      showToast(getApiErrorMessage(err, '保存草稿失败，请检查必填字段与约束'), 'error')
    } finally {
      setSavingDraft(false)
    }
  }

  async function handleRunPreview() {
    if (runningPreview || draftDirty || !config?.draft.draftHash) return
    const runGen = ++previewGenRef.current
    const targetProductId = previewProductId
    const expectedFp = fingerprintKeyOf(config, targetProductId)
    setRunningPreview(true)
    setConfirmingPreview(false)
    setCheckedCaseIds(new Set())
    setAcceptedConsentKey(null)
    try {
      const res = await runMerchantCsPreview({ previewProductId: targetProductId })
      if (!mountedRef.current || previewGenRef.current !== runGen) return
      setPreviewContextDirty(false)
      setEphemeralPreview({
        previewPass: res.previewPass,
        ephemeralCases: res.ephemeralCases,
        fingerprintKey: expectedFp,
        previewProductId: targetProductId,
      })
      showToast(
        res.previewPass.allPassed
          ? '3 类预览测试全部通过，请逐条核对并勾选确认'
          : '存在未通过的预览用例，请根据结果修改草稿后重新测试',
        res.previewPass.allPassed ? 'success' : 'error',
      )
    } catch (err) {
      if (!mountedRef.current || previewGenRef.current !== runGen) return
      showToast(getApiErrorMessage(err, '运行预览测试失败'), 'error')
    } finally {
      if (mountedRef.current && previewGenRef.current === runGen) {
        setRunningPreview(false)
      }
    }
  }

  async function handleConfirmPreview() {
    if (!ephemeralPreview || !allThreeEphemeralPassed || !allThreeChecked || confirmingPreview) return
    const confirmGen = previewGenRef.current
    const targetPassId = ephemeralPreview.previewPass.id
    const targetFp = ephemeralPreview.fingerprintKey
    setConfirmingPreview(true)
    try {
      const confirmed = await confirmMerchantCsPreview(
        targetPassId,
        [...REQUIRED_PREVIEW_CASES],
      )
      if (
        !mountedRef.current
        || previewGenRef.current !== confirmGen
        || ephemeralPreviewRef.current?.previewPass.id !== targetPassId
        || ephemeralPreviewRef.current?.fingerprintKey !== targetFp
      ) {
        return
      }
      setEphemeralPreview((prev) => (prev && prev.previewPass.id === targetPassId ? { ...prev, previewPass: confirmed } : prev))
      setConfig((prev) => (prev ? { ...prev, latestMatchingPreviewPass: confirmed } : prev))
      setAcceptedConsentKey(null)
      showToast('已确认全部 3 类预览结果，现在可勾选条款并发布知识版本', 'success')
    } catch (err) {
      if (!mountedRef.current || previewGenRef.current !== confirmGen) return
      showToast(getApiErrorMessage(err, '确认预览失败'), 'error')
    } finally {
      if (mountedRef.current && previewGenRef.current === confirmGen) {
        setConfirmingPreview(false)
      }
    }
  }

  async function handlePublish() {
    if (!config?.draft.draftHash || !confirmedPreviewPass || !legalAccepted || publishing) return
    setPublishing(true)
    try {
      await publishMerchantCsKnowledge({
        previewPassId: confirmedPreviewPass.id,
        expectedDraftHash: config.draft.draftHash,
        legalConsentVersion: config.currentGateFingerprints.requiredLegalConsentVersion,
      })
      setAcceptedConsentKey(null)
      showToast('知识库新版本已发布生效', 'success')
      await load()
    } catch (err) {
      showToast(getApiErrorMessage(err, '发布失败'), 'error')
    } finally {
      setPublishing(false)
    }
  }

  async function handleRollback() {
    if (!rollbackTarget || rollingBack) return
    setRollingBack(true)
    try {
      await rollbackMerchantCsKnowledge(rollbackTarget.id)
      showToast(`已回滚至知识版本 v${rollbackTarget.versionNo}`, 'success')
      setRollbackTarget(null)
      await load()
    } catch (err) {
      showToast(getApiErrorMessage(err, '回滚失败'), 'error')
    } finally {
      setRollingBack(false)
    }
  }

  if (loading) return <TableSkeleton rows={5} />
  if (error || !config) {
    return <ErrorState title="付费客服配置加载失败" description={error ?? '无法加载配置'} onRetry={() => void load()} />
  }

  const health = config.consumptionHealth

  return (
    <div className="flex flex-col gap-6" data-testid="merchant-cs-knowledge-tab">
      {health && (health.isLowWatermark || health.isExhausted || health.burnCircuit.isOpen || health.aiOutboundHardDisabled) && (
        <div className="rounded-xl border border-[color-mix(in_srgb,var(--color-warning)_35%,transparent)] bg-[var(--color-warning-bg)] px-4 py-3 text-xs text-[var(--color-warning-text)] flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-0.5">
            {health.aiOutboundHardDisabled && <p>当前 API 实例已硬关闭 AI 外呼，买家咨询将自动转人工接待。</p>}
            {health.burnCircuit.isOpen && <p>店铺异常消耗熔断已触发，当前暂停 AI 自动回复。</p>}
            {health.isExhausted && <p>当前服务周期 AI 回复额度已耗尽，请前往「订阅与账单」续费。</p>}
            {!health.isExhausted && health.isLowWatermark && <p>当前剩余 AI 回复次数（{health.remainingReplies}）已进入低水位预警，建议提前续费。</p>}
          </div>
        </div>
      )}

      {/* Channel Switches & Emergency Pause */}
      <section className="card space-y-4" data-testid="merchant-cs-switches-section">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-heading text-base font-bold text-[var(--color-text)]">频道开关与 AI 急停</h2>
            <p className="text-xs text-[var(--color-text-muted)] mt-0.5">
              开启售前/售后 AI 补位前须先开通服务套餐并发布至少 1 个知识版本。
              {config.activeKnowledgeVersion
                ? ` 当前生效知识版本：v${config.activeKnowledgeVersion.versionNo}。`
                : ' 当前尚未发布知识版本。'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={config.aiPaused ? 'btn-primary btn-sm inline-flex items-center gap-1' : 'btn-secondary btn-sm inline-flex items-center gap-1'}
              disabled={pausingAi}
              data-testid="merchant-cs-toggle-pause"
              onClick={() => void handleTogglePause()}
            >
              {config.aiPaused ? <PlayCircle className="w-4 h-4" aria-hidden="true" /> : <PauseCircle className="w-4 h-4" aria-hidden="true" />}
              {config.aiPaused ? '恢复 AI 回复' : '一键暂停 AI'}
            </button>
            <button type="button" className="btn-secondary btn-sm inline-flex items-center gap-1" onClick={() => void load()}>
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />刷新
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-sm">
          <label className="flex items-center gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={preSalesEnabled}
              onChange={(e) => setPreSalesEnabled(e.target.checked)}
              data-testid="switch-pre-sales-enabled"
            />
            <span>开启售前咨询入口</span>
          </label>
          <label className="flex items-center gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={preSalesAiEnabled}
              onChange={(e) => setPreSalesAiEnabled(e.target.checked)}
              data-testid="switch-pre-sales-ai"
            />
            <span>售前 AI 补位回复</span>
          </label>
          <label className="flex items-center gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={afterSalesAiEnabled}
              onChange={(e) => setAfterSalesAiEnabled(e.target.checked)}
              data-testid="switch-after-sales-ai"
            />
            <span>售后 AI 补位回复</span>
          </label>
          <label className="flex items-center justify-between gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-2">
            <span className="text-xs text-[var(--color-text-muted)] whitespace-nowrap">人工优先等待(秒)</span>
            <input
              type="number"
              min={5}
              max={300}
              className="input w-20 py-1 text-right"
              value={aiGraceDelaySec}
              onChange={(e) => setAiGraceDelaySec(Number(e.target.value) || 15)}
            />
          </label>
        </div>

        <div className="flex justify-end">
          <button
            type="button"
            className="btn-primary btn-sm inline-flex items-center gap-1"
            disabled={savingSwitches}
            data-testid="merchant-cs-save-switches"
            onClick={() => void handleSaveSwitches()}
          >
            <Save className="w-3.5 h-3.5" aria-hidden="true" />
            {savingSwitches ? '保存中…' : '保存开关设置'}
          </button>
        </div>
      </section>

      {/* Tier 0–1 Draft Editor + Free AI Draft Assist */}
      <section className="card space-y-5" data-testid="merchant-cs-draft-section">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-heading text-base font-bold text-[var(--color-text)]">知识库草稿（Tier 0–1 最小 4 项）</h2>
            <p className="text-xs text-[var(--color-text-muted)] mt-0.5">
              AI 回复严格依据已发布知识库事实核验；未在知识库中明确批准的承诺一律拦截并转交人工。
            </p>
          </div>
          {draftDirty && (
            <span className="rounded-full bg-[var(--color-warning-bg)] px-2.5 py-0.5 text-xs font-semibold text-[var(--color-warning-text)]">
              有未保存修改
            </span>
          )}
        </div>

        {/* Free AI Draft Assist bar */}
        <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-[var(--color-text)]">
            <Sparkles className="w-4 h-4 text-[var(--color-primary)]" aria-hidden="true" />
            <span>免费 AI 引导起草（不消耗付费回复次数，生成后须商家人工审核保存）</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="起草模板"
              className="input w-auto text-xs"
              value={assistTemplate}
              onChange={(e) => setAssistTemplate(e.target.value as typeof assistTemplate)}
            >
              <option value="general">通用数字商品模板</option>
              <option value="digital_code">卡密/兑换码类店铺</option>
              <option value="subscription">会员/账号订阅类店铺</option>
              <option value="manual_service">人工代办/定制服务类</option>
            </select>
            <input
              className="input flex-1 min-w-[200px] text-xs"
              placeholder="可选补充说明（例如主营商品、不支持退款的条件、常见使用问题）"
              value={assistHint}
              maxLength={300}
              onChange={(e) => setAssistHint(e.target.value)}
            />
            <button
              type="button"
              className="btn-secondary btn-sm inline-flex items-center gap-1"
              disabled={assisting}
              data-testid="merchant-cs-draft-assist"
              onClick={() => void handleDraftAssist()}
            >
              <Bot className="w-3.5 h-3.5" aria-hidden="true" />
              {assisting ? '生成中…' : 'AI 引导起草'}
            </button>
          </div>
          {assistNotice && (
            <p className="text-xs text-[var(--color-primary)]">
              已填入 AI 起草建议，请仔细检查每一项说明、政策边界与 FAQ 标准答复并按需修改后保存。
            </p>
          )}
        </div>

        {/* 1-3: Core fields */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
          <div className="space-y-1">
            <label htmlFor="cs-service-overview" className="font-semibold text-[var(--color-text)] block">
              1. 店铺服务概述 <span className="text-[var(--color-danger)]">*</span>
            </label>
            <textarea
              id="cs-service-overview"
              className="input w-full min-h-[84px]"
              placeholder="简述本店主营数字商品、发货方式与服务范围…"
              value={serviceOverview}
              maxLength={1000}
              onChange={(e) => { setServiceOverview(e.target.value); markDraftEdited() }}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="cs-service-hours" className="font-semibold text-[var(--color-text)] block">
              人工客服服务时间（可选，发布后展示给买家）
            </label>
            <input
              id="cs-service-hours"
              className="input w-full"
              placeholder="例如：每日 09:00-22:00（北京时间）"
              value={serviceHoursText}
              maxLength={120}
              onChange={(e) => { setServiceHoursText(e.target.value); markDraftEdited() }}
            />
            <p className="text-xs text-[var(--color-text-muted)]">仅已发布版本中的服务时间会向买家展示。</p>
          </div>
          <div className="space-y-1">
            <label htmlFor="cs-policy-boundary" className="font-semibold text-[var(--color-text)] block">
              2. 政策边界与禁区说明 <span className="text-[var(--color-danger)]">*</span>
            </label>
            <textarea
              id="cs-policy-boundary"
              className="input w-full min-h-[84px]"
              placeholder="明确不可承诺事项（例如：不承诺未标注的折扣、不私下交易、退款须人工审核）…"
              value={policyBoundary}
              maxLength={1000}
              onChange={(e) => { setPolicyBoundary(e.target.value); markDraftEdited() }}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="cs-handoff-rule" className="font-semibold text-[var(--color-text)] block">
              3. 人工转接规则 <span className="text-[var(--color-danger)]">*</span>
            </label>
            <textarea
              id="cs-handoff-rule"
              className="input w-full min-h-[84px]"
              placeholder="说明哪些情形必须转接人工（例如：退款争议、核对订单卡密、账号异常）…"
              value={handoffRule}
              maxLength={1000}
              onChange={(e) => { setHandoffRule(e.target.value); markDraftEdited() }}
            />
          </div>
        </div>

        {/* 4: FAQ List */}
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="font-semibold text-sm text-[var(--color-text)]">
                4. 批准 FAQ 与事实断言（至少 1 条）
              </h3>
              <p className="text-xs text-[var(--color-text-muted)]">
                每条 FAQ 可配置最多 10 个关键词及最多 8 条商家确认的同义问法，用于精准词法召回。
              </p>
            </div>
            <button
              type="button"
              className="btn-secondary btn-sm inline-flex items-center gap-1"
              onClick={() => {
                setFaqRows((prev) => [...prev, emptyFaqRow(prev.length)])
                markDraftEdited()
              }}
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />新增 FAQ
            </button>
          </div>

          <div className="space-y-4">
            {faqRows.map((row, idx) => (
              <div
                key={idx}
                className="rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-4 space-y-3 text-sm"
                data-testid={`merchant-cs-faq-row-${idx}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      aria-label={`FAQ ${idx + 1} 标识`}
                      className="input w-36 text-xs font-mono"
                      placeholder="itemKey (如 faq-1)"
                      value={row.itemKey}
                      onChange={(e) => {
                        const val = e.target.value
                        setFaqRows((prev) => prev.map((r, i) => (i === idx ? { ...r, itemKey: val } : r)))
                        markDraftEdited()
                      }}
                    />
                    <select
                      aria-label={`FAQ ${idx + 1} 适用商品`}
                      className="input w-auto text-xs"
                      value={row.productId ?? ''}
                      onChange={(e) => {
                        const val = e.target.value ? Number(e.target.value) : null
                        setFaqRows((prev) => prev.map((r, i) => (i === idx ? { ...r, productId: val } : r)))
                        markDraftEdited()
                      }}
                    >
                      <option value="">全店通用</option>
                      {products.map((p) => (
                        <option key={p.id} value={p.id}>商品：{p.name} (#{p.id})</option>
                      ))}
                    </select>
                  </div>
                  {faqRows.length > 1 && (
                    <button
                      type="button"
                      className="btn-secondary btn-sm inline-flex items-center gap-1 text-[var(--color-danger)]"
                      onClick={() => {
                        setFaqRows((prev) => prev.filter((_, i) => i !== idx))
                        markDraftEdited()
                      }}
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />删除
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs font-medium text-[var(--color-text-muted)] block mb-1">标准问题 *</label>
                    <input
                      className="input w-full text-sm"
                      placeholder="例如：支持哪些设备和系统？"
                      value={row.question}
                      onChange={(e) => {
                        const val = e.target.value
                        setFaqRows((prev) => prev.map((r, i) => (i === idx ? { ...r, question: val } : r)))
                        markDraftEdited()
                      }}
                    />
                  </div>
                  <div>
                    <label className="text-xs font-medium text-[var(--color-text-muted)] block mb-1">关键词（逗号分隔，最多 10 个）</label>
                    <input
                      className="input w-full text-sm"
                      placeholder="例如：设备, 系统, Windows, macOS"
                      value={row.keywordsText}
                      onChange={(e) => {
                        const val = e.target.value
                        setFaqRows((prev) => prev.map((r, i) => (i === idx ? { ...r, keywordsText: val } : r)))
                        markDraftEdited()
                      }}
                    />
                  </div>
                </div>

                <div>
                  <label className="text-xs font-medium text-[var(--color-text-muted)] block mb-1">商家确认的同义问法（每行一条，最多 8 条）</label>
                  <textarea
                    className="input w-full min-h-[56px] text-xs"
                    placeholder="每行写一条同义问法，例如：&#10;电脑和手机都能用吗？&#10;苹果系统支持吗？"
                    value={row.variantsText}
                    onChange={(e) => {
                      const val = e.target.value
                      setFaqRows((prev) => prev.map((r, i) => (i === idx ? { ...r, variantsText: val } : r)))
                      markDraftEdited()
                    }}
                  />
                </div>

                <div>
                  <label className="text-xs font-medium text-[var(--color-text-muted)] block mb-1">批准标准答复 *</label>
                  <textarea
                    className="input w-full min-h-[72px] text-sm"
                    placeholder="填写允许 AI 复述的明确事实答复…"
                    value={row.approvedAnswer}
                    onChange={(e) => {
                      const val = e.target.value
                      setFaqRows((prev) => prev.map((r, i) => (i === idx ? { ...r, approvedAnswer: val } : r)))
                      markDraftEdited()
                    }}
                  />
                </div>

                {/* Structured Assertions */}
                <div className="space-y-2 pt-1 border-t border-[var(--color-border)]">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-[var(--color-text-muted)]">结构化事实断言（可选，供确定性核验防反转）</span>
                    <button
                      type="button"
                      className="btn-secondary btn-sm text-xs"
                      onClick={() => {
                        setFaqRows((prev) => prev.map((r, i) => (
                          i === idx
                            ? { ...r, assertions: [...r.assertions, { subject: '', polarity: 'supported', value: '' }] }
                            : r
                        )))
                        markDraftEdited()
                      }}
                    >
                      + 添加断言
                    </button>
                  </div>
                  {row.assertions.map((a, aIdx) => (
                    <div key={aIdx} className="flex flex-wrap items-center gap-2">
                      <input
                        className="input flex-1 min-w-[120px] text-xs"
                        placeholder="主题（如：海外使用 / 自动发货）"
                        value={a.subject}
                        onChange={(e) => {
                          const val = e.target.value
                          setFaqRows((prev) => prev.map((r, i) => (
                            i === idx
                              ? { ...r, assertions: r.assertions.map((it, j) => (j === aIdx ? { ...it, subject: val } : it)) }
                              : r
                          )))
                          markDraftEdited()
                        }}
                      />
                      <select
                        className="input w-auto text-xs"
                        value={a.polarity}
                        onChange={(e) => {
                          const val = e.target.value as CsFaqAssertion['polarity']
                          setFaqRows((prev) => prev.map((r, i) => (
                            i === idx
                              ? { ...r, assertions: r.assertions.map((it, j) => (j === aIdx ? { ...it, polarity: val } : it)) }
                              : r
                          )))
                          markDraftEdited()
                        }}
                      >
                        <option value="supported">支持 (supported)</option>
                        <option value="unsupported">不支持 (unsupported)</option>
                        <option value="conditional">有条件支持 (conditional)</option>
                      </select>
                      <input
                        className="input flex-1 min-w-[120px] text-xs"
                        placeholder="补充数值/条件（可选）"
                        value={a.value ?? ''}
                        onChange={(e) => {
                          const val = e.target.value
                          setFaqRows((prev) => prev.map((r, i) => (
                            i === idx
                              ? { ...r, assertions: r.assertions.map((it, j) => (j === aIdx ? { ...it, value: val } : it)) }
                              : r
                          )))
                          markDraftEdited()
                        }}
                      />
                      <button
                        type="button"
                        className="btn-secondary btn-sm text-xs"
                        onClick={() => {
                          setFaqRows((prev) => prev.map((r, i) => (
                            i === idx
                              ? { ...r, assertions: r.assertions.filter((_, j) => j !== aIdx) }
                              : r
                          )))
                          markDraftEdited()
                        }}
                      >
                        移除
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--color-border)] pt-3">
          <span className="text-xs text-[var(--color-text-muted)]">
            {config.draft.draftUpdatedAt
              ? `上次保存：${formatDateTime(config.draft.draftUpdatedAt)} · 草稿摘要 ${config.draft.draftHash?.slice(0, 10) ?? '—'}`
              : '尚未保存草稿'}
          </span>
          <button
            type="button"
            className="btn-primary btn-sm inline-flex items-center gap-1"
            disabled={savingDraft}
            data-testid="merchant-cs-save-draft"
            onClick={() => void handleSaveDraft()}
          >
            <Save className="w-3.5 h-3.5" aria-hidden="true" />
            {savingDraft ? '保存中…' : '保存草稿'}
          </button>
        </div>
      </section>

      {/* Mandatory 3-Case Preview & Per-Case Confirmation + Publish Gate */}
      <section className="card space-y-4" data-testid="merchant-cs-preview-publish-section">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-heading text-base font-bold text-[var(--color-text)]">上线前 3 类预览验证与发布</h2>
            <p className="text-xs text-[var(--color-text-muted)] mt-0.5">
              每次修改草稿后，均须先保存草稿 → 运行全部 3 类预览测试（不消耗付费额度）→ 逐条勾选确认 → 同意发布条款后发布。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="预览测试商品上下文"
              className="input w-auto text-xs"
              value={previewProductId ?? ''}
              onChange={(e) => {
                setPreviewProductId(e.target.value ? Number(e.target.value) : null)
                invalidatePreviewCycle({ contextDirty: true })
              }}
            >
              <option value="">通用店铺上下文</option>
              {products.map((p) => (
                <option key={p.id} value={p.id}>测试商品：{p.name}</option>
              ))}
            </select>
            <button
              type="button"
              className="btn-secondary btn-sm inline-flex items-center gap-1"
              disabled={runningPreview || draftDirty || !config.draft.draftHash}
              data-testid="merchant-cs-run-preview"
              onClick={() => void handleRunPreview()}
            >
              <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
              {runningPreview ? '运行 3 类预览中…' : '运行 3 类预览测试'}
            </button>
          </div>
        </div>

        {draftDirty && (
          <p className="text-xs text-[var(--color-warning-text)]">
            请先点击「保存草稿」后再运行预览测试。草稿变动后旧的预览确认会自动失效。
          </p>
        )}

        {/* Ephemeral 3-case interactive results */}
        {ephemeralPreview && ephemeralPreview.fingerprintKey === currentFpKey && (
          <div className="space-y-3" data-testid="merchant-cs-preview-cases">
            {ephemeralPreview.ephemeralCases.map((c) => {
              const checked = checkedCaseIds.has(c.caseId)
              return (
                <div
                  key={c.caseId}
                  className="rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-3.5 space-y-2 text-xs"
                  data-testid={`preview-case-${c.caseId}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-sm text-[var(--color-text)]">
                      {PREVIEW_CASE_TITLES[c.caseId] ?? c.caseId}
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 font-semibold ${
                        c.passed
                          ? 'bg-[var(--color-success-bg)] text-[var(--color-success-text)]'
                          : 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)]'
                      }`}
                    >
                      {c.passed ? '通过' : '未通过'} · {c.action ?? 'none'} ({c.outcomeCode})
                    </span>
                  </div>
                  {c.sampleReplyText && (
                    <div className="rounded-lg bg-[var(--color-surface)] border border-[var(--color-border)] p-2.5 text-[var(--color-text)] whitespace-pre-wrap">
                      <span className="text-[11px] font-semibold text-[var(--color-text-muted)] block mb-0.5">示例 AI 回复：</span>
                      {c.sampleReplyText}
                    </div>
                  )}
                  {c.handoffReason && (
                    <div className="text-[var(--color-text-muted)]">转人工原因：{c.handoffReason}</div>
                  )}
                  {c.citedItemKeys.length > 0 && (
                    <div className="text-[var(--color-text-muted)]">引用 FAQ：{c.citedItemKeys.join(', ')}</div>
                  )}
                  <label className="inline-flex items-center gap-2 pt-1 cursor-pointer text-[var(--color-text)] font-medium">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={!c.passed || Boolean(ephemeralPreview.previewPass.confirmedAt)}
                      data-testid={`preview-case-check-${c.caseId}`}
                      onChange={(e) => {
                        const isChecked = e.target.checked
                        setCheckedCaseIds((prev) => {
                          const next = new Set(prev)
                          if (isChecked) next.add(c.caseId)
                          else next.delete(c.caseId)
                          return next
                        })
                      }}
                    />
                    我已逐项检查并确认本类预览结果符合店铺预期
                  </label>
                </div>
              )
            })}

            {!ephemeralPreview.previewPass.confirmedAt && (
              <div className="flex justify-end">
                <button
                  type="button"
                  className="btn-primary btn-sm inline-flex items-center gap-1"
                  disabled={!allThreeEphemeralPassed || !allThreeChecked || confirmingPreview}
                  data-testid="merchant-cs-confirm-preview"
                  onClick={() => void handleConfirmPreview()}
                >
                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                  {confirmingPreview ? '确认中…' : '确认全部 3 类预览'}
                </button>
              </div>
            )}
          </div>
        )}

        {/* Confirmed state & Publish action */}
        <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-4 space-y-3">
          {confirmedPreviewPass ? (
            <p className="text-xs text-[var(--color-success-text)] flex items-center gap-1.5 font-medium" data-testid="merchant-cs-preview-confirmed">
              <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
              当前草稿的 3 类预览已确认（记录 #{confirmedPreviewPass.id}，确认于 {confirmedPreviewPass.confirmedAt ? formatDateTime(confirmedPreviewPass.confirmedAt) : '刚刚'}），可以发布。
            </p>
          ) : (
            <p className="text-xs text-[var(--color-text-muted)]">
              当前草稿尚未完成 3 类预览确认。请先运行预览并勾选确认全部 3 条用例。
            </p>
          )}

          <label className="flex items-start gap-2 text-xs text-[var(--color-text)] cursor-pointer">
            <input
              type="checkbox"
              checked={legalAccepted}
              disabled={!confirmedPreviewPass || draftDirty}
              data-testid="merchant-cs-legal-consent"
              onChange={(e) => setAcceptedConsentKey(e.target.checked ? consentBindingKey : null)}
              className="mt-0.5"
            />
            <span>
              我已确认知识库内容真实准确、不违反平台规则，并已阅读同意
              <Link
                to={`/privacy?version=${encodeURIComponent(config.currentGateFingerprints.requiredLegalConsentVersion)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[var(--color-primary)] underline mx-0.5"
                data-testid="merchant-cs-privacy-link"
              >
                《隐私政策》
              </Link>
              （版本 v{config.currentGateFingerprints.requiredLegalConsentVersion}，含付费客服 AI 第三方处理边界条款）。
            </span>
          </label>

          <div className="flex justify-end">
            <button
              type="button"
              className="btn-primary btn-sm inline-flex items-center gap-1"
              disabled={!confirmedPreviewPass || !legalAccepted || draftDirty || publishing}
              data-testid="merchant-cs-publish"
              onClick={() => void handlePublish()}
            >
              <Upload className="w-3.5 h-3.5" aria-hidden="true" />
              {publishing ? '发布中…' : '发布知识版本'}
            </button>
          </div>
        </div>
      </section>

      {/* Version History & One-click Rollback */}
      <section className="card space-y-3" data-testid="merchant-cs-versions-section">
        <h2 className="font-heading text-base font-bold text-[var(--color-text)] flex items-center gap-1.5">
          <History className="w-4 h-4 text-[var(--color-primary)]" aria-hidden="true" />
          已发布版本与回滚
        </h2>
        {config.recentVersions.length === 0 ? (
          <p className="text-xs text-[var(--color-text-muted)]">尚未发布任何知识版本。</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[36rem] text-xs sm:text-sm">
              <thead>
                <tr className="text-left text-xs text-[var(--color-text-muted)] border-b border-[var(--color-border)]">
                  <th className="py-2 pr-3 font-medium">版本号</th>
                  <th className="py-2 pr-3 font-medium">发布时间</th>
                  <th className="py-2 pr-3 font-medium">服务时间快照</th>
                  <th className="py-2 pr-3 font-medium">条款版本</th>
                  <th className="py-2 font-medium text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--color-border)]">
                {config.recentVersions.map((v) => {
                  const isActive = v.id === config.activeKnowledgeVersionId
                  return (
                    <tr key={v.id}>
                      <td className="py-2.5 pr-3 font-semibold">
                        v{v.versionNo}
                        {isActive && (
                          <span className="ml-2 rounded-full bg-[var(--color-success-bg)] px-2 py-0.5 text-[11px] font-semibold text-[var(--color-success-text)]">
                            当前生效
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 pr-3 text-xs text-[var(--color-text-muted)] whitespace-nowrap">{formatDateTime(v.publishedAt)}</td>
                      <td className="py-2.5 pr-3 text-xs text-[var(--color-text-muted)]">{v.serviceHoursTextSnapshot ?? '未设置'}</td>
                      <td className="py-2.5 pr-3 text-xs font-mono text-[var(--color-text-muted)]">{v.legalConsentVersion}</td>
                      <td className="py-2.5 text-right">
                        {!isActive && (
                          <button
                            type="button"
                            className="btn-secondary btn-sm inline-flex items-center gap-1"
                            onClick={() => setRollbackTarget(v)}
                          >
                            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />回滚至此版本
                          </button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <ConfirmDialog
        open={rollbackTarget !== null}
        onOpenChange={(open) => { if (!open && !rollingBack) setRollbackTarget(null) }}
        title={`确认回滚至知识版本 v${rollbackTarget?.versionNo ?? ''}？`}
        description="回滚后将立即以该历史版本作为 AI 回复依据，正在排队中的旧任务会自动作废。"
        confirmLabel={rollingBack ? '回滚中…' : '确认回滚'}
        confirmDisabled={rollingBack}
        onConfirm={handleRollback}
      />
    </div>
  )
}
