import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AlertTriangle, CheckCircle2, Loader2, LogIn, XCircle } from 'lucide-react'
import { getMe, verifyEmail } from '../api/auth'
import { getApiErrorCode } from '../api/error'
import { useAuthStore } from '../stores/authStore'
import { getAuthSessionContext, matchesAuthSessionContext } from '../auth/sessionContext'
import AuthShell from '../components/auth/AuthShell'

type Status = 'checking' | 'success' | 'error' | 'login_required' | 'service_error'

function isTransientVerificationError(error: unknown): boolean {
  const status = (error as { response?: { status?: number } })?.response?.status
  return status == null || status >= 500 || status === 429
}

/**
 * Reads a `#token=` fragment credential exactly once and immediately scrubs
 * the browser URL before issuing any request. Legacy `?token=` query links are
 * retired and never consumed here (any stray query parameter is still scrubbed
 * from the URL).
 */
function takeVerificationTokenFromLocation(): string | null {
  const url = new URL(window.location.href)
  const fragmentToken = new URLSearchParams(url.hash.startsWith('#') ? url.hash.slice(1) : url.hash).get('token')

  url.searchParams.delete('token')
  url.hash = ''
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}`)

  return typeof fragmentToken === 'string' && fragmentToken.length > 0 ? fragmentToken : null
}

const RESEND_RETURN_STATE = { returnTo: '/profile?tab=settings' } as const

export default function VerifyEmailPage() {
  const navigate = useNavigate()
  const isLoggedIn = useAuthStore((state) => state.isLoggedIn)
  const setUser = useAuthStore((state) => state.setUser)
  const [status, setStatus] = useState<Status>('checking')
  const [rechecking, setRechecking] = useState(false)
  const [recheckNotice, setRecheckNotice] = useState<string | null>(null)
  const verificationOutcomePromiseRef = useRef<Promise<Exclude<Status, 'checking'>> | null>(null)
  const settledOutcomeRef = useRef<Exclude<Status, 'checking'> | null>(null)
  const tokenRef = useRef<string | null>(null)
  const locationHandledRef = useRef(false)
  const requiresFreshLoginRef = useRef(false)
  const mountedRef = useRef(true)
  const recheckRedirectTimerRef = useRef<number | undefined>(undefined)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (recheckRedirectTimerRef.current !== undefined) {
        window.clearTimeout(recheckRedirectTimerRef.current)
      }
    }
  }, [])

  useEffect(() => {
    const verificationAuthContext = getAuthSessionContext(useAuthStore.getState())
    if (!locationHandledRef.current) {
      tokenRef.current = takeVerificationTokenFromLocation()
      locationHandledRef.current = true
    }

    if (!isLoggedIn) {
      if (tokenRef.current) {
        // Never carry a verification credential across a login transition.
        tokenRef.current = null
        requiresFreshLoginRef.current = true
      }
      setStatus(requiresFreshLoginRef.current ? 'login_required' : 'error')
      return
    }

    if (requiresFreshLoginRef.current) {
      setStatus('login_required')
      return
    }

    if (settledOutcomeRef.current) {
      setStatus(settledOutcomeRef.current)
      return
    }

    if (!verificationOutcomePromiseRef.current) {
      const token = tokenRef.current
      if (!token) {
        settledOutcomeRef.current = 'error'
        setStatus('error')
        return
      }
      tokenRef.current = null
      const outcomePromise: Promise<Exclude<Status, 'checking'>> = verifyEmail(token)
        .then((): Exclude<Status, 'checking'> => 'success')
        .catch((error): Exclude<Status, 'checking'> => {
          if (getApiErrorCode(error) === 'UNAUTHENTICATED') return 'login_required'
          if (isTransientVerificationError(error)) return 'service_error'
          return 'error'
        })
        .then((outcome) => {
          settledOutcomeRef.current = outcome
          verificationOutcomePromiseRef.current = null
          return outcome
        })
      verificationOutcomePromiseRef.current = outcomePromise
    }

    let active = true
    let redirectTimer: number | undefined

    verificationOutcomePromiseRef.current.then((outcome) => {
      if (!active) return
      setStatus(outcome)
      if (outcome === 'success') {
        if (verificationAuthContext) {
          void getMe()
            .then((profile) => setUser(profile, verificationAuthContext))
            .catch(() => undefined)
        }
        redirectTimer = window.setTimeout(() => navigate('/profile'), 2500)
      }
    })

    return () => {
      active = false
      if (redirectTimer !== undefined) window.clearTimeout(redirectTimer)
    }
  }, [isLoggedIn, navigate, setUser])

  async function handleRecheckVerification() {
    if (rechecking) return
    const ctx = getAuthSessionContext(useAuthStore.getState())
    if (!ctx) {
      setStatus('login_required')
      return
    }
    setRechecking(true)
    setRecheckNotice(null)
    try {
      const profile = await getMe()
      if (!mountedRef.current || !matchesAuthSessionContext(ctx, getAuthSessionContext(useAuthStore.getState()))) return
      setUser(profile, ctx)
      if (profile.emailVerified) {
        setStatus('success')
        recheckRedirectTimerRef.current = window.setTimeout(() => navigate('/profile'), 2500)
      } else {
        setRecheckNotice('当前账号邮箱尚未完成验证，请前往个人中心重新发送验证邮件。')
      }
    } catch (error) {
      if (!mountedRef.current || !matchesAuthSessionContext(ctx, getAuthSessionContext(useAuthStore.getState()))) return
      if (getApiErrorCode(error) === 'UNAUTHENTICATED') {
        setStatus('login_required')
      } else {
        setRecheckNotice('暂时仍无法查询验证状态，请稍后重试。')
      }
    } finally {
      if (mountedRef.current) setRechecking(false)
    }
  }

  return (
    <AuthShell testId="verify-email-shell">
      <div className="py-2 text-center">
        {status === 'checking' && (
          <div role="status" aria-live="polite" aria-label="正在验证邮箱">
            <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)]">
              <Loader2 className="h-7 w-7 animate-spin text-[var(--color-primary)]" aria-hidden="true" />
            </div>
            <h1 className="mb-2 font-heading text-xl font-bold text-[var(--color-text)]">正在验证邮箱…</h1>
            <p className="text-sm text-[var(--color-text-muted)]">请勿关闭此页面</p>
          </div>
        )}
        {status === 'success' && (
          <>
            <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--color-cta)_10%,transparent)]">
              <CheckCircle2 className="h-7 w-7 text-[var(--color-cta)]" aria-hidden="true" />
            </div>
            <h1 className="mb-2 font-heading text-2xl font-bold text-[var(--color-text)]">邮箱已验证</h1>
            <p className="text-sm text-[var(--color-text-muted)]">你现在可以继续使用需要邮箱验证的功能。</p>
            <p className="mt-2 text-sm text-[var(--color-text-muted)]">即将跳转到个人中心…</p>
          </>
        )}
        {status === 'login_required' && (
          <>
            <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-[var(--color-warning-bg)]">
              <LogIn className="h-7 w-7 text-[var(--color-warning-accent)]" aria-hidden="true" />
            </div>
            <h1 className="mb-2 font-heading text-2xl font-bold text-[var(--color-text)]">请先登录</h1>
            <p className="mb-6 text-sm leading-relaxed text-[var(--color-text-muted)]">
              为保护账号安全，请先登录，然后在个人中心重新发送验证邮件。
            </p>
            <button
              type="button"
              onClick={() => navigate('/login', { state: RESEND_RETURN_STATE })}
              className="btn-primary min-h-[44px] w-full"
            >
              前往登录
            </button>
          </>
        )}
        {status === 'service_error' && (
          <div role="alert" data-testid="verify-email-service-error">
            <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-[var(--color-warning-bg)]">
              <AlertTriangle className="h-7 w-7 text-[var(--color-warning-accent)]" aria-hidden="true" />
            </div>
            <h1 className="mb-2 font-heading text-2xl font-bold text-[var(--color-text)]">暂时无法确认验证结果</h1>
            <p className="mb-4 text-sm leading-relaxed text-[var(--color-text-muted)]">
              服务或网络暂时不可用，验证请求可能已处理但未收到响应。你可以重新检查当前账号的验证状态。
            </p>
            {recheckNotice && (
              <p className="mb-4 text-sm text-[var(--color-warning-text)]" data-testid="verify-email-recheck-notice">
                {recheckNotice}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                disabled={rechecking}
                onClick={() => void handleRecheckVerification()}
                className="btn-primary min-h-[44px]"
                data-testid="verify-email-recheck"
              >
                {rechecking ? '检查中…' : '重新检查验证状态'}
              </button>
              <button
                type="button"
                onClick={() => navigate('/profile?tab=settings')}
                className="btn-secondary min-h-[44px]"
              >
                前往个人中心
              </button>
            </div>
          </div>
        )}
        {status === 'error' && (
          <>
            <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-[var(--color-danger-bg)]">
              <XCircle className="h-7 w-7 text-[var(--color-danger)]" aria-hidden="true" />
            </div>
            <h1 className="mb-2 font-heading text-2xl font-bold text-[var(--color-text)]">验证失败</h1>
            <p className="mb-6 text-sm leading-relaxed text-[var(--color-text-muted)]">
              链接无效或已过期，请登录后在个人中心重新发送验证邮件。
            </p>
            <button
              type="button"
              onClick={() =>
                isLoggedIn
                  ? navigate('/profile?tab=settings')
                  : navigate('/login', { state: RESEND_RETURN_STATE })
              }
              className="btn-primary min-h-[44px] w-full"
            >
              {isLoggedIn ? '前往个人中心' : '前往登录'}
            </button>
          </>
        )}
      </div>
    </AuthShell>
  )
}
