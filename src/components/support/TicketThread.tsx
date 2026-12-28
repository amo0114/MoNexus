import { Fragment } from 'react'
import { Bot, Loader2, UserRoundCheck } from 'lucide-react'
import type { AdminMessage, MemberMessage, RequesterMessage, TicketAttachment } from '../../types/support'
import type { OptimisticOutgoingMessage } from './optimisticOutgoing'
import AttachmentThumb from './AttachmentThumb'
import {
  CHAT_ACTION_LINK_CLASS,
  CHAT_BUBBLE_AI_MERCHANT_CLASS,
  CHAT_BUBBLE_BASE_CLASS,
  CHAT_BUBBLE_MERCHANT_NOTE_CLASS,
  CHAT_BUBBLE_MINE_CLASS,
  CHAT_BUBBLE_PLATFORM_NOTE_CLASS,
  CHAT_BUBBLE_THEIRS_AI_CLASS,
  CHAT_BUBBLE_THEIRS_CLASS,
  CHAT_EVENT_ROW_CLASS,
  CHAT_MUTED_TEXT_CLASS,
  CHAT_TIME_DIVIDER_CLASS,
} from './chatStyles'
import { computeChatTimeDividers } from './chatTimeline'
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
  readWatermarkMessageId = null,
  registerMessageElement,
  optimisticItems = [],
}: {
  items: ThreadItem[]
  scope: 'requester' | 'admin'
  ticketNo: string
  loadAttachment?: (attachmentId: number) => Promise<Blob>
  /** When true, render an explicit "转人工客服" button beneath each AI reply. */
  showAiHandoff?: boolean
  handoffBusy?: boolean
  onRequestHuman?: () => void
  /** Single latest eligible buyer message ID displaying `商家已读` (merchant after-sales buyer view only). */
  readWatermarkMessageId?: number | null
  /** Optional bubble DOM registration callback for merchant real-visibility read-receipt dwell tracking. */
  registerMessageElement?: (messageId: number, el: HTMLElement | null) => void
  /** Optional local optimistic outgoing items rendered cleanly at the tail (never alters server messages or read watermarks). */
  optimisticItems?: readonly OptimisticOutgoingMessage[]
}) {
  const timeDividers = computeChatTimeDividers(items, (item) => item.createdAt)

  return (
    <ol className="flex flex-col gap-2.5" aria-label="工单对话">
      {items.map((item, idx) => {
        const divider = timeDividers[idx]
        if (item.kind === 'event') {
          return (
            <Fragment key={item.id}>
              {divider && (
                <li className={CHAT_TIME_DIVIDER_CLASS} data-testid="chat-time-divider">
                  <time dateTime={item.createdAt}>{divider}</time>
                </li>
              )}
              <li className={CHAT_EVENT_ROW_CLASS} data-testid="support-event" title={formatTime(item.createdAt)}>
                {item.noteLabel && <span className="font-semibold">[内部] </span>}
                {item.body}
                <span className="sr-only">（{formatTime(item.createdAt)}）</span>
              </li>
            </Fragment>
          )
        }
        // Platform and merchant notes get different colours so nobody mistakes whose note it is.
        const tone = item.noteLabel === '平台内部备注'
          ? CHAT_BUBBLE_PLATFORM_NOTE_CLASS
          : item.noteLabel
            ? CHAT_BUBBLE_MERCHANT_NOTE_CLASS
            : item.side === 'mine'
              ? item.isAi
                ? CHAT_BUBBLE_AI_MERCHANT_CLASS
                : CHAT_BUBBLE_MINE_CLASS
              : item.isAi
                ? CHAT_BUBBLE_THEIRS_AI_CLASS
                : CHAT_BUBBLE_THEIRS_CLASS
        const hideSelfAuthor = item.side === 'mine' && !item.noteLabel && !item.isAi && item.authorLabel === '我'
        return (
          <Fragment key={item.id}>
            {divider && (
              <li className={CHAT_TIME_DIVIDER_CLASS} data-testid="chat-time-divider">
                <time dateTime={item.createdAt}>{divider}</time>
              </li>
            )}
            <li className={`flex flex-col gap-1 max-w-[88%] ${item.side === 'mine' ? 'self-end items-end' : 'self-start items-start'}`} data-testid="support-message">
              {hideSelfAuthor ? (
                <span className="sr-only">我发送于 {formatTime(item.createdAt)}</span>
              ) : (
                <span className={`inline-flex flex-wrap items-center gap-1.5 text-xs ${CHAT_MUTED_TEXT_CLASS}`}>
                  {item.noteLabel && <span className="font-semibold text-[var(--color-warning-text)]">{item.noteLabel} · </span>}
                  {item.isAi && (
                    <span className={`inline-flex items-center gap-0.5 rounded-full bg-[color-mix(in_srgb,var(--color-primary)_10%,var(--color-surface))] px-1.5 py-0.5 text-[10px] font-semibold ${CHAT_ACTION_LINK_CLASS}`} data-testid="ai-sender-badge">
                      <Bot className="w-3 h-3" aria-hidden="true" />AI
                    </span>
                  )}
                  <span>{item.authorLabel}</span>
                  <span className="sr-only">发送于 {formatTime(item.createdAt)}</span>
                </span>
              )}
              <div
                ref={registerMessageElement ? (el) => registerMessageElement(item.id, el) : undefined}
                className={`${CHAT_BUBBLE_BASE_CLASS} text-sm ${tone}`}
                title={formatTime(item.createdAt)}
              >
                {item.body}
              </div>
              {item.isAi && item.knowledgeVersionId != null && (
                <div className={`text-[11px] ${CHAT_MUTED_TEXT_CLASS}`} data-testid="ai-knowledge-meta">
                  引用知识版本 #{item.knowledgeVersionId}
                  {item.citedKnowledgeItemIds && item.citedKnowledgeItemIds.length > 0
                    ? ` · 条目 ${item.citedKnowledgeItemIds.join(', ')}`
                    : ''}
                </div>
              )}
              {item.isAi && showAiHandoff && onRequestHuman && (
                <button
                  type="button"
                  className={`inline-flex items-center gap-1 text-xs font-semibold ${CHAT_ACTION_LINK_CLASS} hover:underline cursor-pointer disabled:opacity-50`}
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
              {readWatermarkMessageId !== null
                && item.id === readWatermarkMessageId
                && item.side === 'mine'
                && !item.isAi
                && !item.noteLabel && (
                  <span
                    className={`text-[11px] leading-4 ${CHAT_MUTED_TEXT_CLASS}`}
                    data-testid="cs-read-receipt-watermark"
                  >
                    商家已读
                  </span>
                )}
            </li>
          </Fragment>
        )
      })}
      {optimisticItems.map((opt) => {
        const tone = opt.internal ? CHAT_BUBBLE_MERCHANT_NOTE_CLASS : CHAT_BUBBLE_MINE_CLASS
        const displayBody = opt.body.trim() ? opt.body : (opt.attachmentCount ? `[已选择 ${opt.attachmentCount} 张图片]` : '')
        return (
          <li
            key={opt.clientId}
            className="flex flex-col gap-1 max-w-[88%] self-end items-end"
            data-testid="support-optimistic-message"
            data-send-status={opt.status}
          >
            <span className="sr-only">{opt.internal ? '店内备注发送中' : '我发送的消息'}</span>
            {opt.internal && (
              <span className={`inline-flex items-center gap-1 text-xs ${CHAT_MUTED_TEXT_CLASS}`}>
                <span className="font-semibold text-[var(--color-warning-text)]">店内备注</span>
              </span>
            )}
            <div className={`${CHAT_BUBBLE_BASE_CLASS} text-sm ${tone}`}>
              {displayBody}
            </div>
            <span
              className={`inline-flex items-center gap-1 text-[11px] leading-4 ${CHAT_MUTED_TEXT_CLASS}`}
              role="status"
              data-testid="support-optimistic-status"
            >
              <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
              发送中…
            </span>
          </li>
        )
      })}
    </ol>
  )
}
