import { Bell } from 'lucide-react'

export function AnnouncementBellButton({ unreadCount, onClick }: { unreadCount: number, onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="hidden md:inline-flex icon-btn relative rounded-full p-2 text-[var(--color-text-muted)] hover:bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] hover:text-[var(--color-primary)] transition-colors focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)] cursor-pointer"
      aria-label={unreadCount > 0 ? `通知中心，有 ${unreadCount} 条未读` : '通知中心'}
      title="通知中心"
      data-testid="announcement-center-desktop-trigger"
    >
      <Bell className="w-5 h-5" />
      {unreadCount > 0 && (
        <span
          className="absolute right-1 top-1 w-2.5 h-2.5 rounded-full bg-[var(--color-danger)] ring-2 ring-[var(--color-surface)]"
          aria-hidden="true"
          data-testid="notification-bell-total-dot"
        />
      )}
    </button>
  )
}

