import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ShieldOff, type LucideIcon } from 'lucide-react'
import type { UiSpotIconKey } from '../../data/uiIcons'
import StatusPage, { type StatusPresentation, type StatusTone } from './StatusPage'

export interface ForbiddenPageProps {
  title?: string
  description?: ReactNode
  icon?: LucideIcon
  spotIcon?: UiSpotIconKey
  tone?: StatusTone
  codeLabel?: string | null
  presentation?: StatusPresentation
  primaryAction?: ReactNode
  secondaryAction?: ReactNode
  testId?: string
}

export default function ForbiddenPage({
  title = '访问被拒绝',
  description = '你没有权限访问此页面。',
  icon = ShieldOff,
  spotIcon = 'status-forbidden',
  tone = 'warning',
  codeLabel = '403',
  presentation = 'page',
  primaryAction,
  secondaryAction,
  testId = 'forbidden-page',
}: ForbiddenPageProps) {
  const resolvedPrimaryAction = primaryAction === undefined ? (
    <Link
      to="/"
      className="btn-primary inline-flex min-h-[44px] items-center justify-center px-6"
    >
      返回商城
    </Link>
  ) : primaryAction

  return (
    <StatusPage
      testId={testId}
      presentation={presentation}
      tone={tone}
      icon={icon}
      spotIcon={spotIcon}
      codeLabel={codeLabel ?? undefined}
      title={title}
      description={description}
      primaryAction={resolvedPrimaryAction}
      secondaryAction={secondaryAction}
    />
  )
}
