import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowLeft, CheckCircle2 } from 'lucide-react'
import { forgotPassword, getForgotPasswordVerification, type RegistrationChallenge } from '../api/auth'
import { getApiErrorCode, getApiErrorMessage, getApiFieldErrors } from '../api/error'
import AuthField, { combineDescribedBy } from '../components/auth/AuthField'
import AuthFormAlert from '../components/auth/AuthFormAlert'
import AuthShell from '../components/auth/AuthShell'
import HumanVerificationWidget from '../components/auth/HumanVerificationWidget'
import type { HumanVerificationHandle } from '../components/auth/humanVerificationTypes'

type ProtectionState =
  | { kind: 'loading' }
  | { kind: 'ready'; challenge: RegistrationChallenge | null }
  | { kind: 'unavailable' }

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export default function ForgotPasswordPage() {
  const humanVerificationRef = useRef<HumanVerificationHandle>(null)
  const emailInputRef = useRef<HTMLInputElement>(null)
  const [email, setEmail] = useState('')
  const [emailError, setEmailError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [verificationReady, setVerificationReady] = useState(false)
  const [protectionRefresh, setProtectionRefresh] = useState(0)
  const [protectionState, setProtectionState] = useState<ProtectionState>({ kind: 'loading' })

  useEffect(() => {
    let active = true
    setProtectionState({ kind: 'loading' })
    setVerificationReady(false)

    getForgotPasswordVerification()
      .then((challenge) => {
        if (!active) return
        setProtectionState({ kind: 'ready', challenge })
      })
      .catch(() => {
        if (active) setProtectionState({ kind: 'unavailable' })
      })

    return () => {
      active = false
    }
  }, [protectionRefresh])

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setEmailError(null)
    setFormError(null)

    const trimmedEmail = email.trim()
    if (!trimmedEmail) {
      setEmailError('请输入邮箱地址')
      emailInputRef.current?.focus()
      return
    }
    if (!EMAIL_PATTERN.test(trimmedEmail)) {
      setEmailError('请输入有效的邮箱地址')
      emailInputRef.current?.focus()
      return
    }

    if (protectionState.kind !== 'ready') {
      setFormError('安全验证暂不可用，请稍后重试')
      return
    }

    let humanVerification: { provider: 'altcha' | 'turnstile'; payload: string } | undefined
    if (protectionState.challenge) {
      if (!humanVerificationRef.current || !verificationReady) {
        setFormError('安全验证仍在准备，请稍后重试')
        return
      }
      try {
        humanVerification = await humanVerificationRef.current.requestProof()
      } catch {
        setFormError('请完成安全验证后重试')
        return
      }
    }

    setSubmitting(true)
    try {
      await forgotPassword({
        email: trimmedEmail,
        ...(humanVerification ? { humanVerification } : {}),
      })
      setSubmitted(true)
    } catch (err) {
      humanVerificationRef.current?.reset()
      const code = getApiErrorCode(err)
      const fieldErrors = getApiFieldErrors(err, ['email'])
      if (fieldErrors.email) {
        setEmailError(fieldErrors.email)
        emailInputRef.current?.focus()
      } else if (code === 'HUMAN_VERIFICATION_REQUIRED' || code === 'HUMAN_VERIFICATION_FAILED') {
        setFormError('请完成安全验证后重试')
      } else if (code === 'HUMAN_VERIFICATION_UNAVAILABLE' || code === 'ABUSE_PROTECTION_UNAVAILABLE') {
        setFormError('安全验证暂不可用，请稍后重试')
      } else {
        setFormError(getApiErrorMessage(err, '发送失败，请稍后重试'))
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <AuthShell
      testId="forgot-password-shell"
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
      {submitted ? (
        <div className="py-4 text-center" data-testid="forgot-password-submitted">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)]">
            <CheckCircle2 className="h-7 w-7 text-[var(--color-primary)]" aria-hidden="true" />
          </div>
          <h1 className="mb-2 font-heading text-2xl font-bold text-[var(--color-text)]">请查收邮件</h1>
          <p className="text-sm leading-relaxed text-[var(--color-text-muted)]">
            如该邮箱已注册，你将收到重置链接，有效期 30 分钟。<br />
            如未收到，请检查垃圾邮件文件夹。
          </p>
          <div className="mt-6">
            <Link to="/login" className="btn-primary inline-flex w-full items-center justify-center">
              返回登录
            </Link>
          </div>
        </div>
      ) : (
        <>
          <div className="mb-5 text-center">
            <h1 className="mb-1 font-heading text-2xl font-bold text-[var(--color-text)]">忘记密码？</h1>
            <p className="text-sm text-[var(--color-text-muted)]">
              输入你的邮箱，我们会发送重置链接给你
            </p>
          </div>

          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            {formError && <AuthFormAlert tone="error">{formError}</AuthFormAlert>}

            <AuthField id="forgot-email" label="邮箱地址" error={emailError}>
              <input
                ref={emailInputRef}
                id="forgot-email"
                type="email"
                placeholder="请输入注册邮箱"
                autoComplete="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value)
                  if (emailError) setEmailError(null)
                  if (formError) setFormError(null)
                  humanVerificationRef.current?.reset()
                }}
                aria-invalid={Boolean(emailError) || undefined}
                aria-describedby={combineDescribedBy(emailError && 'forgot-email-error')}
                required
                className="input"
                disabled={submitting}
              />
            </AuthField>

            {protectionState.kind === 'ready' && protectionState.challenge && (
              <HumanVerificationWidget
                ref={humanVerificationRef}
                descriptor={protectionState.challenge}
                action="forgot_password"
                onReadyChange={setVerificationReady}
              />
            )}

            {protectionState.kind === 'loading' && (
              <p className="text-left text-xs text-[var(--color-text-muted)]" role="status">
                正在加载安全验证…
              </p>
            )}

            {protectionState.kind === 'unavailable' && (
              <AuthFormAlert tone="error">
                <div className="flex items-center justify-between gap-3">
                  <span>安全验证暂不可用，请稍后重试。</span>
                  <button
                    type="button"
                    onClick={() => setProtectionRefresh((value) => value + 1)}
                    className="min-h-[36px] shrink-0 px-2 text-xs font-semibold text-[var(--color-primary)] hover:underline focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)]"
                  >
                    重试
                  </button>
                </div>
              </AuthFormAlert>
            )}

            <button
              type="submit"
              disabled={
                submitting
                || protectionState.kind !== 'ready'
                || Boolean(protectionState.challenge && !verificationReady)
              }
              className="btn-primary w-full"
            >
              {submitting
                ? '发送中…'
                : protectionState.kind === 'ready' && protectionState.challenge && !verificationReady
                  ? '安全验证准备中…'
                  : '发送重置链接'}
            </button>
          </form>
        </>
      )}
    </AuthShell>
  )
}
