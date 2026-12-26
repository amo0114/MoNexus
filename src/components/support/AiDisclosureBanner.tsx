import { useEffect, useState, type Ref } from 'react'
import { Link } from 'react-router-dom'
import { Bot, ChevronDown, ChevronUp, Clock, ShieldAlert } from 'lucide-react'
import { SUPPORTED_CS_AI_DISCLOSURE_VERSION } from '../../hooks/useCsConversationSync'
import { CHAT_ACTION_LINK_CLASS, CHAT_MUTED_TEXT_CLASS } from './chatStyles'

export type AiDisclosureContextMode = 'default' | 'new' | 'waiting_human' | 'human_active'

/**
 * Shared persistent AI disclosure banner (v1.2).
 *
 * Compliance red lines (OpenSpec R3a, presales-mobile-chat-ux, customer-service-ai-runtime):
 * - NEVER default-collapses or hides ANY mandatory v1.2 disclosure item: third-party AI notice,
 *   nowrap `《隐私政策》v1.2` link, AND sensitive-info warning are ALWAYS rendered & visible.
 * - NEVER closable and NEVER moved into the scrollable message stream.
 * - `bannerRef` binds strictly to the mandatory disclosure node (`cs-ai-disclosure-banner`) so
 *   2D viewport intersection checks reflect mandatory disclosure visibility only.
 * - Optional expandable `完整说明` shows full-length v1.2 wording & buyer reference boundary,
 *   and is disabled/auto-collapsed in keyboard/ultraCompact modes so sticky height budgets
 *   (95px disclosure-only / 145px–190px full) remain strictly stable.
 */
export default function AiDisclosureBanner({
  aiEnabled,
  aiDisclosureVersion,
  serviceHoursText,
  compact = false,
  copyVariant,
  ultraCompact = false,
  expandable = false,
  hideServiceHours = false,
  bannerRef,
}: {
  aiEnabled?: boolean
  aiDisclosureVersion?: string | null
  serviceHoursText?: string | null
  compact?: boolean
  /**
   * Decouples baseline v1.2 copy selection from compact strip layout density:
   * - `'compact'` (default when `compact` is true): existing pre-sales / desktop-workspace wording.
   * - `'full'` (default when `compact` is false, or passed explicitly for standalone after-sales `<1024px`):
   *   preserves exact full baseline v1.2 wording verbatim in the mandatory visible banner.
   */
  copyVariant?: 'compact' | 'full'
  /** Tighter density for ultra-short landscape soft-keyboard viewports (<280px or overflow fallback). */
  ultraCompact?: boolean
  /** Allow toggling optional supplementary full-text explanation (disabled automatically in ultraCompact). */
  expandable?: boolean
  /** Omit the standalone service-hours pill when the parent header already renders `cs-service-hours`. */
  hideServiceHours?: boolean
  contextMode?: AiDisclosureContextMode
  /** Ref attached strictly to the mandatory visible disclosure node for R3a 2D visibility verification. */
  bannerRef?: Ref<HTMLDivElement>
}) {
  const canExpand = Boolean(expandable && compact && !ultraCompact)
  const [expanded, setExpanded] = useState(false)

  useEffect(() => {
    if (!canExpand && expanded) {
      setExpanded(false)
    }
  }, [canExpand, expanded])

  const showDisclosure = Boolean(aiEnabled && aiDisclosureVersion === SUPPORTED_CS_AI_DISCLOSURE_VERSION)
  const showHours = Boolean(!hideServiceHours && serviceHoursText)
  if (!showDisclosure && !showHours) return null

  const isExpanded = canExpand && expanded
  const effectiveCopyVariant: 'compact' | 'full' = copyVariant ?? (compact ? 'compact' : 'full')
  const aiNoticePrefix =
    effectiveCopyVariant === 'full'
      ? '第三方 AI 模型可辅助生成客服回复，详见 '
      : '第三方 AI 模型可辅助回复，详见 '
  const sensitiveWarningText =
    effectiveCopyVariant === 'full'
      ? '请勿发送密码、卡密、授权令牌或个人敏感信息。'
      : '请勿发送密码、卡密、令牌或敏感信息。'

  return (
    <div className="flex flex-col gap-1.5" data-testid="cs-ai-disclosure-wrap">
      {showHours && (
        <div
          className={`inline-flex items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] text-xs ${CHAT_MUTED_TEXT_CLASS} ${
            compact ? 'px-2.5 py-1 max-w-full min-w-0' : 'px-3 py-1.5'
          }`}
          data-testid="cs-service-hours"
          title={compact ? `营业时间：${serviceHoursText}` : undefined}
        >
          <Clock className="w-3.5 h-3.5 shrink-0 text-[var(--color-chat-action)]" aria-hidden="true" />
          <span className={compact ? 'truncate' : undefined}>营业时间：{serviceHoursText}</span>
        </div>
      )}
      {showDisclosure && (
        <div
          className={
            compact || ultraCompact
              ? 'rounded-lg border border-[var(--color-primary-border-subtle)] bg-[color-mix(in_srgb,var(--color-primary)_6%,var(--color-surface))] text-[var(--color-text)]'
              : 'rounded-xl border border-[var(--color-primary-border-subtle)] bg-[color-mix(in_srgb,var(--color-primary)_8%,var(--color-surface))] text-[var(--color-text)]'
          }
        >
          {/* Mandatory persistent v1.2 disclosure node — bannerRef & testid bound strictly here */}
          <div
            ref={bannerRef}
            className={
              ultraCompact
                ? 'px-2 py-0.5 text-[10.5px] leading-[13px]'
                : compact
                  ? 'px-2 min-[390px]:px-2.5 py-1 text-[11.5px] leading-[16px]'
                  : 'px-3.5 py-2.5 text-xs leading-relaxed'
            }
            role="note"
            data-testid="cs-ai-disclosure-banner"
          >
            {compact || ultraCompact ? (
              <div className="flex flex-wrap min-[600px]:flex-nowrap items-start justify-between gap-x-1.5 gap-y-0.5 min-w-0">
                <div className="contents min-[600px]:flex min-[600px]:flex-wrap min-[600px]:items-baseline min-[600px]:gap-x-1.5 min-[600px]:gap-y-0.5 min-[600px]:min-w-0 min-[600px]:flex-1">
                  <div
                    className="flex items-start gap-1.5 min-w-0 flex-1 min-[600px]:flex-none"
                    data-testid="cs-ai-disclosure-notice"
                  >
                    <Bot
                      className={`shrink-0 ${CHAT_ACTION_LINK_CLASS} ${
                        ultraCompact ? 'w-3 h-3 mt-[1px]' : 'w-3.5 h-3.5 mt-[1px]'
                      }`}
                      aria-hidden="true"
                    />
                    <span className="min-w-0">
                      {aiNoticePrefix}
                      <Link
                        to={`/privacy?version=${encodeURIComponent(SUPPORTED_CS_AI_DISCLOSURE_VERSION)}`}
                        target="_blank"
                        rel="noreferrer"
                        className={`whitespace-nowrap ${CHAT_ACTION_LINK_CLASS} font-semibold underline underline-offset-2 decoration-1 hover:decoration-2`}
                      >
                        《隐私政策》v{SUPPORTED_CS_AI_DISCLOSURE_VERSION}
                      </Link>
                    </span>
                  </div>
                  <span
                    className="order-3 min-[600px]:order-none w-full min-[600px]:w-auto inline-flex max-w-full items-start gap-1 text-[var(--color-warning-text)] font-medium"
                    data-testid="cs-ai-disclosure-sensitive"
                  >
                    <ShieldAlert
                      className={`inline shrink-0 mt-[2px] ${
                        ultraCompact ? 'w-2.5 h-2.5' : 'w-3 h-3'
                      }`}
                      aria-hidden="true"
                    />
                    <span className="min-w-0">{sensitiveWarningText}</span>
                  </span>
                </div>
                {canExpand && (
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    onClick={() => setExpanded((prev) => !prev)}
                    className={`order-2 min-[600px]:order-none shrink-0 inline-flex items-center gap-0.5 rounded px-1 py-0 text-[11px] leading-4 font-semibold ${CHAT_ACTION_LINK_CLASS} hover:underline cursor-pointer focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)]`}
                    data-testid="cs-ai-disclosure-toggle"
                  >
                    <span>{isExpanded ? '收起' : '说明'}</span>
                    {isExpanded ? (
                      <ChevronUp className="w-3 h-3" aria-hidden="true" />
                    ) : (
                      <ChevronDown className="w-3 h-3" aria-hidden="true" />
                    )}
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-1">
                <p className="flex items-start gap-1.5" data-testid="cs-ai-disclosure-notice">
                  <Bot className={`w-4 h-4 mt-0.5 shrink-0 ${CHAT_ACTION_LINK_CLASS}`} aria-hidden="true" />
                  <span>
                    {aiNoticePrefix}
                    <Link
                      to={`/privacy?version=${encodeURIComponent(SUPPORTED_CS_AI_DISCLOSURE_VERSION)}`}
                      target="_blank"
                      rel="noreferrer"
                      className={`whitespace-nowrap ${CHAT_ACTION_LINK_CLASS} font-semibold underline underline-offset-2 decoration-1 hover:decoration-2`}
                    >
                      《隐私政策》v{SUPPORTED_CS_AI_DISCLOSURE_VERSION}
                    </Link>
                  </span>
                </p>
                <p
                  className="flex items-start gap-1.5 text-[var(--color-warning-text)] font-medium"
                  data-testid="cs-ai-disclosure-sensitive"
                >
                  <ShieldAlert className="w-3.5 h-3.5 mt-0.5 shrink-0" aria-hidden="true" />
                  <span>{sensitiveWarningText}</span>
                </p>
              </div>
            )}
          </div>

          {/* Optional expanded full-text details (never holds mandatory disclosure items) */}
          {isExpanded && (
            <div
              className={`border-t border-[var(--color-primary-border-subtle)] px-2.5 py-2 text-xs leading-relaxed space-y-1 ${CHAT_MUTED_TEXT_CLASS}`}
              data-testid="cs-ai-disclosure-extra"
            >
              <p className="text-[var(--color-text)]">
                第三方 AI 模型可辅助生成客服回复，详见{' '}
                <Link
                  to={`/privacy?version=${encodeURIComponent(SUPPORTED_CS_AI_DISCLOSURE_VERSION)}`}
                  target="_blank"
                  rel="noreferrer"
                  className={`whitespace-nowrap ${CHAT_ACTION_LINK_CLASS} font-semibold underline underline-offset-2 decoration-1 hover:decoration-2`}
                >
                  《隐私政策》v{SUPPORTED_CS_AI_DISCLOSURE_VERSION}
                </Link>
                。
              </p>
              <p className="text-[var(--color-warning-text)] font-medium">
                请勿发送密码、卡密、授权令牌或个人敏感信息。
              </p>
              <p>AI 回复仅供咨询参考，商品规格、交付方式与售后保障以商品详情页及订单记录为准。</p>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
