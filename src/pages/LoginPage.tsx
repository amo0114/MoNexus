import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { CheckCircle2, ChevronDown, Gift, Wrench } from 'lucide-react'
import { useAuthStore } from '../stores/authStore'
import { useAppStore } from '../stores/appStore'
import {
  finalizePendingAuthSession,
  getLoginVerification,
  getMeWithAccessToken,
  getRegistrationStatus,
  isMfaLoginChallenge,
  loginWithPassword,
  startRegistration,
  type MfaEnrollmentConfirmResponse,
  type MfaLoginChallenge,
  type MfaVerifyResponse,
  type RegistrationChallenge,
} from '../api/auth'
import { getApiErrorCode, getApiErrorMessage, getApiFieldErrors } from '../api/error'
import { appealTokenFromError } from '../api/banAppeal'
import AuthField, { combineDescribedBy } from '../components/auth/AuthField'
import AuthFormAlert from '../components/auth/AuthFormAlert'
import AuthShell from '../components/auth/AuthShell'
import HumanVerificationWidget from '../components/auth/HumanVerificationWidget'
import type { HumanVerificationHandle } from '../components/auth/humanVerificationTypes'
import MfaVerification from '../components/auth/MfaVerification'
import PasswordInput from '../components/auth/PasswordInput'
import RecoveryCodeConfirmation from '../components/auth/RecoveryCodeConfirmation'
import {
  hasPendingProtectedReturn,
  isReauthNavigationState,
  resolvePostAuthDestination,
  type AuthNavigationState,
} from '../auth/authNavigation'
import {
  AUTH_REFRESH_RECOVERED_EVENT,
  AUTH_REFRESH_RELEASED_EVENT,
  AUTH_REFRESH_STORAGE_CHANGED_EVENT,
  AUTH_REFRESH_UNCERTAIN_EVENT,
  hasBlockingPendingRefresh,
  PENDING_AUTH_REFRESH_KEY,
} from '../auth/pendingAuthRefresh'
import type { PendingAuthSessionCommit } from '../auth/pendingAuthSession'
import {
  AuthSessionChangedError,
  getAuthSessionContext,
  readAccessTokenIdentity,
} from '../auth/sessionContext'

const MfaEnrollment = lazy(() => import('../components/auth/MfaEnrollment').catch(() => ({
  default: ({ onCancel }: { onCancel: () => void }) => (
    <div role="alert" className="space-y-4">
      <p>MFA 设置页面暂时无法加载，请检查网络后重新登录。</p>
      <button type="button" className="btn-secondary" onClick={onCancel}>返回登录</button>
    </div>
  ),
})))

type PendingRecoveryConfirmation = {
  accessToken: string
  recoveryCodes: string[]
  commitProof: PendingAuthSessionCommit
}

type RegistrationViewState =
  | { kind: 'loading' }
  | { kind: 'available'; challenge: RegistrationChallenge | null; inviteRequired: boolean }
  | { kind: 'disabled' }
  | { kind: 'unavailable' }

type FieldErrors = {
  email?: string
  password?: string
  inviteCode?: string
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const INVITE_CODE_PATTERN = /^[A-Za-z0-9]{8}$/
const ACCESS_TOKEN_EXPIRY_SKEW_MS = 5_000

function hasUnexpiredAccessToken(accessToken: string | null | undefined): boolean {
  const identity = readAccessTokenIdentity(accessToken)
  if (!identity) return false
  if (identity.expiresAt === null) return true
  return identity.expiresAt * 1000 > Date.now() + ACCESS_TOKEN_EXPIRY_SKEW_MS
}

function buildSearchWithoutInvite(searchParams: URLSearchParams): string {
  const next = new URLSearchParams(searchParams)
  next.delete('invite')
  const str = next.toString()
  return str ? `?${str}` : ''
}

export default function LoginPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const navState = location.state as AuthNavigationState | null

  const isRegister = location.pathname === '/register'

  const isLoggedIn = useAuthStore((state) => state.isLoggedIn)
  const user = useAuthStore((state) => state.user)
  const accessToken = useAuthStore((state) => state.accessToken)
  const login = useAuthStore((state) => state.login)
  const currentAuthEpoch = useAuthStore((state) => state.authEpoch)
  const beginUnpersistedIdentityTransition = useAuthStore((state) => state.beginUnpersistedIdentityTransition)
  const showToast = useAppStore((state) => state.showToast)

  const humanVerificationRef = useRef<HumanVerificationHandle>(null)
  const pendingAuthEpochRef = useRef<number | null>(null)
  const pendingInviteFromUrlRef = useRef<string | null>(null)
  const emailInputRef = useRef<HTMLInputElement>(null)
  const passwordInputRef = useRef<HTMLInputElement>(null)
  const inviteInputRef = useRef<HTMLInputElement>(null)
  const loginTabRef = useRef<HTMLButtonElement>(null)
  const registerTabRef = useRef<HTMLButtonElement>(null)

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [inviteCode, setInviteCode] = useState('')
  const [inviteExpanded, setInviteExpanded] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [finalizing, setFinalizing] = useState(false)
  const [mfaChallenge, setMfaChallenge] = useState<MfaLoginChallenge | null>(null)
  const [pendingRecovery, setPendingRecovery] = useState<PendingRecoveryConfirmation | null>(null)
  const [registrationRefresh, setRegistrationRefresh] = useState(0)
  const [registrationState, setRegistrationState] = useState<RegistrationViewState>({ kind: 'loading' })
  const [verificationReady, setVerificationReady] = useState(false)
  const [loginVerificationRequired, setLoginVerificationRequired] = useState(false)
  const [loginChallenge, setLoginChallenge] = useState<RegistrationChallenge | null>(null)
  const [registrationSubmittedMessage, setRegistrationSubmittedMessage] = useState<string | null>(null)
  const [pendingStorageTick, setPendingStorageTick] = useState(0)

  // Listen to pending-refresh events so #8 auto-redirect reacts immediately when
  // an uncertain/pending refresh guard clears or is raised in another tab.
  useEffect(() => {
    const bump = () => setPendingStorageTick((tick) => tick + 1)
    const onStorage = (event: StorageEvent) => {
      if (event.key === PENDING_AUTH_REFRESH_KEY || event.key === null) bump()
    }
    window.addEventListener(AUTH_REFRESH_UNCERTAIN_EVENT, bump)
    window.addEventListener(AUTH_REFRESH_RECOVERED_EVENT, bump)
    window.addEventListener(AUTH_REFRESH_RELEASED_EVENT, bump)
    window.addEventListener(AUTH_REFRESH_STORAGE_CHANGED_EVENT, bump)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(AUTH_REFRESH_UNCERTAIN_EVENT, bump)
      window.removeEventListener(AUTH_REFRESH_RECOVERED_EVENT, bump)
      window.removeEventListener(AUTH_REFRESH_RELEASED_EVENT, bump)
      window.removeEventListener(AUTH_REFRESH_STORAGE_CHANGED_EVENT, bump)
      window.removeEventListener('storage', onStorage)
    }
  }, [])

  // #8: Auto-redirect already-authenticated visitors away from /login or /register
  // unless an explicit reauth prompt, MFA flow, in-flight submission, or blocking
  // pending/uncertain refresh guard requires keeping the page open.
  useEffect(() => {
    if (
      !isLoggedIn
      || loading
      || finalizing
      || mfaChallenge !== null
      || pendingRecovery !== null
      || pendingAuthEpochRef.current !== null
      || registrationSubmittedMessage !== null
      || isReauthNavigationState(navState)
    ) {
      return
    }
    const authState = useAuthStore.getState()
    const sessionContext = getAuthSessionContext(authState)
    if (!sessionContext || !hasUnexpiredAccessToken(authState.accessToken)) {
      return
    }
    if (hasBlockingPendingRefresh({ userId: sessionContext.userId, sessionId: sessionContext.sessionId })) {
      return
    }
    const destination = resolvePostAuthDestination({
      searchParams,
      navState,
      profileId: sessionContext.userId,
      authState,
    })
    navigate(destination.to, { replace: true, state: destination.state })
  }, [
    isLoggedIn,
    user?.id,
    accessToken,
    currentAuthEpoch,
    loading,
    finalizing,
    mfaChallenge,
    pendingRecovery,
    registrationSubmittedMessage,
    navState,
    searchParams,
    pendingStorageTick,
    navigate,
  ])

  // #9: Capture `?invite=` from URL and scrub it immediately without forcing
  // registration mode before registration status has loaded.
  const inviteQueryParam = searchParams.get('invite')
  useEffect(() => {
    if (inviteQueryParam === null) return
    const trimmed = inviteQueryParam.trim().toUpperCase()
    if (trimmed) {
      pendingInviteFromUrlRef.current = trimmed
      setInviteCode(trimmed)
      setInviteExpanded(true)
    }
    const cleanedSearch = buildSearchWithoutInvite(searchParams)
    navigate(
      { pathname: location.pathname, search: cleanedSearch },
      { replace: true, state: location.state },
    )
  }, [inviteQueryParam, location.pathname, location.state, navigate, searchParams])

  // Load public registration status.
  useEffect(() => {
    let active = true
    setRegistrationState({ kind: 'loading' })
    setVerificationReady(false)

    getRegistrationStatus()
      .then((status) => {
        if (!active) return
        if (status.challenge) setLoginChallenge(status.challenge)
        if (!status.registrationEnabled) {
          setRegistrationState({ kind: 'disabled' })
        } else if (!status.registrationAvailable) {
          setRegistrationState({ kind: 'unavailable' })
        } else {
          setRegistrationState({
            kind: 'available',
            challenge: status.challenge,
            inviteRequired: status.inviteRequired,
          })
        }
      })
      .catch(() => {
        if (active) setRegistrationState({ kind: 'unavailable' })
      })

    return () => {
      active = false
    }
  }, [registrationRefresh])

  // Reconcile route mode & pending URL invite once registration status resolves (#9, #10).
  useEffect(() => {
    if (registrationState.kind === 'loading') return

    if (registrationState.kind === 'available') {
      if (pendingInviteFromUrlRef.current) {
        pendingInviteFromUrlRef.current = null
        if (!isRegister) {
          navigate(
            { pathname: '/register', search: buildSearchWithoutInvite(searchParams) },
            { replace: true, state: location.state },
          )
        }
      }
      return
    }

    // Registration is disabled or unavailable: clear invite/sensitive state and
    // redirect `/register` back to `/login` preserving valid router state.
    pendingInviteFromUrlRef.current = null
    setInviteCode('')
    setInviteExpanded(false)
    setRegistrationSubmittedMessage(null)
    if (isRegister) {
      humanVerificationRef.current?.reset()
      setVerificationReady(false)
      setFieldErrors({})
      setFormError(null)
      navigate(
        { pathname: '/login', search: buildSearchWithoutInvite(searchParams) },
        { replace: true, state: location.state },
      )
    }
  }, [registrationState.kind, isRegister, location.state, navigate, searchParams])

  // Reset per-mode transient errors & password when switching between /login and /register.
  useEffect(() => {
    setFieldErrors({})
    setFormError(null)
    setVerificationReady(false)
    humanVerificationRef.current?.reset()
    if (!isRegister) {
      setRegistrationSubmittedMessage(null)
    } else {
      setPassword('')
    }
  }, [isRegister])

  function clearMfaState() {
    setMfaChallenge(null)
    setPendingRecovery(null)
  }

  function cancelMfaFlow() {
    clearMfaState()
    setPassword('')
    pendingAuthEpochRef.current = null
  }

  function beginPendingSessionTransition(): number | null {
    const expectedAuthEpoch = pendingAuthEpochRef.current
    if (expectedAuthEpoch === null || useAuthStore.getState().authEpoch !== expectedAuthEpoch) return null

    const transitionAuthEpoch = beginUnpersistedIdentityTransition()
    pendingAuthEpochRef.current = transitionAuthEpoch
    return transitionAuthEpoch
  }

  useEffect(() => {
    const pendingAuthEpoch = pendingAuthEpochRef.current
    if (pendingAuthEpoch === null || pendingAuthEpoch === currentAuthEpoch) return

    pendingAuthEpochRef.current = null
    clearMfaState()
    setPassword('')
    setFormError('登录状态已变化，请重新开始登录')
  }, [currentAuthEpoch])

  function navigateToMode(targetMode: 'login' | 'register') {
    if (targetMode === 'register' && registrationState.kind !== 'available') return
    const targetPath = targetMode === 'register' ? '/register' : '/login'
    if (location.pathname === targetPath) return
    navigate(
      { pathname: targetPath, search: buildSearchWithoutInvite(searchParams) },
      { state: location.state },
    )
  }

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, current: 'login' | 'register') {
    if (registrationState.kind !== 'available') return
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault()
      const next = current === 'login' ? 'register' : 'login'
      navigateToMode(next)
      if (next === 'register') registerTabRef.current?.focus()
      else loginTabRef.current?.focus()
    } else if (event.key === 'Home') {
      event.preventDefault()
      navigateToMode('login')
      loginTabRef.current?.focus()
    } else if (event.key === 'End') {
      event.preventDefault()
      navigateToMode('register')
      registerTabRef.current?.focus()
    }
  }

  async function establishSession(
    issuedAccessToken: string,
    successMessage: string,
    commitProof: PendingAuthSessionCommit,
    identityTransitionAlreadyStarted = false,
  ) {
    setFinalizing(true)
    let committingAuthEpoch: number | null = null
    try {
      let expectedAuthEpoch: number | undefined = pendingAuthEpochRef.current ?? undefined
      if (expectedAuthEpoch === undefined || useAuthStore.getState().authEpoch !== expectedAuthEpoch) {
        return false
      }

      if (!identityTransitionAlreadyStarted) {
        expectedAuthEpoch = beginPendingSessionTransition() ?? undefined
      }
      if (expectedAuthEpoch === undefined) return false
      committingAuthEpoch = expectedAuthEpoch

      const profile = await getMeWithAccessToken(issuedAccessToken)
      if (useAuthStore.getState().authEpoch !== expectedAuthEpoch) return false
      if (!login(profile, issuedAccessToken, expectedAuthEpoch, commitProof)) {
        if (
          useAuthStore.getState().authEpoch === expectedAuthEpoch
          && pendingAuthEpochRef.current === expectedAuthEpoch
        ) {
          setFormError('登录状态保存失败，请检查浏览器存储空间或隐私模式后重试')
        }
        return false
      }
      pendingAuthEpochRef.current = null
      clearMfaState()
      setPassword('')
      showToast(successMessage)

      const destination = resolvePostAuthDestination({
        searchParams,
        navState,
        profileId: profile.id,
        authState: useAuthStore.getState(),
      })
      navigate(destination.to, { replace: true, state: destination.state })
      return true
    } catch (error) {
      if (
        committingAuthEpoch !== null
        && useAuthStore.getState().authEpoch === committingAuthEpoch
        && pendingAuthEpochRef.current === committingAuthEpoch
      ) {
        setFormError(getApiErrorMessage(error, '登录状态同步失败，请再试一次'))
      }
      return false
    } finally {
      setFinalizing(false)
    }
  }

  function handleRegistrationStartError(error: unknown) {
    humanVerificationRef.current?.reset()
    const code = getApiErrorCode(error)

    if (code === 'REGISTRATION_DISABLED') {
      setInviteCode('')
      setInviteExpanded(false)
      setRegistrationState({ kind: 'disabled' })
      setFormError('当前暂停接受新用户注册')
      navigate(
        { pathname: '/login', search: buildSearchWithoutInvite(searchParams) },
        { replace: true, state: location.state },
      )
      return
    }

    if (code === 'HUMAN_VERIFICATION_REQUIRED' || code === 'HUMAN_VERIFICATION_FAILED') {
      setFormError('请完成安全验证后重试')
      return
    }

    if (
      code === 'HUMAN_VERIFICATION_UNAVAILABLE'
      || code === 'ABUSE_PROTECTION_UNAVAILABLE'
      || code === 'MAILER_NOT_CONFIGURED'
    ) {
      setFormError('注册服务暂不可用，请稍后重试')
      return
    }

    const mapped = getApiFieldErrors(error, ['email', 'inviteCode'])
    if (mapped.email || mapped.inviteCode) {
      setFieldErrors(mapped)
      if (mapped.inviteCode) {
        setInviteExpanded(true)
        window.setTimeout(() => inviteInputRef.current?.focus(), 0)
      } else if (mapped.email) {
        emailInputRef.current?.focus()
      }
      return
    }

    const message = getApiErrorMessage(error, '发送失败，请稍后重试')
    if (message.includes('邀请码') || message.includes('邀请注册')) {
      setInviteExpanded(true)
      setFieldErrors({ inviteCode: message })
      window.setTimeout(() => inviteInputRef.current?.focus(), 0)
      return
    }

    setFormError(message)
  }

  async function handleLoginError(error: unknown) {
    humanVerificationRef.current?.reset()
    const code = getApiErrorCode(error)
    if (code === 'HUMAN_VERIFICATION_REQUIRED') {
      setLoginVerificationRequired(true)
      const challenge = loginChallenge ?? await getLoginVerification().catch(() => null)
      if (challenge) setLoginChallenge(challenge)
      setFormError(challenge ? '请完成安全验证后继续登录' : '安全验证暂不可用，请稍后重试')
      return
    }
    if (code === 'HUMAN_VERIFICATION_FAILED') {
      setFormError('请完成安全验证后重试')
      return
    }
    const appeal = code === 'ACCOUNT_BANNED' ? appealTokenFromError(error) : null
    if (appeal) {
      setPassword('')
      navigate('/ban-appeal', { state: appeal })
      return
    }
    setFormError(getApiErrorMessage(error, '操作失败，请稍后重试'))
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    setFieldErrors({})
    setFormError(null)

    const trimmedEmail = email.trim()
    const nextErrors: FieldErrors = {}
    if (!trimmedEmail) {
      nextErrors.email = '请输入邮箱地址'
    } else if (!EMAIL_PATTERN.test(trimmedEmail)) {
      nextErrors.email = '请输入有效的邮箱地址'
    }

    if (isRegister) {
      if (registrationState.kind !== 'available') {
        setFormError('注册服务暂不可用，请稍后重试')
        return
      }
      const trimmedInvite = inviteCode.trim()
      if (registrationState.inviteRequired && !trimmedInvite) {
        nextErrors.inviteCode = '当前仅限邀请注册，请输入邀请码'
      } else if (trimmedInvite && !INVITE_CODE_PATTERN.test(trimmedInvite)) {
        nextErrors.inviteCode = '邀请码应为 8 位字母或数字'
      }
    } else if (!password) {
      nextErrors.password = '请输入密码'
    }

    if (nextErrors.email || nextErrors.password || nextErrors.inviteCode) {
      setFieldErrors(nextErrors)
      if (nextErrors.email) {
        emailInputRef.current?.focus()
      } else if (nextErrors.password) {
        passwordInputRef.current?.focus()
      } else if (nextErrors.inviteCode) {
        setInviteExpanded(true)
        window.setTimeout(() => inviteInputRef.current?.focus(), 0)
      }
      return
    }

    const requestAuthEpoch = useAuthStore.getState().authEpoch
    pendingAuthEpochRef.current = null
    setLoading(true)
    try {
      if (isRegister && registrationState.kind === 'available') {
        let humanVerification: { provider: 'altcha' | 'turnstile'; payload: string } | undefined
        if (registrationState.challenge) {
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

        const trimmedInvite = inviteCode.trim().toUpperCase()
        const response = await startRegistration({
          email: trimmedEmail,
          ...(trimmedInvite ? { inviteCode: trimmedInvite } : {}),
          ...(humanVerification ? { humanVerification } : {}),
        })
        setRegistrationSubmittedMessage(response.message)
        return
      }

      let loginProof: { provider: 'altcha' | 'turnstile'; payload: string } | undefined
      if (loginVerificationRequired && loginChallenge) {
        if (!humanVerificationRef.current || !verificationReady) {
          setFormError('安全验证仍在准备，请稍后重试')
          return
        }
        try {
          loginProof = await humanVerificationRef.current.requestProof()
        } catch {
          setFormError('请完成安全验证后重试')
          return
        }
      }

      pendingAuthEpochRef.current = requestAuthEpoch
      const result = await loginWithPassword({
        email: trimmedEmail,
        password,
        ...(loginProof ? { humanVerification: loginProof } : {}),
      }, requestAuthEpoch, async (issuedAccessToken, commitProof) => {
        const committed = await establishSession(issuedAccessToken, '登录成功！', commitProof)
        if (!committed) throw new AuthSessionChangedError()
      })
      if (isMfaLoginChallenge(result)) {
        setPassword('')
        setMfaChallenge(result)
        return
      }
    } catch (error) {
      const requestStillOwnsAuthState = useAuthStore.getState().authEpoch === requestAuthEpoch
      if (pendingAuthEpochRef.current === requestAuthEpoch) pendingAuthEpochRef.current = null
      if (requestStillOwnsAuthState) {
        if (isRegister) handleRegistrationStartError(error)
        else await handleLoginError(error)
      }
    } finally {
      setLoading(false)
    }
  }

  function handleEnrollmentCompleted(
    result: MfaEnrollmentConfirmResponse,
    commitProof: PendingAuthSessionCommit,
  ) {
    const expectedAuthEpoch = pendingAuthEpochRef.current
    if (
      expectedAuthEpoch === null
      || useAuthStore.getState().authEpoch !== expectedAuthEpoch
    ) {
      clearMfaState()
      return
    }

    if (beginPendingSessionTransition() === null) {
      clearMfaState()
      throw new AuthSessionChangedError()
    }

    if (!Array.isArray(result.recoveryCodes) || result.recoveryCodes.length === 0) {
      clearMfaState()
      setFormError('恢复码生成失败，请重新登录后完成 MFA 设置')
      throw new Error('MFA recovery codes are unavailable')
    }

    setMfaChallenge(null)
    setPendingRecovery({ accessToken: result.accessToken, recoveryCodes: result.recoveryCodes, commitProof })
  }

  async function handleMfaVerified(result: MfaVerifyResponse, commitProof: PendingAuthSessionCommit) {
    const completed = await establishSession(result.accessToken, '登录成功！', commitProof)
    if (!completed) throw new AuthSessionChangedError()
  }

  async function handleRecoveryConfirmation() {
    if (!pendingRecovery) return
    const expectedAuthEpoch = pendingAuthEpochRef.current
    if (expectedAuthEpoch === null) return

    setFormError(null)
    try {
      await finalizePendingAuthSession(
        pendingRecovery.accessToken,
        expectedAuthEpoch,
        pendingRecovery.commitProof,
        async (issuedAccessToken, commitProof) => {
          const completed = await establishSession(
            issuedAccessToken,
            'MFA 已启用，登录成功！',
            commitProof,
            true,
          )
          if (!completed) throw new AuthSessionChangedError()
        },
      )
    } catch (error) {
      if (useAuthStore.getState().authEpoch === expectedAuthEpoch) {
        setFormError((prev) => prev ?? getApiErrorMessage(error, '登录状态已变化，请重新开始登录'))
      }
    }
  }

  if (pendingRecovery) {
    return (
      <AuthShell testId="login-shell">
        <RecoveryCodeConfirmation
          recoveryCodes={pendingRecovery.recoveryCodes}
          loading={finalizing}
          error={formError}
          onConfirm={handleRecoveryConfirmation}
        />
      </AuthShell>
    )
  }

  if (mfaChallenge?.status === 'mfa_enrollment_required') {
    return (
      <AuthShell testId="login-shell">
        <Suspense fallback={
          <div role="status" className="space-y-4 text-center">
            <p className="text-sm text-[var(--color-text-muted)]">正在加载 MFA 设置…</p>
            <button type="button" className="btn-secondary" onClick={cancelMfaFlow}>返回登录</button>
          </div>
        }>
          <MfaEnrollment
            challengeId={mfaChallenge.challengeId}
            expectedAuthEpoch={pendingAuthEpochRef.current ?? currentAuthEpoch}
            onCompleted={handleEnrollmentCompleted}
            onCancel={cancelMfaFlow}
          />
        </Suspense>
      </AuthShell>
    )
  }

  if (mfaChallenge?.status === 'mfa_required') {
    return (
      <AuthShell testId="login-shell">
        <MfaVerification
          challengeId={mfaChallenge.challengeId}
          expectedAuthEpoch={pendingAuthEpochRef.current ?? currentAuthEpoch}
          onCompleted={handleMfaVerified}
          onCancel={cancelMfaFlow}
        />
      </AuthShell>
    )
  }

  // While on /register and registration status is still loading, avoid flashing
  // a registration form before we know whether public registration is open (#9).
  if (isRegister && registrationState.kind === 'loading') {
    return (
      <AuthShell testId="login-shell">
        <div className="py-8 text-center" role="status">
          <h1 className="mb-2 font-heading text-2xl font-semibold text-[var(--color-text)]">创建账号</h1>
          <p className="text-sm text-[var(--color-text-muted)]">正在确认注册状态…</p>
        </div>
      </AuthShell>
    )
  }

  // Phase 1 neutral confirmation screen after POST /api/auth/register/start 202.
  if (isRegister && registrationSubmittedMessage) {
    const showCrossTabNotice = hasPendingProtectedReturn(searchParams, navState)
    return (
      <AuthShell testId="login-shell">
        <div className="py-2 text-center" data-testid="register-start-submitted">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)]">
            <CheckCircle2 className="h-7 w-7 text-[var(--color-primary)]" aria-hidden="true" />
          </div>
          <h1 className="mb-2 font-heading text-2xl font-bold text-[var(--color-text)]">请查收注册确认邮件</h1>
          <p className="text-sm leading-relaxed text-[var(--color-text-muted)]">
            {registrationSubmittedMessage}
          </p>
          <p className="mt-2 text-xs leading-relaxed text-[var(--color-text-muted)]">
            如未收到邮件，请检查垃圾邮件文件夹；如该邮箱已注册，可直接登录或找回密码。
          </p>

          {showCrossTabNotice && (
            <div className="mt-4">
              <AuthFormAlert tone="info">
                若在新标签页或其他设备打开确认链接，注册完成后将返回首页，届时可重新打开原链接。
              </AuthFormAlert>
            </div>
          )}

          <div className="mt-6 space-y-2.5">
            <button
              type="button"
              onClick={() => {
                setRegistrationSubmittedMessage(null)
                setFormError(null)
                setFieldErrors({})
              }}
              className="btn-secondary w-full"
            >
              重新填写邮箱
            </button>
            <div className="flex items-center justify-center gap-4 pt-1 text-sm">
              <button
                type="button"
                onClick={() => navigateToMode('login')}
                className="font-medium text-[var(--color-primary)] hover:underline"
              >
                前往登录
              </button>
              <span className="text-[var(--color-border)]" aria-hidden="true">|</span>
              <Link to="/forgot-password" className="text-[var(--color-text-muted)] hover:text-[var(--color-primary)] hover:underline">
                忘记密码？
              </Link>
            </div>
          </div>
        </div>
      </AuthShell>
    )
  }

  const registrationChallenge = registrationState.kind === 'available' ? registrationState.challenge : null
  const showLoginVerification = !isRegister && loginVerificationRequired && Boolean(loginChallenge)
  const verificationPreparing = (isRegister ? Boolean(registrationChallenge) : showLoginVerification) && !verificationReady
  const inviteRequired = registrationState.kind === 'available' && registrationState.inviteRequired
  const showInviteInput = inviteRequired || inviteExpanded || Boolean(inviteCode) || Boolean(fieldErrors.inviteCode)

  return (
    <AuthShell testId="login-shell">
      {registrationState.kind === 'available' && (
        <div
          className="auth-tablist mb-5"
          role="tablist"
          aria-label="登录或注册"
        >
          <button
            ref={loginTabRef}
            id="auth-tab-login"
            type="button"
            role="tab"
            aria-selected={!isRegister}
            aria-controls="auth-panel"
            tabIndex={!isRegister ? 0 : -1}
            disabled={loading}
            onClick={() => navigateToMode('login')}
            onKeyDown={(event) => handleTabKeyDown(event, 'login')}
            className="auth-tab"
          >
            登录
          </button>
          <button
            ref={registerTabRef}
            id="auth-tab-register"
            type="button"
            role="tab"
            aria-selected={isRegister}
            aria-controls="auth-panel"
            tabIndex={isRegister ? 0 : -1}
            disabled={loading}
            onClick={() => navigateToMode('register')}
            onKeyDown={(event) => handleTabKeyDown(event, 'register')}
            className="auth-tab"
          >
            注册
          </button>
        </div>
      )}

      <div
        id="auth-panel"
        role={registrationState.kind === 'available' ? 'tabpanel' : undefined}
        aria-labelledby={
          registrationState.kind === 'available'
            ? (isRegister ? 'auth-tab-register' : 'auth-tab-login')
            : undefined
        }
      >
        <div className="mb-5 text-center">
          <h1 className="mb-1 font-heading text-2xl font-semibold text-[var(--color-text)]">
            {isRegister ? '创建账号' : '登录'}
          </h1>
          <p className="text-sm text-[var(--color-text-muted)]">
            {isRegister
              ? '先验证邮箱归属，再设置密码完成注册'
              : '使用邮箱登录你的账号'}
          </p>
        </div>

        <form onSubmit={handleSubmit} noValidate className="space-y-4">
          {formError && <AuthFormAlert tone="error">{formError}</AuthFormAlert>}

          <AuthField
            id="auth-email"
            label="邮箱地址"
            error={fieldErrors.email}
          >
            <input
              ref={emailInputRef}
              id="auth-email"
              type="email"
              placeholder="邮箱地址"
              autoComplete={isRegister ? 'email' : 'username'}
              value={email}
              onChange={(event) => {
                setEmail(event.target.value)
                if (fieldErrors.email) setFieldErrors((prev) => ({ ...prev, email: undefined }))
                if (formError) setFormError(null)
                if (isRegister) humanVerificationRef.current?.reset()
              }}
              aria-invalid={Boolean(fieldErrors.email) || undefined}
              aria-describedby={combineDescribedBy(fieldErrors.email && 'auth-email-error')}
              required
              className="input"
              disabled={loading}
            />
          </AuthField>

          {!isRegister && (
            <AuthField
              id="auth-password"
              label="密码"
              labelAction={
                <Link
                  to="/forgot-password"
                  className="text-xs font-medium text-[var(--color-primary)] transition-colors hover:underline focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)] rounded"
                >
                  忘记密码？
                </Link>
              }
              error={fieldErrors.password}
            >
              <PasswordInput
                ref={passwordInputRef}
                id="auth-password"
                autoComplete="current-password"
                placeholder="密码"
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value)
                  if (fieldErrors.password) setFieldErrors((prev) => ({ ...prev, password: undefined }))
                  if (formError) setFormError(null)
                }}
                aria-invalid={Boolean(fieldErrors.password) || undefined}
                aria-describedby={combineDescribedBy(fieldErrors.password && 'auth-password-error')}
                required
                disabled={loading}
              />
            </AuthField>
          )}

          {isRegister && (
            <>
              {showInviteInput ? (
                <AuthField
                  id="auth-invite-code"
                  label="邀请码"
                  optional={!inviteRequired}
                  error={fieldErrors.inviteCode}
                >
                  <input
                    ref={inviteInputRef}
                    id="auth-invite-code"
                    type="text"
                    placeholder={inviteRequired ? '请输入 8 位邀请码（必填）' : '请输入 8 位邀请码（可选）'}
                    value={inviteCode}
                    onChange={(event) => {
                      setInviteCode(event.target.value)
                      if (fieldErrors.inviteCode) setFieldErrors((prev) => ({ ...prev, inviteCode: undefined }))
                      if (formError) setFormError(null)
                      humanVerificationRef.current?.reset()
                    }}
                    aria-invalid={Boolean(fieldErrors.inviteCode) || undefined}
                    aria-describedby={combineDescribedBy(fieldErrors.inviteCode && 'auth-invite-code-error')}
                    maxLength={8}
                    className="input uppercase"
                    disabled={loading}
                    required={inviteRequired}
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
                    disabled={loading}
                    className="inline-flex min-h-[36px] items-center gap-1 rounded-lg px-1 text-xs font-medium text-[var(--color-text-muted)] transition-colors hover:text-[var(--color-primary)] focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)] cursor-pointer"
                  >
                    <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                    我有邀请码（选填）
                  </button>
                </div>
              )}

              {registrationChallenge && (
                <HumanVerificationWidget
                  ref={humanVerificationRef}
                  descriptor={registrationChallenge}
                  action="register"
                  onReadyChange={setVerificationReady}
                />
              )}
            </>
          )}

          {showLoginVerification && loginChallenge && (
            <HumanVerificationWidget
              ref={humanVerificationRef}
              descriptor={loginChallenge}
              action="login"
              onReadyChange={setVerificationReady}
            />
          )}

          <button
            type="submit"
            disabled={loading || verificationPreparing}
            className="btn-primary mt-1 w-full"
          >
            {loading
              ? '请稍候…'
              : verificationPreparing
                ? '安全验证准备中…'
                : isRegister
                  ? '发送注册确认邮件'
                  : '登录'}
          </button>
        </form>

        {!isRegister && (
          <>
            {registrationState.kind === 'loading' && (
              <p className="mt-4 text-center text-sm text-[var(--color-text-muted)]" role="status">
                正在确认注册状态…
              </p>
            )}
            {registrationState.kind === 'disabled' && (
              <p className="mt-4 text-center text-sm text-[var(--color-text-muted)]">
                当前暂停接受新用户注册
              </p>
            )}
            {registrationState.kind === 'unavailable' && (
              <div className="mt-4 flex items-center justify-center gap-2 text-sm text-[var(--color-text-muted)]">
                <span>注册服务暂不可用，请稍后重试</span>
                <button
                  type="button"
                  onClick={() => setRegistrationRefresh((value) => value + 1)}
                  className="min-h-[40px] px-1 font-semibold text-[var(--color-primary)] hover:underline focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)]"
                >
                  重试
                </button>
              </div>
            )}
          </>
        )}

        {!isRegister && import.meta.env.DEV && (
          <div className="mt-5 border-t border-[var(--color-border)] pt-5">
            <p className="mb-3 flex items-center justify-center gap-1.5 text-xs font-medium uppercase tracking-wider text-[var(--color-text-muted)]">
              <Wrench className="h-3.5 w-3.5" aria-hidden="true" />开发环境快捷登录
            </p>
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => { setEmail('test@moyuan.net'); setPassword('user123'); setFieldErrors({}); setFormError(null) }}
                className="cursor-pointer rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-2 text-xs font-medium text-[var(--color-text-muted)] transition-colors hover:border-[color-mix(in_srgb,var(--color-primary)_40%,transparent)] hover:text-[var(--color-text)]"
              >
                普通用户
              </button>
              <button
                type="button"
                onClick={() => { setEmail('merchant@moyuan.net'); setPassword('merchant123'); setFieldErrors({}); setFormError(null) }}
                className="cursor-pointer rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-2 text-xs font-medium text-[var(--color-text-muted)] transition-colors hover:border-[color-mix(in_srgb,var(--color-primary)_40%,transparent)] hover:text-[var(--color-primary)]"
              >
                商家账号
              </button>
              <button
                type="button"
                onClick={() => { setEmail('admin@moyuan.net'); setPassword('admin123'); setFieldErrors({}); setFormError(null) }}
                className="cursor-pointer rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-2 text-xs font-medium text-[var(--color-text-muted)] transition-colors hover:border-[color-mix(in_srgb,var(--color-danger)_50%,transparent)] hover:text-[var(--color-danger)]"
              >
                管理员
              </button>
            </div>
          </div>
        )}

        {registrationState.kind === 'available' && (
          <div className="mt-5 flex items-start gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-2.5 text-left text-[var(--color-text)]">
            <Gift className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-points)]" aria-hidden="true" />
            <p className="min-w-0 text-xs font-medium leading-snug text-[var(--color-text-muted)] sm:text-sm">
              {isRegister
                ? '完成邮箱确认并创建账号后，注册奖励将进入自动发放流程。'
                : '新用户完成注册后可获得注册积分奖励。'}
            </p>
          </div>
        )}
      </div>
    </AuthShell>
  )
}
