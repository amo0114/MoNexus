import { FormEvent, useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { getApiErrorMessage, getApiFieldErrors } from '../api/error'
import {
  createPortableRestoreBootstrapAdmin,
  getPortableRestoreBootstrapStatus,
} from '../api/portableBackups'
import AuthField, { combineDescribedBy } from '../components/auth/AuthField'
import AuthFormAlert from '../components/auth/AuthFormAlert'
import AuthShell from '../components/auth/AuthShell'
import PasswordInput from '../components/auth/PasswordInput'
import PasswordStrengthMeter from '../components/auth/PasswordStrengthMeter'
import { useAppStore } from '../stores/appStore'

const MIN_BOOTSTRAP_PASSWORD_LENGTH = 12
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

type FieldErrors = {
  token?: string
  email?: string
  password?: string
}

export default function PortableRestoreSetupPage() {
  const navigate = useNavigate()
  const showToast = useAppStore((state) => state.showToast)
  const tokenRef = useRef<HTMLInputElement>(null)
  const emailRef = useRef<HTMLInputElement>(null)
  const passwordRef = useRef<HTMLInputElement>(null)

  const [available, setAvailable] = useState<boolean | null>(null)
  const [token, setToken] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    getPortableRestoreBootstrapStatus()
      .then((status) => setAvailable(status.available))
      .catch(() => setAvailable(false))
  }, [])

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    setFieldErrors({})
    setFormError(null)

    const nextErrors: FieldErrors = {}
    if (!token.trim()) nextErrors.token = '请输入恢复引导令牌'
    if (!email.trim()) nextErrors.email = '请输入引导管理员邮箱'
    else if (!EMAIL_PATTERN.test(email.trim())) nextErrors.email = '请输入有效的邮箱地址'
    if (password.length < MIN_BOOTSTRAP_PASSWORD_LENGTH) {
      nextErrors.password = `管理员密码至少 ${MIN_BOOTSTRAP_PASSWORD_LENGTH} 个字符`
    }

    if (nextErrors.token || nextErrors.email || nextErrors.password) {
      setFieldErrors(nextErrors)
      if (nextErrors.token) tokenRef.current?.focus()
      else if (nextErrors.email) emailRef.current?.focus()
      else passwordRef.current?.focus()
      return
    }

    setLoading(true)
    try {
      await createPortableRestoreBootstrapAdmin({ token, email: email.trim(), password })
      setToken('')
      setPassword('')
      showToast('引导管理员已创建，请登录后进入数据备份与恢复')
      navigate('/login')
    } catch (err) {
      const apiFields = getApiFieldErrors(err, ['token', 'email', 'password'])
      if (Object.keys(apiFields).length > 0) {
        setFieldErrors(apiFields)
        if (apiFields.token) tokenRef.current?.focus()
        else if (apiFields.email) emailRef.current?.focus()
        else if (apiFields.password) passwordRef.current?.focus()
      } else {
        setFormError(getApiErrorMessage(err, '恢复引导失败'))
      }
    } finally {
      setLoading(false)
    }
  }

  return (
    <AuthShell
      testId="restore-setup-shell"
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
      <div className="mb-5 text-center">
        <h1 className="font-heading text-2xl font-bold text-[var(--color-text)]">恢复引导</h1>
        <p className="mt-1 text-sm text-[var(--color-text-muted)]">
          仅用于全新实例导入可移植备份。创建后请登录管理后台完成导入。
        </p>
      </div>

      {available === null && (
        <p className="py-4 text-center text-sm text-[var(--color-text-muted)]" role="status">
          正在检查恢复引导状态…
        </p>
      )}

      {available === false && (
        <AuthFormAlert tone="error">
          恢复引导不可用：实例已有用户，或未在环境变量中配置恢复引导令牌。
        </AuthFormAlert>
      )}

      {available && (
        <form onSubmit={handleSubmit} noValidate className="space-y-4">
          {formError && <AuthFormAlert tone="error">{formError}</AuthFormAlert>}

          <AuthField id="restore-token" label="恢复引导令牌" error={fieldErrors.token}>
            <PasswordInput
              ref={tokenRef}
              id="restore-token"
              toggleLabel="恢复引导令牌"
              value={token}
              onChange={(event) => {
                setToken(event.target.value)
                if (fieldErrors.token) setFieldErrors((prev) => ({ ...prev, token: undefined }))
                if (formError) setFormError(null)
              }}
              placeholder="请输入恢复引导令牌"
              autoComplete="off"
              aria-invalid={Boolean(fieldErrors.token) || undefined}
              aria-describedby={combineDescribedBy(fieldErrors.token && 'restore-token-error')}
              required
              disabled={loading}
            />
          </AuthField>

          <AuthField id="restore-email" label="引导管理员邮箱" error={fieldErrors.email}>
            <input
              ref={emailRef}
              id="restore-email"
              type="email"
              value={email}
              onChange={(event) => {
                setEmail(event.target.value)
                if (fieldErrors.email) setFieldErrors((prev) => ({ ...prev, email: undefined }))
                if (formError) setFormError(null)
              }}
              placeholder="请输入引导管理员邮箱"
              autoComplete="email"
              aria-invalid={Boolean(fieldErrors.email) || undefined}
              aria-describedby={combineDescribedBy(fieldErrors.email && 'restore-email-error')}
              required
              disabled={loading}
              className="input"
            />
          </AuthField>

          <AuthField
            id="restore-password"
            label="管理员密码"
            hint={`至少 ${MIN_BOOTSTRAP_PASSWORD_LENGTH} 位字符，避免常见密码或包含邮箱`}
            error={fieldErrors.password}
          >
            <PasswordInput
              ref={passwordRef}
              id="restore-password"
              toggleLabel="管理员密码"
              value={password}
              onChange={(event) => {
                setPassword(event.target.value)
                if (fieldErrors.password) setFieldErrors((prev) => ({ ...prev, password: undefined }))
                if (formError) setFormError(null)
              }}
              placeholder={`至少 ${MIN_BOOTSTRAP_PASSWORD_LENGTH} 位`}
              autoComplete="new-password"
              aria-invalid={Boolean(fieldErrors.password) || undefined}
              aria-describedby={combineDescribedBy(
                'restore-password-hint',
                fieldErrors.password && 'restore-password-error',
              )}
              required
              minLength={MIN_BOOTSTRAP_PASSWORD_LENGTH}
              disabled={loading}
            />
            <PasswordStrengthMeter
              password={password}
              email={email}
              minLength={MIN_BOOTSTRAP_PASSWORD_LENGTH}
            />
          </AuthField>

          <button type="submit" disabled={loading} className="btn-primary w-full disabled:opacity-50">
            {loading ? '创建中…' : '创建引导管理员'}
          </button>
        </form>
      )}
    </AuthShell>
  )
}
