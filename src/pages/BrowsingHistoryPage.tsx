import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowLeft, ChevronRight, History, Image, RefreshCw, Trash2, X } from 'lucide-react'
import {
  clearHistoryContextCache,
  deleteBrowsingHistory,
  listBrowsingHistory,
  rememberHistoryContext,
  type HistoryPage,
} from '../api/browsingHistory'
import { getApiErrorCode, getApiErrorMessage } from '../api/error'
import { getAuthSessionScopeKey } from '../auth/sessionContext'
import { useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'
import ConfirmDialog from '../components/ui/ConfirmDialog'
import { formatDateTime } from '../utils/datetime'
import { readAvailabilityStatus } from '../utils/publicAvailability'

type PendingRemoval = { productId?: number; context: string; generation: string }

function getErrorStatus(error: unknown): number | undefined {
  return (error as { response?: { status?: number } })?.response?.status
}

function UnavailableHistory({ message }: { message: string }) {
  return (
    <main className="mx-auto max-w-4xl space-y-5 pb-6" data-testid="browsing-history">
      <Link to="/profile" className="inline-flex min-h-11 items-center gap-2 text-sm text-[var(--color-text-secondary)] hover:text-[var(--color-primary)]">
        <ArrowLeft size={16} aria-hidden="true" /> 返回我的
      </Link>
      <div className="rounded-2xl border border-[var(--color-border)] py-12 text-center">
        <History aria-hidden="true" className="mx-auto mb-3 text-[var(--color-text-muted)]" />
        <p className="font-semibold">{message}</p>
        <Link to="/profile" className="btn-secondary mt-4 inline-flex min-h-11 items-center px-4 text-sm">返回我的</Link>
      </div>
    </main>
  )
}

export default function BrowsingHistoryPage() {
  const session = useAuthStore(getAuthSessionScopeKey)
  const role = useAuthStore(state => state.user?.role)
  const registry = useAppStore(state => state.registry)
  const registryStatus = useAppStore(state => state.registryStatus)
  if (!session) return null
  if (role === 'admin') return <UnavailableHistory message="管理员账号暂不支持最近浏览记录。" />
  if (registryStatus === 'idle' || registryStatus === 'loading') {
    return (
      <main className="mx-auto max-w-4xl space-y-5 pb-6" data-testid="browsing-history">
        <Link to="/profile" className="inline-flex min-h-11 items-center gap-2 text-sm text-[var(--color-text-secondary)] hover:text-[var(--color-primary)]">
          <ArrowLeft size={16} aria-hidden="true" /> 返回我的
        </Link>
        <p role="status" className="py-10 text-center text-sm">正在加载最近浏览…</p>
      </main>
    )
  }
  if (registry?.capabilities?.browsingHistory !== true) {
    return <UnavailableHistory message="最近浏览功能暂未开放。" />
  }
  // The previous account's DOM disappears even before any async cleanup.
  return <AccountHistory key={session} session={session} />
}

function AccountHistory({ session }: { session: string }) {
  const [data, setData] = useState<HistoryPage | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [remove, setRemoveState] = useState<PendingRemoval | null>(null)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const current = useRef<AbortController | null>(null)
  const action = useRef<AbortController | null>(null)
  const removeRef = useRef<PendingRemoval | null>(null)
  const revokedRef = useRef(false)
  const setRemove = useCallback((next: PendingRemoval | null) => {
    removeRef.current = next
    setRemoveState(next)
  }, [])
  const sameAccount = useCallback(() => getAuthSessionScopeKey(useAuthStore.getState()) === session, [session])

  const load = useCallback(async (cursor: string | null) => {
    current.current?.abort()
    const request = new AbortController()
    current.current = request
    setLoading(true)
    setFailure(null)
    try {
      const result = await listBrowsingHistory(session, cursor, request.signal)
      if (request.signal.aborted || !sameAccount()) return
      revokedRef.current = false
      rememberHistoryContext(session, result)
      if (removeRef.current && removeRef.current.generation !== result.generation) {
        setRemove(null)
        setNotice('浏览记录已在其他设备更新。请核对后再删除。')
      }
      setData(previous => {
        if (!cursor || !previous) return result
        const seen = new Set(previous.items.map(item => item.product.id))
        return { ...result, items: [...previous.items, ...result.items.filter(item => !seen.has(item.product.id))] }
      })
    } catch (error) {
      if (request.signal.aborted || !sameAccount()) return
      const status = getErrorStatus(error)
      if (status === 401 || status === 403 || status === 404) {
        revokedRef.current = true
        setData(null)
        setRemove(null)
        setNotice('')
        clearHistoryContextCache(session)
        setFailure(status === 404 ? '最近浏览功能暂不可用。' : getApiErrorMessage(error, '当前账号无权查看浏览记录。'))
        return
      }
      if (cursor && getApiErrorCode(error) === 'HISTORY_CONTEXT_CHANGED') {
        setData(null)
        setRemove(null)
        setNotice('浏览记录已在其他设备更新，请刷新。')
      }
      setFailure(getApiErrorMessage(error, '暂时无法加载浏览记录，请重试。'))
    } finally {
      if (current.current === request && !request.signal.aborted && sameAccount()) setLoading(false)
    }
  }, [session, sameAccount, setRemove])

  useEffect(() => {
    void load(null)
    const onFocus = () => {
      if (!action.current && !revokedRef.current && current.current && !document.hidden) void load(null)
    }
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted && !action.current && !revokedRef.current && !document.hidden) void load(null)
    }
    window.addEventListener('focus', onFocus)
    window.addEventListener('pageshow', onPageShow)
    return () => {
      current.current?.abort()
      action.current?.abort()
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('pageshow', onPageShow)
    }
  }, [load])

  async function submitRemoval() {
    const pending = removeRef.current
    if (!pending || action.current) return
    if (data && data.generation !== pending.generation) {
      setRemove(null)
      setNotice('浏览记录已在其他设备更新。请核对后再删除。')
      return
    }
    const operation = new AbortController()
    action.current = operation
    current.current?.abort()
    setLoading(false)
    setSaving(true)
    setFailure(null)
    setNotice('')
    try {
      const result = await deleteBrowsingHistory(session, pending.context, pending.productId, operation.signal)
      if (operation.signal.aborted || !sameAccount()) return
      rememberHistoryContext(session, result)
      setData(previous => previous && ({
        ...previous, ...result, nextCursor: null,
        items: pending.productId === undefined ? [] : previous.items.filter(item => item.product.id !== pending.productId),
      }))
      setRemove(null)
      setNotice(pending.productId === undefined ? '浏览记录已清空。' : '已移除这条浏览记录。')
      void load(null)
    } catch (error) {
      if (operation.signal.aborted || !sameAccount()) return
      setRemove(null)
      const status = getErrorStatus(error)
      if (status === 401 || status === 403 || status === 404) {
        revokedRef.current = true
        setData(null)
        setNotice('')
        clearHistoryContextCache(session)
        setFailure(status === 404 ? '最近浏览功能暂不可用。' : getApiErrorMessage(error, '当前账号无权操作浏览记录。'))
      } else if (getApiErrorCode(error) === 'HISTORY_CONTEXT_CHANGED') {
        setNotice('浏览记录已在其他设备更新。请核对后再删除。')
        setData(null)
        void load(null)
      } else {
        setFailure(getApiErrorMessage(error, '暂时无法确认移除结果，请刷新。'))
      }
    } finally {
      if (action.current === operation) action.current = null
      if (!operation.signal.aborted && sameAccount()) setSaving(false)
    }
  }

  const items = data?.items ?? []
  return (
    <main className="mx-auto max-w-4xl space-y-5 pb-6" data-testid="browsing-history">
      <Link to="/profile" className="inline-flex min-h-11 items-center gap-2 text-sm text-[var(--color-text-secondary)] hover:text-[var(--color-primary)]">
        <ArrowLeft size={16} aria-hidden="true" /> 返回我的
      </Link>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-heading text-2xl font-bold sm:text-3xl">最近浏览</h1>
          <p className="mt-1 text-sm text-[var(--color-text-muted)]">最近 30 天，最多 50 件商品。只对你的账号可见。</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn-secondary inline-flex min-h-11 items-center gap-1.5 px-3 text-sm"
            onClick={() => { setNotice(''); void load(null) }} disabled={loading || saving}>
            <RefreshCw size={15} aria-hidden="true" /> 刷新
          </button>
          <button type="button" className="btn-secondary inline-flex min-h-11 items-center gap-1.5 px-3 text-sm"
            onClick={() => { if (data) setRemove({ context: data.context, generation: data.generation }) }} disabled={!data || loading || saving}>
            <Trash2 size={15} aria-hidden="true" /> 清空记录
          </button>
        </div>
      </header>
      <p role="status" className={notice ? 'text-sm text-[var(--color-text-muted)]' : 'sr-only'}>{notice}</p>
      {failure && <p role="alert" className="rounded-xl border border-[var(--color-border)] p-4 text-sm">{failure}</p>}
      {!data && loading && <p role="status" className="py-10 text-center text-sm">正在加载最近浏览…</p>}
      {data && !loading && !items.length && !data.nextCursor && (
        <div className="rounded-2xl border border-[var(--color-border)] py-12 text-center">
          <History aria-hidden="true" className="mx-auto mb-3 text-[var(--color-text-muted)]" />
          <p className="font-semibold">还没有浏览记录</p>
          <Link to="/" className="btn-primary mt-4 inline-flex min-h-11 items-center px-4 text-sm">去逛商城</Link>
        </div>
      )}
      {!!items.length && (
        <ul className="grid gap-2.5">
          {items.map(({product, lastViewedAt}) => {
            const visibility = readAvailabilityStatus(product)
            const cover = product.imageUrl
            return (
              <li key={product.id} className="relative flex min-w-0 items-center gap-1 rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1.5 sm:px-3">
                <Link to={'/product/' + product.id} className="flex min-w-0 flex-1 items-center gap-3 rounded-xl p-1.5 focus-visible:outline-2 focus-visible:outline-[var(--color-primary)]">
                  <span className="relative grid h-14 w-14 shrink-0 place-items-center overflow-hidden rounded-xl bg-[var(--color-primary-tint)] text-[var(--color-primary)] sm:h-16 sm:w-16">
                    <Image aria-hidden="true" size={18} />
                    {cover && <img src={cover} alt="" width={64} height={64} loading="lazy" decoding="async"
                      className="absolute inset-0 h-full w-full object-cover" onError={e => { e.currentTarget.hidden = true }} />}
                  </span>
                  <span className="min-w-0 flex-1 space-y-1">
                    <span className="block truncate text-sm font-semibold sm:text-base">{product.name}</span>
                    <span className="flex flex-wrap items-center gap-x-2 text-xs text-[var(--color-text-muted)]">
                      <span className="font-semibold text-[var(--color-primary)]">{product.price.toLocaleString('zh-CN')} {product.hasPriceRange ? '积分起' : '积分'}</span>
                      {visibility === 'unavailable' && <span>暂不可兑换</span>}
                      {visibility === 'unknown' && <span>状态待确认</span>}
                      <time dateTime={lastViewedAt}>{formatDateTime(lastViewedAt, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</time>
                    </span>
                  </span>
                  <ChevronRight size={15} aria-hidden="true" className="hidden shrink-0 text-[var(--color-text-muted)] sm:block" />
                </Link>
                <button type="button" aria-label={'移除 ' + product.name} disabled={saving || loading}
                  className="inline-grid h-11 w-11 shrink-0 place-items-center rounded-xl text-[var(--color-text-muted)] hover:bg-[var(--color-primary-tint)]"
                  onClick={() => { if (data) setRemove({ productId: product.id, context: data.context, generation: data.generation }) }}>
                  <X aria-hidden="true" size={18} />
                </button>
              </li>
            )
          })}
        </ul>
      )}
      {data?.nextCursor && (
        <div className="flex justify-center">
          <button type="button" className="btn-secondary min-h-11 px-6 text-sm" disabled={loading || saving}
            onClick={() => void load(data.nextCursor)}>{loading ? '加载中…' : '查看更多'}</button>
        </div>
      )}
      <ConfirmDialog open={remove !== null} onOpenChange={open => { if (!open) setRemove(null) }}
        title={remove?.productId === undefined ? '清空浏览记录？' : '移除这条浏览记录？'}
        description="该操作会同步到你的其他设备，不会影响收藏或订单。"
        confirmLabel={remove?.productId === undefined ? '确认清空' : '确认移除'}
        loading={saving} onConfirm={() => void submitRemoval()} testId="browsing-history-remove-confirm" />
    </main>
  )
}
