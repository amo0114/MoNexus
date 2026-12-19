import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Headset, Plus } from 'lucide-react'
import { listMyTickets } from '../api/support'
import { getApiErrorMessage } from '../api/error'
import { useNotificationInvalidation } from '../hooks/useNotificationInvalidation'
import EmptyState from '../components/ui/EmptyState'
import ErrorState from '../components/ui/ErrorState'
import { Skeleton } from '../components/ui/Skeleton'
import { Tabs, TabsList, TabsTrigger } from '../components/ui/Tabs'
import { STATUS_LABELS, STATUS_TONE, categoryLabel, formatTime } from '../components/support/supportLabels'
import type { Page, TicketSummary } from '../types/support'

type Filter = 'active' | 'closed' | 'all'
const PAGE_SIZE = 20

export default function SupportPage() {
  const [filter, setFilter] = useState<Filter>('active')
  const [page, setPage] = useState(1)
  const [data, setData] = useState<Page<TicketSummary> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const requestRef = useRef(0)

  const load = useCallback(async (opts?: { background?: boolean }) => {
    const reqId = ++requestRef.current
    const background = opts?.background === true
    if (!background) setError(null)
    try {
      const next = await listMyTickets({ status: filter, page, pageSize: PAGE_SIZE })
      if (reqId !== requestRef.current) return
      setData(next)
      setError(null)
    } catch (err) {
      if (reqId !== requestRef.current) return
      const status = (err as { response?: { status?: number } })?.response?.status
      if (status === 403 || status === 404) {
        setData(null)
        setError(getApiErrorMessage(err, '无权查看工单列表'))
        return
      }
      if (!background) {
        setError(getApiErrorMessage(err, '工单加载失败'))
      }
    }
  }, [filter, page])

  const handleBuyerSync = useCallback(() => {
    void load({ background: true })
  }, [load])
  useNotificationInvalidation('cs.buyer', handleBuyerSync)
  useNotificationInvalidation('all.visible', handleBuyerSync)

  useEffect(() => {
    void load()
    return () => { requestRef.current += 1 }
  }, [load])

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1

  return (
    <div className="fade-in max-w-3xl mx-auto" data-testid="support-page">
      <div className="flex items-center justify-between gap-3 mb-4">
        <h1 className="font-heading text-xl font-bold text-[var(--color-text)] flex items-center gap-2">
          <Headset className="w-5 h-5 text-[var(--color-primary)]" aria-hidden="true" />我的工单
        </h1>
        <Link to="/support/new" className="btn-primary px-4 py-2 text-sm inline-flex items-center gap-1.5">
          <Plus className="w-4 h-4" aria-hidden="true" />联系平台
        </Link>
      </div>
      <Tabs value={filter} onValueChange={(v) => { setFilter(v as Filter); setPage(1); setData(null) }}>
        <TabsList className="mb-4">
          <TabsTrigger value="active">进行中</TabsTrigger>
          <TabsTrigger value="closed">已关闭</TabsTrigger>
          <TabsTrigger value="all">全部</TabsTrigger>
        </TabsList>
      </Tabs>
      {error ? (
        <div className="card"><ErrorState title="工单加载失败" description={error} onRetry={load} /></div>
      ) : !data ? (
        <div className="flex flex-col gap-3" role="status" aria-label="正在加载工单">
          {[0, 1, 2].map((i) => <Skeleton key={i} className="h-20 rounded-2xl" />)}
        </div>
      ) : data.items.length === 0 ? (
        <div className="card">
          <EmptyState icon={Headset} spotIcon="empty-support" title="暂无工单" description="账号、充值、积分或订单遇到问题时，可以在这里联系平台。" />
        </div>
      ) : (
        <ul className="flex flex-col gap-3">
          {data.items.map((t) => (
            <li key={t.ticketNo}>
              <Link to={`/support/${t.ticketNo}`} className="card block p-4 hover:border-[var(--color-primary-border-subtle)]" data-testid="support-ticket-row">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-semibold text-[var(--color-text)] truncate">{t.subject}</div>
                    <div className="text-xs text-[var(--color-text-muted)] mt-1">
                      {categoryLabel(t.category)}{t.requesterRole === 'merchant' ? ' · 以商家身份' : ''} · {t.ticketNo}
                    </div>
                  </div>
                  <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold ${STATUS_TONE[t.status]}`}>{STATUS_LABELS[t.status]}</span>
                </div>
                <div className="text-xs text-[var(--color-text-muted)] mt-2">最近更新 {formatTime(t.lastActivityAt)}</div>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {data && pages > 1 && (
        <div className="flex items-center justify-center gap-3 mt-4 text-sm">
          <button type="button" className="btn-secondary btn-sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>上一页</button>
          <span className="text-[var(--color-text-muted)]">{page} / {pages}</span>
          <button type="button" className="btn-secondary btn-sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>下一页</button>
        </div>
      )}
    </div>
  )
}
