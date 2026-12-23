import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { ShieldAlert } from 'lucide-react'
import {
  fetchBanAppealAttachment,
  getBanAppeal,
  submitBanAppeal,
  supplementBanAppeal,
  withdrawBanAppeal,
} from '../api/banAppeal'
import { getApiErrorCode, getApiErrorMessage } from '../api/error'
import { maxMessageIdOf } from '../hooks/useCsConversationSync'
import { useChatBottomAnchor } from '../hooks/useChatBottomAnchor'
import { useAppStore } from '../stores/appStore'
import { IntentKey } from '../utils/governance'
import { banReasonLabel } from '../utils/banReasons'
import ConfirmDialog from '../components/ui/ConfirmDialog'
import ErrorState from '../components/ui/ErrorState'
import { Skeleton } from '../components/ui/Skeleton'
import ReplyComposer from '../components/support/ReplyComposer'
import TicketThread, { requesterThread } from '../components/support/TicketThread'
import { STATUS_LABELS, STATUS_TONE, formatTime } from '../components/support/supportLabels'
import type { BanAppealOverview, RequesterTicket } from '../types/support'

type View =
  | { kind: 'loading' }
  | { kind: 'ready'; data: BanAppealOverview }
  | { kind: 'ended'; message: string }
  | { kind: 'error'; message: string }

function readToken(state: unknown): string | null {
  const token = (state as { token?: unknown } | null)?.token
  return typeof token === 'string' ? token : null
}

/** The token lives only in router state; once it stops working the user must log in again. */
function endedMessage(err: unknown) {
  if (getApiErrorCode(err) === 'BAN_NOT_EFFECTIVE') return '账号已解封，请重新登录。'
  if (getApiErrorCode(err) === 'UNAUTHENTICATED') return '申诉页面已过期，请重新登录后继续。'
  return null
}

const OUTCOME_TEXT = {
  upheld: '复核结果：维持原处罚。此结果为终审，不能再次申诉。',
  released: '复核结果：已解除封禁，请重新登录。',
} as const

export default function BanAppealPage() {
  const location = useLocation()
  const token = readToken(location.state)
  const showToast = useAppStore((s) => s.showToast)
  const [view, setView] = useState<View>(
    token ? { kind: 'loading' } : { kind: 'ended', message: '请先登录，登录后即可查看封禁说明并提交申诉。' },
  )
  const [busy, setBusy] = useState(false)
  const [withdrawOpen, setWithdrawOpen] = useState(false)
  const intent = useRef(new IntentKey())

  const handleError = useCallback((err: unknown, fallback: string) => {
    const ended = endedMessage(err)
    if (ended) setView({ kind: 'ended', message: ended })
    else showToast(getApiErrorMessage(err, fallback), 'error')
  }, [showToast])

  const load = useCallback(async () => {
    if (!token) return
    setView({ kind: 'loading' })
    try {
      setView({ kind: 'ready', data: await getBanAppeal(token) })
    } catch (err) {
      const ended = endedMessage(err)
      if (ended) {
        setView({ kind: 'ended', message: ended })
      } else {
        setView({ kind: 'error', message: getApiErrorMessage(err, '加载失败，请稍后重试。') })
      }
    }
  }, [token])

  useEffect(() => { void load() }, [load])

  const loadAttachment = useCallback((id: number) => fetchBanAppealAttachment(token ?? '', id), [token])

  function applyAppeal(appeal: RequesterTicket) {
    setView((v) => (v.kind === 'ready' ? { kind: 'ready', data: { ...v.data, appeal } } : v))
  }

  async function send(body: string, files: File[], first: boolean) {
    if (!token) return false
    try {
      const key = intent.current.for({ first, body, files: files.map((f) => [f.name, f.size, f.lastModified]) })
      applyAppeal(await (first ? submitBanAppeal : supplementBanAppeal)(token, body, files, key))
      intent.current.reset()
      return true
    } catch (err) {
      handleError(err, '提交失败，请稍后重试')
      return false
    }
  }

  async function withdraw() {
    if (!token) return
    setBusy(true)
    try {
      applyAppeal(await withdrawBanAppeal(token))
    } catch (err) {
      handleError(err, '撤回失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="min-h-dvh bg-[var(--color-background)] px-4 py-8">
      <main className="mx-auto flex w-full max-w-2xl flex-col gap-4" data-testid="ban-appeal-page">
        <header className="flex items-center gap-2">
          <ShieldAlert className="h-6 w-6 text-[var(--color-danger)]" aria-hidden="true" />
          <h1 className="font-heading text-xl font-bold text-[var(--color-text)]">账号封禁申诉</h1>
        </header>

        {view.kind === 'loading' && (
          <div className="space-y-4" role="status" aria-label="正在加载申诉信息" data-testid="ban-appeal-loading">
            <div className="card p-5 space-y-3">
              <Skeleton className="h-5 w-32" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-3/4" />
            </div>
            <Skeleton className="h-40 w-full rounded-2xl" />
          </div>
        )}

        {view.kind === 'error' && (
          <section className="card p-5">
            <ErrorState
              title="申诉信息加载失败"
              description={view.message}
              onRetry={() => void load()}
              testId="ban-appeal-error"
              action={<Link to="/login" className="btn-secondary btn-sm">返回登录</Link>}
            />
          </section>
        )}

        {view.kind === 'ended' && (
          <section className="card p-5 flex flex-col items-start gap-3">
            <p className="text-sm text-[var(--color-text)]" data-testid="ban-appeal-ended">{view.message}</p>
            <Link to="/login" className="btn-primary btn-sm">去登录</Link>
          </section>
        )}

        {view.kind === 'ready' && (
          <>
            <section className="card p-4 sm:p-5 flex flex-col gap-2 text-sm">
              <p className="text-[var(--color-text)]">你的账号已被封禁，期间无法使用平台的其他功能。</p>
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[var(--color-text-muted)]">
                <dt>封禁原因</dt>
                <dd className="text-[var(--color-text)]" data-testid="ban-appeal-reason">{banReasonLabel(view.data.ban.reasonCode)}</dd>
                <dt>开始时间</dt>
                <dd className="text-[var(--color-text)]">{formatTime(view.data.ban.startsAt)}</dd>
                <dt>到期时间</dt>
                <dd className="text-[var(--color-text)]">{view.data.ban.expiresAt ? formatTime(view.data.ban.expiresAt) : '永久'}</dd>
              </dl>
            </section>

            {view.data.appeal ? (
              <AppealProgress
                appeal={view.data.appeal}
                busy={busy}
                loadAttachment={loadAttachment}
                onSupplement={(body, files) => send(body, files, false)}
                onWithdraw={() => setWithdrawOpen(true)}
              />
            ) : (
              <section className="card p-4 sm:p-5 flex flex-col gap-3">
                <h2 className="font-heading text-base font-semibold text-[var(--color-text)]">提交申诉</h2>
                <p className="text-xs text-[var(--color-text-muted)]">每次封禁只能申诉一次，请一次说明情况并附上必要的截图。平台会在复核后通过邮件通知你。</p>
                <ReplyComposer onSubmit={(body, files) => send(body, files, true)} submitLabel="提交申诉" placeholder="说明你认为封禁有误的理由" />
              </section>
            )}
          </>
        )}
      </main>
      <ConfirmDialog
        open={withdrawOpen}
        onOpenChange={setWithdrawOpen}
        title="撤回申诉？"
        description="撤回后本次封禁不能再申诉。"
        confirmLabel="撤回"
        tone="danger"
        onConfirm={() => { setWithdrawOpen(false); void withdraw() }}
      />
    </div>
  )
}

function AppealProgress({ appeal, busy, loadAttachment, onSupplement, onWithdraw }: {
  appeal: RequesterTicket
  busy: boolean
  loadAttachment: (id: number) => Promise<Blob>
  onSupplement: (body: string, files: File[]) => Promise<boolean>
  onWithdraw: () => void
}) {
  const active = appeal.status === 'open' || appeal.status === 'waiting_requester'
  const {
    scrollRef: threadScrollRef,
    contentRef: threadContentRef,
    onScroll: handleThreadScroll,
    scrollToBottom: scrollThreadToBottom,
  } = useChatBottomAnchor({
    scopeKey: `ban-appeal:${appeal.ticketNo}`,
    itemCount: appeal.messages.length,
    lastItemKey: maxMessageIdOf(appeal.messages),
  })
  return (
    <>
      <section className="card p-4 sm:p-5 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-heading text-base font-semibold text-[var(--color-text)]">申诉进度 · {appeal.ticketNo}</h2>
          <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold ${STATUS_TONE[appeal.status]}`} data-testid="ban-appeal-status">
            {STATUS_LABELS[appeal.status]}
          </span>
        </div>
        {appeal.appealOutcome && (
          <p className="rounded-xl bg-[var(--color-image-placeholder)] px-3 py-2.5 text-sm text-[var(--color-text)]" data-testid="ban-appeal-outcome">
            {OUTCOME_TEXT[appeal.appealOutcome]}
          </p>
        )}
        <div
          ref={threadScrollRef}
          onScroll={handleThreadScroll}
          className="max-h-[55dvh] sm:max-h-[480px] overflow-y-auto overscroll-contain"
          data-testid="ban-appeal-message-list"
        >
          <div ref={threadContentRef}>
            <TicketThread items={requesterThread(appeal.messages)} scope="requester" ticketNo={appeal.ticketNo} loadAttachment={loadAttachment} />
          </div>
        </div>
      </section>
      {active && (
        <section className="card p-4 sm:p-5 flex flex-col gap-3">
          <ReplyComposer
            onSubmit={async (body, files) => {
              const ok = await onSupplement(body, files)
              if (ok) scrollThreadToBottom()
              return ok
            }}
            submitLabel="补充说明"
            placeholder="补充新的情况或证据（最多 5 条）"
          />
          <div className="flex justify-end">
            <button type="button" className="text-xs text-[var(--color-text-muted)] hover:text-[var(--color-danger)] cursor-pointer" disabled={busy} onClick={onWithdraw}>
              撤回申诉
            </button>
          </div>
        </section>
      )}
    </>
  )
}
