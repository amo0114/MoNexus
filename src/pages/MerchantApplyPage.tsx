import { isMobileViewport } from '../hooks/mobileViewport'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { Store } from 'lucide-react'
import { applyMerchant } from '../api/merchant'
import { getMe } from '../api/auth'
import { getMyMerchantApplication } from '../api/governance'
import { leaveShop } from '../api/merchantSupport'
import type { GVMerchantApplication } from '../types/governance'
import { merchantStatus } from '../auth/merchantAccess'
import ConfirmDialog from '../components/ui/ConfirmDialog'
import ErrorState from '../components/ui/ErrorState'
import ForbiddenPage from '../components/ui/ForbiddenPage'
import { useAuthStore } from '../stores/authStore'
import { getApiErrorCode, getApiErrorMessage } from '../api/error'
import { getAuthSessionContext, matchesAuthSessionContext } from '../auth/sessionContext'
import { useAppStore } from '../stores/appStore'
import { MerchantSupportEntryLink } from '../components/support/SupportEntryLinks'
import { showCompletionActivity } from '../lib/completionFeedback'
import MerchantApplicationStatus from '../components/merchant/MerchantApplicationStatus'
import UiSpotIcon from '../components/ui/UiSpotIcon'

export default function MerchantApplyPage() {
  const authEpoch = useAuthStore((s) => s.authEpoch)
  const userId = useAuthStore((s) => s.user?.id)
  const sessionId = useAuthStore((s) => s.sessionId)
  return <MerchantApplyContent key={`${authEpoch}:${userId}:${sessionId}`} />
}

function MerchantApplyContent() {
  const navigate = useNavigate()
  const location = useLocation()
  const setUser = useAuthStore((s) => s.setUser)
  const user = useAuthStore((s) => s.user)

  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [contactEmail, setContactEmail] = useState('')
  const [contactPhone, setContactPhone] = useState('')

  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submitting = useRef(false)
  const refreshRequest = useRef(0)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshError, setRefreshError] = useState<string | null>(null)
  const statusRef = useRef<HTMLDivElement>(null)
  const [eligibility, setEligibility] = useState<GVMerchantApplication | null>(null)
  const [eligibilityError, setEligibilityError] = useState(false)
  const eligibilityRequest = useRef(0)
  const [leaveOpen, setLeaveOpen] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [leaveError, setLeaveError] = useState<string | null>(null)
  const status = merchantStatus(user)
  const firstApplication = user?.role === 'user' && !status
  const viewStatus = new URLSearchParams(location.search).get('view') === 'status'

  const refreshStatus = useCallback(async () => {
    const context = getAuthSessionContext(useAuthStore.getState())
    if (!context) return
    const request = ++refreshRequest.current
    const isCurrent = () => request === refreshRequest.current
      && matchesAuthSessionContext(context, getAuthSessionContext(useAuthStore.getState()))
    setRefreshing(true)
    setRefreshError(null)
    try {
      const latestUser = await getMe()
      if (isCurrent()) setUser(latestUser, context)
    } catch {
      if (isCurrent()) setRefreshError('暂时无法刷新申请状态，请稍后重试。')
    } finally {
      if (isCurrent()) setRefreshing(false)
    }
  }, [setUser])

  const loadEligibility = useCallback(async () => {
    const context = getAuthSessionContext(useAuthStore.getState())
    if (!context) return
    const request = ++eligibilityRequest.current
    const isCurrent = () => request === eligibilityRequest.current
      && matchesAuthSessionContext(context, getAuthSessionContext(useAuthStore.getState()))
    setEligibilityError(false)
    setEligibility(null)
    try {
      const result = await getMyMerchantApplication()
      if (isCurrent()) setEligibility(result)
    } catch {
      if (isCurrent()) setEligibilityError(true)
    }
  }, [])
  const invalidateEligibility = useCallback(() => { eligibilityRequest.current++ }, [])
  useEffect(() => {
    if (firstApplication) void loadEligibility()
    return invalidateEligibility
  }, [firstApplication, loadEligibility, invalidateEligibility])

  useEffect(() => {
    if (viewStatus) void refreshStatus()
  }, [viewStatus, location.key, refreshStatus])

  useEffect(() => {
    if (viewStatus && !refreshing) statusRef.current?.focus({ preventScroll: true })
  }, [viewStatus, location.key, refreshing, status])

  const statusRefresh = (
    <div className="mt-4">
      {refreshError && <p role="alert" className="text-sm text-[var(--color-danger)] mb-3">{refreshError}</p>}
      <button type="button" className="btn-secondary" disabled={refreshing || loading} onClick={() => void refreshStatus()}>
        {refreshing ? '刷新中…' : '刷新申请状态'}
      </button>
    </div>
  )

  const isPending = status === 'pending'
  const isRejected = status === 'rejected'
  const isSuspended = status === 'suspended'
  const isActive = status === 'active'
  const statusIcon = <UiSpotIcon name="merchant-shop" size={56} fallbackIcon={Store} className="mx-auto mb-3" />

  if (user?.role === 'admin' || user?.accountStatus === 'banned') {
    return <ForbiddenPage title="当前账号不能申请商家" description={
      user.role === 'admin' ? '平台管理员不能申请成为商家。' : '账号被封禁，当前不能申请。'
    } />
  }

  if (isActive) {
    return (
      <div ref={statusRef} tabIndex={-1} className="max-w-3xl mx-auto text-center">
        {statusIcon}
        <h2 className="font-heading text-2xl font-bold mb-4 text-[var(--color-text)]">你已经是商家了</h2>
        <button
          onClick={() => navigate('/merchant')}
          className="btn-primary"
        >
          进入商家后台
        </button>
      </div>
    )
  }

  // governance-v1 backends send merchantCapabilities; they own pending/rejected/suspended flows.
  const reusableEligibility = eligibility?.status && (!status || eligibility.status === status)
    ? eligibility
    : undefined
  if ((status && !isActive && Array.isArray(user?.merchantCapabilities)) || eligibility?.status) {
    return (
      <MerchantApplicationStatus
        initialApplication={reusableEligibility}
        expectedStatus={status ?? undefined}
        syncError={refreshError}
        onChanged={refreshStatus}
      />
    )
  }

  if (isPending) {
    return (
      <div ref={statusRef} tabIndex={-1} className="card max-w-3xl mx-auto text-center">
        {statusIcon}
        <h2 className="font-heading text-2xl font-bold mb-4 text-[var(--color-text)]">商家申请审核中</h2>
        <p className="text-[var(--color-text-muted)]">你的入驻申请已提交，请耐心等待平台审核。</p>
        {statusRefresh}
      </div>
    )
  }

  if (isSuspended) {
    return (
      <div ref={statusRef} tabIndex={-1} className="card max-w-3xl mx-auto text-center">
        {statusIcon}
        <h2 className="font-heading text-2xl font-bold mb-4 text-[var(--color-text)]">账号已停用</h2>
        <p className="text-[var(--color-text-muted)]">你的商家账号已被停用，请联系平台管理员。</p>
        {statusRefresh}
      </div>
    )
  }

  // The register API rejects every existing application, including rejected ones.
  if (isRejected) {
    return (
      <div ref={statusRef} tabIndex={-1} className="card max-w-3xl mx-auto text-center">
        {statusIcon}
        <h2 className="font-heading text-2xl font-bold mb-4 text-[var(--color-text)]">商家申请未通过</h2>
        <p className="text-[var(--color-text-muted)]">如需进一步处理，请联系平台管理员。</p>
        {statusRefresh}
      </div>
    )
  }

  if (firstApplication && !eligibility) {
    return (
      <div className="card max-w-3xl mx-auto">
        {eligibilityError
          ? <ErrorState title="暂时无法确认入驻资格" onRetry={() => void loadEligibility()} />
          : <p role="status">正在确认入驻资格…</p>}
      </div>
    )
  }

  async function handleLeaveStaff() {
    const requestContext = getAuthSessionContext(useAuthStore.getState())
    if (!requestContext || leaving) return
    const isCurrent = () => matchesAuthSessionContext(requestContext, getAuthSessionContext(useAuthStore.getState()))
    setLeaveOpen(false)
    setLeaving(true)
    setLeaveError(null)
    try {
      await leaveShop()
      if (!isCurrent()) return
      await refreshStatus()
      if (!isCurrent()) return
      await loadEligibility()
    } catch (err: unknown) {
      if (isCurrent()) setLeaveError(getApiErrorMessage(err, '退出客服团队失败，请稍后重试'))
    } finally {
      if (isCurrent()) setLeaving(false)
    }
  }

  if (!eligibility?.allowedActions.includes('submit')) {
    const blocker = eligibility?.blockers[0]
    const staff = blocker?.code === 'MERCHANT_APPLICATION_STAFF_ACTIVE'
    const verify = blocker?.code === 'EMAIL_VERIFICATION_REQUIRED'
    return (
      <>
        <ForbiddenPage
          title="当前账号不能申请商家"
          description={(
            <>
              <span>{blocker?.message ?? '当前账号不具备自助入驻资格。'}</span>
              {leaveError && (
                <span role="alert" className="mt-2 block text-sm text-[var(--color-danger)]">
                  {leaveError}
                </span>
              )}
            </>
          )}
          primaryAction={staff ? (
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                className="btn-primary inline-flex min-h-[44px] items-center px-6"
                disabled={leaving}
                onClick={() => setLeaveOpen(true)}
              >
                {leaving ? '退出中…' : '退出当前店铺客服团队'}
              </button>
              <MerchantSupportEntryLink
                variant="card-action"
                label="前往商家接待台"
                allowServerConfirmedStaff
                className="px-6 text-sm"
              />
            </div>
          ) : verify ? (
            <Link to="/profile?tab=settings" className="btn-primary inline-flex min-h-[44px] items-center px-6">
              前往个人中心验证邮箱
            </Link>
          ) : undefined}
          secondaryAction={firstApplication
            ? <button type="button" className="btn-secondary" disabled={leaving} onClick={() => void loadEligibility()}>重新检查资格</button>
            : undefined}
        />
        {staff && (
          <ConfirmDialog
            open={leaveOpen}
            onOpenChange={setLeaveOpen}
            title="退出当前店铺客服团队？"
            description="退出后你将无法再查看和处理原店铺的订单会话，分派给你的会话会变为未分派。退出成功后将立即重新检查入驻资格。"
            confirmLabel="确认退出"
            tone="danger"
            onConfirm={() => void handleLeaveStaff()}
          />
        )}
      </>
    )
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    const requestContext = getAuthSessionContext(useAuthStore.getState())
    if (!requestContext || submitting.current || refreshing || !eligibility?.allowedActions.includes('submit')) return
    const isCurrent = () => matchesAuthSessionContext(requestContext, getAuthSessionContext(useAuthStore.getState()))
    submitting.current = true
    setLoading(true)
    setError(null)

    try {
      const result = await applyMerchant({
        name: name.trim(),
        description: description || undefined,
        contactEmail: contactEmail || undefined,
        contactPhone: contactPhone || undefined
      })
      if (!isCurrent()) return
      if (result.userId !== requestContext.userId || result.status !== 'pending') {
        setError('申请结果待确认，请刷新申请状态后查看。')
        await refreshStatus()
        return
      }
      // Commit the confirmed application before refreshing the full account.
      // Discard the pre-submission eligibility snapshot so the status view loads fresh server facts.
      invalidateEligibility()
      setEligibility(null)
      const currentUser = useAuthStore.getState().user!
      setUser({ ...currentUser, merchantStatus: 'pending', merchantApplicationAccess: { entry: 'status', allowedActions: [], blockers: [] }, merchant: {
        id: result.id, name: result.name, status: result.status, commissionRate: result.commissionRate,
      } }, requestContext)
      if (isMobileViewport() && useAppStore.getState().islandNoticeAvailable) {
        showCompletionActivity({
          title: '入驻申请已提交，待审核',
          subtitle: result.name,
          groupKey: `merchant-application:${result.id}`,
          actionLabel: '查看申请状态',
          onAction: () => navigate('/merchant/apply?view=status'),
        })
      }
      await refreshStatus()
    } catch (err: unknown) {
      if (isCurrent()) {
        setError(getApiErrorMessage(err, '入驻申请失败'))
        const code = getApiErrorCode(err)
        // Preserve the user's input on transport failures; a real qualification change needs a fresh decision.
        if (code === 'FORBIDDEN' || code === 'EMAIL_VERIFICATION_REQUIRED' || code === 'STATE_CONFLICT') {
          void loadEligibility()
        }
      }
    } finally {
      submitting.current = false
      if (isCurrent()) setLoading(false)
    }
  }

  return (
    <div ref={statusRef} tabIndex={-1} className="max-w-3xl mx-auto">
      <div className="mb-6 flex items-center gap-3">
        <UiSpotIcon name="merchant-shop" size={40} fallbackIcon={Store} />
        <h2 className="font-heading text-2xl font-bold text-[var(--color-text)]">商家入驻申请</h2>
      </div>
      {(viewStatus || refreshError || error) && statusRefresh}
      <form onSubmit={handleSubmit} className="card flex flex-col gap-5">
        {error && (
          <div role="alert" className="text-[var(--color-danger)] text-sm p-3 bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_20%,transparent)]">
            {error}
          </div>
        )}

        <div>
          <label htmlFor="merchant-apply-name" className="block text-sm font-medium mb-1.5 text-[var(--color-text)]">
            商家名称 <span className="text-[var(--color-danger)]">*</span>
          </label>
          <input
            id="merchant-apply-name"
            type="text"
            required
            maxLength={100}
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="请输入商家名称"
          />
        </div>

        <div>
          <label htmlFor="merchant-apply-description" className="block text-sm font-medium mb-1.5 text-[var(--color-text)]">商家简介</label>
          <textarea
            id="merchant-apply-description"
            className="input min-h-[100px] resize-y"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="介绍一下你的商店"
            aria-describedby="merchant-apply-description-hint"
          />
          <p id="merchant-apply-description-hint" className="mt-1 text-xs text-[var(--color-text-muted)]">将展示在公开店铺页，最多展示前 500 字</p>
        </div>

        <div>
          <label htmlFor="merchant-apply-email" className="block text-sm font-medium mb-1.5 text-[var(--color-text)]">联系邮箱</label>
          <input
            id="merchant-apply-email"
            type="email"
            className="input"
            value={contactEmail}
            onChange={(e) => setContactEmail(e.target.value)}
            placeholder="方便平台联系你的邮箱"
          />
        </div>

        <div>
          <label htmlFor="merchant-apply-phone" className="block text-sm font-medium mb-1.5 text-[var(--color-text)]">联系电话</label>
          <input
            id="merchant-apply-phone"
            type="text"
            className="input"
            value={contactPhone}
            onChange={(e) => setContactPhone(e.target.value)}
            placeholder="方便平台联系你的电话"
          />
        </div>

        <button
          type="submit"
          disabled={loading || refreshing || !name.trim()}
          className="btn-primary mt-2"
        >
          {loading ? '提交中...' : '提交入驻申请'}
        </button>
      </form>
    </div>
  )
}
