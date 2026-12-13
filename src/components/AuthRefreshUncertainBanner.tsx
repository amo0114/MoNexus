import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { ShieldAlert } from 'lucide-react'
import { useAuthStore } from '../stores/authStore'
import { getAuthSessionContext } from '../auth/sessionContext'
import {
  AUTH_REFRESH_UNCERTAIN_EVENT,
  AUTH_REFRESH_UNCERTAIN_MESSAGE,
  type AuthRefreshIdentity,
} from '../auth/pendingAuthRefresh'
import { buildProtectedReturnTo } from '../utils/returnTo'

/**
 * Identity-scoped prompt shown once when a previous refresh rotation could not
 * be confirmed. Keeps the current tab from blindly replaying a possibly rotated
 * refresh cookie while giving the user a direct path into normal re-login
 * (which safely replaces only this device's old family via login_replaced).
 */
export default function AuthRefreshUncertainBanner() {
  const navigate = useNavigate()
  const location = useLocation()
  const user = useAuthStore((s) => s.user)
  const accessToken = useAuthStore((s) => s.accessToken)
  const authEpoch = useAuthStore((s) => s.authEpoch)
  const sessionContext = getAuthSessionContext({ userId: user?.id ?? null, accessToken, authEpoch })
  const currentSessionKey = sessionContext
    ? `${sessionContext.userId}:${sessionContext.sessionId}:${sessionContext.authEpoch}`
    : null

  const [uncertainSessionKey, setUncertainSessionKey] = useState<string | null>(null)

  useEffect(() => {
    if (!currentSessionKey) {
      setUncertainSessionKey(null)
    } else if (uncertainSessionKey && uncertainSessionKey !== currentSessionKey) {
      setUncertainSessionKey(null)
    }
  }, [currentSessionKey, uncertainSessionKey])

  useEffect(() => {
    const onUncertain = (event: Event) => {
      const detail = (event as CustomEvent<{ identity?: AuthRefreshIdentity | null }>).detail
      const active = getAuthSessionContext(useAuthStore.getState())
      if (!active) return
      if (
        detail?.identity
        && (detail.identity.userId !== active.userId || detail.identity.sessionId !== active.sessionId)
      ) {
        return
      }
      const key = `${active.userId}:${active.sessionId}:${active.authEpoch}`
      setUncertainSessionKey((prev) => (prev === key ? prev : key))
    }

    window.addEventListener(AUTH_REFRESH_UNCERTAIN_EVENT, onUncertain)
    return () => window.removeEventListener(AUTH_REFRESH_UNCERTAIN_EVENT, onUncertain)
  }, [])

  if (!currentSessionKey || uncertainSessionKey !== currentSessionKey) return null

  const handleRelogin = () => {
    const returnTo = buildProtectedReturnTo(location)
    navigate('/login', {
      state: returnTo ? { returnTo } : undefined,
    })
  }

  return (
    <div
      className="chrome-bound mx-auto w-full max-w-7xl px-4 pt-2.5 sm:px-6"
      data-testid="auth-refresh-uncertain-banner"
    >
      <div
        role="alert"
        className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-[var(--color-surface)] shadow-xs px-3.5 py-2.5 text-[var(--color-text)] fade-in"
      >
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <ShieldAlert className="h-4 w-4 shrink-0 text-amber-500" aria-hidden="true" />
          <p className="min-w-0 text-xs sm:text-sm leading-normal text-[var(--color-text)]">
            {AUTH_REFRESH_UNCERTAIN_MESSAGE}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleRelogin}
            className="min-h-[44px] px-3.5 whitespace-nowrap rounded-lg bg-[var(--color-primary)] text-[var(--color-on-primary)] text-xs font-semibold transition-colors hover:bg-[var(--color-primary-hover)] focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)] cursor-pointer inline-flex items-center justify-center"
          >
            重新登录
          </button>
        </div>
      </div>
    </div>
  )
}
