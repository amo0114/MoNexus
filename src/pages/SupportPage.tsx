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
import ImConversationRow from '../components/support/ImConversationRow'
import {
  formatUnreadBadge,
  getPreSalesStatusPrefix,
  getTicketStatusPrefix,
} from '../components/support/imListFormatters'
import { categoryLabel } from '../components/support/supportLabels'
import type { Page, PreSalesBuyerListItem, TicketSummary } from '../types/support'

type SectionTab = 'tickets' | 'pre-sales'
type Filter = 'all' | 'active' | 'closed'
const PAGE_SIZE = 20

function resolvePreSalesPreview(c: PreSalesBuyerListItem): string {
  const raw = c.lastMessage?.preview?.trim()
  if (raw) return raw
  if (c.lastMessage) return '[消息]'
  return c.sourceProduct ? `商品：${c.sourceProduct.name}` : '店铺售前咨询'
}

function resolveTicketPreview(t: TicketSummary): string {
  const raw = t.lastMessage?.preview?.trim()
  if (raw) return raw
  if (t.lastMessage?.hasAttachments) return '[图片]'
  if (t.lastMessage) return '[消息]'
  return `${categoryLabel(t.category)} · ${t.ticketNo}`
}

export default function SupportPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const initialSection: SectionTab = searchParams.get('tab') === 'pre-sales' ? 'pre-sales' : 'tickets'
  const [section, setSection] = useState<SectionTab>(initialSection)
  const [filter, setFilter] = useState<Filter>('all')
  const [page, setPage] = useState(1)
  const [ticketState, setTicketState] = useState<{ sessionKey: string | null; data: Page<TicketSummary> } | null>(null)
  const [preSalesState, setPreSalesState] = useState<{ sessionKey: string | null; data: Page<PreSalesBuyerListItem> } | null>(null)
  const [errorState, setErrorState] = useState<{ sessionKey: string | null; message: string } | null>(null)
  const currentSessionKey = useAuthStore(getAuthSessionScopeKey)
  const unreadSummary = useAppStore((s) => s.supportUnreadSummary)
  const refreshSupportUnread = useAppStore((s) => s.refreshSupportUnread)
  const requestRef = useRef(0)

  // P0-15 / P1-01: render-time session gate ensures even the very first React commit
  // after an account switch renders zero prior-account titles or message previews.
  const ticketData = ticketState && ticketState.sessionKey === currentSessionKey ? ticketState.data : null
  const preSalesData = preSalesState && preSalesState.sessionKey === currentSessionKey ? preSalesState.data : null
  const error = errorState && errorState.sessionKey === currentSessionKey ? errorState.message : null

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
    setTicketState(null)
    setPreSalesState(null)
    setErrorState(null)
  }, [currentSessionKey])

  const load = useCallback(async (opts?: { background?: boolean }) => {
    const reqId = ++requestRef.current
    const reqSessionKey = getAuthSessionScopeKey(useAuthStore.getState())
    const background = opts?.background === true
    if (!background) setErrorState((prev) => (prev?.sessionKey === reqSessionKey ? null : prev))
    try {
      if (section === 'pre-sales') {
        const next = await listBuyerPreSales({ status: filter, page, pageSize: PAGE_SIZE })
        if (reqId !== requestRef.current || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey) return
        setPreSalesState({ sessionKey: reqSessionKey, data: next })
        setErrorState(null)
      } else {
        const next = await listMyTickets({ status: filter, page, pageSize: PAGE_SIZE })
        if (reqId !== requestRef.current || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey) return
        setTicketState({ sessionKey: reqSessionKey, data: next })
        setErrorState(null)
      }
    } catch (err) {
      if (reqId !== requestRef.current || getAuthSessionScopeKey(useAuthStore.getState()) !== reqSessionKey) return
      const status = (err as { response?: { status?: number } })?.response?.status
      if (status === 401 || status === 403 || status === 404) {
        setTicketState(null)
        setPreSalesState(null)
        setErrorState({ sessionKey: reqSessionKey, message: getApiErrorMessage(err, '无权查看客服消息列表') })
        return
      }
      if (!background) {
        setErrorState({ sessionKey: reqSessionKey, message: getApiErrorMessage(err, '列表加载失败') })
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
    setErrorState(null)
    setSearchParams((prev) => {
      const sp = new URLSearchParams(prev)
      if (next === 'pre-sales') sp.set('tab', 'pre-sales')
      else sp.delete('tab')
      return sp
    }, { replace: true })
  }

  const activeData = section === 'pre-sales' ? preSalesData : ticketData
  const pages = activeData ? Math.max(1, Math.ceil(activeData.total / activeData.pageSize)) : 1
  const ticketTabUnread = formatUnreadBadge(unreadSummary.afterSalesUnread + unreadSummary.platformTicketUnread)
  const preSalesTabUnread = formatUnreadBadge(unreadSummary.preSalesUnread)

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

      {/* Primary channel tabs: 售后与工单 vs 售前咨询 */}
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
          {ticketTabUnread && (
            <span className="rounded-full bg-[var(--color-danger)] px-1.5 py-0.5 text-[10px] leading-none font-bold text-white" data-testid="support-tickets-unread">
              {ticketTabUnread}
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
          {preSalesTabUnread && (
            <span className="rounded-full bg-[var(--color-danger)] px-1.5 py-0.5 text-[10px] leading-none font-bold text-white" data-testid="support-presales-unread">
              {preSalesTabUnread}
            </span>
          )}
        </button>
      </div>

      <Tabs value={filter} onValueChange={(v) => { setFilter(v as Filter); setPage(1); setTicketState(null); setPreSalesState(null) }}>
        <TabsList className="mb-3">
          <TabsTrigger value="all">全部</TabsTrigger>
          <TabsTrigger value="active">进行中</TabsTrigger>
          <TabsTrigger value="closed">已关闭</TabsTrigger>
        </TabsList>
      </Tabs>

      {error ? (
        <div className="card"><ErrorState title="加载失败" description={error} onRetry={() => void load()} /></div>
      ) : !activeData ? (
        <div className="card divide-y divide-[var(--color-border)] p-0 overflow-hidden" role="status" aria-label="正在加载">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="flex items-center gap-3 px-3.5 py-3 sm:px-4">
              <Skeleton className="w-11 h-11 rounded-xl shrink-0" />
              <div className="flex-1 min-w-0 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <Skeleton className="h-4 w-36" />
                  <Skeleton className="h-3 w-12" />
                </div>
                <Skeleton className="h-3.5 w-4/5" />
              </div>
            </div>
          ))}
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
        <ul className="card divide-y divide-[var(--color-border)] p-0 overflow-hidden" data-testid="support-im-list">
          {preSalesData.items.map((c) => (
            <li key={c.conversationNo}>
              <ImConversationRow
                to={`/pre-sales/${encodeURIComponent(c.conversationNo)}`}
                testId="presales-conversation-row"
                avatarKind="merchant"
                avatarName={c.merchantName}
                merchantAvatarUrl={c.merchantAvatarUrl}
                title={c.merchantName}
                subtitle={c.sourceProduct?.name ?? null}
                activityAt={c.lastVisibleActivityAt ?? c.lastActivityAt}
                statusPrefix={getPreSalesStatusPrefix(c)}
                preview={resolvePreSalesPreview(c)}
                unreadCount={c.unreadCount}
                showReadCue={c.readByCounterparty === true}
              />
            </li>
          ))}
        </ul>
      ) : ticketData ? (
        <ul className="card divide-y divide-[var(--color-border)] p-0 overflow-hidden" data-testid="support-im-list">
          {ticketData.items.map((t) => {
            const isMerchantTicket = t.channel === 'merchant'
            return (
              <li key={t.ticketNo}>
                <ImConversationRow
                  to={`/support/${encodeURIComponent(t.ticketNo)}`}
                  testId="support-ticket-row"
                  avatarKind={isMerchantTicket ? 'merchant' : 'platform'}
                  avatarName={isMerchantTicket ? (t.merchantName || t.subject) : '平台客服'}
                  merchantAvatarUrl={isMerchantTicket ? t.merchantAvatarUrl : null}
                  title={isMerchantTicket ? (t.merchantName || t.subject) : t.subject}
                  subtitle={
                    isMerchantTicket
                      ? (t.merchantName ? t.subject : null)
                      : (t.requesterRole === 'merchant' ? '平台工单 · 商家身份' : '平台客服')
                  }
                  activityAt={t.lastVisibleActivityAt ?? t.lastActivityAt}
                  statusPrefix={getTicketStatusPrefix(t)}
                  preview={resolveTicketPreview(t)}
                  unreadCount={t.unreadCount ?? 0}
                  showReadCue={isMerchantTicket && t.readByCounterparty === true}
                />
              </li>
            )
          })}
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
