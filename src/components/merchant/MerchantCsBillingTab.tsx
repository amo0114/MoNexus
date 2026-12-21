import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, Coins, RefreshCw, ShieldAlert, Sparkles } from 'lucide-react'
import {
  claimMerchantCsTrial,
  getMerchantCsPlans,
  listMerchantCsEntitlements,
  listMerchantCsOrders,
  listMerchantCsQuotaLedger,
  purchaseMerchantCsPlan,
  type CsEntitlementSummary,
  type CsPlan,
  type CsPurchaseOrderSummary,
  type CsQuotaLedgerItem,
  type MerchantConsumptionHealth,
  type MerchantCsPlansResponse,
} from '../../api/customerService'
import { getApiErrorCode, getApiErrorMessage } from '../../api/error'
import { useAppStore } from '../../stores/appStore'
import { formatDateTime } from '../../utils/datetime'
import { newIdempotencyKey } from '../../utils/idempotencyKey'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/Dialog'
import EmptyState from '../ui/EmptyState'
import ErrorState from '../ui/ErrorState'
import { TableSkeleton } from '../ui/Skeleton'

const ORDER_STATUS_LABELS: Record<CsPurchaseOrderSummary['status'], string> = {
  completed: '已完成',
  refunded_partial: '部分退款',
  refunded_full: '全额退款',
}

const ENTITLEMENT_STATUS_LABELS: Record<CsEntitlementSummary['status'], string> = {
  scheduled: '待生效',
  active: '生效中',
  expired: '已到期',
  superseded_by_paid: '已由付费套餐接续',
  revoked: '已撤销',
}

const LEDGER_KIND_LABELS: Record<CsQuotaLedgerItem['kind'], string> = {
  grant: '套餐发放',
  ai_reply_consume: 'AI 回复扣减',
  outage_grant: '停服补偿',
  refund_revoke: '退款撤销',
  expire_forfeit: '到期清零',
}

interface PendingCheckout {
  kind: 'trial' | 'paid'
  plan: CsPlan
  confirmOverrideTrial: boolean
  idempotencyKey: string
  reconfirmReason: string | null
}

export interface MerchantCsBillingTabProps {
  /**
   * Suspended owners run in strict read-only reconciliation mode:
   * ONLY `/orders` and `/entitlements` (with `consumptionHealth`) are called.
   * `/plans`, `/quota-ledger`, and `/config` MUST NEVER be called.
   */
  readOnly: boolean
}

export default function MerchantCsBillingTab({ readOnly }: MerchantCsBillingTabProps) {
  const showToast = useAppStore((s) => s.showToast)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [plansRes, setPlansRes] = useState<MerchantCsPlansResponse | null>(null)
  const [orders, setOrders] = useState<CsPurchaseOrderSummary[]>([])
  const [entitlements, setEntitlements] = useState<CsEntitlementSummary[]>([])
  const [health, setHealth] = useState<MerchantConsumptionHealth | null>(null)
  const [ledger, setLedger] = useState<CsQuotaLedgerItem[]>([])
  const [checkout, setCheckout] = useState<PendingCheckout | null>(null)
  const [overrideAccepted, setOverrideAccepted] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [checkoutError, setCheckoutError] = useState<string | null>(null)
  const reqSeqRef = useRef(0)

  const load = useCallback(async () => {
    const seq = ++reqSeqRef.current
    setLoading(true)
    setError(null)
    try {
      if (readOnly) {
        // Strict Astra B2 red line: suspended owner ONLY fetches /orders + /entitlements!
        const [ordersRes, entRes] = await Promise.all([
          listMerchantCsOrders({ page: 1, pageSize: 20 }),
          listMerchantCsEntitlements({ page: 1, pageSize: 20 }),
        ])
        if (seq !== reqSeqRef.current) return
        setOrders(ordersRes.items)
        setEntitlements(entRes.items)
        setHealth(entRes.consumptionHealth ?? null)
        setPlansRes(null)
        setLedger([])
      } else {
        const [plansData, ordersRes, entRes, ledgerRes] = await Promise.all([
          getMerchantCsPlans(),
          listMerchantCsOrders({ page: 1, pageSize: 20 }),
          listMerchantCsEntitlements({ page: 1, pageSize: 20 }),
          listMerchantCsQuotaLedger({ page: 1, pageSize: 30 }),
        ])
        if (seq !== reqSeqRef.current) return
        setPlansRes(plansData)
        setOrders(ordersRes.items)
        setEntitlements(entRes.items)
        setHealth(entRes.consumptionHealth ?? null)
        setLedger(ledgerRes.items)
      }
    } catch (err) {
      if (seq !== reqSeqRef.current) return
      setError(getApiErrorMessage(err, '账单与额度数据加载失败'))
    } finally {
      if (seq === reqSeqRef.current) setLoading(false)
    }
  }, [readOnly])

  useEffect(() => {
    void load()
    return () => { reqSeqRef.current += 1 }
  }, [load])

  function openCheckout(plan: CsPlan) {
    const isTrial = plan.planType === 'trial'
    const willOverrideTrial = !isTrial && plansRes?.eligibility.activePlanType === 'trial'
    setOverrideAccepted(!willOverrideTrial)
    setCheckoutError(null)
    setCheckout({
      kind: isTrial ? 'trial' : 'paid',
      plan,
      confirmOverrideTrial: willOverrideTrial,
      idempotencyKey: newIdempotencyKey(),
      reconfirmReason: null,
    })
  }

  async function executeCheckout() {
    if (!checkout || submitting) return
    if (checkout.confirmOverrideTrial && !overrideAccepted) {
      setCheckoutError('请先勾选确认替代当前生效的试用权益')
      return
    }
    setSubmitting(true)
    setCheckoutError(null)
    try {
      if (checkout.kind === 'trial') {
        await claimMerchantCsTrial(
          { planId: checkout.plan.id, expectedPlanVersion: checkout.plan.version },
          checkout.idempotencyKey,
        )
        showToast('试用套餐已开通，请前往配置并发布知识库', 'success')
      } else {
        await purchaseMerchantCsPlan(
          {
            planId: checkout.plan.id,
            expectedPricePoints: checkout.plan.pricePoints,
            expectedPlanVersion: checkout.plan.version,
            ...(checkout.confirmOverrideTrial ? { confirmOverrideTrial: true } : {}),
          },
          checkout.idempotencyKey,
        )
        showToast('付费客服套餐开通成功', 'success')
      }
      setCheckout(null)
      await load()
    } catch (err) {
      const code = getApiErrorCode(err)
      if (code === 'PRICE_CHANGED' || code === 'CHECKOUT_CHANGED') {
        // Astra red line: refresh latest plan/price, generate a NEW Idempotency-Key,
        // and require explicit user re-confirmation (NEVER auto-retry).
        try {
          const refreshed = await getMerchantCsPlans()
          setPlansRes(refreshed)
          const updatedPlan = refreshed.plans.find((p) => p.id === checkout.plan.id)
          if (updatedPlan) {
            const willOverrideTrial = updatedPlan.planType === 'paid' && refreshed.eligibility.activePlanType === 'trial'
            setOverrideAccepted(!willOverrideTrial)
            setCheckout({
              kind: updatedPlan.planType === 'trial' ? 'trial' : 'paid',
              plan: updatedPlan,
              confirmOverrideTrial: willOverrideTrial,
              idempotencyKey: newIdempotencyKey(),
              reconfirmReason: `套餐条款或价格已更新（当前 ${updatedPlan.pricePoints} 积分 / ${updatedPlan.durationDays} 天 / ${updatedPlan.includedReplies} 次回复，版本 v${updatedPlan.version}），请核对后重新确认提交。`,
            })
            setCheckoutError(null)
          } else {
            setCheckout(null)
            showToast('该套餐已下架或变更，请重新选择', 'error')
          }
        } catch {
          setCheckoutError(getApiErrorMessage(err, '套餐价格或条款已变更，请关闭弹窗刷新后重试'))
        }
      } else {
        // Network timeout / transient error: KEEP the exact same Idempotency-Key for safe replay!
        setCheckoutError(getApiErrorMessage(err, '开通失败，你可以直接重试（同一请求不会重复扣费）'))
      }
    } finally {
      setSubmitting(false)
    }
  }

  if (loading) return <TableSkeleton rows={4} />
  if (error) return <ErrorState title="付费客服账单加载失败" description={error} onRetry={() => void load()} />

  return (
    <div className="flex flex-col gap-6" data-testid="merchant-cs-billing-tab">
      {readOnly && (
        <div
          className="rounded-xl border border-[color-mix(in_srgb,var(--color-warning)_35%,transparent)] bg-[var(--color-warning-bg)] px-4 py-3 text-sm text-[var(--color-warning-text)] flex items-start gap-2.5"
          role="status"
          data-testid="merchant-cs-suspended-readonly-banner"
        >
          <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <p className="font-semibold">店铺当前处于暂停状态（仅对账只读模式）</p>
            <p className="text-xs mt-0.5">
              你可以继续核对历史购买订单、权益周期、剩余额度与消耗趋势；恢复营业前无法购买新套餐或修改知识库配置。
            </p>
          </div>
        </div>
      )}

      {/* Consumption Health & Alerts (B2) */}
      {health && <ConsumptionHealthCard health={health} onRefresh={() => void load()} />}

      {/* Active owner: Plans & Purchase/Trial */}
      {!readOnly && plansRes && (
        <section className="card space-y-4" data-testid="merchant-cs-plans-section">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-heading text-base font-bold text-[var(--color-text)] flex items-center gap-1.5">
                <Sparkles className="w-4 h-4 text-[var(--color-primary)]" aria-hidden="true" />
                服务套餐与开通
              </h2>
              <p className="text-xs text-[var(--color-text-muted)] mt-0.5">
                开通后可启用售前咨询入口与 AI 辅助补位回复（仅计费已发布的 AI 回复，免费澄清、人工回复与兜底转人工均不扣次数）。
              </p>
            </div>
            <button type="button" className="btn-secondary btn-sm inline-flex items-center gap-1" onClick={() => void load()}>
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />刷新
            </button>
          </div>

          {plansRes.eligibility.aiOutboundHardDisabled && (
            <p className="rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_35%,transparent)] bg-[var(--color-danger-bg)] px-3 py-2 text-xs text-[var(--color-danger-text)]">
              当前 API 实例已硬关闭 AI 外呼（AI_OUTBOUND_HARD_DISABLED=true），暂时无法开通新付费或试用套餐。
            </p>
          )}

          {plansRes.plans.length === 0 ? (
            <EmptyState icon={Coins} title="当前暂无可开通的套餐" description="平台暂未向当前店铺开放试用或付费购买，请关注后续开放通知。" compact />
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {plansRes.plans.map((plan) => {
                const isTrial = plan.planType === 'trial'
                const canBuy = !plansRes.eligibility.aiOutboundHardDisabled && (
                  isTrial ? plansRes.eligibility.trialEligible : plansRes.eligibility.paidPurchaseEligible
                )
                return (
                  <div
                    key={plan.id}
                    className="rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-4 flex flex-col justify-between gap-3"
                    data-testid={`merchant-cs-plan-${plan.code}`}
                  >
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[var(--color-text)]">{plan.label}</span>
                        <span className="rounded-full px-2 py-0.5 text-[11px] font-semibold bg-[var(--color-primary-tint)] text-[var(--color-primary)]">
                          {isTrial ? '免费试用' : '付费套餐'}
                        </span>
                      </div>
                      <div className="text-2xl font-bold text-[var(--color-text)] tabular-nums">
                        {isTrial ? '0 积分' : `${plan.pricePoints.toLocaleString('zh-CN')} 积分`}
                      </div>
                      <ul className="text-xs text-[var(--color-text-muted)] space-y-1 pt-1">
                        <li>服务周期：{plan.durationDays} 天</li>
                        <li>包含 AI 有效回复：{plan.includedReplies.toLocaleString('zh-CN')} 次</li>
                        <li>套餐代码：{plan.code}（v{plan.version}）</li>
                      </ul>
                    </div>
                    <button
                      type="button"
                      className={isTrial ? 'btn-secondary btn-sm w-full' : 'btn-primary btn-sm w-full'}
                      disabled={!canBuy}
                      data-testid={`merchant-cs-buy-${plan.code}`}
                      onClick={() => openCheckout(plan)}
                    >
                      {isTrial
                        ? (plansRes.eligibility.trialEligible ? '领取免费试用' : '当前不可领取试用')
                        : (plansRes.eligibility.paidPurchaseEligible
                          ? (plansRes.eligibility.hasActiveService && plansRes.eligibility.activePlanType === 'paid' ? '续费 / 增购' : '积分开通')
                          : '暂未开放购买')}
                    </button>
                  </div>
                )
              })}
            </div>
          )}
        </section>
      )}

      {/* Entitlements Table */}
      <section className="card space-y-3" data-testid="merchant-cs-entitlements-section">
        <h2 className="font-heading text-base font-bold text-[var(--color-text)]">服务权益与周期</h2>
        {entitlements.length === 0 ? (
          <EmptyState icon={Sparkles} title="暂无服务权益记录" compact />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[40rem] text-xs sm:text-sm">
              <thead>
                <tr className="text-left text-xs text-[var(--color-text-muted)] border-b border-[var(--color-border)]">
                  <th className="py-2 pr-3 font-medium">权益 ID</th>
                  <th className="py-2 pr-3 font-medium">类型 / 状态</th>
                  <th className="py-2 pr-3 font-medium">有效期</th>
                  <th className="py-2 pr-3 font-medium">额度（剩 / 用 / 总）</th>
                  <th className="py-2 font-medium">关联订单</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--color-border)]">
                {entitlements.map((e) => (
                  <tr key={e.id}>
                    <td className="py-2.5 pr-3 font-mono">#{e.id}</td>
                    <td className="py-2.5 pr-3">
                      <span className="font-medium text-[var(--color-text)]">{e.planType === 'trial' ? '试用' : '付费'}</span>
                      {' · '}
                      <span className="text-[var(--color-text-muted)]">{ENTITLEMENT_STATUS_LABELS[e.status] ?? e.status}</span>
                    </td>
                    <td className="py-2.5 pr-3 whitespace-nowrap text-xs text-[var(--color-text-muted)]">
                      {formatDateTime(e.startsAt)} ~ {formatDateTime(e.endsAt)}
                    </td>
                    <td className="py-2.5 pr-3 tabular-nums">
                      <strong className="text-[var(--color-text)]">{e.remainingReplies}</strong> / {e.usedReplies} / {e.includedReplies + e.bonusReplies}
                      {e.bonusReplies > 0 && <span className="text-xs text-[var(--color-primary)]">（含补偿 {e.bonusReplies}）</span>}
                    </td>
                    <td className="py-2.5 font-mono text-xs text-[var(--color-text-muted)]">{e.orderNo ?? `#${e.purchaseOrderId}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Orders Table */}
      <section className="card space-y-3" data-testid="merchant-cs-orders-section">
        <h2 className="font-heading text-base font-bold text-[var(--color-text)]">购买与退款对账记录</h2>
        {orders.length === 0 ? (
          <EmptyState icon={Coins} title="暂无购买订单记录" compact />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[40rem] text-xs sm:text-sm">
              <thead>
                <tr className="text-left text-xs text-[var(--color-text-muted)] border-b border-[var(--color-border)]">
                  <th className="py-2 pr-3 font-medium">订单号</th>
                  <th className="py-2 pr-3 font-medium">套餐快照</th>
                  <th className="py-2 pr-3 font-medium">实付 / 退款</th>
                  <th className="py-2 pr-3 font-medium">状态</th>
                  <th className="py-2 font-medium">下单时间</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--color-border)]">
                {orders.map((o) => (
                  <tr key={o.orderNo}>
                    <td className="py-2.5 pr-3 font-mono text-xs">{o.orderNo}</td>
                    <td className="py-2.5 pr-3">
                      <span className="font-medium text-[var(--color-text)]">{o.planCodeSnapshot}</span>
                      <span className="text-xs text-[var(--color-text-muted)]"> · {o.durationDaysSnapshot} 天 / {o.includedRepliesSnapshot} 次</span>
                    </td>
                    <td className="py-2.5 pr-3 tabular-nums">
                      {o.chargedPoints} 积分
                      {o.refundedPoints > 0 && <span className="text-xs text-[var(--color-danger)]">（已退 {o.refundedPoints}）</span>}
                    </td>
                    <td className="py-2.5 pr-3">{ORDER_STATUS_LABELS[o.status] ?? o.status}</td>
                    <td className="py-2.5 text-xs text-[var(--color-text-muted)] whitespace-nowrap">{formatDateTime(o.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Active owner only: Quota Ledger */}
      {!readOnly && (
        <section className="card space-y-3" data-testid="merchant-cs-ledger-section">
          <h2 className="font-heading text-base font-bold text-[var(--color-text)]">近期额度消耗与变更流水</h2>
          {ledger.length === 0 ? (
            <EmptyState icon={CheckCircle2} title="暂无额度流水" compact />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[38rem] text-xs sm:text-sm">
                <thead>
                  <tr className="text-left text-xs text-[var(--color-text-muted)] border-b border-[var(--color-border)]">
                    <th className="py-2 pr-3 font-medium">时间</th>
                    <th className="py-2 pr-3 font-medium">类型</th>
                    <th className="py-2 pr-3 font-medium">变动</th>
                    <th className="py-2 pr-3 font-medium">剩余</th>
                    <th className="py-2 font-medium">关联会话</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--color-border)]">
                  {ledger.map((row) => (
                    <tr key={row.id}>
                      <td className="py-2 pr-3 text-xs text-[var(--color-text-muted)] whitespace-nowrap">{formatDateTime(row.createdAt)}</td>
                      <td className="py-2 pr-3">{LEDGER_KIND_LABELS[row.kind] ?? row.kind}</td>
                      <td className={`py-2 pr-3 font-semibold tabular-nums ${row.delta < 0 ? 'text-[var(--color-danger)]' : 'text-[var(--color-success-text)]'}`}>
                        {row.delta > 0 ? `+${row.delta}` : row.delta}
                      </td>
                      <td className="py-2 pr-3 tabular-nums">{row.remainingAfter}</td>
                      <td className="py-2 font-mono text-xs text-[var(--color-text-muted)]">{row.conversationRef ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Checkout Confirm Dialog with strict Idempotency-Key & PRICE_CHANGED re-confirm */}
      <Dialog
        open={checkout !== null}
        onOpenChange={(open) => {
          if (!open && !submitting) {
            setCheckout(null)
            setCheckoutError(null)
          }
        }}
      >
        <DialogContent className="max-w-md" hideClose={submitting} data-testid="merchant-cs-checkout-dialog">
          <DialogTitle>
            {checkout?.kind === 'trial' ? '确认领取免费试用？' : '确认积分开通付费客服套餐？'}
          </DialogTitle>
          <DialogDescription>
            {checkout
              ? `套餐「${checkout.plan.label}」· ${checkout.plan.durationDays} 天 · ${checkout.plan.includedReplies} 次 AI 回复 · ${checkout.kind === 'trial' ? '免费（0 积分）' : `${checkout.plan.pricePoints} 积分`}`
              : ''}
          </DialogDescription>
          <div className="mt-4 space-y-3 text-xs">
            {checkout?.reconfirmReason && (
              <div className="rounded-lg border border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] bg-[var(--color-warning-bg)] p-2.5 text-[var(--color-warning-text)]">
                {checkout.reconfirmReason}
              </div>
            )}
            {checkout?.confirmOverrideTrial && (
              <label className="flex items-start gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] p-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={overrideAccepted}
                  onChange={(e) => setOverrideAccepted(e.target.checked)}
                  className="mt-0.5"
                />
                <span className="text-[var(--color-text)]">
                  我已知悉：当前店铺存在生效中的免费试用权益，购买正式付费套餐后将立即接替试用周期，未用完的试用额度将结束且不可累计。
                </span>
              </label>
            )}
            {checkoutError && (
              <p className="text-[var(--color-danger)]" role="alert">{checkoutError}</p>
            )}
          </div>
          <div className="flex justify-end gap-3 mt-6">
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={submitting}
              onClick={() => {
                setCheckout(null)
                setCheckoutError(null)
              }}
            >
              取消
            </button>
            <button
              type="button"
              className="btn-primary btn-sm"
              disabled={submitting || (Boolean(checkout?.confirmOverrideTrial) && !overrideAccepted)}
              data-testid="merchant-cs-checkout-confirm"
              onClick={() => void executeCheckout()}
            >
              {submitting ? '提交中…' : checkout?.reconfirmReason ? '重新确认并提交' : '确认开通'}
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function ConsumptionHealthCard({
  health,
  onRefresh,
}: {
  health: MerchantConsumptionHealth
  onRefresh: () => void
}) {
  return (
    <section className="card space-y-3" data-testid="merchant-cs-health-card">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="font-heading text-base font-bold text-[var(--color-text)]">额度健康与异常消耗状态</h2>
          {health.isExhausted && (
            <span className="rounded-full bg-[var(--color-danger-bg)] px-2 py-0.5 text-xs font-semibold text-[var(--color-danger-text)]">
              额度已耗尽
            </span>
          )}
          {!health.isExhausted && health.isLowWatermark && (
            <span className="rounded-full bg-[var(--color-warning-bg)] px-2 py-0.5 text-xs font-semibold text-[var(--color-warning-text)]">
              低水位预警（≤{health.lowWatermarkPercent}%）
            </span>
          )}
          {health.burnCircuit.isOpen && (
            <span className="rounded-full bg-[var(--color-danger-bg)] px-2 py-0.5 text-xs font-semibold text-[var(--color-danger-text)]">
              异常消耗熔断中
            </span>
          )}
        </div>
        <button type="button" className="btn-secondary btn-sm inline-flex items-center gap-1" onClick={onRefresh}>
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />刷新
        </button>
      </div>

      {health.aiOutboundHardDisabled && (
        <div
          className="rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_35%,transparent)] bg-[var(--color-danger-bg)] px-3 py-2 text-xs text-[var(--color-danger-text)] flex items-center gap-2"
          role="alert"
        >
          <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>当前 API 实例已启用外呼硬关闭（作用域：{health.aiOutboundHardDisabledScope}），AI 自动回复已暂停，买家将直接转接人工客服。</span>
        </div>
      )}

      {health.burnCircuit.isOpen && (
        <div className="rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_35%,transparent)] bg-[var(--color-danger-bg)] px-3 py-2 text-xs text-[var(--color-danger-text)]">
          店铺异常消耗熔断已触发（状态：{health.burnCircuit.state}
          {health.burnCircuit.openedUntil ? `，预计冷却至 ${formatDateTime(health.burnCircuit.openedUntil)}` : ''}
          {health.burnCircuit.updatedAt ? `，最近状态更新于 ${formatDateTime(health.burnCircuit.updatedAt)}` : ''}
          ）。期间新买家咨询将直接转人工接待。
        </div>
      )}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
        <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-3">
          <div className="text-xs text-[var(--color-text-muted)]">当前剩余有效回复</div>
          <div className="text-xl font-bold text-[var(--color-text)] tabular-nums mt-0.5">
            {health.hasActiveEntitlement ? health.remainingReplies.toLocaleString('zh-CN') : '—'}
          </div>
          <div className="text-[11px] text-[var(--color-text-muted)] mt-0.5">
            {health.hasActiveEntitlement
              ? `已用 ${health.usedReplies} / 总计 ${health.totalReplies}（低水位阈值 ${health.lowWatermarkThreshold}）`
              : '暂无生效中的权益'}
          </div>
        </div>
        <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-3">
          <div className="text-xs text-[var(--color-text-muted)]">近 {health.trendWindowMin} 分钟固定趋势</div>
          <div className="text-xl font-bold text-[var(--color-text)] tabular-nums mt-0.5">{health.recentConsumed10m}</div>
          <div className="text-[11px] text-[var(--color-text-muted)] mt-0.5">
            仅计 AI 回复扣减 · 熔断配置窗口 {health.configuredBurnWindowMin} 分钟
          </div>
        </div>
        <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-3">
          <div className="text-xs text-[var(--color-text-muted)]">近 24 小时消耗</div>
          <div className="text-xl font-bold text-[var(--color-text)] tabular-nums mt-0.5">{health.recentConsumed24h}</div>
          <div className="text-[11px] text-[var(--color-text-muted)] mt-0.5">仅计已发布 AI 有效回复</div>
        </div>
        <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-3">
          <div className="text-xs text-[var(--color-text-muted)]">异常消耗熔断器</div>
          <div className="text-xl font-bold text-[var(--color-text)] mt-0.5">
            {health.burnCircuit.isOpen ? '已触发' : '正常'}
          </div>
          <div className="text-[11px] text-[var(--color-text-muted)] mt-0.5">
            {health.burnCircuit.updatedAt ? `更新于 ${formatDateTime(health.burnCircuit.updatedAt)}` : '无触发记录'}
          </div>
        </div>
      </div>
    </section>
  )
}
