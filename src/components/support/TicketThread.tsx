import type { AdminMessage, RequesterMessage, TicketAttachment } from '../../types/support'
import AttachmentThumb from './AttachmentThumb'
import { formatTime } from './supportLabels'

export interface ThreadItem {
  id: number
  kind: 'message' | 'event'
  /** "mine" sits on the right; everything else on the left. */
  side: 'mine' | 'theirs'
  authorLabel: string
  internal: boolean
  body: string
  createdAt: string
  attachments: TicketAttachment[]
}

export function requesterThread(messages: RequesterMessage[]): ThreadItem[] {
  return messages.map((m) => ({
    id: m.id,
    kind: m.kind,
    side: m.author === 'requester' ? 'mine' : 'theirs',
    authorLabel: m.author === 'requester' ? '我' : m.author === 'platform' ? '平台客服' : '系统',
    internal: false,
    body: m.body,
    createdAt: m.createdAt,
    attachments: m.attachments,
  }))
}

const ROLE_LABEL: Record<AdminMessage['authorRole'], string> = { user: '用户', merchant: '商家', admin: '管理员', system: '系统' }

export function adminThread(messages: AdminMessage[]): ThreadItem[] {
  return messages.map((m) => ({
    id: m.id,
    kind: m.kind,
    side: m.authorRole === 'admin' ? 'mine' : 'theirs',
    authorLabel: m.author ? `${ROLE_LABEL[m.authorRole]} · ${m.author.nickname || m.author.email}` : ROLE_LABEL[m.authorRole],
    internal: m.visibility === 'internal',
    body: m.body,
    createdAt: m.createdAt,
    attachments: m.attachments,
  }))
}

export default function TicketThread({ items, scope, ticketNo, loadAttachment }: {
  items: ThreadItem[]
  scope: 'requester' | 'admin'
  ticketNo: string
  loadAttachment?: (attachmentId: number) => Promise<Blob>
}) {
  return (
    <ol className="flex flex-col gap-3" aria-label="工单对话">
      {items.map((item) => {
        if (item.kind === 'event') {
          return (
            <li key={item.id} className="self-center text-xs text-[var(--color-text-muted)] text-center px-3" data-testid="support-event">
              {item.internal && <span className="font-semibold">[内部] </span>}
              {item.body} · {formatTime(item.createdAt)}
            </li>
          )
        }
        const tone = item.internal
          ? 'bg-[var(--color-warning-bg)] border-[var(--color-warning-border)]'
          : item.side === 'mine'
            ? 'bg-[var(--color-primary-tint)] border-[var(--color-primary-border-subtle)]'
            : 'bg-[var(--color-surface)] border-[var(--color-border)]'
        return (
          <li key={item.id} className={`flex flex-col gap-1 max-w-[88%] ${item.side === 'mine' ? 'self-end items-end' : 'self-start items-start'}`} data-testid="support-message">
            <span className="text-xs text-[var(--color-text-muted)]">
              {item.internal && <span className="font-semibold text-[var(--color-warning-text)]">内部备注 · </span>}
              {item.authorLabel} · {formatTime(item.createdAt)}
            </span>
            <div className={`rounded-2xl border px-3.5 py-2.5 text-sm text-[var(--color-text)] whitespace-pre-wrap break-words ${tone}`}>
              {item.body}
            </div>
            {item.attachments.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {item.attachments.map((a) => <AttachmentThumb key={a.id} scope={scope} ticketNo={ticketNo} attachmentId={a.id} load={loadAttachment} />)}
              </div>
            )}
          </li>
        )
      })}
    </ol>
  )
}
