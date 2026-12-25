import type { Ref } from 'react'
import { Link } from 'react-router-dom'
import { Bot, Clock, ShieldAlert } from 'lucide-react'
import { SUPPORTED_CS_AI_DISCLOSURE_VERSION } from '../../hooks/useCsConversationSync'

export type AiDisclosureContextMode = 'default' | 'new' | 'waiting_human' | 'human_active'

export default function AiDisclosureBanner({
  aiEnabled,
  aiDisclosureVersion,
  serviceHoursText,
  compact = false,
  ultraCompact = false,
  hideServiceHours = false,
  bannerRef,
}: {
  aiEnabled?: boolean
  aiDisclosureVersion?: string | null
  serviceHoursText?: string | null
  compact?: boolean
  /** Tighter 2-line density for ultra-short landscape soft-keyboard viewports (<280px). */
  ultraCompact?: boolean
  /** Omit the standalone service-hours pill when the parent header already renders `cs-service-hours`. */
  hideServiceHours?: boolean
  contextMode?: AiDisclosureContextMode
  /** Ref attached to the visible disclosure node so callers can verify DOM visibility before submitting `aiDisclosureVersion`. */
  bannerRef?: Ref<HTMLDivElement>
}) {
  const showDisclosure = Boolean(aiEnabled && aiDisclosureVersion === SUPPORTED_CS_AI_DISCLOSURE_VERSION)
  const showHours = Boolean(!hideServiceHours && serviceHoursText)
  if (!showDisclosure && !showHours) return null

  return (
    <div className="flex flex-col gap-2" data-testid="cs-ai-disclosure-wrap">
      {showHours && (
        <div
          className={`inline-flex items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] text-xs text-[var(--color-text-muted)] ${
            compact ? 'px-2.5 py-1 max-w-full min-w-0' : 'px-3 py-1.5'
          }`}
          data-testid="cs-service-hours"
          title={compact ? `营业时间：${serviceHoursText}` : undefined}
        >
          <Clock className="w-3.5 h-3.5 shrink-0 text-[var(--color-primary)]" aria-hidden="true" />
          <span className={compact ? 'truncate' : undefined}>营业时间：{serviceHoursText}</span>
        </div>
      )}
      {showDisclosure && (
        <div
          ref={bannerRef}
          className={`rounded-xl border border-[var(--color-primary-border-subtle)] bg-[var(--color-primary-tint)] text-[var(--color-text)] ${
            ultraCompact
              ? 'px-2 py-0.5 text-[10.5px] leading-[13px]'
              : compact
                ? 'px-2.5 py-1.5 text-[11px] leading-[16px]'
                : 'px-3.5 py-2.5 text-xs leading-relaxed'
          }`}
          role="note"
          data-testid="cs-ai-disclosure-banner"
        >
          <div className={ultraCompact ? 'space-y-0' : compact ? 'space-y-0.5' : 'space-y-1'}>
            <p className="flex items-start gap-1.5">
              <Bot
                className={`shrink-0 text-[var(--color-primary)] ${
                  ultraCompact ? 'w-3 h-3 mt-[1px]' : compact ? 'w-3.5 h-3.5 mt-[1px]' : 'w-4 h-4 mt-0.5'
                }`}
                aria-hidden="true"
              />
              <span>
                {compact || ultraCompact ? '第三方 AI 模型可辅助回复，详见' : '第三方 AI 模型可辅助生成客服回复，详见'}
                {' '}
                <Link
                  to={`/privacy?version=${encodeURIComponent(SUPPORTED_CS_AI_DISCLOSURE_VERSION)}`}
                  target="_blank"
                  rel="noreferrer"
                  className="whitespace-nowrap text-[var(--color-chat-action)] font-semibold underline underline-offset-2 decoration-1 hover:decoration-2"
                >
                  《隐私政策》v{SUPPORTED_CS_AI_DISCLOSURE_VERSION}
                </Link>
              </span>
            </p>
            <p className="flex items-start gap-1.5 text-[var(--color-warning-text)] font-medium">
              <ShieldAlert
                className={`shrink-0 ${
                  ultraCompact ? 'w-3 h-3 mt-[1px]' : compact ? 'w-3.5 h-3.5 mt-[1px]' : 'w-3.5 h-3.5 mt-0.5'
                }`}
                aria-hidden="true"
              />
              <span>
                {compact || ultraCompact ? '请勿发送密码、卡密、令牌或敏感信息。' : '请勿发送密码、卡密、授权令牌或个人敏感信息。'}
              </span>
            </p>
          </div>
        </div>
      )}
    </div>
  )
}
