import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { Loader2, UserPlus } from 'lucide-react'
import { joinShop } from '../api/merchantSupport'
import { fetchMeWithRoleHealing } from '../api/auth'
import { getApiErrorMessage } from '../api/error'
import { useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'
import { getAuthSessionContext, getAuthSessionScopeKey } from '../auth/sessionContext'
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
  const [submitError, setSubmitError] = useState<string | null>(null)

  // Reset transient submission error whenever the invite source or authenticated session changes.
  useEffect(() => {
    setSubmitError(null)
    setJoining(false)
  }, [urlToken, handoffId, location.key, sessionScope])

  const error = submitError ?? initialError

  async function join() {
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

    setJoining(true)
    setSubmitError(null)
    try {
      const shop = await joinShop(tokenToSubmit)
      if (handoffId) clearMerchantSupportInviteToken(handoffId)
      // Refresh the profile so the staff entry appears in the menus right away.
      const context = getAuthSessionContext(useAuthStore.getState())
      if (context) await fetchMeWithRoleHealing().then((me) => useAuthStore.getState().setUser(me, context)).catch(() => undefined)
      showToast(`已加入「${shop.merchantName}」的客服团队`, 'success')
      navigate('/merchant-support', { replace: true })
    } catch (err) {
      setSubmitError(getApiErrorMessage(err, '加入失败'))
    } finally {
      setJoining(false)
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
          <Link to="/" className="btn-secondary btn-sm">返回首页</Link>
        </>
      ) : (
        <button type="button" className="btn-primary px-4 py-2 text-sm inline-flex items-center gap-1.5" disabled={joining} onClick={join}>
          {joining && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}接受邀请
        </button>
      )}
    </div>
  )
}
