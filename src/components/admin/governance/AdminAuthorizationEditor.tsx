import { useCallback, useEffect, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { getAdminAuthorization, updateAdminAuthorization } from '../../../api/governance'
import { MANAGED_ADMIN_LEGACY_GRANTS, notifyAdminCapabilitiesChanged } from '../../../stores/adminCapabilities'
import { useAppStore } from '../../../stores/appStore'
import { useAuthStore } from '../../../stores/authStore'
import { getAuthSessionScopeKey } from '../../../auth/sessionContext'
import type { AdminPermission, AdminTier, GVAuthorization } from '../../../types/governance'
import { IntentKey, classifyGovernanceError, formatDateTime, type GovernanceFailure } from '../../../utils/governance'
import { ConflictNotice, ForbiddenNotice, Notice } from './GovernanceKit'

const PERMISSION_GROUPS: Array<{ title: string; items: Array<[AdminPermission, string]> }> = [
  { title: '用户与积分', items: [['users.read', '查看用户'], ['users.ban', '封禁/解封'], ['users.network.read', '查看完整登录网络信息'], ['points.read', '查看积分'], ['points.adjust', '调整积分']] },
  { title: '商家与商品', items: [['merchants.read', '查看商家'], ['merchants.review', '审核入驻'], ['merchants.suspend', '停用/恢复商家'], ['catalog.read', '查看商品'], ['catalog.write', '编辑商品'], ['inventory.manage', '库存治理']] },
  { title: '订单与结算', items: [['orders.read', '查看订单'], ['orders.delivery.read', '查看交付内容'], ['orders.resolve', '裁决订单'], ['orders.after_sales.execute', '执行售后'], ['settlements.read', '查看结算'], ['settlements.execute', '执行结算']] },
  { title: '支付', items: [['payments.read', '查看支付'], ['payments.refunds.review', '审核退款'], ['payments.disputes.resolve', '处理争议'], ['wallet.integrity.read', '资金巡检']] },
  { title: '审计与导出', items: [['audit.read', '查看审计'], ['audit.details.read', '审计详情与安全事件'], ['exports.create', '创建导出']] },
  { title: '运营内容', items: [['marketing.read', '查看营销'], ['marketing.write', '编辑营销'], ['announcements.read', '查看公告'], ['announcements.write', '编辑公告'], ['videos.read', '查看视频'], ['videos.manage', '审核视频'], ['support.read', '查看工单'], ['support.handle', '处理工单']] },
  { title: '系统', items: [['settings.manage', '系统配置'], ['files.manage', '文件治理'], ['backups.manage', '备份恢复'], ['ai.manage', 'AI 设置'], ['admin.permissions.manage', '管理后台权限']] },
]

const ALL_PERMISSIONS = PERMISSION_GROUPS.flatMap((group) => group.items.map(([permission]) => permission))
const LABELS = new Map(PERMISSION_GROUPS.flatMap((group) => group.items))
const MANAGED_ACTION_LABELS = {
  'settlements.preview': '结算预估',
  'payments.providers.configure': '支付商户配置',
  'backups.status.read': '备份任务状态',
  'backups.archive.export': '创建及下载备份',
  'backups.restore': '恢复空实例',
} as const
const HIGH_IMPACT = new Set<AdminPermission>([
  'admin.permissions.manage', 'backups.manage', 'settlements.execute', 'settings.manage',
  'points.adjust', 'payments.refunds.review', 'payments.disputes.resolve', 'exports.create',
  'orders.delivery.read', 'orders.after_sales.execute', 'users.network.read',
])

/** super-only editor for another admin's tier and permission set. */
export default function AdminAuthorizationEditor({ userId }: { userId: number }) {
  const scope = useAuthStore(getAuthSessionScopeKey)
  return <AuthorizationEditor key={JSON.stringify([scope, userId])} userId={userId} scope={scope} />
}

function AuthorizationEditor({ userId, scope }: { userId: number; scope: string | null }) {
  const showToast = useAppStore((s) => s.showToast)
  const [current, setCurrent] = useState<GVAuthorization | null>(null)
  const [tier, setTier] = useState<AdminTier>('operator')
  const [selected, setSelected] = useState<Set<AdminPermission>>(new Set())
  const [reason, setReason] = useState('')
  const [loading, setLoading] = useState(true)
  const [forbidden, setForbidden] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<GovernanceFailure | null>(null)
  const [reviewed, setReviewed] = useState<string | null>(null)
  const intentKey = useRef(new IntentKey())
  const active = useRef(false)

  const load = useCallback((signal?: AbortSignal) => {
    setLoading(true)
    setLoadError(null)
    getAdminAuthorization(userId, signal)
      .then((auth) => {
        if (signal?.aborted) return
        setCurrent(auth)
        setTier(auth.tier)
        setSelected(new Set(auth.permissions))
      })
      .catch((err) => {
        if (signal?.aborted) return
        const f = classifyGovernanceError(err, '读取后台权限失败')
        if (f.kind === 'forbidden') setForbidden(true)
        else setLoadError(f.message)
      })
      .finally(() => { if (!signal?.aborted) setLoading(false) })
  }, [userId])

  useEffect(() => {
    const controller = new AbortController()
    active.current = true
    load(controller.signal)
    return () => {
      active.current = false
      controller.abort()
    }
  }, [load])

  if (forbidden) return <ForbiddenNotice what="后台权限" />
  if (loading && !current) return <div className="flex items-center gap-2 text-xs text-[var(--color-text-muted)]"><Loader2 className="h-3.5 w-3.5 animate-spin" />读取中…</div>
  if (loadError || !current) return <Notice tone="danger" role="alert" title="读取后台权限失败">{loadError}</Notice>

  const permissions = tier === 'super' ? [] : [...selected].sort()
  const effective = tier === 'super' ? [...ALL_PERMISSIONS].sort() : permissions
  const before = new Set(current.permissions)
  const after = new Set(effective)
  const added = effective.filter((permission) => !before.has(permission))
  const removed = Array.from(before).filter((permission) => !after.has(permission)).sort()
  const dirty = tier !== current.tier || added.length > 0 || removed.length > 0
  const reviewKey = JSON.stringify([userId, current.version, tier, effective])
  const previewed = reviewed === reviewKey
  const highImpact = tier !== current.tier || [...added, ...removed].some((permission) => HIGH_IMPACT.has(permission))
  const managedChanges = (Object.keys(MANAGED_ADMIN_LEGACY_GRANTS) as Array<keyof typeof MANAGED_ADMIN_LEGACY_GRANTS>)
    .filter(capability => before.has(MANAGED_ADMIN_LEGACY_GRANTS[capability]) !== after.has(MANAGED_ADMIN_LEGACY_GRANTS[capability]))
    .map(capability => `${MANAGED_ACTION_LABELS[capability]}：${after.has(MANAGED_ADMIN_LEGACY_GRANTS[capability]) ? '可用' : '移除'}`)
  const stillHere = () => active.current && getAuthSessionScopeKey(useAuthStore.getState()) === scope

  async function save() {
    if (!current || !dirty || !previewed || !reason.trim() || saving || !stillHere()) return
    const input = { tier, expectedVersion: current.version, permissions, reason: reason.trim() }
    const key = intentKey.current.for({ userId, ...input })
    setSaving(true)
    setFailure(null)
    try {
      const next = await updateAdminAuthorization(userId, input, key)
      if (!stillHere()) return
      intentKey.current.reset()
      setReviewed(null)
      setCurrent(next)
      setTier(next.tier)
      setSelected(new Set(next.permissions))
      setReason('')
      notifyAdminCapabilitiesChanged()
      showToast('后台权限已更新')
    } catch (err) {
      if (!stillHere()) return
      setReviewed(null)
      const f = classifyGovernanceError(err, '保存后台权限失败')
      if (f.kind !== 'unconfirmed') intentKey.current.reset()
      setFailure(f)
      if (f.kind === 'conflict' || f.kind === 'unconfirmed') load()
    } finally {
      if (stillHere()) setSaving(false)
    }
  }

  const toggle = (p: AdminPermission) => setSelected((prev) => {
    const next = new Set(prev)
    if (next.has(p)) next.delete(p)
    else next.add(p)
    return next
  })

  return (
    <div className="space-y-4" data-testid="admin-authorization-editor">
      {failure?.kind === 'conflict' && <ConflictNotice message={failure.message} />}
      {failure && failure.kind !== 'conflict' && (
        <Notice tone={failure.kind === 'unconfirmed' ? 'warning' : 'danger'} role="alert" title="保存未确认">{failure.message}</Notice>
      )}
      <div role="radiogroup" aria-label="管理员级别" className="grid grid-cols-2 gap-2">
        {(['operator', 'super'] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="radio"
            aria-checked={tier === t}
            disabled={saving}
            onClick={() => setTier(t)}
            className={`rounded-xl border p-3 text-left cursor-pointer transition-colors ${tier === t ? 'border-[var(--color-primary)] bg-[var(--color-primary-tint)]' : 'border-[var(--color-border)] hover:bg-[var(--color-background)]'}`}
          >
            <div className="text-sm font-bold">{t === 'super' ? '超级管理员' : '运营管理员'}</div>
            <div className="mt-0.5 text-[11px] text-[var(--color-text-muted)]">{t === 'super' ? '拥有全部权限，可管理其他管理员' : '仅拥有下方勾选的权限'}</div>
          </button>
        ))}
      </div>
      {tier === 'operator' && (
        <div className="space-y-3">
          {PERMISSION_GROUPS.map((g) => (
            <fieldset key={g.title}>
              <legend className="mb-1.5 text-[11px] font-bold text-[var(--color-text-muted)]">{g.title}</legend>
              <div className="flex flex-wrap gap-1.5">
                {g.items.map(([p, label]) => (
                  <label
                    key={p}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs cursor-pointer transition-colors ${selected.has(p) ? 'border-[var(--color-primary)] bg-[var(--color-primary-tint)] text-[var(--color-primary)]' : 'border-[var(--color-border)] text-[var(--color-text-muted)]'}`}
                  >
                    <input type="checkbox" className="accent-[var(--color-primary)]" checked={selected.has(p)} disabled={saving} onChange={() => toggle(p)} />
                    {label}
                  </label>
                ))}
              </div>
            </fieldset>
          ))}
        </div>
      )}
      {dirty && (
        <section className="rounded-xl border border-[var(--color-border)] p-3 space-y-2 text-xs" aria-label="授权差异预演">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-semibold">授权差异预演</p>
            <button type="button" className="btn-secondary px-3 py-1.5" disabled={saving || previewed} onClick={() => setReviewed(reviewKey)}>
              {previewed ? '已核对当前差异' : '核对后再保存'}
            </button>
          </div>
          <p>新增：{added.map((p) => LABELS.get(p) ?? p).join('、') || '无'}</p>
          <p>移除：{removed.map((p) => LABELS.get(p) ?? p).join('、') || '无'}</p>
          {tier !== current.tier && <p>管理员级别将变更为{tier === 'super' ? '超级管理员（全部权限）' : '运营管理员（仅所选权限）'}。</p>}
          {highImpact && <p className="text-[var(--color-warning)]">涉及高影响权限：系统配置同时承载支付配置和佣金；备份权限同时承载导出及恢复，尚未拆分。</p>}
          {managedChanges.length > 0 && <p>兼容动作影响（不可单独授予）：{managedChanges.join('；')}</p>}
          <p className="text-[var(--color-text-muted)]">预演只显示草稿，不会保存或分配权限。</p>
        </section>
      )}
      <div>
        <label htmlFor="authorization-reason" className="mb-1.5 block text-xs font-semibold">变更理由 <span className="text-[var(--color-danger)]">*</span></label>
        <input id="authorization-reason" className="input py-2 text-sm" maxLength={1000} value={reason} disabled={saving} onChange={(e) => setReason(e.target.value)} placeholder="例如：调岗为客服，只保留用户与订单查看" />
      </div>
      <div className="flex items-center justify-between gap-3">
        <span className="text-[11px] text-[var(--color-text-muted)]">v{current.version} · 更新于 {formatDateTime(current.updatedAt)}</span>
        <button type="button" className="btn-primary px-5 py-2" disabled={!dirty || !previewed || !reason.trim() || saving} onClick={() => void save()}>
          {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}保存权限
        </button>
      </div>
    </div>
  )
}
