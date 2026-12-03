import { useCallback, useLayoutEffect, useMemo, useState } from 'react'
import { useFeedbackAnnouncement, useFeedbackFocus, useFeedbackTimeout, FEEDBACK_DURATION } from '../hooks/useFeedbackPresentation'
import { useAppStore, type Toast } from '../stores/appStore'
import FeedbackIslandNotice from './FeedbackIslandNotice'

interface Props {
  notice: Toast | null
  placement: 'navbar' | 'search'
  suppressed: boolean
  onVisibleChange?: (visible: boolean) => void
}

export default function FeedbackIslandHost({ notice, placement, suppressed, onVisibleChange }: Props) {
  const [visible, setVisible] = useState(false)
  const [interacting, setInteracting] = useState(false)
  const focus = useFeedbackFocus()
  const announcement = useFeedbackAnnouncement(notice, notice?.message ?? '', !suppressed && visible)
  const item = useMemo(() => notice ? { id: notice.id, tone: notice.type, message: notice.message } : null, [notice])
  const handleVisibleChange = useCallback((next: boolean) => {
    setVisible(next)
    onVisibleChange?.(next)
  }, [onVisibleChange])
  useLayoutEffect(() => () => onVisibleChange?.(false), [onVisibleChange])

  const dismiss = (id: number) => {
    const region = focus.regionRef.current
    const search = region?.closest('.mobile-search-content')
    const navbar = region?.closest<HTMLElement>('.navbar-shell')
    focus.restoreFocus(() => [
      search?.querySelector('input'),
      navbar?.querySelector<HTMLElement>(
        '.order-island-action:enabled, .action-island-action:enabled, [data-testid="quiet-island-notice"]:enabled, .favorite-island-feedback:enabled',
      ),
      navbar?.querySelector<HTMLElement>('button[aria-label="MoNexus 首页"]'),
      navbar,
    ])
    useAppStore.getState().removeToast(id)
  }

  useFeedbackTimeout(notice, FEEDBACK_DURATION[notice?.type ?? 'info'], suppressed || !visible || interacting,
    () => { if (notice) dismiss(notice.id) })

  return (
    <div className="contents" aria-hidden={suppressed || !notice || undefined} ref={focus.regionRef} onFocusCapture={focus.rememberFocus}>
      <FeedbackIslandNotice
        notice={item}
        placement={placement}
        suppressed={suppressed}
        announcement={announcement}
        onVisibleChange={handleVisibleChange}
        onInteractingChange={setInteracting}
        onDismiss={dismiss}
      />
    </div>
  )
}
