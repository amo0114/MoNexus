import { Link } from 'react-router-dom'
import { Bot, Clock, ShieldAlert } from 'lucide-react'
import { SUPPORTED_CS_AI_DISCLOSURE_VERSION } from '../../hooks/useCsConversationSync'

export default function AiDisclosureBanner({
  aiEnabled,
  aiDisclosureVersion,
  serviceHoursText,
  compact = false,
}: {
  aiEnabled?: boolean
  aiDisclosureVersion?: string | null
  serviceHoursText?: string | null
  compact?: boolean
}) {
  const showDisclosure = Boolean(aiEnabled && aiDisclosureVersion === SUPPORTED_CS_AI_DISCLOSURE_VERSION)
  if (!showDisclosure && !serviceHoursText) return null

  return (
    <div className="flex flex-col gap-2" data-testid="cs-ai-disclosure-wrap">
      {serviceHoursText && (
        <div
          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-1.5 text-xs text-[var(--color-text-muted)]"
          data-testid="cs-service-hours"
        >
          <Clock className="w-3.5 h-3.5 shrink-0 text-[var(--color-primary)]" aria-hidden="true" />
          <span>营业时间：{serviceHoursText}</span>
        </div>
      )}
      {showDisclosure && (
        <div
          className={`rounded-xl border border-[var(--color-primary-border-subtle)] bg-[var(--color-primary-tint)] text-xs text-[var(--color-text)] ${compact ? 'px-3 py-2' : 'px-3.5 py-2.5'}`}
          role="note"
          data-testid="cs-ai-disclosure-banner"
        >
          <div className="flex items-start gap-2">
            <Bot className="w-4 h-4 shrink-0 text-[var(--color-primary)] mt-0.5" aria-hidden="true" />
            <div className="space-y-1 leading-relaxed">
              <p>
                本会话支持由第三方 AI 模型辅助生成客服回复（隐私政策 v{SUPPORTED_CS_AI_DISCLOSURE_VERSION}），你可随时点击「转人工客服」改由店铺真人接待。
                {' '}
                <Link to="/privacy" target="_blank" rel="noreferrer" className="text-[var(--color-primary)] font-semibold hover:underline">
                  查看《隐私政策》
                </Link>
              </p>
              <p className="inline-flex items-center gap-1 text-[var(--color-warning-text)] font-medium">
                <ShieldAlert className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                切勿在消息中粘贴密码、卡密、授权令牌或个人敏感信息。
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
