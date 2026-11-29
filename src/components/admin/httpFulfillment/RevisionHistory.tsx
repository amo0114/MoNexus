import { useEffect, useState } from 'react'
import { httpFulfillmentAdminApi as api, type HttpFulfillmentRevision } from '../../../api/adminHttpFulfillment'
import { formatDateTime } from '../../../utils/datetime'

export default function RevisionHistory({ id, activeRevisionId }: { id: string; activeRevisionId: string | null }) {
  const [items, setItems] = useState<HttpFulfillmentRevision[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [selected, setSelected] = useState('')
  const [detail, setDetail] = useState<HttpFulfillmentRevision | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [detailError, setDetailError] = useState(false)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let current = true
    setLoading(true)
    setError('')
    api.revisions(id).then(page => {
      if (current) { setItems(page.items); setCursor(page.nextCursor) }
    }).catch(() => { if (current) setError('加载修订历史失败') })
      .finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [id, activeRevisionId, reload])

  useEffect(() => {
    if (!selected) return
    let current = true
    setDetail(null)
    setDetailError(false)
    api.revision(id, selected).then(revision => { if (current) setDetail(revision) })
      .catch(() => { if (current) setDetailError(true) })
    return () => { current = false }
  }, [id, selected])

  async function loadMore() {
    if (!cursor || loading) return
    setLoading(true)
    setError('')
    try {
      const page = await api.revisions(id, cursor)
      setItems(current => [...current, ...page.items])
      setCursor(page.nextCursor)
    } catch { setError('加载修订历史失败') }
    finally { setLoading(false) }
  }

  return <section className="space-y-2 rounded-lg border border-[var(--color-border)] p-3">
    <h4 className="text-sm font-semibold">已发布修订</h4>
    {error && <p role="alert" className="text-sm">{error} <button type="button" className="btn-secondary" onClick={() => setReload(n => n + 1)}>重试</button></p>}
    {loading && <p role="status" className="text-sm">正在加载修订</p>}
    {!loading && !error && items.length === 0 && <p className="text-sm">尚未发布修订</p>}
    <ul className="space-y-1 text-sm">
      {items.map(item => <li key={item.id}>
        <button type="button" className="btn-secondary break-all" aria-pressed={selected === item.id}
          onClick={() => setSelected(item.id)}>
          {formatDateTime(item.createdAt)} · {item.id}{item.id === activeRevisionId ? '（活动）' : ''}
        </button>
      </li>)}
    </ul>
    {cursor && <button type="button" className="btn-secondary" disabled={loading} onClick={() => void loadMore()}>更多修订</button>}
    {detailError && <p role="alert">加载修订详情失败，请重新选择修订。</p>}
    {selected && !detailError && !detail && <p role="status">正在加载修订详情</p>}
    {detail && <div className="space-y-1 border-t border-[var(--color-border)] pt-2 text-sm">
      <h5 className="font-semibold">修订详情</h5>
      {detail.settings ? <dl className="space-y-1 break-all">
        <div><dt className="inline">名称 </dt><dd className="inline">{detail.settings.label}</dd></div>
        <div><dt className="inline">地址 </dt><dd className="inline">{detail.settings.baseUrl}</dd></div>
        <div><dt className="inline">密钥标识 </dt><dd className="inline">{detail.settings.keyId}</dd></div>
        <div><dt className="inline">协议 </dt><dd className="inline">v{detail.settings.protocolVersion}</dd></div>
        <div><dt className="inline">支持取消 </dt><dd className="inline">{detail.settings.supportsCancel ? '是' : '否'}</dd></div>
        <div><dt className="inline">允许外发 </dt><dd className="inline">{detail.settings.allowedInputKeys.join('、') || '无'}</dd></div>
      </dl> : <p>此修订的配置无法读取。</p>}
    </div>}
  </section>
}
