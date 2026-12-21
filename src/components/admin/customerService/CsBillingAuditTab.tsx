import { useCallback, useEffect, useRef, useState } from 'react'
import { Coins, Gift, RefreshCw, RotateCcw } from 'lucide-react'
import {
  applyAdminCsOutageCompensation,
  applyAdminCsRefundAdjustment,
  listAdminCsEntitlements,
  listAdminCsOrders,
  listAdminCsQuotaLedger,
  type CsAdjustmentReasonCategory,
  type CsEntitlementSummary,
  type CsPurchaseOrderSummary,
  type CsQuotaLedgerItem,
} from '../../../api/customerService'
import { getApiErrorMessage } from '../../../api/error'
import { useAppStore } from '../../../stores/appStore'
import { formatDateTime } from '../../../utils/datetime'
import { newIdempotencyKey } from '../../../utils/idempotencyKey'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../ui/Dialog'
import EmptyState from '../../ui/EmptyState'
import ErrorState from '../../ui/ErrorState'
import SimplePagination from '../../ui/SimplePagination'
import { TableSkeleton } from '../../ui/Skeleton'

type AuditSubView = 'orders' | 'entitlements' | 'ledger'

const AUDIT_PAGE_SIZE: Record<AuditSubView, number> = {
  orders: 30,
  entitlements: 30,
  ledger: 50,
}

export default function CsBillingAuditTab({ canAdjustBilling }: { canAdjustBilling: boolean }) {
  const showToast = useAppStore((s) => s.showToast)
  const [subView, setSubView] = useState<AuditSubView>('orders')
  const [merchantIdText, setMerchantIdText] = useState('')
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [orders, setOrders] = useState<CsPurchaseOrderSummary[]>([])
  const [entitlements, setEntitlements] = useState<CsEntitlementSummary[]>([])
  const [ledger, setLedger] = useState<CsQuotaLedgerItem[]>([])
  const reqSeqRef = useRef(0)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      reqSeqRef.current += 1
    }
  }, [])

  // Refund adjustment modal state (preserves idempotency key on transient errors)
  const [refundOrder, setRefundOrder] = useState<CsPurchaseOrderSummary | null>(null)
  const [refundPoints, setRefundPoints] = useState(0)
  const [revokeEntitlement, setRevokeEntitlement] = useState(true)
  const [reasonCategory, setReasonCategory] = useState<CsAdjustmentReasonCategory>('merchant_cancel')
  const [refundOutageEventId, setRefundOutageEventId] = useState('')
  const [refundReason, setRefundReason] = useState('')
  const [refundKey, setRefundKey] = useState(() => newIdempotencyKey())
  const [refundBusy, setRefundBusy] = useState(false)
  const [refundErr, setRefundErr] = useState<string | null>(null)

  // Outage compensation modal state (preserves idempotency key on transient errors)
  const [compOrder, setCompOrder] = useState<CsPurchaseOrderSummary | null>(null)
  const [compOutageEventId, setCompOutageEventId] = useState('')
  const [bonusDays, setBonusDays] = useState(3)
  const [bonusReplies, setBonusReplies] = useState(50)
  const [compReason, setCompReason] = useState('')
  const [compKey, setCompKey] = useState(() => newIdempotencyKey())
  const [compBusy, setCompBusy] = useState(false)
  const [compErr, setCompErr] = useState<string | null>(null)

  const parsedMerchantId = /^\d+$/.test(merchantIdText.trim()) ? Number(merchantIdText.trim()) : undefined
  const pageSize = AUDIT_PAGE_SIZE[subView]

  const load = useCallback(async () => {
    const seq = ++reqSeqRef.current
    setLoading(true)
    setError(null)
    try {
      if (subView === 'orders') {
        const res = await listAdminCsOrders({ page, pageSize: AUDIT_PAGE_SIZE.orders, merchantId: parsedMerchantId })
        if (!mountedRef.current || seq !== reqSeqRef.current) return
        setOrders(res.items)
        setTotal(res.total)
      } else if (subView === 'entitlements') {
        const res = await listAdminCsEntitlements({ page, pageSize: AUDIT_PAGE_SIZE.entitlements, merchantId: parsedMerchantId })
        if (!mountedRef.current || seq !== reqSeqRef.current) return
        setEntitlements(res.items)
        setTotal(res.total)
      } else {
        const res = await listAdminCsQuotaLedger({ page, pageSize: AUDIT_PAGE_SIZE.ledger, merchantId: parsedMerchantId })
        if (!mountedRef.current || seq !== reqSeqRef.current) return
        setLedger(res.items)
        setTotal(res.total)
      }
    } catch (err) {
      if (!mountedRef.current || seq !== reqSeqRef.current) return
      setError(getApiErrorMessage(err, '审计记录加载失败'))
    } finally {
      if (mountedRef.current && seq === reqSeqRef.current) setLoading(false)
    }
  }, [subView, parsedMerchantId, page])

  const latestLoadRef = useRef(load)
  latestLoadRef.current = load

  useEffect(() => {
    void load()
    return () => { reqSeqRef.current += 1 }
  }, [load])

  function openRefundDialog(order: CsPurchaseOrderSummary) {
    setRefundOrder(order)
    setRefundPoints(Math.max(0, order.chargedPoints - order.refundedPoints))
    setRevokeEntitlement(true)
    setReasonCategory('merchant_cancel')
    setRefundOutageEventId('')
    setRefundReason('')
    setRefundKey(newIdempotencyKey())
    setRefundErr(null)
  }

  function openCompDialog(order: CsPurchaseOrderSummary) {
    setCompOrder(order)
    setCompOutageEventId('')
    setBonusDays(3)
    setBonusReplies(50)
    setCompReason('')
    setCompKey(newIdempotencyKey())
    setCompErr(null)
  }

  async function submitRefund() {
    if (!refundOrder || refundBusy || !canAdjustBilling) return
    if (!refundReason.trim()) {
      setRefundErr('请填写审计原因说明')
      return
    }
    if (reasonCategory === 'outage_refund' && !refundOutageEventId.trim()) {
      setRefundErr('停服退款必须填写停服事件编号（outageEventId），与停服补偿互斥')
      return
    }
    const targetOrderNo = refundOrder.orderNo
    setRefundBusy(true)
    setRefundErr(null)
    try {
      await applyAdminCsRefundAdjustment(
        targetOrderNo,
        {
          refundPoints,
          revokeEntitlement,
          reasonCategory,
          reason: refundReason.trim(),
          // P2-R2-03: strictly emit `outageEventId` ONLY when `reasonCategory === 'outage_refund'`.
          ...(reasonCategory === 'outage_refund' && refundOutageEventId.trim()
            ? { outageEventId: refundOutageEventId.trim() }
            : {}),
        },
        refundKey,
      )
      if (!mountedRef.current) return
      showToast('退款调整已执行', 'success')
      setRefundOrder(null)
      void latestLoadRef.current()
    } catch (err) {
      if (!mountedRef.current) return
      setRefundErr(getApiErrorMessage(err, '退款调整失败（可直接重试，同一幂等键不会重复退款）'))
    } finally {
      if (mountedRef.current) setRefundBusy(false)
    }
  }

  async function submitComp() {
    if (!compOrder || compBusy || !canAdjustBilling) return
    if (!compOutageEventId.trim() || !compReason.trim()) {
      setCompErr('请填写停服事件编号与补偿原因')
      return
    }
    const targetOrderNo = compOrder.orderNo
    setCompBusy(true)
    setCompErr(null)
    try {
      await applyAdminCsOutageCompensation(
        targetOrderNo,
        {
          outageEventId: compOutageEventId.trim(),
          bonusDays,
          bonusReplies,
          reason: compReason.trim(),
        },
        compKey,
      )
      if (!mountedRef.current) return
      showToast('停服补偿已发放', 'success')
      setCompOrder(null)
      void latestLoadRef.current()
    } catch (err) {
      if (!mountedRef.current) return
      setCompErr(getApiErrorMessage(err, '停服补偿失败（可直接重试，同一幂等键不会重复发放）'))
    } finally {
      if (mountedRef.current) setCompBusy(false)
    }
  }

  return (
    <div className="space-y-4" data-testid="admin-cs-audit-tab">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {([
            ['orders', '购买订单'],
            ['entitlements', '服务权益'],
            ['ledger', '额度流水'],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={subView === key ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'}
              onClick={() => {
                setSubView(key)
                setPage(1)
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <input
            className="input w-36 text-xs"
            placeholder="按商家 ID 筛选"
            value={merchantIdText}
            onChange={(e) => {
              setMerchantIdText(e.target.value)
              setPage(1)
            }}
            aria-label="按商家 ID 筛选"
          />
          <button type="button" className="btn-secondary btn-sm inline-flex items-center gap-1" onClick={() => void load()}>
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />刷新
          </button>
        </div>
      </div>

      {error ? (
        <ErrorState title="审计数据加载失败" description={error} onRetry={() => void load()} />
      ) : loading ? (
        <TableSkeleton rows={5} />
      ) : subView === 'orders' ? (
        orders.length === 0 ? (
          <EmptyState icon={Coins} title="暂无购买订单" compact />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[46rem] text-xs sm:text-sm">
              <thead>
                <tr className="text-left text-xs text-[var(--color-text-muted)] border-b border-[var(--color-border)]">
                  <th className="py-2 pr-3 font-medium">订单号 / 商家</th>
                  <th className="py-2 pr-3 font-medium">套餐快照</th>
                  <th className="py-2 pr-3 font-medium">实付 / 已退</th>
                  <th className="py-2 pr-3 font-medium">状态 / 调整说明</th>
                  <th className="py-2 pr-3 font-medium">时间</th>
                  {canAdjustBilling && <th className="py-2 font-medium text-right">账务调整</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--color-border)]">
                {orders.map((o) => {
                  const refundDisabled =
                    o.planType !== 'paid'
                    || o.chargedPoints <= 0
                    || o.adjustmentDecidedAt !== null
                    || o.status === 'refunded_full'
                  // P2-R2-04: backend strictly requires an existing entitlement in `active` or `scheduled` state.
                  const compDisabled =
                    o.status === 'refunded_full'
                    || !o.entitlement
                    || (o.entitlement.status !== 'active' && o.entitlement.status !== 'scheduled')
                  return (
                    <tr key={o.orderNo}>
                      <td className="py-2.5 pr-3">
                        <div className="font-mono text-xs">{o.orderNo}</div>
                        <div className="text-xs text-[var(--color-text-muted)]">
                          商家 #{o.merchantId}{o.merchant?.name ? ` · ${o.merchant.name}` : ''}
                        </div>
                      </td>
                      <td className="py-2.5 pr-3">
                        {o.planCode}（{o.planType === 'trial' ? '试用' : '付费'} v{o.planVersion} · {o.durationDays}天/{o.includedReplies}次）
                      </td>
                      <td className="py-2.5 pr-3 tabular-nums">
                        {o.chargedPoints} / <span className={o.refundedPoints > 0 ? 'text-[var(--color-danger)] font-semibold' : ''}>{o.refundedPoints}</span>
                      </td>
                      <td className="py-2.5 pr-3 text-xs">
                        <div>{o.status}</div>
                        {o.adjustmentReasonCategory && (
                          <div className="text-[var(--color-text-muted)]">
                            {o.adjustmentReasonCategory}{o.adjustmentOutageEventId ? ` · 事件 ${o.adjustmentOutageEventId}` : ''}
                          </div>
                        )}
                        {o.adjustmentReason && (
                          <div className="text-[var(--color-text-muted)]">{o.adjustmentReason}</div>
                        )}
                      </td>
                      <td className="py-2.5 pr-3 text-xs text-[var(--color-text-muted)] whitespace-nowrap">{formatDateTime(o.createdAt)}</td>
                      {canAdjustBilling && (
                        <td className="py-2.5 text-right whitespace-nowrap space-x-1.5">
                          <button
                            type="button"
                            className="btn-secondary btn-sm inline-flex items-center gap-1"
                            disabled={refundDisabled}
                            data-testid={`admin-cs-refund-${o.orderNo}`}
                            onClick={() => openRefundDialog(o)}
                          >
                            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />退款调整
                          </button>
                          <button
                            type="button"
                            className="btn-secondary btn-sm inline-flex items-center gap-1"
                            disabled={compDisabled}
                            title={!o.entitlement ? '该订单缺少关联服务权益记录，不可发放停服补偿' : undefined}
                            data-testid={`admin-cs-comp-${o.orderNo}`}
                            onClick={() => openCompDialog(o)}
                          >
                            <Gift className="w-3.5 h-3.5" aria-hidden="true" />停服补偿
                          </button>
                        </td>
                      )}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )
      ) : subView === 'entitlements' ? (
        entitlements.length === 0 ? (
          <EmptyState icon={Coins} title="暂无服务权益" compact />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[44rem] text-xs sm:text-sm">
              <thead>
                <tr className="text-left text-xs text-[var(--color-text-muted)] border-b border-[var(--color-border)]">
                  <th className="py-2 pr-3 font-medium">权益 / 商家</th>
                  <th className="py-2 pr-3 font-medium">类型 / 状态</th>
                  <th className="py-2 pr-3 font-medium">剩余 / 已用 / 总计</th>
                  <th className="py-2 font-medium">有效期</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--color-border)]">
                {entitlements.map((e) => (
                  <tr key={e.id}>
                    <td className="py-2.5 pr-3 font-mono text-xs">
                      #{e.id} · 商家 #{e.merchantId}{e.merchant?.name ? `（${e.merchant.name}）` : ''}
                    </td>
                    <td className="py-2.5 pr-3">{e.planType} · {e.status}</td>
                    <td className="py-2.5 pr-3 tabular-nums">
                      <strong>{e.remainingReplies}</strong> / {e.usedReplies} / {e.includedReplies + e.bonusReplies}
                      {e.bonusReplies > 0 ? ` (+${e.bonusReplies})` : ''}
                    </td>
                    <td className="py-2.5 text-xs text-[var(--color-text-muted)] whitespace-nowrap">
                      {formatDateTime(e.startsAt)} ~ {formatDateTime(e.endsAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : ledger.length === 0 ? (
        <EmptyState icon={Coins} title="暂无额度流水" compact />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[44rem] text-xs sm:text-sm">
            <thead>
              <tr className="text-left text-xs text-[var(--color-text-muted)] border-b border-[var(--color-border)]">
                <th className="py-2 pr-3 font-medium">时间</th>
                <th className="py-2 pr-3 font-medium">商家 / 权益</th>
                <th className="py-2 pr-3 font-medium">类型</th>
                <th className="py-2 pr-3 font-medium">变动 / 剩余</th>
                <th className="py-2 font-medium">关联会话</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--color-border)]">
              {ledger.map((l) => (
                <tr key={l.id}>
                  <td className="py-2 pr-3 text-xs text-[var(--color-text-muted)] whitespace-nowrap">{formatDateTime(l.createdAt)}</td>
                  <td className="py-2 pr-3 font-mono text-xs">商家 #{l.merchantId} · 权益 #{l.entitlementId}</td>
                  <td className="py-2 pr-3">{l.kind}</td>
                  <td className="py-2 pr-3 tabular-nums">
                    {l.delta > 0 ? `+${l.delta}` : l.delta} → {l.remainingAfter}
                  </td>
                  <td className="py-2 font-mono text-xs text-[var(--color-text-muted)]">{l.conversationRef ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {!loading && !error && (
        <SimplePagination
          page={page}
          pageSize={pageSize}
          total={total}
          onPageChange={setPage}
          testIdPrefix={`admin-cs-audit-${subView}`}
        />
      )}

      {/* Refund Adjustment Dialog */}
      <Dialog open={refundOrder !== null} onOpenChange={(open) => { if (!open && !refundBusy) setRefundOrder(null) }}>
        <DialogContent className="max-w-md" hideClose={refundBusy}>
          <DialogTitle>付费客服退款调整（{refundOrder?.orderNo}）</DialogTitle>
          <DialogDescription>
            同一停服事件对同一订单仅可二选一执行「停服退款」或「停服补偿」，互斥约束由服务端事务强校验。
          </DialogDescription>
          <div className="mt-4 space-y-3 text-sm">
            <div>
              <label className="block text-xs font-semibold mb-1">调整类别 *</label>
              <select
                className="input w-full"
                value={reasonCategory}
                onChange={(e) => {
                  const nextCategory = e.target.value as CsAdjustmentReasonCategory
                  setReasonCategory(nextCategory)
                  if (nextCategory !== 'outage_refund') setRefundOutageEventId('')
                  setRefundKey(newIdempotencyKey())
                }}
              >
                <option value="merchant_cancel">商家取消 (merchant_cancel)</option>
                <option value="billing_error">计费差错 (billing_error)</option>
                <option value="outage_refund">停服退款 (outage_refund)</option>
                <option value="goodwill_partial">体验关怀部分退 (goodwill_partial)</option>
                <option value="no_refund">仅记录不退款 (no_refund)</option>
              </select>
            </div>
            {reasonCategory === 'outage_refund' && (
              <div>
                <label className="block text-xs font-semibold mb-1">停服事件编号 (outageEventId) *</label>
                <input
                  className="input w-full font-mono"
                  placeholder="例如 OUTAGE-20261221-01"
                  value={refundOutageEventId}
                  onChange={(e) => { setRefundOutageEventId(e.target.value); setRefundKey(newIdempotencyKey()) }}
                />
              </div>
            )}
            <div>
              <label className="block text-xs font-semibold mb-1">
                退款积分（可退上限：{refundOrder ? refundOrder.chargedPoints - refundOrder.refundedPoints : 0}）
              </label>
              <input
                type="number"
                min={0}
                max={refundOrder ? refundOrder.chargedPoints - refundOrder.refundedPoints : 0}
                className="input w-full"
                value={refundPoints}
                onChange={(e) => { setRefundPoints(Number(e.target.value) || 0); setRefundKey(newIdempotencyKey()) }}
              />
            </div>
            <label className="flex items-center gap-2 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={revokeEntitlement}
                onChange={(e) => { setRevokeEntitlement(e.target.checked); setRefundKey(newIdempotencyKey()) }}
              />
              同步撤销对应服务权益并清零剩余额度
            </label>
            <div>
              <label className="block text-xs font-semibold mb-1">审计原因说明 *</label>
              <textarea
                className="input w-full min-h-[72px]"
                value={refundReason}
                maxLength={500}
                onChange={(e) => { setRefundReason(e.target.value); setRefundKey(newIdempotencyKey()) }}
              />
            </div>
            {refundErr && <p className="text-xs text-[var(--color-danger)]" role="alert">{refundErr}</p>}
          </div>
          <div className="flex justify-end gap-2 mt-5">
            <button type="button" className="btn-secondary btn-sm" disabled={refundBusy} onClick={() => setRefundOrder(null)}>取消</button>
            <button type="button" className="btn-primary btn-sm" disabled={refundBusy} onClick={() => void submitRefund()}>
              {refundBusy ? '执行中…' : '确认执行退款调整'}
            </button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Outage Compensation Dialog */}
      <Dialog open={compOrder !== null} onOpenChange={(open) => { if (!open && !compBusy) setCompOrder(null) }}>
        <DialogContent className="max-w-md" hideClose={compBusy}>
          <DialogTitle>发放停服补偿（{compOrder?.orderNo}）</DialogTitle>
          <DialogDescription>
            为受平台或上游长时间停服影响的付费权益补发顺延天数与/或额外 AI 回复次数；与同事件的停服退款互斥。
          </DialogDescription>
          <div className="mt-4 space-y-3 text-sm">
            <div>
              <label className="block text-xs font-semibold mb-1">停服事件编号 (outageEventId) *</label>
              <input
                className="input w-full font-mono"
                placeholder="例如 OUTAGE-20261221-01"
                value={compOutageEventId}
                onChange={(e) => { setCompOutageEventId(e.target.value); setCompKey(newIdempotencyKey()) }}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold mb-1">顺延天数 (bonusDays)</label>
                <input
                  type="number"
                  min={0}
                  max={90}
                  className="input w-full"
                  value={bonusDays}
                  onChange={(e) => { setBonusDays(Number(e.target.value) || 0); setCompKey(newIdempotencyKey()) }}
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">补偿回复数 (bonusReplies)</label>
                <input
                  type="number"
                  min={0}
                  max={100000}
                  className="input w-full"
                  value={bonusReplies}
                  onChange={(e) => { setBonusReplies(Number(e.target.value) || 0); setCompKey(newIdempotencyKey()) }}
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">审计原因说明 *</label>
              <textarea
                className="input w-full min-h-[72px]"
                value={compReason}
                maxLength={500}
                onChange={(e) => { setCompReason(e.target.value); setCompKey(newIdempotencyKey()) }}
              />
            </div>
            {compErr && <p className="text-xs text-[var(--color-danger)]" role="alert">{compErr}</p>}
          </div>
          <div className="flex justify-end gap-2 mt-5">
            <button type="button" className="btn-secondary btn-sm" disabled={compBusy} onClick={() => setCompOrder(null)}>取消</button>
            <button type="button" className="btn-primary btn-sm" disabled={compBusy} onClick={() => void submitComp()}>
              {compBusy ? '发放中…' : '确认发放停服补偿'}
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
