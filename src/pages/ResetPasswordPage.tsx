import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft, CheckCircle2, XCircle } from 'lucide-react'
import { resetPassword } from '../api/auth'
import { getApiErrorMessage, getApiFieldErrorMessage } from '../api/error'
import AuthField, { combineDescribedBy } from '../components/auth/AuthField'
import AuthFormAlert from '../components/auth/AuthFormAlert'
import AuthShell from '../components/auth/AuthShell'
import PasswordInput from '../components/auth/PasswordInput'
import PasswordStrengthMeter from '../components/auth/PasswordStrengthMeter'
import { PASSWORD_MIN_LENGTH, PASSWORD_RULE_HINT, passwordLengthIssue } from '../lib/passwordPolicy'

/**
 * Extracts a reset token once from `#token=` (preferred) or transitional
 * `/reset-password/:token` route param, and immediately scrubs the browser URL
 * to `/reset-password` preserving `history.state`. Never accepts `?token=`.
 */
function takeResetTokenFromLocation(routeParamToken?: string): string | null {
  const url = new URL(window.location.href)
  const hashParams = new URLSearchParams(url.hash.startsWith('#') ? url.hash.slice(1) : url.hash)
  const fragmentToken = hashParams.get('token')?.trim() ?? ''
  const pathToken = routeParamToken?.trim() ?? ''

  if (url.hash || url.pathname !== '/reset-password') {
    window.history.replaceState(window.history.state, '', '/reset-password')
  }

  const candidate = fragmentToken || pathToken
  return candidate.length > 0 ? candidate : null
}

type FieldErrors = {
  password?: string
  confirm?: string
}

export default function ResetPasswordPage() {
  const { token: paramToken } = useParams<{ token?: string }>()
  const navigate = useNavigate()

  const tokenRef = useRef<string | null>(null)
  const locationHandledRef = useRef(false)
  const redirectTimerRef = useRef<number | undefined>(undefined)
  const passwordInputRef = useRef<HTMLInputElement>(null)
  const confirmInputRef = useRef<HTMLInputElement>(null)

  const [hasToken, setHasToken] = useState(true)
  const [tokenInvalid, setTokenInvalid] = useState(false)
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [done, setDone] = useState(false)

  useEffect(() => {
    if (!locationHandledRef.current) {
      const taken = takeResetTokenFromLocation(paramToken)
      tokenRef.current = taken
      locationHandledRef.current = true
      setHasToken(Boolean(taken))
      if (!taken) setTokenInvalid(true)
    }

    return () => {
      if (redirectTimerRef.current !== undefined) {
        window.clearTimeout(redirectTimerRef.current)
      }
      // Note: do not wipe tokenRef during React StrictMode double-invoke;
      // tokenRef is cleared on terminal success or invalid-link settlement.
    }
  }, [paramToken])

  useEffect(() => {
    return () => {
      if (done || tokenInvalid) {
        tokenRef.current = null
      }
    }
  }, [done, tokenInvalid])

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setFieldErrors({})
    setFormError(null)

    const token = tokenRef.current
    if (!token) {
      setTokenInvalid(true)
      setHasToken(false)
      return
    }

    const nextErrors: FieldErrors = {}
    const lengthIssue = passwordLengthIssue(password)
    if (lengthIssue) {
      nextErrors.password = lengthIssue
    }
    if (!confirm) {
      nextErrors.confirm = '请再次输入新密码'
    } else if (password !== confirm) {
      nextErrors.confirm = '两次输入的密码不一致'
    }

    if (nextErrors.password || nextErrors.confirm) {
      setFieldErrors(nextErrors)
      if (nextErrors.password) passwordInputRef.current?.focus()
      else confirmInputRef.current?.focus()
      return
    }

    setSubmitting(true)
    try {
      await resetPassword(token, password)
      tokenRef.current = null
      setPassword('')
      setConfirm('')
      setDone(true)
      redirectTimerRef.current = window.setTimeout(() => {
        navigate('/login', { replace: true, state: { reauth: true } })
      }, 2000)
    } catch (err) {
      const passwordFieldErr = getApiFieldErrorMessage(err, 'body.password')
      if (passwordFieldErr) {
        // Weak password does not consume the token; keep tokenRef for retry.
        setFieldErrors({ password: passwordFieldErr })
        passwordInputRef.current?.focus()
      } else {
        const message = getApiErrorMessage(err, '重置失败，链接可能已失效')
        const status = (err as { response?: { status?: number } })?.response?.status
        if (status === 400 && /链接|无效|过期|已使用/.test(message)) {
          tokenRef.current = null
          setPassword('')
          setConfirm('')
          setTokenInvalid(true)
          setHasToken(false)
          setFormError(message)
        } else {
          setFormError(message)
        }
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <AuthShell
      testId="reset-password-shell"
      topAction={
        <Link
          to="/login"
          className="inline-flex min-h-[36px] items-center gap-1 rounded-lg px-1 text-sm text-[var(--color-text-muted)] transition-colors hover:text-[var(--color-text)] focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)]"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          返回登录
        </Link>
      }
    >
      {done ? (
        <div className="py-4 text-center" data-testid="reset-password-success">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--color-cta)_10%,transparent)]">
            <CheckCircle2 className="h-7 w-7 text-[var(--color-cta)]" aria-hidden="true" />
          </div>
          <h1 className="mb-2 font-heading text-2xl font-bold text-[var(--color-text)]">密码已重置</h1>
          <p className="text-sm text-[var(--color-text-muted)]">
            即将跳转到登录页面…
          </p>
          <div className="mt-6">
            <button
              type="button"
              onClick={() => navigate('/login', { replace: true, state: { reauth: true } })}
              className="btn-primary w-full"
            >
              立即前往登录
            </button>
          </div>
        </div>
      ) : tokenInvalid || !hasToken ? (
        <div className="py-4 text-center" data-testid="reset-password-invalid">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-[var(--color-danger-bg)]">
            <XCircle className="h-7 w-7 text-[var(--color-danger)]" aria-hidden="true" />
          </div>
          <h1 className="mb-2 font-heading text-2xl font-bold text-[var(--color-text)]">重置链接无效或已过期</h1>
          <p className="mb-6 text-sm leading-relaxed text-[var(--color-text-muted)]" role="alert">
            {formError ?? '该密码重置链接缺失、已使用或超过 30 分钟有效期，请重新申请。'}
          </p>
          <div className="space-y-2.5">
            <Link to="/forgot-password" className="btn-primary inline-flex w-full items-center justify-center">
              重新申请重置链接
            </Link>
            <Link to="/login" className="btn-secondary inline-flex w-full items-center justify-center">
              返回登录
            </Link>
          </div>
        </div>
      ) : (
        <>
          <div className="mb-5 text-center">
            <h1 className="mb-1 font-heading text-2xl font-bold text-[var(--color-text)]">设置新密码</h1>
            <p className="text-sm text-[var(--color-text-muted)]">
              请为你的账号设置一个新的登录密码
            </p>
          </div>

          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            {formError && <AuthFormAlert tone="error">{formError}</AuthFormAlert>}

            <AuthField
              id="reset-password"
              label="新密码"
              hint={PASSWORD_RULE_HINT}
              error={fieldErrors.password}
            >
              <PasswordInput
                ref={passwordInputRef}
                id="reset-password"
                toggleLabel="新密码"
                placeholder="请输入新密码"
                autoComplete="new-password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value)
                  if (fieldErrors.password) setFieldErrors((prev) => ({ ...prev, password: undefined }))
                  if (formError) setFormError(null)
                }}
                aria-invalid={Boolean(fieldErrors.password) || undefined}
                aria-describedby={combineDescribedBy(
                  'reset-password-hint',
                  fieldErrors.password && 'reset-password-error',
                )}
                required
                minLength={PASSWORD_MIN_LENGTH}
                disabled={submitting}
              />
              <PasswordStrengthMeter password={password} />
            </AuthField>

            <AuthField
              id="reset-confirm-password"
              label="确认新密码"
              error={fieldErrors.confirm}
            >
              <PasswordInput
                ref={confirmInputRef}
                id="reset-confirm-password"
                toggleLabel="确认新密码"
                placeholder="再次输入新密码"
                autoComplete="new-password"
                value={confirm}
                onChange={(e) => {
                  setConfirm(e.target.value)
                  if (fieldErrors.confirm) setFieldErrors((prev) => ({ ...prev, confirm: undefined }))
                }}
                onBlur={() => {
                  if (confirm && password !== confirm) {
                    setFieldErrors((prev) => ({ ...prev, confirm: '两次输入的密码不一致' }))
                  }
                }}
                aria-invalid={Boolean(fieldErrors.confirm) || undefined}
                aria-describedby={combineDescribedBy(fieldErrors.confirm && 'reset-confirm-password-error')}
                required
                minLength={PASSWORD_MIN_LENGTH}
                disabled={submitting}
              />
            </AuthField>

            <button
              type="submit"
              disabled={submitting}
              className="btn-primary w-full"
            >
              {submitting ? '重置中…' : '重置密码'}
            </button>
          </form>
        </>
      )}
    </AuthShell>
  )
}
