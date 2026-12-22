import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Headset, MessageCircle, Plus } from 'lucide-react'
import { listBuyerPreSales } from '../api/preSales'
import { listMyTickets } from '../api/support'
import { getApiErrorMessage } from '../api/error'
import { getAuthSessionScopeKey } from '../auth/sessionContext'
import { useCsDegradedPolling } from '../hooks/useCsConversationSync'
import { useNotificationInvalidation } from '../hooks/useNotificationInvalidation'
import { useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'
import EmptyState from '../components/ui/EmptyState'
import ErrorState from '../components/ui/ErrorState'
import { Skeleton } from '../components/ui/Skeleton'
import { Tabs, TabsList, TabsTrigger } from '../components/ui/Tabs'
import {
  PRE_SALES_STATUS_LABELS,
  PRE_SALES_STATUS_TONE,
  RECEPTION_STATUS_LABELS,
  RECEPTION_STATUS_TONE,
  STATUS_LABELS,
  STATUS_TONE,
  categoryLabel,
  formatTime,
} from '../components/support/supportLabels'
import type { Page, PreSalesBuyerListItem, TicketSummary } from '../types/support'

type SectionTab = 'tickets' | 'pre-sales'
type Filter = 'active' | 'closed' | 'all'
const PAGE_SIZE = 20

export default function SupportPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const initialSection: SectionTab = searchParams.get('tab') === 'pre-sales' ? 'pre-sales' : 'tickets'
  const [section, setSection] = useState<SectionTab>(initialSection)
  const [filter, setFilter] = useState<Filter>('active')
  const [page, setPage] = useState(1)
  const [ticketData, setTicketData] = useState<Page<TicketSummary> | null>(null)
  const [preSalesData, setPreSalesData] = useState<Page<PreSalesBuyerListItem> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const currentSessionKey = useAuthStore(getAuthSessionScopeKey)
  const unreadSummary = useAppStore((s) => s.supportUnreadSummary)
  const refreshSupportUnread = useAppStore((s) => s.refreshSupportUnread)
  const requestRef = useRef(0)

  useEffect(() => {
    const paramTab = searchParams.get('tab')
    if (paramTab === 'pre-sales' && section !== 'pre-sales') {
      setSection('pre-sales')
      setPage(1)
    } else if (paramTab === 'tickets' && section !== 'tickets') {
      setSection('tickets')
      setPage(1)
    }
  }, [searchParams, section])

  // P0-15: synchronous clear on account switch.
  useEffect(() => {
    requestRef.current += 1
    setTicketData(null)
    setPreSalesData(null)
    setError(null)
  }, [currentSessionKey])

  const load = useCallback(async (opts?: { background?: boolean }) => {
    const reqId = ++requestRef.current
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const background = opts?.background === true
    if (!background) setError(null)
    try {
      if (section === 'pre-sales') {
        const next = await listBuyerPreSales({ status: filter, page, pageSize: PAGE_SIZE })
        if (reqId !== requestRef.current || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey) return
        setPreSalesData(next)
        setError(null)
      } else {
        const next = await listMyTickets({ status: filter, page, pageSize: PAGE_SIZE })
        if (reqId !== requestRef.current || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey) return
        setTicketData(next)
        setError(null)
      }
    } catch (err) {
      if (reqId !== requestRef.current || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey) return
      const status = (err as { response?: { status?: number } })?.response?.status
      if (status === 401 || status === 403 || status === 404) {
        setTicketData(null)
        setPreSalesData(null)
        setError(getApiErrorMessage(err, '无权查看客服消息列表'))
        return
      }
      if (!background) {
        setError(getApiErrorMessage(err, '列表加载失败'))
      }
    }
  }, [section, filter, page])

  const handleBuyerSync = useCallback(() => {
    void load({ background: true })
    void refreshSupportUnread()
  }, [load, refreshSupportUnread])

  useNotificationInvalidation('cs.buyer', handleBuyerSync)
  useNotificationInvalidation('all.visible', handleBuyerSync)
  useCsDegradedPolling({ enabled: true, onPoll: handleBuyerSync })

  useEffect(() => {
    void load()
    return () => { requestRef.current += 1 }
  }, [load, currentSessionKey])

  const switchSection = (next: SectionTab) => {
    setSection(next)
    setPage(1)
    setError(null)
    setSearchParams((prev) => {
      const sp = new URLSearchParams(prev)
      if (next === 'pre-sales') sp.set('tab', 'pre-sales')
      else sp.delete('tab')
      return sp
    }, { replace: true })
  }

  const activeData = section === 'pre-sales' ? preSalesData : ticketData
  const pages = activeData ? Math.max(1, Math.ceil(activeData.total / activeData.pageSize)) : 1
  const ticketTabUnread = unreadSummary.afterSalesUnread + unreadSummary.platformTicketUnread

  return (
    <div className="fade-in max-w-3xl mx-auto" data-testid="support-page">
      <div className="flex items-center justify-between gap-3 mb-4">
        <h1 className="font-heading text-xl font-bold text-[var(--color-text)] flex items-center gap-2">
          <Headset className="w-5 h-5 text-[var(--color-primary)]" aria-hidden="true" />客服消息
        </h1>
        <Link to="/support/new" className="btn-primary px-4 py-2 text-sm inline-flex items-center gap-1.5">
          <Plus className="w-4 h-4" aria-hidden="true" />联系平台
        </Link>
      </div>

      {/* Primary channel tabs: 售前咨询 vs 售后与工单 */}
      <div className="flex flex-wrap gap-2 mb-3" role="tablist" aria-label="客服消息频道">
        <button
          type="button"
          role="tab"
          aria-selected={section === 'tickets'}
          onClick={() => switchSection('tickets')}
          data-testid="support-channel-tickets"
          className={section === 'tickets' ? 'btn-primary btn-sm inline-flex items-center gap-1.5' : 'btn-secondary btn-sm inline-flex items-center gap-1.5'}
        >
          <Headset className="w-4 h-4" aria-hidden="true" />
          售后与工单
          {ticketTabUnread > 0 && (
            <span className="rounded-full bg-[var(--color-danger)] px-1.5 py-0.5 text-[10px] leading-none font-bold text-white" data-testid="support-tickets-unread">
              {ticketTabUnread > 99 ? '99+' : ticketTabUnread}
            </span>
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={section === 'pre-sales'}
          onClick={() => switchSection('pre-sales')}
          data-testid="support-channel-presales"
          className={section === 'pre-sales' ? 'btn-primary btn-sm inline-flex items-center gap-1.5' : 'btn-secondary btn-sm inline-flex items-center gap-1.5'}
        >
          <MessageCircle className="w-4 h-4" aria-hidden="true" />
          售前咨询
          {unreadSummary.preSalesUnread > 0 && (
            <span className="rounded-full bg-[var(--color-danger)] px-1.5 py-0.5 text-[10px] leading-none font-bold text-white" data-testid="support-presales-unread">
              {unreadSummary.preSalesUnread > 99 ? '99+' : unreadSummary.preSalesUnread}
            </span>
          )}
        </button>
      </div>

      <Tabs value={filter} onValueChange={(v) => { setFilter(v as Filter); setPage(1); setTicketData(null); setPreSalesData(null) }}>
        <TabsList className="mb-4">
          <TabsTrigger value="active">进行中</TabsTrigger>
          <TabsTrigger value="closed">已关闭</TabsTrigger>
          <TabsTrigger value="all">全部</TabsTrigger>
        </TabsList>
      </Tabs>

      {error ? (
        <div className="card"><ErrorState title="加载失败" description={error} onRetry={() => void load()} /></div>
      ) : !activeData ? (
        <div className="flex flex-col gap-3" role="status" aria-label="正在加载">
          {[0, 1, 2].map((i) => <Skeleton key={i} className="h-20 rounded-2xl" />)}
        </div>
      ) : activeData.items.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={section === 'pre-sales' ? MessageCircle : Headset}
            spotIcon="empty-support"
            title={section === 'pre-sales' ? '暂无售前咨询' : '暂无工单'}
            description={
              section === 'pre-sales'
                ? '在支持售前咨询的商品详情页或店铺页点击「售前咨询」，对话将保存在这里。'
                : '账号、充值、积分或订单遇到问题时，可以在这里联系平台或店铺。'
            }
          />
        </div>
      ) : section === 'pre-sales' && preSalesData ? (
        <ul className="flex flex-col gap-3">
          {preSalesData.items.map((c) => (
            <li key={c.conversationNo}>
              <Link
                to={`/pre-sales/${encodeURIComponent(c.conversationNo)}`}
                className="card block p-4 hover:border-[var(--color-primary-border-subtle)]"
                data-testid="presales-conversation-row"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-semibold text-[var(--color-text)] truncate flex items-center gap-2">
                      <span>{c.merchantName}</span>
                      {c.unreadCount > 0 && (
                        <span className="rounded-full bg-[var(--color-danger)] px-1.5 py-0.5 text-[10px] leading-none font-bold text-white">
                          {c.unreadCount > 99 ? '99+' : c.unreadCount}
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-[var(--color-text-muted)] mt-1 truncate">
                      {c.sourceProduct ? `商品：${c.sourceProduct.name}` : '店铺售前咨询'} · {c.conversationNo}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${RECEPTION_STATUS_TONE[c.receptionStatus]}`}>
                      {RECEPTION_STATUS_LABELS[c.receptionStatus]}
                    </span>
                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${PRE_SALES_STATUS_TONE[c.status]}`}>
                      {PRE_SALES_STATUS_LABELS[c.status]}
                    </span>
                  </div>
                </div>
                <div className="text-xs text-[var(--color-text-muted)] mt-2 flex flex-wrap gap-x-3">
                  <span>最近更新 {formatTime(c.lastActivityAt)}</span>
                  {c.serviceHoursText && <span>营业时间 {c.serviceHoursText}</span>}
                </div>
              </Link>
            </li>
          ))}
        </ul>
      ) : ticketData ? (
        <ul className="flex flex-col gap-3">
          {ticketData.items.map((t) => (
            <li key={t.ticketNo}>
              <Link to={`/support/${t.ticketNo}`} className="card block p-4 hover:border-[var(--color-primary-border-subtle)]" data-testid="support-ticket-row">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-semibold text-[var(--color-text)] truncate flex items-center gap-2">
                      <span>{t.subject}</span>
                      {(t.unreadCount ?? 0) > 0 && (
                        <span className="rounded-full bg-[var(--color-danger)] px-1.5 py-0.5 text-[10px] leading-none font-bold text-white">
                          {(t.unreadCount ?? 0) > 99 ? '99+' : t.unreadCount}
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-[var(--color-text-muted)] mt-1">
                      {categoryLabel(t.category)}{t.requesterRole === 'merchant' ? ' · 以商家身份' : ''} · {t.ticketNo}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {t.channel === 'merchant' && t.receptionStatus && (
                      <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${RECEPTION_STATUS_TONE[t.receptionStatus]}`}>
                        {RECEPTION_STATUS_LABELS[t.receptionStatus]}
                      </span>
                    )}
                    <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${STATUS_TONE[t.status]}`}>
                      {STATUS_LABELS[t.status]}
                    </span>
                  </div>
                </div>
                <div className="text-xs text-[var(--color-text-muted)] mt-2">最近更新 {formatTime(t.lastActivityAt)}</div>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}

      {activeData && pages > 1 && (
        <div className="flex items-center justify-center gap-3 mt-4 text-sm">
          <button type="button" className="btn-secondary btn-sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>上一页</button>
          <span className="text-[var(--color-text-muted)]">{page} / {pages}</span>
          <button type="button" className="btn-secondary btn-sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>下一页</button>
        </div>
      )}
    </div>
  )
}
