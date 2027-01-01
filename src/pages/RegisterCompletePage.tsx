import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ArrowLeft, CheckCircle2, ChevronDown, Loader2, MailCheck, RefreshCw, XCircle } from 'lucide-react'
import {
  completeRegistration,
  getMeWithAccessToken,
  getRegistrationStatus,
  inspectRegistration,
  logoutCurrentSession,
  type RegisterInspectResponse,
  type RegistrationStatus,
} from '../api/auth'
import { readPersistedAuthSnapshot } from '../api/authRefresh'
import { getApiErrorCode, getApiErrorMessage, getApiFieldErrors } from '../api/error'
import { agreementVersionsOf, LEGAL_PAGE_PATHS, type LegalRequirement } from '../api/legal'
import {
  AUTH_CORRELATION_ID_UNAVAILABLE_MESSAGE,
  isAuthCorrelationIdUnavailableError,
} from '../auth/correlationId'
import {
  PENDING_AUTH_SESSION_STORAGE_KEY,
  readPendingAuthSessionCommit,
} from '../auth/pendingAuthSession'
import {
  AuthSessionChangedError,
  getAuthSessionContext,
  type AuthSessionContext,
} from '../auth/sessionContext'
import AuthField, { combineDescribedBy } from '../components/auth/AuthField'
import AuthFormAlert from '../components/auth/AuthFormAlert'
import AuthShell from '../components/auth/AuthShell'
import PasswordInput from '../components/auth/PasswordInput'
import PasswordStrengthMeter from '../components/auth/PasswordStrengthMeter'
import { PASSWORD_MIN_LENGTH, PASSWORD_RULE_HINT, passwordLengthIssue } from '../lib/passwordPolicy'
import { useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'

type PagePhase = 'loading' | 'ready' | 'invalid' | 'disabled' | 'service_error' | 'created_relogin'
type InviteMode = 'keep' | 'clear' | 'replace'

type FieldErrors = {
  password?: string
  confirm?: string
  nickname?: string
  inviteCode?: string
  agreements?: string
  switchConfirm?: string
}

type BrowserSessionState =
  | { kind: 'none'; key: null }
  | { kind: 'local'; key: string; context: AuthSessionContext; maskedEmail: string }
  | { kind: 'external'; key: string; maskedEmail: string }
  | { kind: 'uncertain'; key: 'uncertain' }

const INVITE_CODE_PATTERN = /^[A-Za-z0-9]{8}$/
const AUTH_STORAGE_KEY = 'monexus-auth'

function takeRegistrationTokenFromLocation(): string | null {
  const url = new URL(window.location.href)
  const hashParams = new URLSearchParams(url.hash.startsWith('#') ? url.hash.slice(1) : url.hash)
  const fragmentToken = hashParams.get('token')?.trim() ?? ''

  url.searchParams.delete('token')
  url.hash = ''
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}`)

  return fragmentToken.length > 0 ? fragmentToken : null
}

function maskEmailForBanner(email: string | undefined): string {
  if (!email) return '当前账号'
  const at = email.lastIndexOf('@')
  if (at <= 0 || at === email.length - 1) return '***'
  const local = email.slice(0, at)
  const domain = email.slice(at + 1)
  if (local.length <= 1) return `***@${domain}`
  const visible = local.length >= 4 ? local.slice(0, 2) : local.slice(0, 1)
  return `${visible}***@${domain}`
}

function readPersistedEmailForDisplay(): string | undefined {
  if (typeof window === 'undefined') return undefined
  try {
    const raw = window.localStorage.getItem(AUTH_STORAGE_KEY)
    if (!raw) return undefined
    const parsed = JSON.parse(raw) as { state?: { user?: { email?: unknown } | null } }
    return typeof parsed?.state?.user?.email === 'string' ? parsed.state.user.email : undefined
  } catch {
    return undefined
  }
}

/**
 * Reconciles the local Zustand auth state with the browser-wide persisted
 * session (`monexus-auth`) and any in-flight cross-tab session commit marker.
 *
 * Cross-tab session sync invalidates this tab's local store to `null` when
 * another tab logs in or switches accounts; relying solely on local store
 * state would silently lose the switch-confirmation guardrail.
 */
function readEffectiveBrowserSession(authState: {
  user?: { id: number; email?: string } | null
  accessToken: string | null | undefined
  authEpoch: number
}): BrowserSessionState {
  const localContext = getAuthSessionContext(authState)
  const persisted = readPersistedAuthSnapshot()
  const pendingCommit = readPendingAuthSessionCommit()

  if (persisted.status === 'corrupted' || persisted.status === 'unavailable') {
    return { kind: 'uncertain', key: 'uncertain' }
  }

  if (
    pendingCommit
    && (!localContext || pendingCommit.userId !== localContext.userId || pendingCommit.sessionId !== localContext.sessionId)
  ) {
    return {
      kind: 'external',
      key: `pending:${pendingCommit.userId}:${pendingCommit.sessionId}:${pendingCommit.transitionId}`,
      maskedEmail: '其他标签页正在登录的账号',
    }
  }

  if (persisted.identity) {
    if (
      localContext
      && localContext.userId === persisted.identity.userId
      && localContext.sessionId === persisted.identity.sessionId
    ) {
      return {
        kind: 'local',
        key: `local:${localContext.userId}:${localContext.sessionId}:${localContext.authEpoch}`,
        context: localContext,
        maskedEmail: maskEmailForBanner(authState.user?.email),
      }
    }
    const persistedEmail = readPersistedEmailForDisplay()
    return {
      kind: 'external',
      key: `external:${persisted.identity.userId}:${persisted.identity.sessionId}`,
      maskedEmail: persistedEmail ? maskEmailForBanner(persistedEmail) : '其他标签页已登录账号',
    }
  }

  if (localContext) {
    return {
      kind: 'local',
      key: `local:${localContext.userId}:${localContext.sessionId}:${localContext.authEpoch}`,
      context: localContext,
      maskedEmail: maskEmailForBanner(authState.user?.email),
    }
  }

  return { kind: 'none', key: null }
}

function isTransientPreflightError(err: unknown): boolean {
  const status = (err as { response?: { status?: number } } | null)?.response?.status
  return status == null || status === 429 || status >= 500
}

export default function RegisterCompletePage() {
  const navigate = useNavigate()
  const showToast = useAppStore((state) => state.showToast)
  const user = useAuthStore((state) => state.user)
  const accessToken = useAuthStore((state) => state.accessToken)
  const authEpoch = useAuthStore((state) => state.authEpoch)
  const login = useAuthStore((state) => state.login)
  const logout = useAuthStore((state) => state.logout)
  const beginUnpersistedIdentityTransition = useAuthStore((state) => state.beginUnpersistedIdentityTransition)

  const tokenRef = useRef<string | null>(null)
  const locationHandledRef = useRef(false)
  const preflightRef = useRef<{
    attempt: number
    promise: Promise<[RegisterInspectResponse, RegistrationStatus]>
  } | null>(null)
  const accountCreatedRef = useRef(false)
  const passwordInputRef = useRef<HTMLInputElement>(null)
  const confirmInputRef = useRef<HTMLInputElement>(null)
  const nicknameInputRef = useRef<HTMLInputElement>(null)
  const inviteInputRef = useRef<HTMLInputElement>(null)
  const agreementCheckboxRef = useRef<HTMLInputElement>(null)
  const switchConfirmRef = useRef<HTMLInputElement>(null)

  const [phase, setPhase] = useState<PagePhase>('loading')
  const [preflightAttempt, setPreflightAttempt] = useState(0)
  const [inspectInfo, setInspectInfo] = useState<RegisterInspectResponse | null>(null)
  const [inviteRequired, setInviteRequired] = useState(false)
  const [legalRequirement, setLegalRequirement] = useState<LegalRequirement | null>(null)
  const [terminalMessage, setTerminalMessage] = useState<string | null>(null)
  const [serviceErrorMessage, setServiceErrorMessage] = useState<string | null>(null)

  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [nickname, setNickname] = useState('')
  const [inviteMode, setInviteMode] = useState<InviteMode>('keep')
  const [inviteCode, setInviteCode] = useState('')
  const [inviteExpanded, setInviteExpanded] = useState(false)
  const [agreementsChecked, setAgreementsChecked] = useState(false)
  const [confirmedSwitchSessionKey, setConfirmedSwitchSessionKey] = useState<string | null>(null)
  const [loggingOut, setLoggingOut] = useState(false)
  const [browserStorageTick, setBrowserStorageTick] = useState(0)

  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [networkUncertain, setNetworkUncertain] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  // Observe cross-tab auth storage & focus transitions so an external login/switch
  // in another tab immediately updates the browser-session guardrail.
  useEffect(() => {
    const bump = () => setBrowserStorageTick((tick) => tick + 1)
    const onStorage = (event: StorageEvent) => {
      if (
        event.key === null
        || event.key === AUTH_STORAGE_KEY
        || event.key === PENDING_AUTH_SESSION_STORAGE_KEY
      ) {
        bump()
      }
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') bump()
    }
    window.addEventListener('storage', onStorage)
    window.addEventListener('focus', bump)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('focus', bump)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [])

  // Re-evaluated whenever local auth state or cross-tab storage changes.
  void browserStorageTick
  const browserSession = readEffectiveBrowserSession({ user, accessToken, authEpoch })
  const currentSessionKey = browserSession.key
  const switchConfirmed = Boolean(
    currentSessionKey
    && browserSession.kind !== 'uncertain'
    && confirmedSwitchSessionKey === currentSessionKey,
  )

  // Clear existing-session switch confirmation immediately whenever the active
  // browser identity (local OR cross-tab) changes.
  useEffect(() => {
    setConfirmedSwitchSessionKey((prev) => (prev && prev === currentSessionKey ? prev : null))
  }, [currentSessionKey])

  const clearInMemoryCredentials = useCallback(() => {
    tokenRef.current = null
    preflightRef.current = null
  }, [])

  const clearTerminalFormState = useCallback(() => {
    clearInMemoryCredentials()
    setPassword('')
    setConfirmPassword('')
    setNickname('')
    setInviteCode('')
    setInviteExpanded(false)
    setAgreementsChecked(false)
    setConfirmedSwitchSessionKey(null)
    setFieldErrors({})
    setFormError(null)
    setNetworkUncertain(false)
  }, [clearInMemoryCredentials])

  // Extract `#token=` once, scrub URL, then preflight inspect + registration status
  // reusing a single in-flight Promise across React StrictMode double-invocations.
  // Never store the raw token inside `preflightRef`, and release the Promise as soon
  // as preflight settles or any terminal state is reached (P1-R2-01).
  useEffect(() => {
    if (!locationHandledRef.current) {
      tokenRef.current = takeRegistrationTokenFromLocation()
      locationHandledRef.current = true
    }

    const token = tokenRef.current
    if (!token) {
      clearTerminalFormState()
      setTerminalMessage('注册确认链接缺失或已失效，请重新申请注册。')
      setPhase('invalid')
      return
    }

    let active = true
    setPhase('loading')
    setServiceErrorMessage(null)

    if (!preflightRef.current || preflightRef.current.attempt !== preflightAttempt) {
      preflightRef.current = {
        attempt: preflightAttempt,
        promise: Promise.all([inspectRegistration(token), getRegistrationStatus()]),
      }
    }

    const currentPreflight = preflightRef.current
    currentPreflight.promise
      .then(([inspected, status]) => {
        if (preflightRef.current === currentPreflight) {
          preflightRef.current = null
        }
        if (!active) return
        if (!status.registrationEnabled) {
          clearTerminalFormState()
          setPhase('disabled')
          return
        }
        setInspectInfo(inspected)
        setInviteRequired(status.inviteRequired)
        setLegalRequirement(status.legalRequirement ?? null)
        setInviteMode(inspected.hasInviteCode ? 'keep' : 'replace')
        setPhase('ready')
      })
      .catch((err) => {
        if (preflightRef.current === currentPreflight) {
          preflightRef.current = null
        }
        if (!active) return
        const code = getApiErrorCode(err)
        if (code === 'REGISTRATION_DISABLED') {
          clearTerminalFormState()
          setPhase('disabled')
          return
        }
        if (isTransientPreflightError(err)) {
          // Preserve `tokenRef` across temporary 5xx / 429 / network errors so the
          // user can retry in place without burning daily registration email quotas.
          setServiceErrorMessage(getApiErrorMessage(err, '服务暂时繁忙或网络异常，请稍后重试。'))
          setPhase('service_error')
          return
        }
        clearTerminalFormState()
        setTerminalMessage(getApiErrorMessage(err, '注册确认链接无效或已过期，请重新申请注册。'))
        setPhase('invalid')
      })

    return () => {
      active = false
    }
  }, [preflightAttempt, clearTerminalFormState])

  // Ensure all in-memory credential refs and sensitive form inputs are cleared when
  // reaching terminal states (never on transient `service_error`) (P1-R2-01, P1-R3-01).
  useEffect(() => {
    if (phase === 'invalid' || phase === 'disabled' || phase === 'created_relogin') {
      clearTerminalFormState()
    }
  }, [phase, clearTerminalFormState])

  async function handleLogoutCurrentAccount() {
    if (browserSession.kind !== 'local' || loggingOut) return
    setLoggingOut(true)
    setFormError(null)
    try {
      await logoutCurrentSession(browserSession.context)
      logout(browserSession.context)
      setConfirmedSwitchSessionKey(null)
      setBrowserStorageTick((tick) => tick + 1)
    } catch (err) {
      setFormError(getApiErrorMessage(err, '退出当前账号失败，请刷新页面后重试'))
    } finally {
      setLoggingOut(false)
    }
  }

  async function refreshLegalRequirementAfterStale(): Promise<boolean> {
    try {
      const status = await getRegistrationStatus()
      if (!status.registrationEnabled) {
        clearTerminalFormState()
        setPhase('disabled')
        return false
      }
      setInviteRequired(status.inviteRequired)
      setLegalRequirement(status.legalRequirement ?? null)
      return true
    } catch (err) {
      if (getApiErrorCode(err) === 'REGISTRATION_DISABLED') {
        clearTerminalFormState()
        setPhase('disabled')
        return false
      }
      // Keep form actionable so user can retry.
      return true
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    setFieldErrors({})
    setFormError(null)
    setNetworkUncertain(false)

    const token = tokenRef.current
    if (!token) {
      clearTerminalFormState()
      setTerminalMessage('注册确认链接已失效，请重新申请注册。')
      setPhase('invalid')
      return
    }

    const liveBrowserSession = readEffectiveBrowserSession(useAuthStore.getState())
    if (liveBrowserSession.key !== browserSession.key) {
      setConfirmedSwitchSessionKey(null)
      setBrowserStorageTick((tick) => tick + 1)
      setFormError('当前浏览器登录身份已变化，请重新确认后再提交')
      return
    }

    const nextErrors: FieldErrors = {}
    const pwIssue = passwordLengthIssue(password)
    if (pwIssue) {
      nextErrors.password = pwIssue
    }
    if (!confirmPassword) {
      nextErrors.confirm = '请再次输入密码'
    } else if (password !== confirmPassword) {
      nextErrors.confirm = '两次输入的密码不一致'
    }

    const trimmedNickname = nickname.trim()
    if (trimmedNickname.length > 20) {
      nextErrors.nickname = '昵称最多 20 个字符'
    }

    let resolvedInvitePayload: string | null | undefined
    if (inspectInfo?.hasInviteCode) {
      if (inviteMode === 'keep') {
        resolvedInvitePayload = undefined
      } else if (inviteMode === 'clear') {
        if (inviteRequired) {
          nextErrors.inviteCode = '当前仅限邀请注册，不能清除邀请码'
        } else {
          resolvedInvitePayload = null
        }
      } else {
        const trimmed = inviteCode.trim().toUpperCase()
        if (!trimmed) {
          nextErrors.inviteCode = '请输入新的 8 位邀请码，或恢复原邀请码'
        } else if (!INVITE_CODE_PATTERN.test(trimmed)) {
          nextErrors.inviteCode = '邀请码应为 8 位字母或数字'
        } else {
          resolvedInvitePayload = trimmed
        }
      }
    } else {
      const trimmed = inviteCode.trim().toUpperCase()
      if (inviteRequired && !trimmed) {
        nextErrors.inviteCode = '当前仅限邀请注册，请输入邀请码'
      } else if (trimmed && !INVITE_CODE_PATTERN.test(trimmed)) {
        nextErrors.inviteCode = '邀请码应为 8 位字母或数字'
      } else if (trimmed) {
        resolvedInvitePayload = trimmed
      }
    }

    if (legalRequirement?.enforcement === 'enforce' && !agreementsChecked) {
      nextErrors.agreements = '请先阅读并同意相关协议'
    }

    if (liveBrowserSession.kind === 'uncertain') {
      setFormError('无法确认当前浏览器的登录状态，请检查浏览器存储权限或退出其他标签页账号后重试')
      return
    }

    if (liveBrowserSession.kind !== 'none' && !switchConfirmed) {
      nextErrors.switchConfirm = '请先确认切换当前浏览器的登录身份，或退出当前账号'
    }

    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors)
      if (nextErrors.switchConfirm) switchConfirmRef.current?.focus()
      else if (nextErrors.password) passwordInputRef.current?.focus()
      else if (nextErrors.confirm) confirmInputRef.current?.focus()
      else if (nextErrors.nickname) nicknameInputRef.current?.focus()
      else if (nextErrors.inviteCode) {
        setInviteExpanded(true)
        window.setTimeout(() => inviteInputRef.current?.focus(), 0)
      } else if (nextErrors.agreements) {
        agreementCheckboxRef.current?.focus()
      }
      return
    }

    const requestAuthEpoch = useAuthStore.getState().authEpoch
    const expectedSwitchKey = liveBrowserSession.key
    accountCreatedRef.current = false
    setSubmitting(true)

    try {
      await completeRegistration(
        {
          token,
          password,
          ...(trimmedNickname ? { nickname: trimmedNickname } : {}),
          ...(resolvedInvitePayload !== undefined ? { inviteCode: resolvedInvitePayload } : {}),
          ...(legalRequirement && agreementsChecked ? { agreements: agreementVersionsOf(legalRequirement) } : {}),
        },
        requestAuthEpoch,
        async (issuedAccessToken, commitProof) => {
          // Server has committed account creation (201) and issued the first session.
          accountCreatedRef.current = true
          clearInMemoryCredentials()

          const transitionAuthEpoch = beginUnpersistedIdentityTransition()
          const profile = await getMeWithAccessToken(issuedAccessToken)
          if (useAuthStore.getState().authEpoch !== transitionAuthEpoch) {
            throw new AuthSessionChangedError()
          }
          if (!login(profile, issuedAccessToken, transitionAuthEpoch, commitProof)) {
            throw new Error('LOCAL_AUTH_PERSIST_FAILED')
          }
          clearTerminalFormState()
          showToast('注册成功，欢迎加入 MoNexus！')
          navigate('/', { replace: true })
        },
        {
          assertBeforeSubmit: () => {
            // Re-verify BOTH local and cross-tab persisted browser identity inside
            // the cross-tab cookie mutation lock before sending POST /register/complete.
            const liveSession = readEffectiveBrowserSession(useAuthStore.getState())
            if (liveSession.kind === 'uncertain') {
              throw new AuthSessionChangedError()
            }
            if (liveSession.kind !== 'none') {
              if (
                expectedSwitchKey === null
                || liveSession.key !== expectedSwitchKey
                || liveSession.key !== confirmedSwitchSessionKey
              ) {
                throw new AuthSessionChangedError()
              }
            }
          },
        },
      )
    } catch (err) {
      if (accountCreatedRef.current) {
        // Account was already created, but post-commit /me or local persistence failed.
        clearTerminalFormState()
        setPhase('created_relogin')
        return
      }

      if (err instanceof AuthSessionChangedError) {
        setConfirmedSwitchSessionKey(null)
        setBrowserStorageTick((tick) => tick + 1)
        setFormError('当前浏览器登录身份已变化，请重新确认后再提交')
        return
      }

      if (isAuthCorrelationIdUnavailableError(err)) {
        setFormError(getApiErrorMessage(err, AUTH_CORRELATION_ID_UNAVAILABLE_MESSAGE))
        return
      }

      const status = (err as { response?: { status?: number } })?.response?.status
      const code = getApiErrorCode(err)

      if (code === 'REGISTRATION_DISABLED') {
        clearTerminalFormState()
        setPhase('disabled')
        return
      }

      if (code === 'LEGAL_AGREEMENT_STALE') {
        setAgreementsChecked(false)
        setFieldErrors({ agreements: '协议版本已更新，请重新阅读并勾选同意' })
        const stillEnabled = await refreshLegalRequirementAfterStale()
        if (stillEnabled) {
          agreementCheckboxRef.current?.focus()
        }
        return
      }

      if (code === 'LEGAL_AGREEMENT_REQUIRED') {
        setFieldErrors({ agreements: '请先阅读并同意相关协议' })
        agreementCheckboxRef.current?.focus()
        return
      }

      if (status == null || status >= 500) {
        // Unknown network/server outcome: offer safe retry or direct login recovery.
        setNetworkUncertain(true)
        setFormError('网络异常，注册可能已完成但未收到确认。你可以重试提交，或直接前往登录尝试登录账号。')
        return
      }

      const mapped = getApiFieldErrors(err, ['password', 'nickname', 'inviteCode'])
      if (mapped.password || mapped.nickname || mapped.inviteCode) {
        setFieldErrors(mapped)
        if (mapped.password) passwordInputRef.current?.focus()
        else if (mapped.nickname) nicknameInputRef.current?.focus()
        else if (mapped.inviteCode) {
          setInviteExpanded(true)
          window.setTimeout(() => inviteInputRef.current?.focus(), 0)
        }
        return
      }

      const message = getApiErrorMessage(err, '注册失败，请稍后重试')
      if (message.includes('邀请码') || message.includes('邀请注册')) {
        if (inspectInfo?.hasInviteCode && inviteMode === 'keep') {
          setInviteMode('replace')
        }
        setInviteExpanded(true)
        setFieldErrors({ inviteCode: message })
        window.setTimeout(() => inviteInputRef.current?.focus(), 0)
        return
      }

      if (status === 400 && /链接|无效|过期/.test(message)) {
        clearTerminalFormState()
        setTerminalMessage(message)
        setPhase('invalid')
        return
      }

      setFormError(message)
    } finally {
      setSubmitting(false)
    }
  }

  const legalLinks = legalRequirement?.required.map((item) => ({
    key: item.document,
    title: item.title,
    href: LEGAL_PAGE_PATHS[item.document],
  })) ?? []

  return (
    <AuthShell
      testId="register-complete-shell"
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
      {phase === 'loading' && (
        <div className="py-8 text-center" role="status" aria-live="polite">
          <Loader2 className="mx-auto mb-3 h-7 w-7 animate-spin text-[var(--color-primary)]" aria-hidden="true" />
          <h1 className="mb-1 font-heading text-xl font-bold text-[var(--color-text)]">正在验证注册链接…</h1>
          <p className="text-sm text-[var(--color-text-muted)]">请稍候</p>
        </div>
      )}

      {phase === 'service_error' && (
        <div className="py-4 text-center" data-testid="register-complete-service-error">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-[var(--color-warning-bg)]">
            <RefreshCw className="h-7 w-7 text-[var(--color-warning-accent)]" aria-hidden="true" />
          </div>
          <h1 className="mb-2 font-heading text-2xl font-bold text-[var(--color-text)]">服务暂时不可用</h1>
          <p className="mb-6 text-sm leading-relaxed text-[var(--color-text-muted)]" role="alert">
            {serviceErrorMessage ?? '服务暂时繁忙或网络异常，请稍后重试。你的注册链接仍有效，无需重新发送邮件。'}
          </p>
          <div className="space-y-2.5">
            <button
              type="button"
              onClick={() => setPreflightAttempt((count) => count + 1)}
              className="btn-primary w-full"
              data-testid="register-complete-retry"
            >
              重试加载
            </button>
            <Link to="/login" className="btn-secondary inline-flex w-full items-center justify-center">
              返回登录
            </Link>
          </div>
        </div>
      )}

      {phase === 'invalid' && (
        <div className="py-4 text-center" data-testid="register-complete-invalid">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-[var(--color-danger-bg)]">
            <XCircle className="h-7 w-7 text-[var(--color-danger)]" aria-hidden="true" />
          </div>
          <h1 className="mb-2 font-heading text-2xl font-bold text-[var(--color-text)]">注册链接无效或已过期</h1>
          <p className="mb-6 text-sm leading-relaxed text-[var(--color-text-muted)]" role="alert">
            {terminalMessage ?? '注册确认链接无效或已过期，请重新申请注册。'}
          </p>
          <div className="space-y-2.5">
            <Link to="/register" className="btn-primary inline-flex w-full items-center justify-center">
              重新申请注册
            </Link>
            <Link to="/login" className="btn-secondary inline-flex w-full items-center justify-center">
              前往登录
            </Link>
          </div>
        </div>
      )}

      {phase === 'disabled' && (
        <div className="py-4 text-center" data-testid="register-complete-disabled">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-[var(--color-warning-bg)]">
            <XCircle className="h-7 w-7 text-[var(--color-warning-accent)]" aria-hidden="true" />
          </div>
          <h1 className="mb-2 font-heading text-2xl font-bold text-[var(--color-text)]">暂停接受新用户注册</h1>
          <p className="mb-6 text-sm leading-relaxed text-[var(--color-text-muted)]" role="alert">
            当前暂停接受新用户注册，请稍后再试或使用已有账号登录。
          </p>
          <Link to="/login" className="btn-primary inline-flex w-full items-center justify-center">
            返回登录
          </Link>
        </div>
      )}

      {phase === 'created_relogin' && (
        <div className="py-4 text-center" data-testid="register-created-relogin">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--color-cta)_10%,transparent)]">
            <CheckCircle2 className="h-7 w-7 text-[var(--color-cta)]" aria-hidden="true" />
          </div>
          <h1 className="mb-2 font-heading text-2xl font-bold text-[var(--color-text)]">账号已创建，请直接登录</h1>
          <p className="mb-6 text-sm leading-relaxed text-[var(--color-text-muted)]">
            你的账号已创建成功，但当前页面未能同步登录状态。请直接前往登录，无需重新注册。
          </p>
          <button
            type="button"
            onClick={() => navigate('/login', { replace: true, state: { reauth: true } })}
            className="btn-primary w-full"
          >
            前往登录
          </button>
        </div>
      )}

      {phase === 'ready' && inspectInfo && (
        <>
          <div className="mb-5 text-center">
            <h1 className="mb-1 font-heading text-2xl font-bold text-[var(--color-text)]">完成账号注册</h1>
            <p className="inline-flex items-center justify-center gap-1.5 text-sm text-[var(--color-text-muted)]">
              <MailCheck className="h-4 w-4 shrink-0 text-[var(--color-points)]" aria-hidden="true" />
              <span>已确认邮箱：{inspectInfo.maskedEmail}</span>
            </p>
          </div>

          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            {browserSession.kind === 'uncertain' && (
              <AuthFormAlert tone="warning" testId="register-uncertain-session-warning">
                <p>
                  当前无法读取浏览器的本地登录状态。为避免误替换其他标签页的已登录账号，请先检查浏览器存储权限或在其他标签页退出登录，再重新打开注册确认链接。
                </p>
              </AuthFormAlert>
            )}

            {(browserSession.kind === 'local' || browserSession.kind === 'external') && (
              <AuthFormAlert tone="warning" testId="register-existing-session-warning">
                <div className="space-y-2.5">
                  <p>
                    {browserSession.kind === 'local' ? (
                      <>
                        当前浏览器已登录账号 <strong className="font-semibold">{browserSession.maskedEmail}</strong>，完成新账号 <strong className="font-semibold">{inspectInfo.maskedEmail}</strong> 注册将切换当前浏览器的登录身份。
                      </>
                    ) : (
                      <>
                        检测到当前浏览器的其他标签页已登录账号 <strong className="font-semibold">{browserSession.maskedEmail}</strong>，完成新账号 <strong className="font-semibold">{inspectInfo.maskedEmail}</strong> 注册将切换当前浏览器的登录身份。
                      </>
                    )}
                  </p>
                  <label className="flex cursor-pointer items-start gap-2 text-xs font-medium text-[var(--color-warning-text)]">
                    <input
                      ref={switchConfirmRef}
                      type="checkbox"
                      checked={switchConfirmed}
                      onChange={(e) => {
                        setConfirmedSwitchSessionKey(e.target.checked ? currentSessionKey : null)
                        if (fieldErrors.switchConfirm) {
                          setFieldErrors((prev) => ({ ...prev, switchConfirm: undefined }))
                        }
                      }}
                      disabled={submitting || loggingOut}
                      className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[var(--color-primary)]"
                      data-testid="register-confirm-switch"
                    />
                    <span>我已知晓并确认切换为新注册账号</span>
                  </label>
                  {fieldErrors.switchConfirm && (
                    <p className="text-xs font-semibold text-[var(--color-danger-text)]" role="alert">
                      {fieldErrors.switchConfirm}
                    </p>
                  )}
                  {browserSession.kind === 'local' && (
                    <div>
                      <button
                        type="button"
                        onClick={() => void handleLogoutCurrentAccount()}
                        disabled={submitting || loggingOut}
                        className="text-xs font-semibold text-[var(--color-primary)] hover:underline cursor-pointer disabled:opacity-50"
                      >
                        {loggingOut ? '正在退出当前账号…' : '先退出当前账号'}
                      </button>
                    </div>
                  )}
                </div>
              </AuthFormAlert>
            )}

            {formError && (
              <AuthFormAlert tone={networkUncertain ? 'warning' : 'error'}>
                <div className="space-y-2">
                  <p>{formError}</p>
                  {networkUncertain && (
                    <Link
                      to="/login"
                      state={{ reauth: true }}
                      className="inline-block text-xs font-semibold text-[var(--color-primary)] hover:underline"
                    >
                      前往登录尝试登录账号
                    </Link>
                  )}
                </div>
              </AuthFormAlert>
            )}

            <AuthField
              id="register-password"
              label="设置密码"
              hint={PASSWORD_RULE_HINT}
              error={fieldErrors.password}
            >
              <PasswordInput
                ref={passwordInputRef}
                id="register-password"
                toggleLabel="密码"
                placeholder="请设置登录密码"
                autoComplete="new-password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value)
                  if (fieldErrors.password) setFieldErrors((prev) => ({ ...prev, password: undefined }))
                  if (formError) setFormError(null)
                }}
                aria-invalid={Boolean(fieldErrors.password) || undefined}
                aria-describedby={combineDescribedBy(
                  'register-password-hint',
                  fieldErrors.password && 'register-password-error',
                )}
                required
                minLength={PASSWORD_MIN_LENGTH}
                disabled={submitting}
              />
              <PasswordStrengthMeter
                password={password}
                nickname={nickname}
              />
            </AuthField>

            <AuthField
              id="register-confirm-password"
              label="确认密码"
              error={fieldErrors.confirm}
            >
              <PasswordInput
                ref={confirmInputRef}
                id="register-confirm-password"
                toggleLabel="确认密码"
                placeholder="再次输入密码"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => {
                  setConfirmPassword(e.target.value)
                  if (fieldErrors.confirm) setFieldErrors((prev) => ({ ...prev, confirm: undefined }))
                }}
                onBlur={() => {
                  if (confirmPassword && password !== confirmPassword) {
                    setFieldErrors((prev) => ({ ...prev, confirm: '两次输入的密码不一致' }))
                  }
                }}
                aria-invalid={Boolean(fieldErrors.confirm) || undefined}
                aria-describedby={combineDescribedBy(fieldErrors.confirm && 'register-confirm-password-error')}
                required
                minLength={PASSWORD_MIN_LENGTH}
                disabled={submitting}
              />
            </AuthField>

            <AuthField
              id="register-nickname"
              label="昵称"
              optional
              hint="留空将自动生成趣味昵称，之后可随时修改。"
              error={fieldErrors.nickname}
            >
              <input
                ref={nicknameInputRef}
                id="register-nickname"
                type="text"
                placeholder="留空则自动生成"
                autoComplete="nickname"
                maxLength={20}
                value={nickname}
                onChange={(e) => {
                  setNickname(e.target.value)
                  if (fieldErrors.nickname) setFieldErrors((prev) => ({ ...prev, nickname: undefined }))
                }}
                aria-invalid={Boolean(fieldErrors.nickname) || undefined}
                aria-describedby={combineDescribedBy(
                  'register-nickname-hint',
                  fieldErrors.nickname && 'register-nickname-error',
                )}
                disabled={submitting}
                className="input"
                data-testid="register-nickname"
              />
            </AuthField>

            {inspectInfo.hasInviteCode ? (
              <div className="space-y-2 text-left" data-testid="register-prefilled-invite">
                {inviteMode === 'keep' && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-2 text-xs">
                    <span className="text-[var(--color-text)]">已附带邀请码（来自注册请求）</span>
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => {
                          setInviteMode('replace')
                          setFieldErrors((prev) => ({ ...prev, inviteCode: undefined }))
                          window.setTimeout(() => inviteInputRef.current?.focus(), 0)
                        }}
                        disabled={submitting}
                        className="font-medium text-[var(--color-primary)] hover:underline cursor-pointer"
                      >
                        更换邀请码
                      </button>
                      {!inviteRequired && (
                        <button
                          type="button"
                          onClick={() => {
                            setInviteMode('clear')
                            setInviteCode('')
                            setFieldErrors((prev) => ({ ...prev, inviteCode: undefined }))
                          }}
                          disabled={submitting}
                          className="font-medium text-[var(--color-text-muted)] hover:text-[var(--color-danger-text)] hover:underline cursor-pointer"
                        >
                          清除邀请码
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {inviteMode === 'clear' && (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-2 text-xs">
                    <span className="text-[var(--color-text-muted)]">已清除预填邀请码，将以普通方式注册</span>
                    <button
                      type="button"
                      onClick={() => setInviteMode('keep')}
                      disabled={submitting}
                      className="font-medium text-[var(--color-primary)] hover:underline cursor-pointer"
                    >
                      恢复原邀请码
                    </button>
                  </div>
                )}

                {inviteMode === 'replace' && (
                  <AuthField
                    id="register-invite-code"
                    label="邀请码"
                    labelAction={
                      <button
                        type="button"
                        onClick={() => {
                          setInviteMode('keep')
                          setInviteCode('')
                          setFieldErrors((prev) => ({ ...prev, inviteCode: undefined }))
                        }}
                        disabled={submitting}
                        className="text-xs font-medium text-[var(--color-text-muted)] hover:text-[var(--color-primary)] hover:underline cursor-pointer"
                      >
                        恢复原邀请码
                      </button>
                    }
                    error={fieldErrors.inviteCode}
                  >
                    <input
                      ref={inviteInputRef}
                      id="register-invite-code"
                      type="text"
                      placeholder="请输入新的 8 位邀请码"
                      maxLength={8}
                      value={inviteCode}
                      onChange={(e) => {
                        setInviteCode(e.target.value)
                        if (fieldErrors.inviteCode) setFieldErrors((prev) => ({ ...prev, inviteCode: undefined }))
                      }}
                      aria-invalid={Boolean(fieldErrors.inviteCode) || undefined}
                      aria-describedby={combineDescribedBy(fieldErrors.inviteCode && 'register-invite-code-error')}
                      disabled={submitting}
                      className="input uppercase"
                    />
                  </AuthField>
                )}
              </div>
            ) : (inviteRequired || inviteExpanded || Boolean(fieldErrors.inviteCode)) ? (
              <AuthField
                id="register-invite-code"
                label="邀请码"
                optional={!inviteRequired}
                error={fieldErrors.inviteCode}
              >
                <input
                  ref={inviteInputRef}
                  id="register-invite-code"
                  type="text"
                  placeholder={inviteRequired ? '请输入 8 位邀请码（必填）' : '请输入 8 位邀请码（可选）'}
                  maxLength={8}
                  value={inviteCode}
                  onChange={(e) => {
                    setInviteCode(e.target.value)
                    if (fieldErrors.inviteCode) setFieldErrors((prev) => ({ ...prev, inviteCode: undefined }))
                  }}
                  aria-invalid={Boolean(fieldErrors.inviteCode) || undefined}
                  aria-describedby={combineDescribedBy(fieldErrors.inviteCode && 'register-invite-code-error')}
                  disabled={submitting}
                  required={inviteRequired}
                  className="input uppercase"
                />
              </AuthField>
            ) : (
              <div className="text-left">
                <button
                  type="button"
                  onClick={() => {
                    setInviteExpanded(true)
                    window.setTimeout(() => inviteInputRef.current?.focus(), 0)
                  }}
                  disabled={submitting}
                  className="inline-flex min-h-[36px] items-center gap-1 rounded-lg px-1 text-xs font-medium text-[var(--color-text-muted)] transition-colors hover:text-[var(--color-primary)] focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)] cursor-pointer"
                >
                  <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                  我有邀请码（选填）
                </button>
              </div>
            )}

            {legalRequirement && (
              <div className="space-y-1.5 text-left">
                <label
                  className="flex cursor-pointer items-start gap-2 text-xs leading-relaxed text-[var(--color-text-muted)]"
                  data-testid="register-agreement"
                >
                  <input
                    ref={agreementCheckboxRef}
                    type="checkbox"
                    checked={agreementsChecked}
                    onChange={(event) => {
                      setAgreementsChecked(event.target.checked)
                      if (fieldErrors.agreements) setFieldErrors((prev) => ({ ...prev, agreements: undefined }))
                    }}
                    aria-invalid={Boolean(fieldErrors.agreements) || undefined}
                    aria-describedby={combineDescribedBy(fieldErrors.agreements && 'register-agreement-error')}
                    disabled={submitting}
                    className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[var(--color-primary)]"
                    aria-label="我已阅读并同意相关协议"
                  />
                  <span>
                    我已阅读并同意
                    {legalLinks.map((link, index) => (
                      <span key={link.key}>
                        {index > 0 ? ' 和 ' : ''}
                        <a
                          href={link.href}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[var(--color-primary)] hover:underline"
                        >
                          《{link.title}》
                        </a>
                      </span>
                    ))}
                    {legalRequirement.enforcement === 'off' ? '（可选）' : ''}
                  </span>
                </label>
                {fieldErrors.agreements && (
                  <p
                    id="register-agreement-error"
                    role="alert"
                    className="px-0.5 text-xs font-medium text-[var(--color-danger-text)]"
                  >
                    {fieldErrors.agreements}
                  </p>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || loggingOut || browserSession.kind === 'uncertain'}
              className="btn-primary mt-1 w-full"
            >
              {submitting ? '正在创建账号…' : '完成注册'}
            </button>
          </form>
        </>
      )}
    </AuthShell>
  )
}
