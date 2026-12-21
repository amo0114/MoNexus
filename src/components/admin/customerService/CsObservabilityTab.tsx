import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, BarChart3, RefreshCw } from 'lucide-react'
import { getAdminCsObservability, type AdminCsObservability } from '../../../api/customerService'
import { getApiErrorMessage } from '../../../api/error'
import EmptyState from '../../ui/EmptyState'
import ErrorState from '../../ui/ErrorState'
import { TableSkeleton } from '../../ui/Skeleton'

const FEATURE_LABELS: Record<'customer_service_reply' | 'customer_service_draft' | 'customer_service_preview', string> = {
  customer_service_reply: '客服实时回复 (reply)',
  customer_service_draft: '免费引导起草 (draft)',
  customer_service_preview: '上线前 3 类预览 (preview)',
}

export default function CsObservabilityTab() {
  const [days, setDays] = useState<1 | 7 | 30>(7)
  const [includeMaskedEmail, setIncludeMaskedEmail] = useState(false)
  const [data, setData] = useState<AdminCsObservability | null>(null)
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
      const next = await getAdminCsObservability({ days, includeMaskedEmail })
      if (!mountedRef.current || seq !== reqSeqRef.current) return
      setData(next)
    } catch (err) {
      if (!mountedRef.current || seq !== reqSeqRef.current) return
      setError(getApiErrorMessage(err, '成本归因与异常观测加载失败'))
    } finally {
      if (mountedRef.current && seq === reqSeqRef.current) setLoading(false)
    }
  }, [days, includeMaskedEmail])

  useEffect(() => {
    void load()
    return () => { reqSeqRef.current += 1 }
  }, [load])

  return (
    <div className="space-y-5" data-testid="admin-cs-observability-tab">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {([1, 7, 30] as const).map((d) => (
            <button
              key={d}
              type="button"
              className={days === d ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'}
              onClick={() => setDays(d)}
            >
              近 {d} 天
            </button>
          ))}
          <label className="inline-flex items-center gap-1.5 text-xs text-[var(--color-text-muted)] ml-2 cursor-pointer">
            <input
              type="checkbox"
              checked={includeMaskedEmail}
              onChange={(e) => setIncludeMaskedEmail(e.target.checked)}
              data-testid="admin-cs-obs-include-email"
            />
            显示脱敏邮箱
          </label>
        </div>
        <button type="button" className="btn-secondary btn-sm inline-flex items-center gap-1" onClick={() => void load()}>
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />刷新
        </button>
      </div>

      {error ? (
        <ErrorState title="成本与异常观测加载失败" description={error} onRetry={() => void load()} />
      ) : loading || !data ? (
        <TableSkeleton rows={5} />
      ) : (
        <>
          <p className="text-xs text-[var(--color-text-muted)]">
            统计窗口：{data.window.startDate} ~ {data.window.endDate}（{data.window.timeZone}，三表独立聚合无 JOIN 膨胀）
          </p>

          {(data.costAttribution.missingUsageCalls > 0 || data.costAttribution.outboundOutcomeUnknownTasks > 0) && (
            <div
              className="rounded-xl border border-[color-mix(in_srgb,var(--color-warning)_35%,transparent)] bg-[var(--color-warning-bg)] px-4 py-3 text-xs text-[var(--color-warning-text)] flex items-start gap-2"
              role="note"
              data-testid="admin-cs-obs-missing-usage-alert"
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                存在 <strong>{data.costAttribution.missingUsageCalls}</strong> 次上游调用未返回 token 用量（NULL 严禁计为 0 成本），以及{' '}
                <strong>{data.costAttribution.outboundOutcomeUnknownTasks}</strong> 条外呼结果未知任务（outbound_outcome_unknown），成本核算须与模型供应商账单交叉核对。
              </div>
            </div>
          )}

          {/* KPI Grid */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-sm">
            <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-3">
              <div className="text-xs text-[var(--color-text-muted)]">上游总调用（已知 / 缺失）</div>
              <div className="text-lg font-bold text-[var(--color-text)] tabular-nums mt-0.5">
                {data.costAttribution.totalCalls}
                <span className="text-xs font-normal text-[var(--color-text-muted)] ml-1.5">
                  ({data.costAttribution.knownUsageCalls} / {data.costAttribution.missingUsageCalls})
                </span>
              </div>
            </div>
            <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-3">
              <div className="text-xs text-[var(--color-text-muted)]">已知输入 / 输出 Tokens</div>
              <div className="text-lg font-bold text-[var(--color-text)] tabular-nums mt-0.5">
                {data.costAttribution.knownInputTokens.toLocaleString('zh-CN')} / {data.costAttribution.knownOutputTokens.toLocaleString('zh-CN')}
              </div>
            </div>
            <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-3">
              <div className="text-xs text-[var(--color-text-muted)]">计费发布 / 免费澄清</div>
              <div className="text-lg font-bold text-[var(--color-text)] tabular-nums mt-0.5">
                {data.costAttribution.publishedBillableReplies} / {data.costAttribution.freeClarifies}
              </div>
            </div>
            <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] p-3">
              <div className="text-xs text-[var(--color-text-muted)]">外呼前抑制 / 生成后拦截</div>
              <div className="text-lg font-bold text-[var(--color-text)] tabular-nums mt-0.5">
                {data.costAttribution.preOutboundSuppressedTasks} / {data.costAttribution.postGenerationInvalidatedOrRejectedTasks}
              </div>
            </div>
          </div>

          {/* Per-feature attribution */}
          <section className="space-y-2">
            <h3 className="font-semibold text-sm text-[var(--color-text)]">按功能拆分的上游用量归因</h3>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[38rem] text-xs sm:text-sm">
                <thead>
                  <tr className="text-left text-xs text-[var(--color-text-muted)] border-b border-[var(--color-border)]">
                    <th className="py-2 pr-3 font-medium">功能</th>
                    <th className="py-2 pr-3 font-medium">总调用</th>
                    <th className="py-2 pr-3 font-medium">已知用量</th>
                    <th className="py-2 pr-3 font-medium">缺失用量 (NULL)</th>
                    <th className="py-2 pr-3 font-medium">已知输入 Token</th>
                    <th className="py-2 font-medium">已知输出 Token</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--color-border)]">
                  {data.costAttribution.byFeature.map((row) => (
                    <tr key={row.feature}>
                      <td className="py-2 pr-3 font-medium">{FEATURE_LABELS[row.feature] ?? row.feature}</td>
                      <td className="py-2 pr-3 tabular-nums">{row.totalCalls}</td>
                      <td className="py-2 pr-3 tabular-nums">{row.knownUsageCalls}</td>
                      <td className="py-2 pr-3 tabular-nums">{row.missingUsageCalls}</td>
                      <td className="py-2 pr-3 tabular-nums">{row.knownInputTokens.toLocaleString('zh-CN')}</td>
                      <td className="py-2 tabular-nums">{row.knownOutputTokens.toLocaleString('zh-CN')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Top 20 Anomaly Buyers */}
          <section className="space-y-2">
            <div>
              <h3 className="font-semibold text-sm text-[var(--color-text)]">Top {data.anomalyRule.maxItems} 异常消耗/拦截买家</h3>
              <p className="text-xs text-[var(--color-text-muted)]">
                排序规则：{data.anomalyRule.formula}（仅展示异常分 &gt; 0 的买家，排除正常高活跃买家）
              </p>
              {data.anomalyRule.coverageNote && (
                <p className="text-xs text-[var(--color-text-muted)] mt-0.5" data-testid="admin-cs-obs-coverage-note">
                  统计口径：{data.anomalyRule.coverageNote}
                </p>
              )}
            </div>
            {data.topAnomalyBuyers.length === 0 ? (
              <EmptyState icon={BarChart3} title="统计窗口内无异常买家记录" compact />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[48rem] text-xs sm:text-sm" data-testid="admin-cs-top-anomaly-table">
                  <thead>
                    <tr className="text-left text-xs text-[var(--color-text-muted)] border-b border-[var(--color-border)]">
                      <th className="py-2 pr-3 font-medium">买家 ID</th>
                      {includeMaskedEmail && <th className="py-2 pr-3 font-medium">脱敏邮箱</th>}
                      <th className="py-2 pr-3 font-medium">售前 / 售后任务</th>
                      <th className="py-2 pr-3 font-medium">重复抑制</th>
                      <th className="py-2 pr-3 font-medium">日限额命中</th>
                      <th className="py-2 pr-3 font-medium">分钟频控命中</th>
                      <th className="py-2 pr-3 font-medium">安全/核验拦截</th>
                      <th className="py-2 font-medium">异常分</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--color-border)]">
                    {data.topAnomalyBuyers.map((b) => (
                      <tr key={b.buyerUserId}>
                        <td className="py-2 pr-3 font-mono">#{b.buyerUserId}</td>
                        {includeMaskedEmail && <td className="py-2 pr-3 font-mono text-xs">{b.maskedEmail ?? '—'}</td>}
                        <td className="py-2 pr-3 tabular-nums">{b.preSalesTasks} / {b.afterSalesTasks}（共 {b.totalTasks}）</td>
                        <td className="py-2 pr-3 tabular-nums">{b.suppressedCount}</td>
                        <td className="py-2 pr-3 tabular-nums">{b.dailyLimitHits}</td>
                        <td className="py-2 pr-3 tabular-nums">{b.rateLimitHits}</td>
                        <td className="py-2 pr-3 tabular-nums">{b.guardRejections}</td>
                        <td className="py-2 font-bold text-[var(--color-danger)] tabular-nums">{b.anomalyScore}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  )
}
