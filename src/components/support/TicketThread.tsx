import { Bot, UserRoundCheck } from 'lucide-react'
import type { AdminMessage, MemberMessage, RequesterMessage, TicketAttachment } from '../../types/support'
import AttachmentThumb from './AttachmentThumb'
import { formatTime } from './supportLabels'

export interface ThreadItem {
  id: number
  kind: 'message' | 'event'
  /** "mine" sits on the right; everything else on the left. */
  side: 'mine' | 'theirs'
  authorLabel: string
  /** True when the server recorded senderType === 'ai' (persisted even if AI is later disabled). */
  isAi?: boolean
  /** Staff/admin audit trace for AI replies. */
  knowledgeVersionId?: number | null
  citedKnowledgeItemIds?: string[] | null
  /** Set on notes the requester never sees: which side's internal note it is. */
  noteLabel: string | null
  body: string
  createdAt: string
  attachments: TicketAttachment[]
}

const REQUESTER_AUTHOR: Record<RequesterMessage['author'], string> = { requester: '我', platform: '平台客服', merchant: '店铺客服', system: '系统' }

export function requesterThread(messages: RequesterMessage[], merchantName?: string | null): ThreadItem[] {
  return messages.map((m) => {
    const isAi = m.senderType === 'ai'
    const fallbackLabel = m.author === 'merchant'
      ? isAi
        ? `${merchantName ?? '商家'} · AI 客服`
        : merchantName
          ? `${merchantName} · 客服`
          : REQUESTER_AUTHOR.merchant
      : REQUESTER_AUTHOR[m.author]
    return {
      id: m.id,
      kind: m.kind,
      side: m.author === 'requester' ? 'mine' : 'theirs',
      authorLabel: m.authorDisplayName || fallbackLabel,
      isAi,
      noteLabel: null,
      body: m.body,
      createdAt: m.createdAt,
      attachments: m.attachments,
    }
  })
}

const ROLE_LABEL: Record<AdminMessage['authorRole'], string> = { user: '用户', merchant: '商家', admin: '管理员', system: '系统' }

export function adminThread(messages: AdminMessage[]): ThreadItem[] {
  return messages.map((m) => {
    const isAi = m.senderType === 'ai'
    return {
      id: m.id,
      kind: m.kind,
      side: m.authorRole === 'admin' ? 'mine' : 'theirs',
      authorLabel: isAi
        ? '商家 · AI 客服'
        : m.author
          ? `${ROLE_LABEL[m.authorRole]} · ${m.author.nickname || m.author.email}`
          : ROLE_LABEL[m.authorRole],
      isAi,
      knowledgeVersionId: m.knowledgeVersionId ?? null,
      citedKnowledgeItemIds: m.citedKnowledgeItemIds ?? null,
      noteLabel: m.visibility === 'internal' ? '平台内部备注' : m.visibility === 'merchant_internal' ? '商家内部备注' : null,
      body: m.body,
      createdAt: m.createdAt,
      attachments: m.attachments,
    }
  })
}

const MEMBER_AUTHOR: Record<MemberMessage['author'], string> = { buyer: '买家', merchant: '店铺', platform: '平台客服', system: '系统' }

export function memberThread(messages: MemberMessage[]): ThreadItem[] {
  return messages.map((m) => {
    const isAi = m.senderType === 'ai'
    return {
      id: m.id,
      kind: m.kind,
      side: m.author === 'merchant' ? 'mine' : 'theirs',
      authorLabel: isAi ? 'AI 客服' : (m.authorName ?? MEMBER_AUTHOR[m.author]),
      isAi,
      knowledgeVersionId: m.knowledgeVersionId ?? null,
      citedKnowledgeItemIds: m.citedKnowledgeItemIds ?? null,
      noteLabel: m.visibility === 'merchant_internal' ? '店内备注' : null,
      body: m.body,
      createdAt: m.createdAt,
      attachments: m.attachments,
    }
  })
}

export default function TicketThread({
  items,
  scope,
  ticketNo,
  loadAttachment,
  showAiHandoff = false,
  handoffBusy = false,
  onRequestHuman,
}: {
  items: ThreadItem[]
  scope: 'requester' | 'admin'
  ticketNo: string
  loadAttachment?: (attachmentId: number) => Promise<Blob>
  /** When true, render an explicit "转人工客服" button beneath each AI reply. */
  showAiHandoff?: boolean
  handoffBusy?: boolean
  onRequestHuman?: () => void
}) {
  return (
    <ol className="flex flex-col gap-3" aria-label="工单对话">
      {items.map((item) => {
        if (item.kind === 'event') {
          return (
            <li key={item.id} className="self-center text-xs text-[var(--color-text-muted)] text-center px-3" data-testid="support-event">
              {item.noteLabel && <span className="font-semibold">[内部] </span>}
              {item.body} · {formatTime(item.createdAt)}
            </li>
          )
        }
        // Platform and merchant notes get different colours so nobody mistakes whose note it is.
        const tone = item.noteLabel === '平台内部备注'
          ? 'bg-[var(--color-warning-bg)] border-[var(--color-warning-border)]'
          : item.noteLabel
            ? 'bg-[color-mix(in_srgb,var(--color-cta)_10%,transparent)] border-[color-mix(in_srgb,var(--color-cta)_35%,transparent)]'
            : item.side === 'mine'
              ? 'bg-[var(--color-primary-tint)] border-[var(--color-primary-border-subtle)]'
              : 'bg-[var(--color-surface)] border-[var(--color-border)]'
        return (
          <li key={item.id} className={`flex flex-col gap-1 max-w-[88%] ${item.side === 'mine' ? 'self-end items-end' : 'self-start items-start'}`} data-testid="support-message">
            <span className="inline-flex flex-wrap items-center gap-1.5 text-xs text-[var(--color-text-muted)]">
              {item.noteLabel && <span className="font-semibold text-[var(--color-warning-text)]">{item.noteLabel} · </span>}
              {item.isAi && (
                <span className="inline-flex items-center gap-0.5 rounded-full bg-[var(--color-primary-tint)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--color-primary)]" data-testid="ai-sender-badge">
                  <Bot className="w-3 h-3" aria-hidden="true" />AI
                </span>
              )}
              <span>{item.authorLabel} · {formatTime(item.createdAt)}</span>
            </span>
            <div className={`rounded-2xl border px-3.5 py-2.5 text-sm text-[var(--color-text)] whitespace-pre-wrap break-words ${tone}`}>
              {item.body}
            </div>
            {item.isAi && item.knowledgeVersionId != null && (
              <div className="text-[11px] text-[var(--color-text-muted)]" data-testid="ai-knowledge-meta">
                引用知识版本 #{item.knowledgeVersionId}
                {item.citedKnowledgeItemIds && item.citedKnowledgeItemIds.length > 0
                  ? ` · 条目 ${item.citedKnowledgeItemIds.join(', ')}`
                  : ''}
              </div>
            )}
            {item.isAi && showAiHandoff && onRequestHuman && (
              <button
                type="button"
                className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--color-primary)] hover:underline cursor-pointer disabled:opacity-50"
                disabled={handoffBusy}
                onClick={onRequestHuman}
                data-testid="ai-reply-handoff-button"
              >
                <UserRoundCheck className="w-3.5 h-3.5" aria-hidden="true" />
                未解决？转人工客服
              </button>
            )}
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
