import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { Loader2, UserPlus } from 'lucide-react'
import { joinShop } from '../api/merchantSupport'
import { fetchMeWithRoleHealing } from '../api/auth'
import { hasMerchantSupportEntry, merchantStaffJoinBlocker } from '../auth/merchantAccess'
import { getApiErrorMessage } from '../api/error'
import { MerchantSupportEntryLink } from '../components/support/SupportEntryLinks'
import { useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'
import { getAuthSessionContext, getAuthSessionScopeKey, matchesAuthSessionContext } from '../auth/sessionContext'
import {
  clearMerchantSupportInviteToken,
  isMerchantSupportInviteToken,
  readMerchantSupportInviteHandoff,
} from '../utils/merchantSupportInviteHandoff'

/** Accepting a staff invite is an explicit click; opening the link alone changes nothing. */
export default function MerchantSupportJoinPage() {
  const [params] = useSearchParams()
  const location = useLocation()
  const navigate = useNavigate()
  const showToast = useAppStore((s) => s.showToast)
  const sessionScope = useAuthStore(getAuthSessionScopeKey)
  const user = useAuthStore(s => s.user)
  const memberBlocker = merchantStaffJoinBlocker(user)
  const canOpenMerchantSupport = Boolean(memberBlocker && hasMerchantSupportEntry(user))

  const urlToken = params.get('token')
  const handoffId = typeof (location.state as { inviteHandoffId?: unknown } | null)?.inviteHandoffId === 'string'
    ? (location.state as { inviteHandoffId: string }).inviteHandoffId
    : null

  const handoffLookup = urlToken === null
    ? readMerchantSupportInviteHandoff(handoffId, { sessionScope })
    : null

  const activeToken = urlToken !== null
    ? urlToken
    : handoffLookup?.status === 'ready'
      ? handoffLookup.token
      : ''

  const initialError = urlToken !== null
    ? (isMerchantSupportInviteToken(urlToken) ? null : '邀请链接无效')
    : handoffLookup?.status === 'ready'
      ? null
      : handoffLookup?.status === 'expired'
        ? '邀请链接已过期，请重新打开邀请链接'
        : '请重新打开邀请链接'

  const [joining, setJoining] = useState(false)
  const [rechecking, setRechecking] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const joinAttemptRef = useRef(0)
  const recheckAttemptRef = useRef(0)
  const canRecheckEligibility = Boolean(memberBlocker && user && user.role !== 'admin')

  // Invalidate any in-flight join or recheck request and reset transient state when invite or session changes.
  useEffect(() => {
    joinAttemptRef.current += 1
    recheckAttemptRef.current += 1
    setSubmitError(null)
    setJoining(false)
    setRechecking(false)
    return () => {
      joinAttemptRef.current += 1
      recheckAttemptRef.current += 1
    }
  }, [urlToken, handoffId, location.key, sessionScope])

  async function recheckEligibility() {
    const context = getAuthSessionContext(useAuthStore.getState())
    if (!context || rechecking) return
    const attempt = ++recheckAttemptRef.current
    const isCurrent = () =>
      recheckAttemptRef.current === attempt
      && matchesAuthSessionContext(context, getAuthSessionContext(useAuthStore.getState()))
    setRechecking(true)
    setSubmitError(null)
    try {
      const me = await fetchMeWithRoleHealing()
      if (!isCurrent()) return
      useAuthStore.getState().setUser(me, context)
    } catch (err) {
      if (isCurrent()) {
        showToast(getApiErrorMessage(err, '重新检查资格失败，请稍后重试'), 'error')
      }
    } finally {
      if (isCurrent()) setRechecking(false)
    }
  }

  const error = memberBlocker ?? submitError ?? initialError

  async function join() {
    if (memberBlocker) return
    let tokenToSubmit = activeToken
    if (urlToken === null) {
      const fresh = readMerchantSupportInviteHandoff(handoffId, { sessionScope })
      if (fresh.status !== 'ready') {
        setSubmitError(fresh.status === 'expired' ? '邀请链接已过期，请重新打开邀请链接' : '请重新打开邀请链接')
        return
      }
      tokenToSubmit = fresh.token
    } else if (!isMerchantSupportInviteToken(tokenToSubmit)) {
      setSubmitError('邀请链接无效')
      return
    }

    const attempt = ++joinAttemptRef.current
    const expectedScope = sessionScope
    const stillOwnsAttempt = () =>
      joinAttemptRef.current === attempt
      && getAuthSessionScopeKey(useAuthStore.getState()) === expectedScope

    setJoining(true)
    setSubmitError(null)
    try {
      const shop = await joinShop(tokenToSubmit)
      if (handoffId) clearMerchantSupportInviteToken(handoffId)
      if (!stillOwnsAttempt()) return
      // Refresh the profile so the staff entry appears in the menus right away.
      const context = getAuthSessionContext(useAuthStore.getState())
      if (context) {
        await fetchMeWithRoleHealing()
          .then((me) => {
            if (stillOwnsAttempt()) useAuthStore.getState().setUser(me, context)
          })
          .catch(() => undefined)
      }
      if (!stillOwnsAttempt()) return
      showToast(`已加入「${shop.merchantName}」的客服团队`, 'success')
      navigate('/merchant-support', { replace: true })
    } catch (err) {
      if (!stillOwnsAttempt()) return
      setSubmitError(getApiErrorMessage(err, '加入失败'))
    } finally {
      if (stillOwnsAttempt()) {
        setJoining(false)
      }
    }
  }

  return (
    <div className="fade-in max-w-md mx-auto card p-6 flex flex-col items-center gap-4 text-center" data-testid="merchant-support-join">
      <UserPlus className="w-8 h-8 text-[var(--color-primary)]" aria-hidden="true" />
      <h1 className="font-heading text-lg font-bold text-[var(--color-text)]">加入店铺客服团队</h1>
      <p className="text-sm text-[var(--color-text-muted)]">加入后你可以处理这家店铺的订单会话，看不到商品、结算和交付内容；随时可以退出。一个账号同时只能做一家店铺的客服。</p>
      {error ? (
        <>
          <p className="text-sm text-[var(--color-danger)]" role="alert">{error}</p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {canRecheckEligibility && (
              <button
                type="button"
                className="btn-primary btn-sm inline-flex items-center gap-1.5"
                disabled={rechecking}
                onClick={() => void recheckEligibility()}
              >
                {rechecking && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
                {rechecking ? '检查中…' : '重新检查资格'}
              </button>
            )}
            {canOpenMerchantSupport ? (
              <MerchantSupportEntryLink
                variant="card-action"
                label="前往商家接待台"
                className="!min-h-0 !py-1.5 !px-3"
              />
            ) : (
              <Link to="/" className="btn-secondary btn-sm">
                返回首页
              </Link>
            )}
          </div>
        </>
      ) : (
        <button type="button" className="btn-primary px-4 py-2 text-sm inline-flex items-center gap-1.5" disabled={joining} onClick={join}>
          {joining && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}接受邀请
        </button>
      )}
    </div>
  )
}
