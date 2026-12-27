import type { ReactNode } from 'react'
import type { PanelDesktopBreakpoint, PanelNavPresentation } from './PanelNav'

export interface PanelShellProps {
  /** Navigation element (typically PanelNav or a domain wrapper such as AdminNav / MerchantNav). */
  nav: ReactNode
  /** Main workspace content rendered beside the desktop rail and below the mobile/tablet bar. */
  children: ReactNode
  /** Optional status banner placed above the content column (e.g. read-only or legacy-access banner). */
  banner?: ReactNode
  /** Breakpoint at which layout switches from vertical stack to horizontal sidebar + content. */
  desktopBreakpoint?: PanelDesktopBreakpoint
  /** When 'drawer', keeps a vertical full-height column layout across all viewports. */
  navPresentation?: PanelNavPresentation
  /** Optional extra class names on the outer layout container. */
  className?: string
  /** Optional class names on the content column container. */
  contentClassName?: string
}

const SHELL_LAYOUT_CLASS: Record<PanelDesktopBreakpoint, string> = {
  lg: 'flex flex-col lg:flex-row gap-4 lg:gap-6 w-full',
  xl: 'flex flex-col xl:flex-row gap-3 xl:gap-6 w-full',
}

/** Shared multi-panel workspace shell: responsive nav rail/trigger + safe-offset content column. */
export default function PanelShell({
  nav,
  children,
  banner,
  desktopBreakpoint = 'lg',
  navPresentation = 'sidebar',
  className,
  contentClassName = 'flex-1 min-w-0',
}: PanelShellProps) {
  const baseLayout = navPresentation === 'drawer'
    ? 'flex flex-col gap-2 w-full flex-1 min-h-0'
    : SHELL_LAYOUT_CLASS[desktopBreakpoint]
  return (
    <div className={className ? `${className} ${baseLayout}` : baseLayout}>
      {nav}
      <div className={contentClassName}>
        {banner}
        {children}
      </div>
    </div>
  )
}
