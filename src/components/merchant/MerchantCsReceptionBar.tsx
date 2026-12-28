import type { ReactNode } from 'react'
import { Eye, Lock, PlayCircle, UserCheck, UserMinus } from 'lucide-react'
import type { MerchantMemberSelf, ViewerAccess } from '../../types/support'
import {
  CHAT_MUTED_TEXT_CLASS,
  CHAT_PRIMARY_ACTION_BUTTON_CLASS,
  CHAT_SECONDARY_ACTION_BUTTON_CLASS,
} from '../support/chatStyles'
import { VIEWER_ACCESS_MODE_LABELS } from './merchantCsAccess'

export interface MerchantCsReceptionBarProps {
  channel: 'pre_sales' | 'after_sales'
  self: MerchantMemberSelf
  viewerAccess: ViewerAccess
  claimedBy: { id: number; nickname: string | null } | null
  busy: boolean
  onClaim?: () => void
  onActivateAndClaim?: () => void
  onRelease?: () => void
  onTakeover?: () => void
  extraActions?: ReactNode
}

/**
 * Unified reception & bystander banner shared by pre-sales and after-sales sheets.
 * Enforces consistent wording, visual hierarchy, and mobile+desktop wrapping.
 */
export function MerchantCsReceptionBar({
  channel,
  self,
  viewerAccess,
  claimedBy,
  busy,
  onClaim,
  onActivateAndClaim,
  onRelease,
  onTakeover,
  extraActions,
}: MerchantCsReceptionBarProps) {
  const isBystanderReadOnly = viewerAccess.canReadFullText && !viewerAccess.canEmitPublicReceipt
  const isDutyInactive = Boolean(self.dutyStatus && self.dutyStatus !== 'active')
  const testPrefix = channel === 'pre_sales' ? 'merchant-pre-sales' : 'merchant-ticket'

  const hasActions =
    (viewerAccess.canClaim && (onClaim || onActivateAndClaim))
    || (viewerAccess.canRelease && onRelease)
    || (viewerAccess.canTakeover && onTakeover)
    || Boolean(extraActions)

  return (
    <div className="flex flex-col gap-1.5" data-testid={`${testPrefix}-reception-bar`}>
      {isBystanderReadOnly && (
        <div
          role="status"
          className="rounded-xl border border-[color-mix(in_srgb,var(--color-primary)_25%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_10%,var(--color-surface))] px-3 py-1.5 text-xs text-[var(--color-text)] flex items-start gap-2"
          data-testid={`${testPrefix}-bystander-banner`}
        >
          <Eye className="w-4 h-4 text-[var(--color-chat-action)] shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-0.5">
            <p className="font-semibold">
              {VIEWER_ACCESS_MODE_LABELS[viewerAccess.mode]}
              {claimedBy ? ` · 当前由 ${claimedBy.nickname ?? `客服 #${claimedBy.id}`} 接待中` : ''}
            </p>
            <p className={CHAT_MUTED_TEXT_CLASS}>
              旁观浏览仅用于查看全文，不能直接替他人回复或关闭，且不会触发买家侧「商家已读」。
              {viewerAccess.canTakeover ? '如需亲自接手，请点击「强制接管」。' : ''}
            </p>
          </div>
        </div>
      )}

      {hasActions && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs border-t border-[var(--color-border)] pt-1.5">
          {viewerAccess.canClaim && isDutyInactive && onActivateAndClaim ? (
            <button
              type="button"
              className={`${CHAT_PRIMARY_ACTION_BUTTON_CLASS} rounded-lg px-2.5 py-1 text-xs inline-flex items-center gap-1 cursor-pointer disabled:opacity-50`}
              disabled={busy}
              data-testid={`${testPrefix}-claim`}
              data-activate-duty="true"
              onClick={onActivateAndClaim}
            >
              <PlayCircle className="w-3.5 h-3.5" aria-hidden="true" />
              开始接待并认领
            </button>
          ) : viewerAccess.canClaim && onClaim ? (
            <button
              type="button"
              className={`${channel === 'pre_sales' ? CHAT_PRIMARY_ACTION_BUTTON_CLASS : CHAT_SECONDARY_ACTION_BUTTON_CLASS} rounded-lg px-2.5 py-1 text-xs inline-flex items-center gap-1 cursor-pointer disabled:opacity-50`}
              disabled={busy}
              data-testid={`${testPrefix}-claim`}
              onClick={onClaim}
            >
              <UserCheck className="w-3.5 h-3.5" aria-hidden="true" />
              认领接待
            </button>
          ) : null}

          {viewerAccess.canRelease && onRelease && (
            <button
              type="button"
              className={`${CHAT_SECONDARY_ACTION_BUTTON_CLASS} rounded-lg px-2.5 py-1 text-xs inline-flex items-center gap-1 cursor-pointer disabled:opacity-50`}
              disabled={busy}
              data-testid={`${testPrefix}-release`}
              onClick={onRelease}
            >
              <UserMinus className="w-3.5 h-3.5" aria-hidden="true" />
              释放接待
            </button>
          )}

          {viewerAccess.canTakeover && onTakeover && (
            <button
              type="button"
              className={`${CHAT_SECONDARY_ACTION_BUTTON_CLASS} rounded-lg px-2.5 py-1 text-xs inline-flex items-center gap-1 cursor-pointer disabled:opacity-50`}
              disabled={busy}
              data-testid={`${testPrefix}-takeover`}
              onClick={onTakeover}
            >
              <UserCheck className="w-3.5 h-3.5" aria-hidden="true" />
              强制接管
            </button>
          )}

          {!viewerAccess.canTakeover && !viewerAccess.canRelease && claimedBy && !viewerAccess.canReplyPublic && (
            <span className={`text-xs ${CHAT_MUTED_TEXT_CLASS}`}>
              当前由 {claimedBy.nickname ?? `客服 #${claimedBy.id}`} 接待中
            </span>
          )}

          {extraActions}
        </div>
      )}
    </div>
  )
}

export interface StrictModeClaimRequiredCardProps {
  channel: 'pre_sales' | 'after_sales'
  self: MerchantMemberSelf
  busy: boolean
  message: string
  onClaim: () => void
  onActivateAndClaim: () => void
  onBack: () => void
}

/**
 * Rendered inside pre-sales & after-sales sheets when GET detail returns `403 CONVERSATION_CLAIM_REQUIRED`.
 */
export function StrictModeClaimRequiredCard({
  channel,
  self,
  busy,
  message,
  onClaim,
  onActivateAndClaim,
  onBack,
}: StrictModeClaimRequiredCardProps) {
  const isDutyInactive = Boolean(self.dutyStatus && self.dutyStatus !== 'active')
  const testPrefix = channel === 'pre_sales' ? 'merchant-pre-sales' : 'merchant-ticket'

  return (
    <div
      className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5 flex flex-col items-center text-center gap-3 my-4"
      data-testid={`${testPrefix}-claim-required`}
    >
      <div className="rounded-full bg-[color-mix(in_srgb,var(--color-primary)_10%,var(--color-surface))] p-3 text-[var(--color-chat-action)]">
        <Lock className="w-5 h-5" aria-hidden="true" />
      </div>
      <div className="space-y-1">
        <h3 className="text-base font-semibold text-[var(--color-text)]">请先认领会话后再查看全文</h3>
        <p className={`text-sm ${CHAT_MUTED_TEXT_CLASS}`}>{message}</p>
        {isDutyInactive && self.canWrite && (
          <p className="text-xs text-[var(--color-warning-text)]">
            你当前处于非接待状态，点击下方按钮将自动切换为「接待中」并认领该会话。
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
        {self.canWrite ? (
          isDutyInactive ? (
            <button
              type="button"
              className={`${CHAT_PRIMARY_ACTION_BUTTON_CLASS} rounded-lg px-3 py-1.5 text-xs inline-flex items-center gap-1 cursor-pointer disabled:opacity-50`}
              disabled={busy}
              data-testid={`${testPrefix}-claim-required-activate`}
              onClick={onActivateAndClaim}
            >
              <PlayCircle className="w-4 h-4" aria-hidden="true" />
              {busy ? '处理中…' : '开始接待并认领'}
            </button>
          ) : (
            <button
              type="button"
              className={`${CHAT_PRIMARY_ACTION_BUTTON_CLASS} rounded-lg px-3 py-1.5 text-xs inline-flex items-center gap-1 cursor-pointer disabled:opacity-50`}
              disabled={busy}
              data-testid={`${testPrefix}-claim-required-submit`}
              onClick={onClaim}
            >
              <UserCheck className="w-4 h-4" aria-hidden="true" />
              {busy ? '认领中…' : '认领接待并查看全文'}
            </button>
          )
        ) : (
          <p className={`text-xs ${CHAT_MUTED_TEXT_CLASS}`}>店铺当前状态不可认领新会话。</p>
        )}
        <button type="button" className={`${CHAT_SECONDARY_ACTION_BUTTON_CLASS} rounded-lg px-3 py-1.5 text-xs cursor-pointer disabled:opacity-50`} disabled={busy} onClick={onBack}>
          返回列表
        </button>
      </div>
    </div>
  )
}
