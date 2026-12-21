import { useCallback, useEffect, useRef, useState } from 'react'
import { Edit3, Plus, Power, PowerOff, RefreshCw } from 'lucide-react'
import {
  activateAdminCsPlan,
  createAdminCsPlan,
  deactivateAdminCsPlan,
  listAdminCsPlans,
  updateAdminCsPlan,
  type CsPlan,
  type CsPlanStatus,
  type CsPlanType,
} from '../../../api/customerService'
import { getApiErrorMessage } from '../../../api/error'
import { useAppStore } from '../../../stores/appStore'
import { formatDateTime } from '../../../utils/datetime'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../ui/Dialog'
import EmptyState from '../../ui/EmptyState'
import ErrorState from '../../ui/ErrorState'
import { TableSkeleton } from '../../ui/Skeleton'

export default function CsPlansTab({ canManage }: { canManage: boolean }) {
  const showToast = useAppStore((s) => s.showToast)
  const [plans, setPlans] = useState<CsPlan[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [statusFilter, setStatusFilter] = useState<'' | CsPlanStatus>('')
  const [typeFilter, setTypeFilter] = useState<'' | CsPlanType>('')
  const [busyId, setBusyId] = useState<number | null>(null)

  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<CsPlan | null>(null)
  const [code, setCode] = useState('')
  const [label, setLabel] = useState('')
  const [planType, setPlanType] = useState<CsPlanType>('paid')
  const [durationDays, setDurationDays] = useState(30)
  const [includedReplies, setIncludedReplies] = useState(300)
  const [pricePoints, setPricePoints] = useState(100)
  const [sortOrder, setSortOrder] = useState(10)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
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
      const items = await listAdminCsPlans({
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(typeFilter ? { planType: typeFilter } : {}),
      })
      if (!mountedRef.current || seq !== reqSeqRef.current) return
      setPlans(items)
    } catch (err) {
      if (!mountedRef.current || seq !== reqSeqRef.current) return
      setError(getApiErrorMessage(err, '套餐列表加载失败'))
    } finally {
      if (mountedRef.current && seq === reqSeqRef.current) setLoading(false)
    }
  }, [statusFilter, typeFilter])

  const latestLoadRef = useRef(load)
  latestLoadRef.current = load

  useEffect(() => {
    void load()
    return () => { reqSeqRef.current += 1 }
  }, [load])

  function openCreate() {
    setEditing(null)
    setCode('')
    setLabel('')
    setPlanType('paid')
    setDurationDays(30)
    setIncludedReplies(300)
    setPricePoints(100)
    setSortOrder(10)
    setFormError(null)
    setDialogOpen(true)
  }

  function openEdit(plan: CsPlan) {
    setEditing(plan)
    setCode(plan.code)
    setLabel(plan.label)
    setPlanType(plan.planType)
    setDurationDays(plan.durationDays)
    setIncludedReplies(plan.includedReplies)
    setPricePoints(plan.pricePoints)
    setSortOrder(plan.sortOrder)
    setFormError(null)
    setDialogOpen(true)
  }

  async function savePlan() {
    if (saving || !canManage) return
    setFormError(null)
    const trimmedLabel = label.trim()
    if (!trimmedLabel) {
      setFormError('请填写套餐名称')
      return
    }
    if (!editing && !code.trim()) {
      setFormError('请填写套餐代码')
      return
    }
    setSaving(true)
    try {
      if (editing) {
        await updateAdminCsPlan(editing.id, {
          expectedVersion: editing.version,
          label: trimmedLabel,
          durationDays,
          includedReplies,
          pricePoints: editing.planType === 'trial' ? 0 : pricePoints,
          sortOrder,
        })
        showToast('套餐已更新（版本号递增，不影响历史订单快照）', 'success')
      } else {
        await createAdminCsPlan({
          code: code.trim(),
          label: trimmedLabel,
          planType,
          durationDays,
          includedReplies,
          pricePoints: planType === 'trial' ? 0 : pricePoints,
          sortOrder,
          status: 'inactive',
        })
        showToast('套餐已创建（默认停用，确认无误后请启用）', 'success')
      }
      if (!mountedRef.current) return
      setDialogOpen(false)
      void latestLoadRef.current()
    } catch (err) {
      if (!mountedRef.current) return
      setFormError(getApiErrorMessage(err, '保存套餐失败'))
    } finally {
      if (mountedRef.current) setSaving(false)
    }
  }

  async function toggleStatus(plan: CsPlan) {
    if (!canManage || busyId !== null) return
    setBusyId(plan.id)
    try {
      if (plan.status === 'active') {
        await deactivateAdminCsPlan(plan.id)
        if (!mountedRef.current) return
        showToast(`套餐「${plan.label}」已停用`, 'success')
      } else {
        await activateAdminCsPlan(plan.id)
        if (!mountedRef.current) return
        showToast(`套餐「${plan.label}」已启用`, 'success')
      }
      void latestLoadRef.current()
    } catch (err) {
      if (!mountedRef.current) return
      showToast(getApiErrorMessage(err, '切换套餐状态失败'), 'error')
    } finally {
      if (mountedRef.current) setBusyId(null)
    }
  }

  return (
    <div className="space-y-4" data-testid="admin-cs-plans-tab">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <select
            aria-label="套餐状态筛选"
            className="input w-auto"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
          >
            <option value="">全部状态</option>
            <option value="active">已启用</option>
            <option value="inactive">已停用</option>
          </select>
          <select
            aria-label="套餐类型筛选"
            className="input w-auto"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as typeof typeFilter)}
          >
            <option value="">全部类型</option>
            <option value="trial">试用</option>
            <option value="paid">付费</option>
          </select>
        </div>
        <div className="flex items-center gap-2">
          {canManage && (
            <button type="button" className="btn-primary btn-sm inline-flex items-center gap-1" onClick={openCreate} data-testid="admin-cs-plan-create">
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />新建套餐
            </button>
          )}
          <button type="button" className="btn-secondary btn-sm inline-flex items-center gap-1" onClick={() => void load()}>
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />刷新
          </button>
        </div>
      </div>

      {error ? (
        <ErrorState title="套餐列表加载失败" description={error} onRetry={() => void load()} />
      ) : loading ? (
        <TableSkeleton rows={4} />
      ) : plans.length === 0 ? (
        <EmptyState icon={Power} title="暂无套餐配置" compact />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[44rem] text-xs sm:text-sm">
            <thead>
              <tr className="text-left text-xs text-[var(--color-text-muted)] border-b border-[var(--color-border)]">
                <th className="py-2 pr-3 font-medium">代码 / 名称</th>
                <th className="py-2 pr-3 font-medium">类型</th>
                <th className="py-2 pr-3 font-medium">周期 / 额度 / 价格</th>
                <th className="py-2 pr-3 font-medium">版本 / 状态</th>
                <th className="py-2 pr-3 font-medium">更新时间</th>
                {canManage && <th className="py-2 font-medium text-right">操作</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--color-border)]">
              {plans.map((p) => (
                <tr key={p.id}>
                  <td className="py-2.5 pr-3">
                    <div className="font-semibold text-[var(--color-text)]">{p.label}</div>
                    <div className="text-xs font-mono text-[var(--color-text-muted)]">{p.code} · 排序 {p.sortOrder}</div>
                  </td>
                  <td className="py-2.5 pr-3">{p.planType === 'trial' ? '免费试用' : '付费套餐'}</td>
                  <td className="py-2.5 pr-3 tabular-nums">
                    {p.durationDays} 天 · {p.includedReplies} 次 · {p.pricePoints} 积分
                  </td>
                  <td className="py-2.5 pr-3">
                    <span className="font-mono text-xs mr-1.5">v{p.version}</span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                        p.status === 'active'
                          ? 'bg-[var(--color-success-bg)] text-[var(--color-success-text)]'
                          : 'bg-[var(--color-image-placeholder)] text-[var(--color-text-muted)]'
                      }`}
                    >
                      {p.status === 'active' ? '已启用' : '已停用'}
                    </span>
                  </td>
                  <td className="py-2.5 pr-3 text-xs text-[var(--color-text-muted)] whitespace-nowrap">
                    {p.updatedAt ? formatDateTime(p.updatedAt) : '—'}
                  </td>
                  {canManage && (
                    <td className="py-2.5 text-right whitespace-nowrap space-x-1.5">
                      <button
                        type="button"
                        className="btn-secondary btn-sm inline-flex items-center gap-1"
                        onClick={() => openEdit(p)}
                      >
                        <Edit3 className="w-3.5 h-3.5" aria-hidden="true" />编辑
                      </button>
                      <button
                        type="button"
                        className="btn-secondary btn-sm inline-flex items-center gap-1"
                        disabled={busyId === p.id}
                        onClick={() => void toggleStatus(p)}
                      >
                        {p.status === 'active'
                          ? <><PowerOff className="w-3.5 h-3.5" aria-hidden="true" />停用</>
                          : <><Power className="w-3.5 h-3.5" aria-hidden="true" />启用</>}
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Dialog open={dialogOpen} onOpenChange={(open) => { if (!open && !saving) setDialogOpen(false) }}>
        <DialogContent className="max-w-md" hideClose={saving}>
          <DialogTitle>{editing ? `编辑套餐（${editing.code}）` : '新建付费客服套餐'}</DialogTitle>
          <DialogDescription>套餐不可物理删除；修改价格或条款会递增版本号，历史订单快照不受影响。</DialogDescription>
          <div className="mt-4 space-y-3 text-sm">
            {!editing && (
              <>
                <div>
                  <label className="block text-xs font-semibold mb-1">套餐代码 *</label>
                  <input className="input w-full font-mono" value={code} onChange={(e) => setCode(e.target.value)} placeholder="如 starter_30d" />
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1">套餐类型 *</label>
                  <select className="input w-full" value={planType} onChange={(e) => {
                    const t = e.target.value as CsPlanType
                    setPlanType(t)
                    if (t === 'trial') setPricePoints(0)
                  }}>
                    <option value="paid">付费套餐 (paid)</option>
                    <option value="trial">免费试用 (trial)</option>
                  </select>
                </div>
              </>
            )}
            <div>
              <label className="block text-xs font-semibold mb-1">展示名称 *</label>
              <input className="input w-full" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="如 基础版 30 天" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold mb-1">周期（天）</label>
                <input type="number" min={1} max={365} className="input w-full" value={durationDays} onChange={(e) => setDurationDays(Number(e.target.value) || 1)} />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">包含回复数</label>
                <input type="number" min={1} className="input w-full" value={includedReplies} onChange={(e) => setIncludedReplies(Number(e.target.value) || 1)} />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold mb-1">积分价格</label>
                <input
                  type="number"
                  min={planType === 'trial' ? 0 : 1}
                  disabled={planType === 'trial'}
                  className="input w-full"
                  value={planType === 'trial' ? 0 : pricePoints}
                  onChange={(e) => setPricePoints(Number(e.target.value) || 0)}
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">排序权重</label>
                <input type="number" className="input w-full" value={sortOrder} onChange={(e) => setSortOrder(Number(e.target.value) || 0)} />
              </div>
            </div>
            {formError && <p className="text-xs text-[var(--color-danger)]" role="alert">{formError}</p>}
          </div>
          <div className="flex justify-end gap-2 mt-5">
            <button type="button" className="btn-secondary btn-sm" disabled={saving} onClick={() => setDialogOpen(false)}>取消</button>
            <button type="button" className="btn-primary btn-sm" disabled={saving} onClick={() => void savePlan()}>
              {saving ? '保存中…' : '保存套餐'}
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
