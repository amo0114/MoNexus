import { create } from 'zustand'

const DISMISSED_UNTIL = 'monexus:home-install:dismissed-until:v1'
const QUIET_MS = 30 * 24 * 60 * 60 * 1000

export function isInstallDismissed() {
  try {
    return Number(localStorage.getItem(DISMISSED_UNTIL)) > Date.now()
  } catch {
    // Storage policy must never prevent the storefront from mounting.
    return true
  }
}

export function rememberInstallDismissal() {
  try {
    localStorage.setItem(DISMISSED_UNTIL, String(Date.now() + QUIET_MS))
  } catch {
    // The component also hides for the current visit if storage is full.
  }
}

export function isIosSafariTab() {
  // A normal Safari tab cannot enumerate installed Home Screen icons.
  // Prefer a false negative over advertising Safari actions in a web view.
  const { userAgent, maxTouchPoints } = navigator
  const ios = /iPhone|iPad|iPod/.test(userAgent)
    || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)
  return ios && (navigator as Navigator & { standalone?: boolean }).standalone === false
    && /AppleWebKit\//.test(userAgent)
    && /Version\/[\d.]+ (?:Mobile\/\S+ )?Safari\/[\d.]+$/.test(userAgent)
    && !/CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo|MicroMessenger|GSA\//i.test(userAgent)
}

// Non-standard Chromium event, valid for a single user-initiated prompt.
// Keep it in memory only: it can arrive before the first React mount.
type InstallChoice = { outcome: 'accepted' | 'dismissed' }
type InstallPrompt = Event & {
  prompt(): Promise<InstallChoice | void>
  userChoice?: Promise<InstallChoice>
}
export const useAndroidInstall = create<{ pending: InstallPrompt | null }>(() => ({ pending: null }))

export function listenForAndroidInstall() {
  if (!/Android/i.test(navigator.userAgent) || window.self !== window.top) return
  function offer(event: Event) {
    if (typeof (event as InstallPrompt).prompt !== 'function') return
    event.preventDefault()
    if (!isInstallDismissed()) useAndroidInstall.setState({ pending: event as InstallPrompt })
  }
  function clear() {
    useAndroidInstall.setState({ pending: null })
  }
  window.addEventListener('beforeinstallprompt', offer)
  window.addEventListener('appinstalled', clear)
  return () => {
    window.removeEventListener('beforeinstallprompt', offer)
    window.removeEventListener('appinstalled', clear)
    clear()
  }
}

export async function requestAndroidInstall() {
  const { pending } = useAndroidInstall.getState()
  if (!pending) return
  useAndroidInstall.setState({ pending: null })
  try {
    // Older Chromium resolves prompt() without a result and reports it on userChoice.
    const result = (await pending.prompt()) ?? await pending.userChoice
    if (result?.outcome === 'dismissed') {
      rememberInstallDismissal()
      // A new event may have arrived while the native dialog was open.
      useAndroidInstall.setState({ pending: null })
    }
  } catch {
    // Expired or refused browser prompts cannot be reused. Don't auto-retry.
  }
}
