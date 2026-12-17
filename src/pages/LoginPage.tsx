import { lazy, Suspense, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useLocation, useNavigate, Link, useSearchParams } from 'react-router-dom'
import PasswordInput from '../components/auth/PasswordInput'
import { Gift, Wrench } from 'lucide-react'
import { useAuthStore } from '../stores/authStore'
import { useAppStore } from '../stores/appStore'
import {
  getMeWithAccessToken,
  getLoginVerification,
  getRegistrationStatus,
  finalizePendingAuthSession,
  isMfaLoginChallenge,
  loginWithPassword,
  registerAccount,
  type MfaEnrollmentConfirmResponse,
  type MfaLoginChallenge,
  type MfaVerifyResponse,
  type RegistrationChallenge,
} from '../api/auth'
import { getApiErrorCode, getApiErrorMessage, getApiFieldErrorMessage } from '../api/error'
import { appealTokenFromError } from '../api/banAppeal'
import { agreementVersionsOf, LEGAL_PAGE_PATHS, type LegalRequirement } from '../api/legal'
import MfaVerification from '../components/auth/MfaVerification'
import RecoveryCodeConfirmation from '../components/auth/RecoveryCodeConfirmation'
import HumanVerificationWidget from '../components/auth/HumanVerificationWidget'
import type { HumanVerificationHandle } from '../components/auth/humanVerificationTypes'
import Logo from '../components/ui/Logo'
import { PASSWORD_MIN_LENGTH, PASSWORD_RULE_HINT, passwordLengthIssue } from '../lib/passwordPolicy'
import { parseSafeProductReturnTo, parseSafeProtectedReturnTo } from '../utils/returnTo'
import { bindMerchantSupportInviteHandoffSession } from '../utils/merchantSupportInviteHandoff'
import type { PendingAuthSessionCommit } from '../auth/pendingAuthSession'
import { AuthSessionChangedError, getAuthSessionScopeKey } from '../auth/sessionContext'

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
  | { kind: 'available'; challenge: RegistrationChallenge | null; inviteRequired: boolean; legalRequirement: LegalRequirement | null }
  | { kind: 'disabled' }
  | { kind: 'unavailable' }

function LoginShell({ children }: { children: ReactNode }) {
  return (
    // Decorative orbs use negative offsets + large blur; they must sit inside a
    // clipped layer. overflow-auto on the shell would expand the scrollport to
    // include those orbs → mobile horizontal + vertical rubber-band scrollbars.
    <div
      className="fixed inset-0 z-[60] flex items-start justify-center overflow-x-hidden overflow-y-auto overscroll-y-contain bg-[var(--color-background)] px-4 py-6 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))] fade-in sm:items-center"
      data-testid="login-shell"
    >
      <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
        <div className="absolute left-[-10%] top-[-20%] h-[min(600px,90vw)] w-[min(600px,90vw)] rounded-full bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] blur-[120px]" />
        <div className="absolute bottom-[-10%] right-[-5%] h-[min(500px,80vw)] w-[min(500px,80vw)] rounded-full bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)] blur-[100px]" />
        <div className="absolute inset-0 bg-grid-pattern opacity-40" />
      </div>

      <main className="card relative z-10 my-auto w-full max-w-md shrink-0 overflow-hidden text-center backdrop-blur-xl">
        <div className="mx-auto mb-6">
          <div className="mb-3 flex justify-center">
            <Logo className="h-16 w-16 shrink-0" />
          </div>
          <h1 className="font-display text-4xl font-bold tracking-[0.18em] text-[var(--color-text)]">MONEXUS</h1>
          <div className="mx-auto mt-2 h-0.5 w-12 bg-[var(--color-primary)]" />
          <p className="mt-3 text-xs uppercase tracking-[0.35em] text-[var(--color-text-muted)]">Digital · Marketplace</p>
        </div>
        {children}
      </main>
    </div>
  )
}

export default function LoginPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const navState = location.state as {
    returnTo?: unknown
    returnToUserId?: unknown
    inviteHandoffId?: unknown
    resumeRechargeOrderId?: unknown
  } | null
  const queryReturnTo = parseSafeProductReturnTo(searchParams.get('returnTo'))
  const stateReturnTo = parseSafeProtectedReturnTo(navState?.returnTo)
  const returnToUserId = typeof navState?.returnToUserId === 'number' && Number.isSafeInteger(navState.returnToUserId)
    ? navState.returnToUserId
    : null
  const returnTo = queryReturnTo ?? stateReturnTo ?? '/'
  const inviteHandoffId = typeof navState?.inviteHandoffId === 'string' ? navState.inviteHandoffId : null
  const resumeRechargeOrderId = typeof navState?.resumeRechargeOrderId === 'string' ? navState.resumeRechargeOrderId : null
  const login = useAuthStore((state) => state.login)
  const currentAuthEpoch = useAuthStore((state) => state.authEpoch)
  const beginUnpersistedIdentityTransition = useAuthStore((state) => state.beginUnpersistedIdentityTransition)
  const showToast = useAppStore((state) => state.showToast)
  const humanVerificationRef = useRef<HumanVerificationHandle>(null)
  const pendingAuthEpochRef = useRef<number | null>(null)

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [isRegister, setIsRegister] = useState(false)
  const [nickname, setNickname] = useState('')
  const [inviteCode, setInviteCode] = useState('')
  const [loading, setLoading] = useState(false)
  const [finalizing, setFinalizing] = useState(false)
  const [mfaChallenge, setMfaChallenge] = useState<MfaLoginChallenge | null>(null)
  const [pendingRecovery, setPendingRecovery] = useState<PendingRecoveryConfirmation | null>(null)
  const [registrationRefresh, setRegistrationRefresh] = useState(0)
  const [registrationState, setRegistrationState] = useState<RegistrationViewState>({ kind: 'loading' })
  const [verificationReady, setVerificationReady] = useState(false)
  // SEC-02: set once the server asks for a proof after repeated failures. The
  // descriptor is kept apart from registrationState so it also works while
  // registration itself is closed.
  const [loginVerificationRequired, setLoginVerificationRequired] = useState(false)
  const [loginChallenge, setLoginChallenge] = useState<RegistrationChallenge | null>(null)
  // SPEC-LEGAL-001：协议勾选默认不勾（明示同意），STALE 后强制重新勾选。
  const [agreementsChecked, setAgreementsChecked] = useState(false)

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const inviteParam = params.get('invite')
    if (inviteParam) {
      setInviteCode(inviteParam)
      setIsRegister(true)
    }
  }, [])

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
            legalRequirement: status.legalRequirement ?? null,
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
    showToast('登录状态已变化，请重新开始登录', 'error')
  }, [currentAuthEpoch, showToast])

  function switchToLogin() {
    humanVerificationRef.current?.reset()
    setVerificationReady(false)
    setIsRegister(false)
    setAgreementsChecked(false)
  }

  function switchToRegistration() {
    if (registrationState.kind !== 'available') return
    setVerificationReady(false)
    setAgreementsChecked(false)
    setIsRegister(true)
  }

  async function establishSession(
    accessToken: string,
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

      // Do not write a pending MFA access token into Zustand until the caller
      // has completed any one-time recovery-code acknowledgement.
      const profile = await getMeWithAccessToken(accessToken)
      if (useAuthStore.getState().authEpoch !== expectedAuthEpoch) return false
      if (!login(profile, accessToken, expectedAuthEpoch, commitProof)) {
        if (
          useAuthStore.getState().authEpoch === expectedAuthEpoch
          && pendingAuthEpochRef.current === expectedAuthEpoch
        ) {
          showToast('登录状态保存失败，请检查浏览器存储空间或隐私模式后重试', 'error')
        }
        return false
      }
      pendingAuthEpochRef.current = null
      clearMfaState()
      setPassword('')
      showToast(successMessage)
      const effectiveReturnTo =
        !queryReturnTo && returnToUserId !== null && profile.id !== returnToUserId
          ? '/'
          : returnTo
      const forwardState: Record<string, string> = {}
      if (effectiveReturnTo === '/merchant-support/join' && inviteHandoffId) {
        const sessionScope = getAuthSessionScopeKey(useAuthStore.getState())
        if (bindMerchantSupportInviteHandoffSession(inviteHandoffId, sessionScope)) {
          forwardState.inviteHandoffId = inviteHandoffId
        }
      }
      if (resumeRechargeOrderId && effectiveReturnTo.startsWith('/recharge')) {
        try {
          const targetOrder = new URL(effectiveReturnTo, 'https://monexus.invalid').searchParams.get('order')
          if (targetOrder === resumeRechargeOrderId) {
            forwardState.resumeRechargeOrderId = resumeRechargeOrderId
          }
        } catch {
          // Ignore malformed URL
        }
      }
      navigate(effectiveReturnTo, {
        replace: true,
        state: Object.keys(forwardState).length > 0 ? forwardState : undefined,
      })
      return true
    } catch (error) {
      if (
        committingAuthEpoch !== null
        && useAuthStore.getState().authEpoch === committingAuthEpoch
        && pendingAuthEpochRef.current === committingAuthEpoch
      ) {
        showToast(getApiErrorMessage(error, '登录状态同步失败，请再试一次'), 'error')
      }
      return false
    } finally {
      setFinalizing(false)
    }
  }

  function handleRegistrationError(error: unknown) {
    const code = getApiErrorCode(error)

    if (code === 'REGISTRATION_DISABLED') {
      humanVerificationRef.current?.reset()
      setIsRegister(false)
      setRegistrationState({ kind: 'disabled' })
      showToast('当前暂停接受新用户注册', 'error')
      return
    }

    if (code === 'INVITE_CODE_REQUIRED') {
      humanVerificationRef.current?.reset()
      showToast('注册需要邀请码', 'error')
      return
    }

    if (code === 'HUMAN_VERIFICATION_REQUIRED' || code === 'HUMAN_VERIFICATION_FAILED') {
      humanVerificationRef.current?.reset()
      showToast('请完成安全验证后重试', 'error')
      return
    }

    if (code === 'HUMAN_VERIFICATION_UNAVAILABLE' || code === 'ABUSE_PROTECTION_UNAVAILABLE') {
      // This is an operational condition, not an administrator registration
      // closure. Keep the status wording distinct and do not infer Redis
      // health from the public status endpoint.
      humanVerificationRef.current?.reset()
      showToast('注册服务暂不可用，请稍后重试', 'error')
      return
    }

    if (code === 'LEGAL_AGREEMENT_STALE') {
      // 协议在填写期间发布新版本：刷新注册状态拿新版本清单，并强制重新
      // 勾选——用户确认过的旧版本不能默示延伸到新文本。
      humanVerificationRef.current?.reset()
      setAgreementsChecked(false)
      setRegistrationRefresh((value) => value + 1)
      showToast('协议已更新，请重新阅读并同意', 'error')
      return
    }

    if (code === 'LEGAL_AGREEMENT_REQUIRED') {
      humanVerificationRef.current?.reset()
      showToast('请先阅读并同意相关协议', 'error')
      return
    }

    humanVerificationRef.current?.reset()
    showToast(getApiFieldErrorMessage(error, 'body.password') ?? getApiErrorMessage(error, '操作失败'), 'error')
  }

  async function handleLoginError(error: unknown) {
    // A proof is single-use whether or not the password was right.
    humanVerificationRef.current?.reset()
    const code = getApiErrorCode(error)
    if (code === 'HUMAN_VERIFICATION_REQUIRED') {
      setLoginVerificationRequired(true)
      const challenge = loginChallenge ?? await getLoginVerification().catch(() => null)
      if (challenge) setLoginChallenge(challenge)
      showToast(challenge ? '请完成安全验证后继续登录' : '安全验证暂不可用，请稍后重试', 'error')
      return
    }
    if (code === 'HUMAN_VERIFICATION_FAILED') {
      showToast('请完成安全验证后重试', 'error')
      return
    }
    const appeal = code === 'ACCOUNT_BANNED' ? appealTokenFromError(error) : null
    if (appeal) {
      // Router state only: the token must not outlive this tab's history entry.
      setPassword('')
      navigate('/ban-appeal', { state: appeal })
      return
    }
    showToast(getApiErrorMessage(error, '操作失败'), 'error')
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    const requestAuthEpoch = useAuthStore.getState().authEpoch
    pendingAuthEpochRef.current = null
    setLoading(true)
    try {
      if (isRegister) {
        if (registrationState.kind !== 'available') {
          showToast('注册服务暂不可用，请稍后重试', 'error')
          return
        }

        const legalRequirement = registrationState.legalRequirement
        if (legalRequirement?.enforcement === 'enforce' && !agreementsChecked) {
          // 双保险：按钮已禁用，但键盘提交/自动填充绕过 disabled 时仍拦下。
          showToast('请先阅读并同意相关协议', 'error')
          return
        }

        // Before the human-verification proof, so a rejected password does not consume it.
        const passwordIssue = passwordLengthIssue(password)
        if (passwordIssue) {
          showToast(passwordIssue, 'error')
          return
        }

        let humanVerification: { provider: 'altcha' | 'turnstile'; payload: string } | undefined
        if (registrationState.challenge) {
          if (!humanVerificationRef.current || !verificationReady) {
            showToast('安全验证仍在准备，请稍后重试', 'error')
            return
          }
          try {
            // The proof is a local variable only. It is neither kept in React
            // state nor written to any browser storage.
            humanVerification = await humanVerificationRef.current.requestProof()
          } catch {
            showToast('请完成安全验证后重试', 'error')
            return
          }
        }

        pendingAuthEpochRef.current = requestAuthEpoch
        await registerAccount({
          email,
          password,
          ...(nickname.trim() ? { nickname: nickname.trim() } : {}),
          ...(inviteCode.trim() ? { inviteCode: inviteCode.trim() } : {}),
          ...(humanVerification ? { humanVerification } : {}),
          // 只提交用户真实勾选确认过的版本（记录模式下未勾选即不留证）。
          ...(legalRequirement && agreementsChecked ? { agreements: agreementVersionsOf(legalRequirement) } : {}),
        }, requestAuthEpoch, async (accessToken, commitProof) => {
          const committed = await establishSession(
            accessToken,
            '注册成功。请验证邮箱以领取注册奖励。',
            commitProof,
          )
          if (!committed) throw new AuthSessionChangedError()
        })
        return
      }

      let loginProof: { provider: 'altcha' | 'turnstile'; payload: string } | undefined
      if (loginVerificationRequired && loginChallenge) {
        if (!humanVerificationRef.current || !verificationReady) {
          showToast('安全验证仍在准备，请稍后重试', 'error')
          return
        }
        try {
          loginProof = await humanVerificationRef.current.requestProof()
        } catch {
          showToast('请完成安全验证后重试', 'error')
          return
        }
      }

      pendingAuthEpochRef.current = requestAuthEpoch
      const result = await loginWithPassword({
        email,
        password,
        ...(loginProof ? { humanVerification: loginProof } : {}),
      }, requestAuthEpoch, async (accessToken, commitProof) => {
        const committed = await establishSession(accessToken, '登录成功！', commitProof)
        if (!committed) throw new AuthSessionChangedError()
      })
      if (isMfaLoginChallenge(result)) {
        // Password is no longer needed after the server has issued the
        // pre-auth challenge. The challenge itself remains React memory only.
        setPassword('')
        setMfaChallenge(result)
        return
      }
    } catch (error) {
      const requestStillOwnsAuthState = useAuthStore.getState().authEpoch === requestAuthEpoch
      if (pendingAuthEpochRef.current === requestAuthEpoch) pendingAuthEpochRef.current = null
      if (requestStillOwnsAuthState) {
        if (isRegister) handleRegistrationError(error)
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
      showToast('恢复码生成失败，请重新登录后完成 MFA 设置', 'error')
      throw new Error('MFA recovery codes are unavailable')
    }

    // The only copy of recovery codes stays in this page's React state until
    // the user acknowledges saving them. It is never written to authStore.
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

    try {
      await finalizePendingAuthSession(
        pendingRecovery.accessToken,
        expectedAuthEpoch,
        pendingRecovery.commitProof,
        async (accessToken, commitProof) => {
          const completed = await establishSession(
            accessToken,
            'MFA 已启用，登录成功！',
            commitProof,
            true,
          )
          if (!completed) throw new AuthSessionChangedError()
        },
      )
    } catch (error) {
      if (useAuthStore.getState().authEpoch === expectedAuthEpoch) {
        showToast(getApiErrorMessage(error, '登录状态已变化，请重新开始登录'), 'error')
      }
    }
  }

  if (pendingRecovery) {
    return (
      <LoginShell>
        <RecoveryCodeConfirmation
          recoveryCodes={pendingRecovery.recoveryCodes}
          loading={finalizing}
          onConfirm={handleRecoveryConfirmation}
        />
      </LoginShell>
    )
  }

  if (mfaChallenge?.status === 'mfa_enrollment_required') {
    return (
      <LoginShell>
        <Suspense fallback={
          <div role="status" className="space-y-4">
            <p>正在加载 MFA 设置…</p>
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
      </LoginShell>
    )
  }

  if (mfaChallenge?.status === 'mfa_required') {
    return (
      <LoginShell>
        <MfaVerification
          challengeId={mfaChallenge.challengeId}
          expectedAuthEpoch={pendingAuthEpochRef.current ?? currentAuthEpoch}
          onCompleted={handleMfaVerified}
          onCancel={cancelMfaFlow}
        />
      </LoginShell>
    )
  }

  const registrationChallenge = registrationState.kind === 'available' ? registrationState.challenge : null
  const legalRequirement = registrationState.kind === 'available' ? registrationState.legalRequirement : null
  const legalLinks = legalRequirement?.required.map((item) => ({
    key: item.document,
    title: item.title,
    href: LEGAL_PAGE_PATHS[item.document],
  })) ?? []
  // 复审 P2：仅 enforce 门控提交；off（记录模式）勾选可选，不阻断注册。
  const missingAgreements = isRegister && legalRequirement?.enforcement === 'enforce' && !agreementsChecked
  const showLoginVerification = !isRegister && loginVerificationRequired && Boolean(loginChallenge)
  const verificationPreparing = (isRegister ? Boolean(registrationChallenge) : showLoginVerification) && !verificationReady

  return (
    <LoginShell>
      <h2 className="mb-1 font-heading text-2xl font-semibold text-[var(--color-text)]">{isRegister ? '创建账号' : '登录'}</h2>
      <p className="mb-8 text-sm text-[var(--color-text-muted)]">
        {isRegister ? '注册后即可浏览与兑换数字商品' : '使用邮箱登录你的账号'}
      </p>

      <form onSubmit={handleSubmit} className="space-y-4">
        <input
          type="email"
          placeholder="邮箱地址"
          aria-label="邮箱地址"
          autoComplete={isRegister ? 'email' : 'username'}
          value={email}
          onChange={(event) => {
            setEmail(event.target.value)
            if (isRegister) humanVerificationRef.current?.reset()
          }}
          required
          className="input"
          disabled={loading}
        />
        <div className="space-y-1">
          <PasswordInput
            autoComplete={isRegister ? 'new-password' : 'current-password'}
            placeholder="密码"
            aria-label="密码"
            aria-describedby={isRegister ? 'register-password-hint' : undefined}
            value={password}
            onChange={(event) => {
              setPassword(event.target.value)
              if (isRegister) humanVerificationRef.current?.reset()
            }}
            required
            minLength={isRegister ? PASSWORD_MIN_LENGTH : undefined}
            disabled={loading}
          />
          {isRegister && (
            <p id="register-password-hint" className="px-0.5 text-left text-[11px] leading-relaxed text-[var(--color-text-muted)]">
              {PASSWORD_RULE_HINT}
            </p>
          )}
        </div>

        {isRegister && (
          <>
            <div className="space-y-1 text-left">
              <input
                type="text"
                placeholder="昵称(可选,不填则自动生成)"
                aria-label="昵称(可选)"
                value={nickname}
                onChange={(event) => setNickname(event.target.value)}
                maxLength={20}
                className="input"
                disabled={loading}
                data-testid="register-nickname"
                autoComplete="nickname"
              />
              <p className="px-0.5 text-[11px] leading-relaxed text-[var(--color-text-muted)]">
                用于评价与个人展示。留空将分配“爱喝茶的小军师”这样的趣味昵称，之后可随时修改。
              </p>
            </div>
            <input
              type="text"
              placeholder={
                registrationState.kind === 'available' && registrationState.inviteRequired
                  ? '邀请码（必填）'
                  : '邀请码（可选）'
              }
              aria-label={
                registrationState.kind === 'available' && registrationState.inviteRequired
                  ? '邀请码（必填）'
                  : '邀请码（可选）'
              }
              value={inviteCode}
              onChange={(event) => {
                setInviteCode(event.target.value)
                humanVerificationRef.current?.reset()
              }}
              className="input"
              disabled={loading}
              required={registrationState.kind === 'available' && registrationState.inviteRequired}
            />
            {registrationChallenge && (
              <HumanVerificationWidget
                ref={humanVerificationRef}
                descriptor={registrationChallenge}
                action="register"
                onReadyChange={setVerificationReady}
              />
            )}
            {legalRequirement && (
              <label
                className="flex cursor-pointer items-start gap-2 text-left text-xs leading-relaxed text-[var(--color-text-muted)]"
                data-testid="register-agreement"
              >
                <input
                  type="checkbox"
                  checked={agreementsChecked}
                  onChange={(event) => setAgreementsChecked(event.target.checked)}
                  disabled={loading}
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
          disabled={loading || missingAgreements || verificationPreparing}
          className="btn-primary mt-2 w-full"
        >
          {loading ? '请稍候…' : verificationPreparing ? '安全验证准备中…' : isRegister ? '创建账号' : '登录'}
        </button>
      </form>

      {isRegister ? (
        <button
          type="button"
          onClick={switchToLogin}
          disabled={loading}
          className="mt-4 cursor-pointer text-sm text-[var(--color-primary)] hover:underline"
        >
          已有账号？去登录
        </button>
      ) : (
        <>
          {registrationState.kind === 'available' && (
            <button
              type="button"
              onClick={switchToRegistration}
              disabled={loading}
              className="mt-4 cursor-pointer text-sm text-[var(--color-primary)] hover:underline"
            >
              没有账号？立即注册
            </button>
          )}
          {registrationState.kind === 'loading' && (
            <p className="mt-4 text-sm text-[var(--color-text-muted)]" role="status">正在确认注册状态…</p>
          )}
          {registrationState.kind === 'disabled' && (
            <p className="mt-4 text-sm text-[var(--color-text-muted)]">当前暂停接受新用户注册</p>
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

      {!isRegister && (
        <div className="mt-2">
          <Link to="/forgot-password" className="text-sm text-[var(--color-text-muted)] transition-colors hover:text-[var(--color-primary)] hover:underline">
            忘记密码？
          </Link>
        </div>
      )}

      {!isRegister && import.meta.env.DEV && (
        <div className="mt-6 border-t border-[var(--color-border)] pt-6">
          <p className="mb-3 flex items-center justify-center gap-1.5 text-xs font-medium uppercase tracking-wider text-[var(--color-text-muted)]">
            <Wrench className="h-3.5 w-3.5" />开发环境快捷登录
          </p>
          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => { setEmail('test@moyuan.net'); setPassword('user123') }}
              className="cursor-pointer rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-2 text-xs font-medium text-[var(--color-text-muted)] transition-colors hover:border-[color-mix(in_srgb,var(--color-primary)_40%,transparent)] hover:text-[var(--color-text)]"
            >
              普通用户
            </button>
            <button
              type="button"
              onClick={() => { setEmail('merchant@moyuan.net'); setPassword('merchant123') }}
              className="cursor-pointer rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-2 text-xs font-medium text-[var(--color-text-muted)] transition-colors hover:border-[color-mix(in_srgb,var(--color-primary)_40%,transparent)] hover:text-[var(--color-primary)]"
            >
              商家账号
            </button>
            <button
              type="button"
              onClick={() => { setEmail('admin@moyuan.net'); setPassword('admin123') }}
              className="cursor-pointer rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-2 text-xs font-medium text-[var(--color-text-muted)] transition-colors hover:border-[color-mix(in_srgb,var(--color-danger)_50%,transparent)] hover:text-[var(--color-danger)]"
            >
              管理员
            </button>
          </div>
        </div>
      )}

      <div className="mt-6 flex items-start gap-2 rounded-lg border border-[color-mix(in_srgb,var(--color-cta)_25%,transparent)] bg-[color-mix(in_srgb,var(--color-cta)_10%,transparent)] px-3 py-2.5 text-left text-[var(--color-cta)]">
        <Gift className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <p className="min-w-0 text-xs font-medium leading-snug sm:text-sm">
          {isRegister
            ? '验证邮箱后，注册奖励将自动发放。'
            : '新用户验证邮箱后可领取注册奖励。'}
        </p>
      </div>
    </LoginShell>
  )
}
