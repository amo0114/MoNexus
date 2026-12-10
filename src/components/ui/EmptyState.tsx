import type { LucideIcon } from 'lucide-react'
import type { UiSpotIconKey } from '../../data/uiIcons'
import UiSpotIcon from './UiSpotIcon'

/**
 * Designed empty state: optional 3D spot icon (with Lucide fallback) + title +
 * optional description/action. Replaces bare "暂无数据" texts and empty bodies.
 */
export default function EmptyState({
  icon: Icon,
  spotIcon,
  title,
  description,
  action,
  compact = false,
}: {
  icon?: LucideIcon
  spotIcon?: UiSpotIconKey
  title: string
  description?: string
  action?: React.ReactNode
  /** Tighter padding for in-table / in-card slots. */
  compact?: boolean
}) {
  return (
    <div className={`flex flex-col items-center justify-center text-center ${compact ? 'py-8 px-4' : 'py-12 px-6'}`}>
      {spotIcon ? (
        <UiSpotIcon
          name={spotIcon}
          size={compact ? 48 : 68}
          fallbackIcon={Icon}
          className={compact ? 'mb-3' : 'mb-4'}
        />
      ) : Icon ? (
        <div className={`rounded-full bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] text-[var(--color-primary)] flex items-center justify-center ${compact ? 'w-10 h-10 mb-3' : 'w-14 h-14 mb-4'}`}>
          <Icon className={compact ? 'w-5 h-5' : 'w-7 h-7'} />
        </div>
      ) : null}
      <div className="font-bold text-[var(--color-text)]">{title}</div>
      {description && (
        <div className="text-sm text-[var(--color-text-muted)] mt-1 max-w-sm">{description}</div>
      )}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}
