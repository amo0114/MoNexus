import { useEffect, useRef, useState } from 'react'
import { Check, Copy, ExternalLink, Loader2, X } from 'lucide-react'
import { useAppStore } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'
import { getAuthSessionContext, getAuthSessionScopeKey } from '../auth/sessionContext'
import { getOrderDetail } from '../api/orders'
import { getMe } from '../api/auth'
import { Dialog, DialogContent, DialogTitle } from './ui/Dialog'
import UiSpotIcon from './ui/UiSpotIcon'
import DeliveryContent, { type DeliveryProgressEvent } from './DeliveryContent'
import type { StructuredDeliveryContent } from '../types/merchant'
import { copyToClipboard } from '../utils/clipboard'

const POLL_MS = 2000
const POLL_MAX_MS = 60_000

function titleFromStructured(
  structured: StructuredDeliveryContent | null | undefined,
  pending: boolean,
  headline?: string | null
): string {
  if (pending) return headline?.includes('续费') ? '续费下单成功' : '下单成功'
  const action = structured?.values?.action?.trim()
  if (action) return action
  if (headline?.trim()) return headline.trim()
  return '兑换成功'
}

function subtitleFromStructured(
  structured: StructuredDeliveryContent | null | undefined,
  pending: boolean,
  headline?: string | null,
  awaitingMerchant = false
): string {
  if (awaitingMerchant) {
    return '订单已创建。人工服务将由商家处理，请稍后在个人中心查看发货进度'
  }
  if (pending) {
    return headline?.includes('续费')
      ? '积分已冻结，系统正在续期订阅，请稍候——完成后会在本页展示新的到期时间'
      : '积分已冻结，系统正在开通订阅，请稍候——开通完成后会在本页展示到期与流量变化'
  }
  const action = structured?.values?.action ?? ''
  if (action.includes('续费') || headline?.includes('续费')) return '续费已生效，以下为续期前后对比'
  if (action.includes('重置')) return '流量已重置，以下为购买前后对比'
  if (action.includes('流量包')) return '流量包已到账，以下为购买前后对比'
  if (action.includes('新购')) return '新购已开通，以下为订阅状态'
  if (headline?.includes('续费')) return '续费订单已生成，请查收下方信息'
  return '商品已下发，请查收下方信息'
}

export default function SuccessModal({
  deliveryContent: initialContent,
  deliveryContentType: initialContentType,
  structuredContent: initialStructured,
  deliveryFile: initialFile,
  orderId,
  merchantName,
  provisionPending = false,
  /** Override default title (e.g. 续费成功 for renew checkout). */
  headline = null,
  /** Owning auth session scope key. Defaults to the logged-in session at mount. */
  ownerSessionKey,
  onClose,
  onViewOrders
}: {
  deliveryContent: string
  deliveryContentType?: string
  /** P4b：结构化交付快照;有值时字段化展示替代整段文本。 */
  structuredContent?: StructuredDeliveryContent | null
  /** P5：文件交付元数据;有值时渲染下载卡片替代文本区。 */
  deliveryFile?: { fileName: string; size: number } | null
  orderId?: number
  merchantName?: string
  /**
   * 仅外部异步开通（FakaBridge / 商家 autoProvision）为 true。
   * 普通即时发货 / 人工服务排队 **不要** 借「无内容」误开轮询。
   */
  provisionPending?: boolean
  headline?: string | null
  ownerSessionKey?: string | null
  onClose: () => void
  onViewOrders?: () => void
}) {
  const showToast = useAppStore((s) => s.showToast)
  const currentSessionKey = useAuthStore(getAuthSessionScopeKey)
  const capturedOwnerSessionKeyRef = useRef<string | null>(
    ownerSessionKey !== undefined ? ownerSessionKey : currentSessionKey,
  )
  const effectiveOwnerSessionKey =
    ownerSessionKey !== undefined ? ownerSessionKey : capturedOwnerSessionKeyRef.current
  const sessionRevokedRef = useRef(false)
  if (effectiveOwnerSessionKey === null || currentSessionKey !== effectiveOwnerSessionKey) {
    sessionRevokedRef.current = true
  }
  const sessionAuthorized =
    !sessionRevokedRef.current
    && effectiveOwnerSessionKey !== null
    && currentSessionKey === effectiveOwnerSessionKey

  const [deliveryContent, setDeliveryContent] = useState(initialContent)
  const [deliveryContentType, setDeliveryContentType] = useState(initialContentType)
  const [structuredContent, setStructuredContent] = useState(initialStructured ?? null)
  const [deliveryFile, setDeliveryFile] = useState(initialFile ?? null)
  const [expiresAt, setExpiresAt] = useState<string | null>(null)
  const [expired, setExpired] = useState(false)
  const [bookingDate, setBookingDate] = useState<string | null>(null)
  const [progress, setProgress] = useState<DeliveryProgressEvent[]>([])
  const [pollTimedOut, setPollTimedOut] = useState(false)
  // Only async provision polls. Empty payload on a normal order is NOT "开通中".
  const [awaitingProvision, setAwaitingProvision] = useState(() => Boolean(provisionPending))
  const [refunded, setRefunded] = useState(false)
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (sessionAuthorized) return
    if (pollTimerRef.current != null) {
      clearTimeout(pollTimerRef.current)
      pollTimerRef.current = null
    }
    setDeliveryContent('')
    setDeliveryContentType(undefined)
    setStructuredContent(null)
    setDeliveryFile(null)
    setExpiresAt(null)
    setExpired(false)
    setBookingDate(null)
    setProgress([])
    setAwaitingProvision(false)
  }, [sessionAuthorized])

  useEffect(() => {
    if (!sessionAuthorized || !effectiveOwnerSessionKey || !awaitingProvision || orderId == null) return

    let cancelled = false
    const started = Date.now()
    const isSameSession = () =>
      getAuthSessionScopeKey(useAuthStore.getState()) === effectiveOwnerSessionKey
    const isPollingActive = () => !cancelled && isSameSession()

    const clearPollTimer = () => {
      if (pollTimerRef.current != null) {
        clearTimeout(pollTimerRef.current)
        pollTimerRef.current = null
      }
    }

    const schedule = (ms: number) => {
      clearPollTimer()
      if (!isPollingActive()) return
      pollTimerRef.current = setTimeout(() => {
        void tick()
      }, ms)
    }

    async function tick() {
      if (!isPollingActive()) return
      try {
        const detail = await getOrderDetail(orderId!)
        if (!isPollingActive()) return

        if (detail.status === 'delivered' || detail.status === 'completed' || detail.status === 'closed') {
          setDeliveryContent(detail.delivery?.content ?? '')
          setDeliveryContentType(detail.delivery?.contentType)
          setStructuredContent(detail.delivery?.structuredContent ?? null)
          setDeliveryFile(
            detail.delivery?.file
              ? { fileName: detail.delivery.file.fileName, size: detail.delivery.file.size }
              : null
          )
          setExpiresAt(detail.delivery?.expiresAt ?? detail.expiresAt ?? null)
          setExpired(detail.delivery?.expired === true)
          setBookingDate(detail.bookingDate ?? null)
          setProgress(
            (detail.timeline ?? [])
              .filter((event) => event.action === 'merchant.progress')
              .map((event) => ({
                id: event.id,
                publicNote: event.publicNote,
                createdAt: event.createdAt,
              })),
          )
          setAwaitingProvision(false)
          return
        }
        if (detail.status === 'refunded') {
          setAwaitingProvision(false)
          setRefunded(true)
          // The checkout debited the header balance; reflect the refund without a reload.
          // Decouple from polling `cancelled` (flipped when `awaitingProvision` becomes false),
          // keep strict session binding, and drop the result if a newer balance/user write
          // occurred in this session while `/auth/me` was in flight.
          const authStateAtRequest = useAuthStore.getState()
          const authContext = getAuthSessionContext(authStateAtRequest)
          if (authContext && isSameSession()) {
            let balanceSuperseded = false
            const initialPoints = authStateAtRequest.user?.points
            const initialUser = authStateAtRequest.user
            const unsubscribe = useAuthStore.subscribe((nextState) => {
              if (
                nextState.user?.points !== initialPoints
                || nextState.user !== initialUser
              ) {
                balanceSuperseded = true
                unsubscribe()
              }
            })
            let meRequest: Promise<{
              points: number
              generalPoints?: number
              checkinPoints?: number
              expiringSoonCheckinPoints?: number
              nextCheckinExpiresAt?: string | null
              checkinDeductMaxBps?: number
            }>
            try {
              meRequest = getMe()
            } catch {
              unsubscribe()
              return
            }
            void Promise.resolve(meRequest)
              .then((me) => {
                if (
                  !balanceSuperseded
                  && isSameSession()
                  && typeof me?.points === 'number'
                ) {
                  useAuthStore.getState().updatePoints(me.points, authContext, {
                    generalPoints: me.generalPoints,
                    checkinPoints: me.checkinPoints,
                    expiringSoonCheckinPoints: me.expiringSoonCheckinPoints,
                    nextCheckinExpiresAt: me.nextCheckinExpiresAt,
                    checkinDeductMaxBps: me.checkinDeductMaxBps,
                  })
                }
              })
              .catch(() => {})
              .finally(() => {
                unsubscribe()
              })
          }
          return
        }
        // pending / processing：继续等异步开通
      } catch {
        if (!isPollingActive()) return
        // transient network — keep polling until timeout
      }

      if (!isPollingActive()) return
      if (Date.now() - started >= POLL_MAX_MS) {
        // Stop spinner + stop requests; user can open 个人中心
        setPollTimedOut(true)
        setAwaitingProvision(false)
        return
      }
      schedule(POLL_MS)
    }

    schedule(800)
    return () => {
      cancelled = true
      clearPollTimer()
    }
  }, [awaitingProvision, orderId, sessionAuthorized, effectiveOwnerSessionKey])

  const hasPayload =
    Boolean(deliveryFile) ||
    Boolean(structuredContent && structuredContent.fields.length > 0) ||
    Boolean(deliveryContent?.trim())

  // Manual-service / non-provision: order placed, no card yet — not a spinning "开通中"
  const awaitingMerchant = !provisionPending && !hasPayload && !awaitingProvision && !pollTimedOut && !refunded
  const showSpinner = awaitingProvision
  const pendingCopy = awaitingProvision

  const [copiedDelivery, setCopiedDelivery] = useState(false)
  const [revealed, setRevealed] = useState(false)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    }
  }, [])

  async function copyContent() {
    if (
      !effectiveOwnerSessionKey
      || getAuthSessionScopeKey(useAuthStore.getState()) !== effectiveOwnerSessionKey
    ) {
      return
    }
    const text = deliveryContent?.trim()
    if (!text) {
      showToast('发货信息尚未就绪', 'error')
      return
    }
    // Asking to copy is asking to see it; never make the buyer scratch first.
    setRevealed(true)
    const success = await copyToClipboard(text)
    if (success) {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      setCopiedDelivery(true)
      copyTimerRef.current = setTimeout(() => setCopiedDelivery(false), 2000)
      showToast('发货信息已复制')
    } else {
      showToast('复制失败，请长按或手动选中文本复制', 'error')
    }
  }

  if (!sessionAuthorized) {
    return null
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-w-md text-center flex flex-col max-h-[90dvh] overflow-hidden">
        {showSpinner ? (
          <div
            className="mx-auto mb-4 flex items-center justify-center"
            data-testid="success-provision-spinner"
          >
            <UiSpotIcon
              name="order-provisioning"
              size={72}
              motion="none"
              fallbackIcon={Loader2}
              fallbackClassName="rounded-full border-2 bg-[var(--color-success-bg)] border-[var(--color-success-border)] text-[var(--color-cta)] [&>svg]:animate-spin"
            />
          </div>
        ) : refunded ? (
          <div
            className="mx-auto mb-4 flex items-center justify-center"
            data-testid="success-refunded-icon"
          >
            <UiSpotIcon
              name="order-refunded"
              size={72}
              motion="pop"
              fallbackIcon={X}
              fallbackClassName="rounded-full border-2 bg-[var(--color-danger-bg)] border-[var(--color-danger-border)] text-[var(--color-danger-text)]"
            />
          </div>
        ) : (
          <div
            className="mx-auto mb-4 flex items-center justify-center"
            data-testid="success-check-icon"
          >
            <UiSpotIcon
              name="order-success"
              size={72}
              motion="pop"
              fallbackIcon={Check}
              fallbackClassName="rounded-full border-2 bg-[var(--color-success-bg)] border-[var(--color-success-border)] text-[var(--color-success-text)]"
            />
          </div>
        )}
        <DialogTitle className="text-2xl mb-2" data-testid="success-modal-title">
          {refunded ? '开通失败' : titleFromStructured(structuredContent, pendingCopy, headline)}
        </DialogTitle>
        <p className="text-[var(--color-text-muted)] mb-4 text-sm" data-testid="success-modal-subtitle">
          {refunded
            ? '积分已退回到你的账户'
            : pollTimedOut
            ? '开通仍在处理中，请稍后在个人中心查看订单结果（已停止自动刷新）'
            : subtitleFromStructured(structuredContent, pendingCopy, headline, awaitingMerchant)}
        </p>

        {merchantName && (
          <div className="text-sm text-[var(--color-text-muted)] mb-4 bg-[var(--color-primary-tint)] p-2 rounded-lg border border-[var(--color-primary-border-subtle)]">
            本商品由商家 <span className="font-bold text-[var(--color-primary)]">{merchantName}</span> 提供
          </div>
        )}

        <div className="bg-[var(--color-background)] rounded-lg p-4 mb-6 border border-[var(--color-border)] text-left flex-1 min-h-0 overflow-y-auto">
          <p className="text-xs text-[var(--color-text-muted)] mb-2 font-bold uppercase tracking-wider">
            {showSpinner ? '开通状态' : awaitingMerchant || pollTimedOut || refunded ? '订单状态' : '开通结果'}
          </p>
          {showSpinner ? (
            <div
              className="text-sm text-[var(--color-text-muted)] bg-[var(--color-surface)] p-3 rounded border border-[var(--color-border)] leading-relaxed space-y-2"
              data-testid="success-provision-pending"
            >
              <p>订阅开通中，通常几十秒内完成。本页会自动刷新结果。</p>
              <p>
                完成后将展示：续期前/后到期时间，或流量包购买前后剩余流量。
                也可随时在「个人中心 → 我的订单」查看。
              </p>
            </div>
          ) : refunded ? (
            <div
              className="text-sm text-[var(--color-text-muted)] bg-[var(--color-surface)] p-3 rounded border border-[var(--color-border)] leading-relaxed"
              data-testid="success-provision-refunded"
            >
              开通失败，积分已退回。请查看订单详情或联系客服。
            </div>
          ) : awaitingMerchant || pollTimedOut ? (
            <div
              className="text-sm text-[var(--color-text-muted)] bg-[var(--color-surface)] p-3 rounded border border-[var(--color-border)] leading-relaxed"
              data-testid="success-awaiting-fulfillment"
            >
              {pollTimedOut
                ? '系统开通尚未完成。请关闭本页后在「个人中心 → 我的订单」查看；若长时间未到账请联系客服。'
                : '本单无需即时卡密。商家接单/履约后，可在「个人中心 → 我的订单」查看发货内容。'}
            </div>
          ) : (
            <DeliveryContent
              content={deliveryContent}
              contentType={deliveryContentType}
              structuredContent={structuredContent}
              file={deliveryFile}
              expiresAt={expiresAt}
              expired={expired}
              orderId={orderId}
              ownerSessionKey={effectiveOwnerSessionKey}
              progress={progress}
              bookingDate={bookingDate}
              urlTestId="success-delivery-link"
              reveal={{ revealed, onReveal: () => setRevealed(true) }}
            />
          )}
        </div>

        <div className="flex flex-col gap-3 shrink-0">
          {!deliveryFile && hasPayload && !showSpinner && !refunded && (
            <button
              onClick={copyContent}
              className="btn-primary w-full flex items-center justify-center gap-1.5"
              data-testid="success-copy-content"
            >
              {copiedDelivery ? (
                <>
                  <Check className="w-4 h-4 text-[var(--color-on-primary)]" />
                  已复制
                </>
              ) : (
                <>
                  <Copy className="w-4 h-4" />
                  复制发货信息
                </>
              )}
            </button>
          )}
          {onViewOrders ? (
            <button
              onClick={onViewOrders}
              className={showSpinner ? 'btn-primary w-full px-0' : 'btn-secondary w-full px-0'}
            >
              <ExternalLink className="w-4 h-4" /> 去个人中心查看订单
            </button>
          ) : (
            <button
              onClick={onClose}
              className="btn-secondary w-full px-0"
            >
              关闭
            </button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
