import { WifiOff } from 'lucide-react'
import { useOnlineStatus } from '../../hooks/useOnlineStatus'

/**
 * Lightweight, non-blocking offline indicator. Preserves current page content
 * and never triggers destructive actions when connectivity returns.
 */
export default function OfflineBanner() {
  const isOnline = useOnlineStatus()
  if (isOnline) return null

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="offline-banner"
      className="border-b border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] text-[var(--color-warning-text)]"
    >
      <div className="chrome-bound max-w-7xl mx-auto px-4 sm:px-6 py-2 flex items-center justify-center gap-2 text-xs sm:text-sm font-medium">
        <WifiOff className="w-4 h-4 shrink-0 text-[var(--color-warning-accent)]" aria-hidden="true" />
        <span>当前网络已断开，已加载内容仍可浏览；恢复联网后可重试操作。</span>
      </div>
    </div>
  )
}
