import { useEffect, useRef, useState, type FormEvent } from 'react'
import { httpFulfillmentAdminApi as api, type HttpFulfillmentInstance, type HttpFulfillmentSettings } from '../../api/adminHttpFulfillment'
import { getApiErrorCode, getApiErrorMessage } from '../../api/error'
import { IntentKey } from '../../utils/governance'
import { formatDateTime } from '../../utils/datetime'
import RevisionHistory from './httpFulfillment/RevisionHistory'

const EMPTY: HttpFulfillmentSettings = {
  protocolVersion: 1, label: '', baseUrl: '', keyId: '', supportsCancel: false, allowedInputKeys: [],
}
const SECRET = /^[0-9a-f]{64}$/
const KEY_ID = /^[A-Za-z0-9._-]{1,64}$/
const INPUT_KEY = /^[A-Za-z][A-Za-z0-9_]{0,31}$/
const SLUG = /^[a-z][a-z0-9_]{0,26}$/

type Result = HttpFulfillmentInstance & { invalidOfferCount?: number; invalidOfferIds?: number[] }
type Operation = 'create' | 'draft' | 'rotate' | 'probe' | 'activate' | 'intake' | 'rewrap'

function operationError(error: unknown, action: Operation) {
  const response = (error as { response?: { status?: number; headers?: Record<string, unknown> } } | null)?.response
  const code = getApiErrorCode(error)
  if (response?.status === 409) return getApiErrorMessage(error, '草稿已发生变化，请刷新配置后重试。')
  if (action === 'probe') {
    if (response?.status === 403) return getApiErrorMessage(error, '没有执行探测的权限或需要重新验证。')
    if (response?.status === 429) {
      const seconds = Number(response.headers?.['retry-after'])
      return Number.isFinite(seconds) && seconds > 0 ? `探测次数过多，请在 ${seconds} 秒后重试。` : '探测次数过多，请稍后重试。'
    }
    if (response?.status === 502) return `远端探测失败，请检查地址、协议和凭据${code ? `（${code}）` : ''}。`
    return '探测未完成，请稍后重试。'
  }
  return getApiErrorMessage(error, '操作失败，请重试。')
}

function InstanceEditor({ id, onSaved, onClose }: {
  id: string | null
  onSaved: (result: Result) => void
  onClose: () => void
}) {
  const [instance, setInstance] = useState<HttpFulfillmentInstance | null>(null)
  const [settings, setSettings] = useState(EMPTY)
  const [allowedKeys, setAllowedKeys] = useState('')
  const [slug, setSlug] = useState('')
  const [secret, setSecret] = useState('')
  const [rotating, setRotating] = useState(false)
  const [rotateKeyId, setRotateKeyId] = useState('')
  const [history, setHistory] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [revisionLoad, setRevisionLoad] = useState(0)
  const intent = useRef(new IntentKey())
  const running = useRef(false)
  const mounted = useRef(false)

  useEffect(() => {
    mounted.current = true
    const key = intent.current
    return () => { mounted.current = false; key.reset() }
  }, [])

  function apply(result: HttpFulfillmentInstance) {
    setInstance(result)
    setSettings(result.draft ?? EMPTY)
    setAllowedKeys(result.draft?.allowedInputKeys.join('\n') ?? '')
    setSecret('')
    setRotateKeyId('')
    setRotating(false)
  }

  useEffect(() => {
    if (id === null) return
    let current = true
    setBusy(true)
    api.get(id).then(result => { if (current) apply(result) })
      .catch(err => { if (current) setError(getApiErrorMessage(err, '加载实例失败。')) })
      .finally(() => { if (current) setBusy(false) })
    return () => { current = false }
  }, [id, revisionLoad])

  async function run(action: Operation, input: unknown, send: (key: string) => Promise<Result>) {
    if (running.current || busy) return
    running.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await send(action === 'probe' ? '' : intent.current.for([id, action, input]))
      if (!mounted.current) return
      if (action !== 'probe') intent.current.reset()
      apply(result)
      setNotice(action === 'probe' ? '探测通过。'
        : action === 'activate' && result.invalidOfferCount
          ? `已发布，${result.invalidOfferCount} 个规格需要检查外发字段。规格 ID ${result.invalidOfferIds?.join('、') ?? ''}`
          : action === 'activate' ? '已发布。' : '已保存。')
      onSaved(result)
    } catch (err) {
      if (mounted.current) setError(operationError(err, action))
    } finally {
      running.current = false
      if (mounted.current) setBusy(false)
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (rotating && instance) {
      if (!KEY_ID.test(rotateKeyId) || !SECRET.test(secret)) {
        setError('请输入新的密钥标识及 64 位小写十六进制密钥。')
        return
      }
      const input = { expectedVersion: instance.version, keyId: rotateKeyId, credentials: { secret } }
      void run('rotate', input, key => api.rotate(instance.id, input, key))
      return
    }
    const keys = allowedKeys.split(/[\s,，]+/).filter(Boolean)
    const next = { ...settings, label: settings.label.trim(), baseUrl: settings.baseUrl.trim(), allowedInputKeys: keys }
    if (!next.label || next.label.length > 60 || !next.baseUrl || !KEY_ID.test(next.keyId)
      || keys.length > 16 || new Set(keys).size !== keys.length || keys.some(key => !INPUT_KEY.test(key))) {
      setError('请检查名称、地址、密钥标识和外发字段。外发字段最多 16 个，须互不重复并以英文字母开头。')
      return
    }
    if ((!instance || secret) && !SECRET.test(secret)) {
      setError('请输入 64 位小写十六进制密钥。')
      return
    }
    if (instance) {
      const input = { expectedVersion: instance.version, settings: next, ...(secret ? { credentials: { secret } } : {}) }
      void run('draft', input, key => api.draft(instance.id, input, key))
    } else if (id === null) {
      if (!SLUG.test(slug)) { setError('实例标识须以小写字母开头，最多 27 个小写字母、数字或下划线。'); return }
      const input = { slug, settings: next, credentials: { secret } }
      void run('create', input, key => api.create(input, key))
    }
  }

  function cancelInput() {
    intent.current.reset()
    setSecret('')
    setRotateKeyId('')
    setError('')
    setNotice('')
    if (instance) apply(instance)
    else onClose()
  }

  const version = instance ? { expectedVersion: instance.version } : null
  const editable = id === null || instance != null

  return <div className="space-y-4 rounded-xl border border-[var(--color-border)] p-4">
    {instance && <>
      <div className="space-y-1 text-sm">
        <p className="font-semibold">{instance.draft?.label ?? instance.id} · {instance.enabled ? '接单中' : '暂停接单'}</p>
        <p className="break-all text-[var(--color-text-muted)]">活动修订 {instance.activeRevisionId ?? '尚未发布'} · 更新于 {formatDateTime(instance.updatedAt)}</p>
        {!instance.encryptionReady && <p role="alert">服务器尚未配置集成凭据加密密钥。</p>}
      </div>
      {!rotating && version && <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-secondary" disabled={busy || !instance.credentialsConfigured}
          onClick={() => void run('probe', version, () => api.probe(instance.id, version))}>探测已保存草稿</button>
        <button type="button" className="btn-primary" disabled={busy || !instance.tested}
          onClick={() => void run('activate', version, key => api.activate(instance.id, version, key))}>发布已探测草稿</button>
        <button type="button" className="btn-secondary" disabled={busy || !instance.activeRevisionId}
          onClick={() => {
            const input = { ...version, enabled: !instance.enabled }
            void run('intake', input, key => api.intake(instance.id, input, key))
          }}>{instance.enabled ? '暂停接单' : '启用接单'}</button>
        <button type="button" className="btn-secondary" disabled={busy}
          onClick={() => { cancelInput(); setRotating(true) }}>轮换密钥</button>
        <button type="button" className="btn-secondary" disabled={busy}
          onClick={() => void run('rewrap', version, key => api.rewrap(instance.id, version, key))}>重封装密钥</button>
      </div>}
    </>}
    {notice && <p role="status" className="text-sm">{notice}</p>}
    {error && <p role="alert" className="text-sm text-[var(--color-danger-text)]">{error}</p>}
    {id && <button type="button" className="btn-secondary" disabled={busy} onClick={() => {
      cancelInput()
      setRevisionLoad(n => n + 1)
    }}>刷新实例配置</button>}
    {editable && <form onSubmit={submit} className="space-y-3" aria-label={rotating ? '轮换密钥' : id ? '实例草稿' : '新建履约实例'}>
      {!rotating && <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
        {id === null && <label className="text-sm">实例标识
          <input className="input mt-1" value={slug} maxLength={27} required onChange={e => setSlug(e.target.value)} />
        </label>}
        <label className="text-sm">供应商名称
          <input className="input mt-1" value={settings.label} maxLength={60} required onChange={e => setSettings({ ...settings, label: e.target.value })} />
        </label>
        <label className="text-sm">履约服务地址
          <input className="input mt-1" value={settings.baseUrl} maxLength={2048} required onChange={e => setSettings({ ...settings, baseUrl: e.target.value })} />
        </label>
        <label className="text-sm">密钥标识
          <input className="input mt-1" value={settings.keyId} maxLength={64} required onChange={e => setSettings({ ...settings, keyId: e.target.value })} />
        </label>
        <label className="text-sm sm:col-span-2">允许外发的字段键（每行一个）
          <textarea className="input mt-1" rows={3} value={allowedKeys} onChange={e => setAllowedKeys(e.target.value)} />
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={settings.supportsCancel} onChange={e => setSettings({ ...settings, supportsCancel: e.target.checked })} /> 支持远端取消
        </label>
      </fieldset>}
      {rotating && <label className="block text-sm">新密钥标识
        <input className="input mt-1" value={rotateKeyId} maxLength={64} required disabled={busy} onChange={e => setRotateKeyId(e.target.value)} />
      </label>}
      <label className="block text-sm">{rotating || !id ? '履约密钥' : '履约密钥（留空则沿用）'}
        <input className="input mt-1" type="password" autoComplete="new-password" spellCheck={false}
          value={secret} maxLength={64} required={rotating || !id} disabled={busy} onChange={e => setSecret(e.target.value)} />
      </label>
      <div className="flex flex-wrap gap-2">
        <button className="btn-primary" type="submit" disabled={busy || instance?.encryptionReady === false}>
          {rotating ? '保存轮换草稿' : id ? '保存草稿' : '创建实例'}
        </button>
        <button className="btn-secondary" type="button" disabled={busy} onClick={cancelInput}>取消编辑</button>
      </div>
    </form>}
    {id && <button className="btn-secondary" type="button" aria-expanded={history} onClick={() => setHistory(open => !open)}>修订历史</button>}
    {id && history && <RevisionHistory key={instance?.activeRevisionId ?? ''} id={id} activeRevisionId={instance?.activeRevisionId ?? null} />}
  </div>
}

export default function AdminHttpFulfillmentPanel() {
  const [items, setItems] = useState<HttpFulfillmentInstance[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let current = true
    setBusy(true)
    api.list().then(page => {
      if (current) { setItems(page.items); setCursor(page.nextCursor); setError('') }
    }).catch(() => { if (current) setError('加载供应商列表失败。') })
      .finally(() => { if (current) setBusy(false) })
    return () => { current = false }
  }, [reload])

  async function loadMore() {
    if (!cursor || busy) return
    setBusy(true)
    try {
      const page = await api.list(cursor)
      setItems(current => [...current, ...page.items.filter(item => !current.some(old => old.id === item.id))])
      setCursor(page.nextCursor)
      setError('')
    } catch { setError('加载供应商列表失败。') }
    finally { setBusy(false) }
  }

  return <section className="space-y-3 border-t border-[var(--color-border)] py-4" aria-label="HTTP 履约供应商">
    <h3 className="font-semibold">HTTP 履约供应商</h3>
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className="btn-primary" onClick={() => setSelected('new')}>新建供应商</button>
      {items.map(item => <button key={item.id} type="button" className="btn-secondary" aria-pressed={selected === item.id}
        onClick={() => setSelected(item.id)}>{item.draft?.label ?? item.id} · {item.id}</button>)}
      {cursor && <button type="button" className="btn-secondary" disabled={busy} onClick={() => void loadMore()}>更多供应商</button>}
    </div>
    {busy && <p role="status" className="text-sm">正在加载供应商</p>}
    {error && <p role="alert" className="text-sm">{error} <button type="button" className="btn-secondary" disabled={busy} onClick={() => setReload(n => n + 1)}>重试</button></p>}
    {selected !== null && <InstanceEditor key={selected} id={selected === 'new' ? null : selected}
      onClose={() => setSelected(null)} onSaved={result => {
        setItems(current => current.some(item => item.id === result.id)
          ? current.map(item => item.id === result.id ? result : item)
          : [...current, result])
        setSelected(result.id)
      }} />}
  </section>
}
