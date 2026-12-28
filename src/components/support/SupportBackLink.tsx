import type { MouseEvent } from 'react'
import { Link, useNavigate, type LinkProps } from 'react-router-dom'
import {
  executeSupportBackNavigation,
  type SupportReturnTarget,
} from '../../utils/supportReturnNavigation'

export interface SupportBackLinkProps extends Omit<LinkProps, 'to' | 'replace'> {
  backTarget: Pick<SupportReturnTarget, 'returnTo' | 'canPopBack'>
  /** Force `{ replace: true }` even if `backTarget.canPopBack` is true (e.g. explicit list exit on fatal error). */
  forceReplace?: boolean
}

/**
 * Shared semantic back link for support & pre-sales screens.
 * - Preserves real `<a href>` semantics, middle-click, Ctrl/Cmd/Shift/Alt modified clicks, and non-`_self` targets.
 * - On unmodified primary clicks, pops the browser history stack (`navigate(-1)`) when verified adjacent to
 *   the originating page, or replaces (`{ replace: true }`) to the safe fallback so chat entries never loop.
 */
export default function SupportBackLink({
  backTarget,
  forceReplace = false,
  onClick,
  target,
  ...rest
}: SupportBackLinkProps) {
  const navigate = useNavigate()

  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event)
    if (
      event.defaultPrevented
      || event.button !== 0
      || event.metaKey
      || event.ctrlKey
      || event.shiftKey
      || event.altKey
      || (target && target !== '_self')
    ) {
      return
    }
    event.preventDefault()
    executeSupportBackNavigation(navigate, backTarget, { forceReplace })
  }

  return (
    <Link
      to={backTarget.returnTo}
      target={target}
      onClick={handleClick}
      {...rest}
    />
  )
}
