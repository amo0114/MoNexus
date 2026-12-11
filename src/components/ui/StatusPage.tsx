import { useEffect, useRef, type ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import type { UiSpotIconKey } from '../../data/uiIcons'
import UiSpotIcon from './UiSpotIcon'

export type StatusTone = 'neutral' | 'warning' | 'danger'
export type StatusPresentation = 'page' | 'section'

export interface StatusPageProps {
  icon?: LucideIcon
  spotIcon?: UiSpotIconKey
  codeLabel?: string
  title: string
  description?: ReactNode
  tone?: StatusTone
  presentation?: StatusPresentation
  primaryAction?: ReactNode
  secondaryAction?: ReactNode
  testId?: string
  headingAs?: 'h1' | 'h2' | 'h3'
  focusHeading?: boolean
  role?: 'alert' | 'status'
  className?: string
}

const TONE_ICON_STYLES: Record<StatusTone, string> = {
  neutral: 'bg-[var(--color-primary-tint)] text-[var(--color-primary)]',
  warning: 'bg-[var(--color-warning-bg)] text-[var(--color-warning-accent)]',
  danger: 'bg-[var(--color-danger-bg)] text-[var(--color-danger)]',
}

const TONE_BADGE_STYLES: Record<StatusTone, string> = {
  neutral: 'bg-[var(--color-primary-tint)] text-[var(--color-primary)] border-[var(--color-primary-border-subtle)]',
  warning: 'bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] border-[var(--color-warning-border)]',
  danger: 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] border-[var(--color-danger-border)]',
}

/**
 * Shared status presentation primitive for full-page states (404, 403, root/route
 * error boundaries) and inline status sections. Keeps zero router dependencies so
 * it can safely render outside BrowserRouter.
 */
export default function StatusPage({
  icon: Icon,
  spotIcon,
  codeLabel,
  title,
  description,
  tone = 'neutral',
  presentation = 'page',
  primaryAction,
  secondaryAction,
  testId,
  headingAs,
  focusHeading,
  role,
  className = '',
}: StatusPageProps) {
  const isPage = presentation === 'page'
  const HeadingTag = headingAs ?? (isPage ? 'h1' : 'h2')
  const shouldFocusHeading = focusHeading ?? isPage
  const headingRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    if (!shouldFocusHeading) return
    headingRef.current?.focus({ preventScroll: true })
  }, [shouldFocusHeading])

  const hasActions = Boolean(primaryAction || secondaryAction)

  return (
    <div
      data-testid={testId}
      data-status-tone={tone}
      data-status-presentation={presentation}
      role={role}
      className={[
        'flex flex-col items-center justify-center text-center',
        isPage ? 'min-h-[55vh] px-4 py-10 sm:py-16' : 'px-4 py-8 sm:py-10',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <div className={isPage ? 'w-full max-w-md space-y-4' : 'w-full max-w-sm space-y-3'}>
        {spotIcon ? (
          <UiSpotIcon
            name={spotIcon}
            size={isPage ? 72 : 56}
            motion={isPage ? 'float' : 'none'}
            fallbackIcon={Icon}
            fallbackClassName={`rounded-full ${TONE_ICON_STYLES[tone]}`}
            className="mx-auto"
          />
        ) : Icon && (
          <div
            aria-hidden="true"
            className={[
              'mx-auto flex items-center justify-center rounded-full',
              isPage ? 'h-14 w-14' : 'h-12 w-12',
              TONE_ICON_STYLES[tone],
            ].join(' ')}
          >
            <Icon className={isPage ? 'h-7 w-7' : 'h-6 w-6'} />
          </div>
        )}

        {codeLabel && (
          <div>
            <span
              className={[
                'inline-flex items-center rounded-full border px-2.5 py-0.5 font-mono text-xs font-semibold tracking-widest uppercase',
                TONE_BADGE_STYLES[tone],
              ].join(' ')}
            >
              {codeLabel}
            </span>
          </div>
        )}

        <HeadingTag
          ref={headingRef}
          tabIndex={shouldFocusHeading ? -1 : undefined}
          className={[
            'font-heading font-bold text-[var(--color-text)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] focus-visible:ring-offset-2 rounded',
            isPage ? 'text-xl sm:text-2xl' : 'text-lg',
          ].join(' ')}
        >
          {title}
        </HeadingTag>

        {description && (
          <p className="mx-auto max-w-sm text-sm leading-relaxed text-[var(--color-text-muted)]">
            {description}
          </p>
        )}

        {hasActions && (
          <div className="pt-2 flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-2.5 sm:gap-3">
            {primaryAction}
            {secondaryAction}
          </div>
        )}
      </div>
    </div>
  )
}
