import { isMobileViewport } from '../hooks/mobileViewport'
import { useAppStore, type ToastType, type IslandActivity } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'
import { readAccessTokenIdentity } from '../auth/sessionContext'

export function captureFeedbackOwner() {
  const owner = useAuthStore.getState()
  const sessionId = readAccessTokenIdentity(owner.accessToken)?.sessionId ?? owner.sessionId
  return () => {
    const current = useAuthStore.getState()
    return owner.authEpoch === current.authEpoch && owner.user?.id === current.user?.id
      && sessionId === (readAccessTokenIdentity(current.accessToken)?.sessionId ?? current.sessionId)
  }
}

/** Actionable completions wait in the existing island queue while dialogs exit.
 * Desktop/public layouts retain the original completion toast. */
export function showCompletionActivity(activity: IslandActivity) {
  const state = useAppStore.getState()
  if (!isMobileViewport() || !state.islandNoticeAvailable) {
    showCompletionToast(activity.message || activity.title, activity.type ?? 'success')
    return
  }
  const isCurrent = captureFeedbackOwner()
  state.triggerIslandActivity({
    ...activity,
    kind: 'notification',
    priority: 'completion',
    type: activity.type ?? 'success',
    onAction: activity.onAction ? () => { if (isCurrent()) activity.onAction?.() } : undefined,
  })
}

export function showCompletionToast(message: string, type: ToastType = 'success') {
  useAppStore.getState().showToast(message, type)
}
