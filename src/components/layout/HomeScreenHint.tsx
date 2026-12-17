import { useEffect, useState } from 'react'
import { Share, X } from 'lucide-react'
import { useMediaQuery } from '../../hooks/useMediaQuery'
import {
  isInstallDismissed, isIosSafariTab, rememberInstallDismissal, requestAndroidInstall, useAndroidInstall,
} from '../../lib/homeScreenInstall'
import Logo from '../ui/Logo'

export default function HomeScreenHint({ visible }: { visible: boolean }) {
  const [ios] = useState(isIosSafariTab)
  const android = useAndroidInstall(s => Boolean(s.pending))
  const standalone = useMediaQuery('(display-mode: standalone)')
  const [dismissed, setDismissed] = useState(() => ios && isInstallDismissed())
  const eligible = visible && (ios || android) && !standalone && !dismissed && window.self === window.top
  const [editing, setEditing] = useState(false)

  useEffect(() => {
    if (!eligible) return
    const syncFocus = () => setEditing(Boolean(document.activeElement?.matches('input, textarea, select, [contenteditable="true"]')))
    const syncStorage = () => { if (isInstallDismissed()) setDismissed(true) }
    syncFocus()
    syncStorage()
    document.addEventListener('focusin', syncFocus)
    document.addEventListener('focusout', syncFocus)
    window.addEventListener('storage', syncStorage)
    window.addEventListener('pageshow', syncStorage)
    return () => {
      document.removeEventListener('focusin', syncFocus)
      document.removeEventListener('focusout', syncFocus)
      window.removeEventListener('storage', syncStorage)
      window.removeEventListener('pageshow', syncStorage)
    }
  }, [eligible])

  if (!eligible || editing) return null

  function dismiss() {
    if (android) useAndroidInstall.setState({ pending: null })
    setDismissed(true)
    rememberInstallDismissal()
  }

  // Above the catalog’s stretched z-20 links / z-30 partner badge, below search and modal layers.
  return (
    <aside
      aria-label="添加到主屏幕"
      data-testid="home-screen-hint"
      className="fixed z-[35] inset-x-3 mx-auto max-w-[22rem] flex items-center gap-2 rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] py-1.5 pl-3 pr-1.5 text-[var(--color-text)] shadow-lg bottom-[calc(var(--safe-bottom)+var(--tabbar-h)+0.5rem)] md:bottom-[calc(var(--safe-bottom)+1rem)]"
    >
      <Logo className="h-7 w-7 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">快捷打开 MoNexus</p>
        <p className="text-xs leading-5 text-[var(--color-text-muted)]">
          {ios
            ? <>点 <Share aria-hidden="true" className="inline h-3.5 w-3.5 align-text-bottom" /> 分享 → 添加到主屏幕</>
            : '添加到主屏幕'}
        </p>
      </div>
      {android && (
        <button
          type="button"
          className="min-h-11 rounded-xl bg-[var(--color-primary)] px-3 text-sm font-semibold text-[var(--color-on-primary)]"
          onClick={() => void requestAndroidInstall()}
        >
          安装
        </button>
      )}
      <button
        type="button"
        aria-label="关闭安装提示"
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--color-text-muted)] hover:bg-[var(--color-primary-tint)]"
        onClick={dismiss}
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </aside>
  )
}
