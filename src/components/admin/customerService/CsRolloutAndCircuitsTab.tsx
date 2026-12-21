import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, RefreshCw, RotateCcw, Save, ShieldAlert, Store } from 'lucide-react'
import {
  getAdminCsRollout,
  listAdminCsCircuitStates,
  listAdminCsMerchants,
  resetAdminCsCircuitState,
  setAdminCsMerchantPilot,
  updateAdminCsRollout,
  type AdminCsCircuitState,
  type AdminCsMerchantRow,
  type AdminCsRolloutStatus,
  type CsRolloutMode,
} from '../../../api/customerService'
import { getApiErrorMessage } from '../../../api/error'
import { useAppStore } from '../../../stores/appStore'
import { formatDateTime } from '../../../utils/datetime'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../ui/Dialog'
import EmptyState from '../../ui/EmptyState'
import ErrorState from '../../ui/ErrorState'
import SimplePagination from '../../ui/SimplePagination'
import { TableSkeleton } from '../../ui/Skeleton'

const MERCHANTS_PAGE_SIZE = 30

const ROLLOUT_OPTIONS: Array<{ value: CsRolloutMode; label: string }> = [
  { value: 'off', label: '关闭 (off)' },
  { value: 'pilot', label: '仅试点商家 (pilot)' },
  { value: 'all', label: '全量开放 (all)' },
]

export default function CsRolloutAndCircuitsTab({ canManage }: { canManage: boolean }) {
  const showToast = useAppStore((s) => s.showToast)
  const [rollout, setRollout] = useState<AdminCsRolloutStatus | null>(null)
  const [preSalesMode, setPreSalesMode] = useState<CsRolloutMode>('off')
  const [trialMode, setTrialMode] = useState<CsRolloutMode>('off')
  const [paidMode, setPaidMode] = useState<CsRolloutMode>('off')
  const [savingRollout, setSavingRollout] = useState(false)

  const [merchants, setMerchants] = useState<AdminCsMerchantRow[]>([])
  const [merchantPage, setMerchantPage] = useState(1)
  const [merchantTotal, setMerchantTotal] = useState(0)
  const [merchantSearch, setMerchantSearch] = useState('')
  const [pilotFilter, setPilotFilter] = useState<'' | 'true' | 'false'>('')
  const [pilotBusyId, setPilotBusyId] = useState<number | null>(null)

  const [circuits, setCircuits] = useState<AdminCsCircuitState[]>([])
  const [resetTarget, setResetTarget] = useState<AdminCsCircuitState | null>(null)
  const [resetReason, setResetReason] = useState('')
  const [resetBusy, setResetBusy] = useState(false)
  const [resetError, setResetError] = useState<string | null>(null)

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const reqSeqRef = useRef(0)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      reqSeqRef.current += 1
    }
  }, [])

  const load = useCallback(async () => {
    const seq = ++reqSeqRef.current
    setLoading(true)
    setError(null)
    try {
      const [r, m, c] = await Promise.all([
        getAdminCsRollout(),
        listAdminCsMerchants({
          page: merchantPage,
          pageSize: MERCHANTS_PAGE_SIZE,
          ...(pilotFilter ? { pilot: pilotFilter } : {}),
          ...(merchantSearch.trim() ? { search: merchantSearch.trim() } : {}),
        }),
        listAdminCsCircuitStates(),
      ])
      if (!mountedRef.current || seq !== reqSeqRef.current) return
      setRollout(r)
      setPreSalesMode(r.csPreSalesMode)
      setTrialMode(r.csTrialMode)
      setPaidMode(r.csPaidPurchaseMode)
      setMerchants(m.items)
      setMerchantTotal(m.total)
      setCircuits(c)
    } catch (err) {
      if (!mountedRef.current || seq !== reqSeqRef.current) return
      setError(getApiErrorMessage(err, '付费客服开放开关与熔断状态加载失败'))
    } finally {
      if (mountedRef.current && seq === reqSeqRef.current) setLoading(false)
    }
  }, [pilotFilter, merchantSearch, merchantPage])

  const latestLoadRef = useRef(load)
  latestLoadRef.current = load

  useEffect(() => {
    void load()
    return () => { reqSeqRef.current += 1 }
  }, [load])

  async function saveRollout() {
    if (!canManage || savingRollout) return
    setSavingRollout(true)
    try {
      const updated = await updateAdminCsRollout({
        csPreSalesMode: preSalesMode,
        csTrialMode: trialMode,
        csPaidPurchaseMode: paidMode,
      })
      setRollout(updated)
      setPreSalesMode(updated.csPreSalesMode)
      setTrialMode(updated.csTrialMode)
      setPaidMode(updated.csPaidPurchaseMode)
      showToast('开放模式开关已保存', 'success')
    } catch (err) {
      showToast(getApiErrorMessage(err, '保存开放开关失败'), 'error')
    } finally {
      setSavingRollout(false)
    }
  }

  async function togglePilot(row: AdminCsMerchantRow) {
    if (!canManage || pilotBusyId !== null) return
    setPilotBusyId(row.merchantId)
    try {
      await setAdminCsMerchantPilot(row.merchantId, !row.customerServiceAiPilot)
      if (!mountedRef.current) return
      showToast(
        !row.customerServiceAiPilot
          ? `已将「${row.shopName}」加入试点白名单`
          : `已将「${row.shopName}」移出试点白名单`,
        'success',
      )
      // P2-R2-02: invoke the latest `load` ref so post-mutation refresh uses CURRENT filters/page,
      // never a stale `load()` closure captured before the user changed search/filter inputs.
      void latestLoadRef.current()
    } catch (err) {
      if (!mountedRef.current) return
      showToast(getApiErrorMessage(err, '更新试点状态失败'), 'error')
    } finally {
      if (mountedRef.current) setPilotBusyId(null)
    }
  }

  async function submitResetCircuit() {
    if (!resetTarget || !canManage || resetBusy) return
    if (resetReason.trim().length < 2) {
      setResetError('请填写清晰的复位审计原因（至少 2 个字）')
      return
    }
    const targetScope = resetTarget.scope
    setResetBusy(true)
    setResetError(null)
    try {
      await resetAdminCsCircuitState(targetScope, resetReason.trim())
      if (!mountedRef.current) return
      showToast(`熔断作用域 ${targetScope} 已复位`, 'success')
      setResetTarget(null)
      setResetReason('')
      void latestLoadRef.current()
    } catch (err) {
      if (!mountedRef.current) return
      setResetError(getApiErrorMessage(err, '复位失败（该操作需已完成管理员 MFA 验证）'))
    } finally {
      if (mountedRef.current) setResetBusy(false)
    }
  }

  if (loading && !rollout) return <TableSkeleton rows={5} />
  if (error && !rollout) {
    return <ErrorState title="付费客服状态加载失败" description={error} onRetry={() => void load()} />
  }

  return (
    <div className="space-y-6" data-testid="admin-cs-rollout-tab">
      {/* 1. Rollout Switches + Read-only AI Runtime Snapshot */}
      {rollout && (
        <section className="rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-semibold text-sm text-[var(--color-text)]">三态商业开放开关</h3>
              <p className="text-xs text-[var(--color-text-muted)] mt-0.5">
                三项受保护开关仅可在此面板联动修改；通用系统配置页不可修改。付费购买范围不可宽于售前开放范围。
              </p>
            </div>
            <button type="button" className="btn-secondary btn-sm inline-flex items-center gap-1" onClick={() => void load()}>
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />刷新
            </button>
          </div>

          {rollout.aiOutboundHardDisabled && (
            <div
              role="alert"
              className="rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_35%,transparent)] bg-[var(--color-danger-bg)] px-3 py-2 text-xs text-[var(--color-danger-text)] flex items-center gap-2"
            >
              <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>当前 API 实例（role={rollout.processRole}）已硬关闭 AI 外呼（AI_OUTBOUND_HARD_DISABLED=true）。</span>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-sm">
            <div>
              <label htmlFor="admin-cs-presales-mode" className="block text-xs font-semibold mb-1">售前客服开放模式 (csPreSalesMode)</label>
              <select
                id="admin-cs-presales-mode"
                className="input w-full"
                value={preSalesMode}
                disabled={!canManage || savingRollout}
                onChange={(e) => setPreSalesMode(e.target.value as CsRolloutMode)}
              >
                {ROLLOUT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="admin-cs-trial-mode" className="block text-xs font-semibold mb-1">免费试用开放模式 (csTrialMode)</label>
              <select
                id="admin-cs-trial-mode"
                className="input w-full"
                value={trialMode}
                disabled={!canManage || savingRollout}
                onChange={(e) => setTrialMode(e.target.value as CsRolloutMode)}
              >
                {ROLLOUT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="admin-cs-paid-mode" className="block text-xs font-semibold mb-1">付费购买开放模式 (csPaidPurchaseMode)</label>
              <select
                id="admin-cs-paid-mode"
                className="input w-full"
                value={paidMode}
                disabled={!canManage || savingRollout}
                onChange={(e) => setPaidMode(e.target.value as CsRolloutMode)}
              >
                {ROLLOUT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--color-border)] pt-3 text-xs text-[var(--color-text-muted)]">
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              <span>AI 总开关：{rollout.aiRuntime.enabled ? '开启' : '关闭'}</span>
              <span>客服 AI：{rollout.aiRuntime.customerServiceAiEnabled ? '开启' : '关闭'}（范围：{rollout.aiRuntime.customerServiceAiAudience}，推理：{rollout.aiRuntime.customerServiceAiReasoningMode}）</span>
              <span>密钥：{rollout.aiRuntime.apiKeyConfigured ? (rollout.aiRuntime.credentialError ? '解密异常' : '已配置') : '未配置'}</span>
              <span>进程角色：{rollout.processRole}</span>
            </div>
            {canManage && (
              <button
                type="button"
                className="btn-primary btn-sm inline-flex items-center gap-1"
                disabled={savingRollout}
                data-testid="admin-cs-save-rollout"
                onClick={() => void saveRollout()}
              >
                <Save className="w-3.5 h-3.5" aria-hidden="true" />
                {savingRollout ? '保存中…' : '保存开放开关'}
              </button>
            )}
          </div>
        </section>
      )}

      {/* 2. Three-Scope Circuit Breakers + MFA Reset */}
      <section className="space-y-3">
        <h3 className="font-semibold text-sm text-[var(--color-text)] flex items-center gap-1.5">
          <ShieldAlert className="w-4 h-4 text-[var(--color-primary)]" aria-hidden="true" />
          三类熔断器状态（全局 / 供应商 / 商家异常消耗）
        </h3>
        {circuits.length === 0 ? (
          <EmptyState icon={ShieldAlert} title="当前无熔断器记录（全部正常闭合）" compact />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[44rem] text-xs sm:text-sm" data-testid="admin-cs-circuits-table">
              <thead>
                <tr className="text-left text-xs text-[var(--color-text-muted)] border-b border-[var(--color-border)]">
                  <th className="py-2 pr-3 font-medium">作用域 (scope)</th>
                  <th className="py-2 pr-3 font-medium">状态</th>
                  <th className="py-2 pr-3 font-medium">失败 / 总数 / 连续</th>
                  <th className="py-2 pr-3 font-medium">冷却截止 / 最近错误</th>
                  <th className="py-2 pr-3 font-medium">更新时间</th>
                  {canManage && <th className="py-2 font-medium text-right">操作</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--color-border)]">
                {circuits.map((c) => (
                  <tr key={c.scope}>
                    <td className="py-2 pr-3 font-mono text-xs">{c.scope}</td>
                    <td className="py-2 pr-3">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                          c.state === 'open'
                            ? 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)]'
                            : c.state === 'half_open'
                              ? 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)]'
                              : 'bg-[var(--color-success-bg)] text-[var(--color-success-text)]'
                        }`}
                      >
                        {c.state}
                      </span>
                    </td>
                    <td className="py-2 pr-3 tabular-nums">{c.windowFailures} / {c.windowTotal} / {c.consecutiveFailures}</td>
                    <td className="py-2 pr-3 text-xs text-[var(--color-text-muted)]">
                      {c.openedUntil ? formatDateTime(c.openedUntil) : '—'}
                      {c.lastErrorCode ? ` · ${c.lastErrorCode}` : ''}
                    </td>
                    <td className="py-2 pr-3 text-xs text-[var(--color-text-muted)] whitespace-nowrap">{formatDateTime(c.updatedAt)}</td>
                    {canManage && (
                      <td className="py-2 text-right">
                        <button
                          type="button"
                          className="btn-secondary btn-sm inline-flex items-center gap-1"
                          disabled={c.state === 'closed'}
                          data-testid={`admin-cs-reset-circuit-${c.scope}`}
                          onClick={() => {
                            setResetTarget(c)
                            setResetReason('')
                            setResetError(null)
                          }}
                        >
                          <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />人工复位
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 3. Pilot Merchants Whitelist */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold text-sm text-[var(--color-text)] flex items-center gap-1.5">
            <Store className="w-4 h-4 text-[var(--color-primary)]" aria-hidden="true" />
            试点商家白名单与配置概览
          </h3>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <select
              aria-label="试点筛选"
              className="input w-auto"
              value={pilotFilter}
              onChange={(e) => {
                setPilotFilter(e.target.value as typeof pilotFilter)
                setMerchantPage(1)
              }}
            >
              <option value="">全部商家</option>
              <option value="true">仅试点商家</option>
              <option value="false">非试点商家</option>
            </select>
            <input
              className="input w-48"
              placeholder="搜索店铺名称"
              value={merchantSearch}
              onChange={(e) => {
                setMerchantSearch(e.target.value)
                setMerchantPage(1)
              }}
            />
          </div>
        </div>
        {merchants.length === 0 ? (
          <EmptyState icon={Store} title="没有匹配的商家" compact />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[44rem] text-xs sm:text-sm">
              <thead>
                <tr className="text-left text-xs text-[var(--color-text-muted)] border-b border-[var(--color-border)]">
                  <th className="py-2 pr-3 font-medium">商家</th>
                  <th className="py-2 pr-3 font-medium">服务权益</th>
                  <th className="py-2 pr-3 font-medium">频道与知识库</th>
                  <th className="py-2 pr-3 font-medium">试点白名单</th>
                  {canManage && <th className="py-2 font-medium text-right">操作</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--color-border)]">
                {merchants.map((m) => (
                  <tr key={m.merchantId}>
                    <td className="py-2.5 pr-3">
                      <div className="font-semibold text-[var(--color-text)]">{m.shopName}</div>
                      <div className="text-xs text-[var(--color-text-muted)]">#{m.merchantId} · {m.status}</div>
                    </td>
                    <td className="py-2.5 pr-3 text-xs">
                      {m.activeService
                        ? `${m.activeService.logicalStatus} · ${m.activeService.planType ?? '—'} · 剩 ${m.activeService.remainingReplies} 次`
                        : '未开通'}
                    </td>
                    <td className="py-2.5 pr-3 text-xs text-[var(--color-text-muted)]">
                      {m.config
                        ? `售前:${m.config.preSalesEnabled ? '开' : '关'} / AI:${m.config.aiPaused ? '暂停' : `${m.config.preSalesAiEnabled ? '前开' : '前关'}/${m.config.afterSalesAiEnabled ? '后开' : '后关'}`} / 版本:${m.config.activeKnowledgeVersionId ?? '无'}`
                        : '未初始化'}
                    </td>
                    <td className="py-2.5 pr-3">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                          m.customerServiceAiPilot
                            ? 'bg-[var(--color-primary-tint)] text-[var(--color-primary)]'
                            : 'bg-[var(--color-image-placeholder)] text-[var(--color-text-muted)]'
                        }`}
                      >
                        {m.customerServiceAiPilot ? '试点中' : '未加入'}
                      </span>
                    </td>
                    {canManage && (
                      <td className="py-2.5 text-right">
                        <button
                          type="button"
                          className="btn-secondary btn-sm"
                          disabled={pilotBusyId === m.merchantId}
                          data-testid={`admin-cs-pilot-toggle-${m.merchantId}`}
                          onClick={() => void togglePilot(m)}
                        >
                          {m.customerServiceAiPilot ? '移出试点' : '加入试点'}
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <SimplePagination
          page={merchantPage}
          pageSize={MERCHANTS_PAGE_SIZE}
          total={merchantTotal}
          disabled={loading}
          onPageChange={setMerchantPage}
          testIdPrefix="admin-cs-merchants"
        />
      </section>

      <Dialog open={resetTarget !== null} onOpenChange={(open) => { if (!open && !resetBusy) setResetTarget(null) }}>
        <DialogContent className="max-w-md" hideClose={resetBusy}>
          <DialogTitle>人工复位熔断器（{resetTarget?.scope}）</DialogTitle>
          <DialogDescription>
            该操作要求管理员已完成 MFA 验证，并会写入审计日志。复位前请确认上游异常或商家异常消耗原因已排查。
          </DialogDescription>
          <div className="mt-4 space-y-3 text-sm">
            <div>
              <label className="block text-xs font-semibold mb-1">复位原因与排查结论 *</label>
              <textarea
                className="input w-full min-h-[76px]"
                placeholder="例如：已确认上游服务恢复稳定且误触发窗口已过"
                value={resetReason}
                maxLength={500}
                onChange={(e) => setResetReason(e.target.value)}
              />
            </div>
            {resetError && <p className="text-xs text-[var(--color-danger)]" role="alert">{resetError}</p>}
          </div>
          <div className="flex justify-end gap-2 mt-5">
            <button type="button" className="btn-secondary btn-sm" disabled={resetBusy} onClick={() => setResetTarget(null)}>取消</button>
            <button type="button" className="btn-primary btn-sm" disabled={resetBusy} onClick={() => void submitResetCircuit()}>
              {resetBusy ? '复位中…' : '确认复位'}
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
