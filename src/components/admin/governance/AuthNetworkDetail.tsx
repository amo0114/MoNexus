import { useCallback, useEffect, useRef, useState } from 'react'
import { Copy, Loader2, ShieldAlert, X } from 'lucide-react'
import {
  getAdminUserSecurityEventNetwork,
  getAdminUserSessionNetwork,
} from '../../../api/governance'
import {
  ADMIN_CAPABILITIES_BROADCAST_CHANNEL,
  ADMIN_CAPABILITIES_CHANGED_EVENT,
  useCapabilitiesStore,
} from '../../../stores/adminCapabilities'
import { useAppStore } from '../../../stores/appStore'
import { useAuthStore } from '../../../stores/authStore'
import type {
  AdminPermission,
  GVNetworkSnapshot,
  GVSecurityEventNetworkDetail,
  GVSessionNetworkDetail,
} from '../../../types/governance'
import {
  classifyGovernanceError,
  formatDateTime,
  isNotFoundError,
} from '../../../utils/governance'
import { ForbiddenNotice, Notice } from './GovernanceKit'

/** Maximum duration decrypted network plaintext stays mounted before auto-collapsing. */
export const NETWORK_DETAIL_DISPLAY_TTL_MS = 5 * 60 * 1000
/** Periodic capability revalidation cadence while sensitive plaintext is expanded. */
export const NETWORK_DETAIL_REVALIDATE_INTERVAL_MS = 60 * 1000

export type AuthNetworkDetailProps =
  | {
      kind: 'session'
      userId: number
      sessionId: string
      allowed: boolean
      onClose: () => void
      displayTtlMs?: number
      revalidateIntervalMs?: number
    }
  | {
      kind: 'securityEvent'
      userId: number
      eventId: number
      allowed: boolean
      onClose: () => void
      displayTtlMs?: number
      revalidateIntervalMs?: number
    }

function formatLocation(snapshot: GVNetworkSnapshot): string {
  const parts = [snapshot.countryCode, snapshot.region, snapshot.city].filter(
    (part): part is string => Boolean(part && part.trim().length > 0),
  )
  return parts.length > 0 ? parts.join(' / ') : '未提供'
}

function formatAsn(snapshot: GVNetworkSnapshot): string {
  if (snapshot.asn !== null && snapshot.asOrganization) {
    return `AS${snapshot.asn} · ${snapshot.asOrganization}`
  }
  if (snapshot.asn !== null) return `AS${snapshot.asn}`
  if (snapshot.asOrganization) return snapshot.asOrganization
  return '未提供'
}

function geoSourceLabel(source: GVNetworkSnapshot['geoSource']): string | null {
  if (source === 'trusted_edge') return '可信边缘头'
  if (source === 'offline_mmdb') return '离线 IP 库'
  return null
}

function SnapshotCard({
  title,
  emptyLabel,
  snapshot,
  slotKey,
  onCopy,
}: {
  title: string
  emptyLabel: string
  snapshot: GVNetworkSnapshot | null
  slotKey: 'login' | 'latest' | 'event'
  onCopy: (value: string, label: string) => void
}) {
  if (!snapshot) {
    return (
      <div
        className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-3"
        data-testid={`network-snapshot-${slotKey}`}
      >
        <div className="text-xs font-semibold text-[var(--color-text)]">{title}</div>
        <p className="mt-2 text-xs text-[var(--color-text-muted)]">{emptyLabel}</p>
      </div>
    )
  }

  const sourceHint = geoSourceLabel(snapshot.geoSource)

  return (
    <div
      className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-3 space-y-2"
      data-testid={`network-snapshot-${slotKey}`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-[var(--color-text)]">{title}</span>
        {sourceHint && (
          <span className="rounded-full bg-[var(--color-background)] px-2 py-0.5 text-[10px] text-[var(--color-text-muted)]">
            {sourceHint}
          </span>
        )}
      </div>

      <dl className="space-y-1.5 text-xs">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <dt className="text-[11px] text-[var(--color-text-muted)]">完整 IP</dt>
            <dd
              className="mt-0.5 font-mono break-all text-[var(--color-text)]"
              data-testid={`network-ip-${slotKey}`}
            >
              {snapshot.ip ?? '未记录'}
            </dd>
          </div>
          {snapshot.ip && (
            <button
              type="button"
              aria-label={`复制${title}完整 IP`}
              className="btn-tonal shrink-0 !px-2 !py-1 text-[11px]"
              onClick={() => onCopy(snapshot.ip!, '完整 IP')}
            >
              <Copy className="h-3 w-3" aria-hidden="true" />
              复制
            </button>
          )}
        </div>

        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <dt className="text-[11px] text-[var(--color-text-muted)]">IPv6 /56</dt>
            <dd
              className="mt-0.5 font-mono break-all text-[var(--color-text)]"
              data-testid={`network-ipv6-prefix-${slotKey}`}
            >
              {snapshot.ipv6Prefix56 ?? '不适用'}
            </dd>
          </div>
          {snapshot.ipv6Prefix56 && (
            <button
              type="button"
              aria-label={`复制${title} IPv6 /56`}
              className="btn-tonal shrink-0 !px-2 !py-1 text-[11px]"
              onClick={() => onCopy(snapshot.ipv6Prefix56!, 'IPv6 /56')}
            >
              <Copy className="h-3 w-3" aria-hidden="true" />
              复制
            </button>
          )}
        </div>

        <div>
          <dt className="text-[11px] text-[var(--color-text-muted)]">国家 / 地区 / 城市</dt>
          <dd className="mt-0.5 text-[var(--color-text)]" data-testid={`network-geo-${slotKey}`}>
            {formatLocation(snapshot)}
          </dd>
        </div>

        <div>
          <dt className="text-[11px] text-[var(--color-text-muted)]">ASN / 网络组织</dt>
          <dd className="mt-0.5 text-[var(--color-text)]" data-testid={`network-asn-${slotKey}`}>
            {formatAsn(snapshot)}
          </dd>
        </div>

        <div>
          <dt className="text-[11px] text-[var(--color-text-muted)]">采集时间</dt>
          <dd className="mt-0.5 text-[var(--color-text)]">
            <span>{formatDateTime(snapshot.capturedAt)}</span>
            <span className="ml-2 text-[11px] text-[var(--color-text-muted)]">
              保留至 {formatDateTime(snapshot.expiresAt)}
            </span>
          </dd>
        </div>

        <div>
          <div className="flex items-center justify-between gap-2">
            <dt className="flex items-center gap-1.5 text-[11px] text-[var(--color-text-muted)]">
              <span>完整 User-Agent</span>
              {snapshot.userAgentTruncated && (
                <span
                  data-testid={`network-ua-truncated-${slotKey}`}
                  className="rounded-full bg-[var(--color-warning-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--color-warning-text)]"
                >
                  已截断
                </span>
              )}
            </dt>
            {snapshot.userAgent && (
              <button
                type="button"
                aria-label={`复制${title}完整 User-Agent`}
                className="btn-tonal shrink-0 !px-2 !py-1 text-[11px]"
                onClick={() => onCopy(snapshot.userAgent!, '完整 User-Agent')}
              >
                <Copy className="h-3 w-3" aria-hidden="true" />
                复制
              </button>
            )}
          </div>
          <dd className="mt-1">
            <code
              data-testid={`network-ua-${slotKey}`}
              className="block rounded-md bg-[var(--color-background)] p-2 font-mono text-[11px] break-all whitespace-pre-wrap text-[var(--color-text)]"
            >
              {snapshot.userAgent ?? '未提供'}
            </code>
          </dd>
        </div>
      </dl>
    </div>
  )
}

function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden'
}

/**
 * On-demand viewer for gated encrypted auth network snapshots.
 * State lives strictly in ephemeral component memory: it is never written to
 * storage, URL, global stores, or exports, and is immediately aborted & cleared
 * on close, target change, logout, tab hide, or permission loss.
 */
export function AuthNetworkDetail(props: AuthNetworkDetailProps) {
  const {
    kind,
    userId,
    allowed,
    onClose,
    displayTtlMs = NETWORK_DETAIL_DISPLAY_TTL_MS,
    revalidateIntervalMs = NETWORK_DETAIL_REVALIDATE_INTERVAL_MS,
  } = props
  const targetId = kind === 'session' ? props.sessionId : props.eventId
  const authIdentity = useAuthStore((s) =>
    s.user?.role === 'admin' ? `${s.user.id}:${s.sessionId ?? ''}:${s.authEpoch}` : null,
  )
  const accessToken = useAuthStore((s) => s.accessToken)
  const showToast = useAppStore((s) => s.showToast)

  const [isVisible, setIsVisible] = useState(() => !isDocumentHidden())
  const [hiddenPaused, setHiddenPaused] = useState(() => isDocumentHidden())
  const [revalidatingResume, setRevalidatingResume] = useState(false)
  const [loading, setLoading] = useState(false)
  const [forbidden, setForbidden] = useState(false)
  const [notFound, setNotFound] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sessionDetail, setSessionDetail] = useState<GVSessionNetworkDetail | null>(null)
  const [eventDetail, setEventDetail] = useState<GVSecurityEventNetworkDetail | null>(null)

  const controllerRef = useRef<AbortController | null>(null)
  const revalidateControllerRef = useRef<AbortController | null>(null)
  const generationRef = useRef(0)
  const revalidateGenerationRef = useRef(0)
  const pendingResumeRevalidateRef = useRef(isDocumentHidden())
  const revalidatingResumeRef = useRef(false)
  const waitingTokenRefreshStaleRef = useRef<string | null>(null)
  const autoRetryConsumedRef = useRef(false)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  // Enforce a bounded display lifetime whenever sensitive plaintext is visible.
  const hasVisiblePlaintext = Boolean(
    (sessionDetail && sessionDetail.availability !== 'unavailable' && (sessionDetail.login || sessionDetail.latest))
    || (eventDetail && eventDetail.availability !== 'unavailable' && eventDetail.network),
  )
  const hasActiveSensitiveState = loading || hasVisiblePlaintext
  const hasActiveSensitiveStateRef = useRef(hasActiveSensitiveState)
  hasActiveSensitiveStateRef.current = hasActiveSensitiveState
  const errorRef = useRef(error)
  errorRef.current = error
  const hiddenPausedRef = useRef(hiddenPaused)
  hiddenPausedRef.current = hiddenPaused

  const setHiddenPausedSync = useCallback((paused: boolean) => {
    hiddenPausedRef.current = paused
    setHiddenPaused(paused)
  }, [])

  const setRevalidatingResumeSync = useCallback((value: boolean) => {
    revalidatingResumeRef.current = value
    setRevalidatingResume(value)
  }, [])

  const clearState = useCallback(() => {
    controllerRef.current?.abort()
    controllerRef.current = null
    generationRef.current += 1
    hasActiveSensitiveStateRef.current = false
    errorRef.current = null
    waitingTokenRefreshStaleRef.current = null
    setLoading(false)
    setForbidden(false)
    setNotFound(false)
    setError(null)
    setSessionDetail(null)
    setEventDetail(null)
  }, [])

  const fetchDetail = useCallback(
    (options?: { isAutoRetry?: boolean }) => {
      if (!allowed || !authIdentity) {
        clearState()
        autoRetryConsumedRef.current = false
        setHiddenPausedSync(false)
        setRevalidatingResumeSync(false)
        if (!allowed) setForbidden(true)
        return
      }
      if (isDocumentHidden()) {
        clearState()
        autoRetryConsumedRef.current = false
        setIsVisible(false)
        setHiddenPausedSync(true)
        setRevalidatingResumeSync(false)
        pendingResumeRevalidateRef.current = true
        return
      }
      // Synchronous guard against pre-commit clicks during rapid hidden->visible
      // cycles before React commits `disabled={true}` on an existing button (R5-4).
      if (revalidatingResumeRef.current || pendingResumeRevalidateRef.current) {
        return
      }
      clearState()
      autoRetryConsumedRef.current = Boolean(options?.isAutoRetry)
      setHiddenPausedSync(false)
      setRevalidatingResumeSync(false)
      const controller = new AbortController()
      controllerRef.current = controller
      const generation = ++generationRef.current
      const tokenAtStart = useAuthStore.getState().accessToken
      hasActiveSensitiveStateRef.current = true
      setLoading(true)

      const request =
        kind === 'session'
          ? getAdminUserSessionNetwork(userId, String(targetId), controller.signal).then((data) => {
              if (controller.signal.aborted || generationRef.current !== generation) return
              setSessionDetail(data)
            })
          : getAdminUserSecurityEventNetwork(userId, Number(targetId), controller.signal).then((data) => {
              if (controller.signal.aborted || generationRef.current !== generation) return
              setEventDetail(data)
            })

      request
        .catch((err) => {
          if (controller.signal.aborted || generationRef.current !== generation) return
          if (isNotFoundError(err)) {
            setNotFound(true)
            return
          }
          const status = (err as { response?: { status?: number } })?.response?.status
          if (status === 401) {
            // Detail endpoints opt out of Axios auto-refresh so hiding the tab
            // never leaves a delayed refresh queued behind the cookie lock.
            // Allow at most ONE automatic foreground retry per explicit view intent
            // (covering both in-flight token updates and post-401 token updates — R5-3).
            if (autoRetryConsumedRef.current) {
              waitingTokenRefreshStaleRef.current = null
              setError('登录凭证已失效，请重新登录后点击重试')
              return
            }
            const latestToken = useAuthStore.getState().accessToken
            if (
              latestToken
              && latestToken !== tokenAtStart
              && !isDocumentHidden()
              && !hiddenPausedRef.current
              && !revalidatingResumeRef.current
              && !pendingResumeRevalidateRef.current
            ) {
              autoRetryConsumedRef.current = true
              fetchDetail({ isAutoRetry: true })
              return
            }
            waitingTokenRefreshStaleRef.current = tokenAtStart
            setError('登录凭证已过期或正在刷新，请稍候或点击重试')
            return
          }
          const failure = classifyGovernanceError(err, '加载完整网络信息失败')
          if (failure.kind === 'forbidden') {
            setForbidden(true)
            if (!isDocumentHidden()) {
              revalidateControllerRef.current?.abort()
              const capController = new AbortController()
              revalidateControllerRef.current = capController
              void useCapabilitiesStore.getState().revalidate(authIdentity, {
                fresh: true,
                signal: capController.signal,
                skipAuthRefresh: true,
              })
            } else {
              pendingResumeRevalidateRef.current = true
            }
            return
          }
          setError(failure.message)
        })
        .finally(() => {
          if (!controller.signal.aborted && generationRef.current === generation) {
            setLoading(false)
          }
        })
    },
    [allowed, authIdentity, clearState, kind, setHiddenPausedSync, setRevalidatingResumeSync, targetId, userId],
  )

  useEffect(() => {
    fetchDetail()
    return () => {
      controllerRef.current?.abort()
      controllerRef.current = null
      generationRef.current += 1
    }
  }, [fetchDetail])

  // If a visible detail request received 401 while another foreground flow
  // refreshed the session token, retry at most once automatically in the foreground.
  useEffect(() => {
    if (
      !allowed
      || !authIdentity
      || !isVisible
      || isDocumentHidden()
      || hiddenPausedRef.current
      || revalidatingResumeRef.current
      || pendingResumeRevalidateRef.current
      || autoRetryConsumedRef.current
      || waitingTokenRefreshStaleRef.current === null
      || !accessToken
      || accessToken === waitingTokenRefreshStaleRef.current
    ) {
      return
    }
    waitingTokenRefreshStaleRef.current = null
    autoRetryConsumedRef.current = true
    fetchDetail({ isAutoRetry: true })
  }, [accessToken, allowed, authIdentity, fetchDetail, isVisible])

  const revalidateAccess = useCallback(
    (options?: { forResume?: boolean }) => {
      if (!allowed || !authIdentity || isDocumentHidden()) {
        return
      }
      const requiredPermissions: readonly AdminPermission[] = kind === 'session'
        ? ['users.read', 'users.network.read']
        : ['users.read', 'audit.details.read', 'users.network.read']
      revalidateControllerRef.current?.abort()
      const capController = new AbortController()
      revalidateControllerRef.current = capController
      const revGen = ++revalidateGenerationRef.current
      if (options?.forResume) {
        setRevalidatingResumeSync(true)
      }
      void useCapabilitiesStore.getState().revalidate(authIdentity, {
        fresh: true,
        signal: capController.signal,
        skipAuthRefresh: true,
      }).then((next) => {
        if (revalidateControllerRef.current === capController) {
          revalidateControllerRef.current = null
        }
        if (
          capController.signal.aborted
          || revalidateGenerationRef.current !== revGen
          || isDocumentHidden()
        ) {
          return
        }
        const stillAllowed =
          next.status === 'ready'
          && requiredPermissions.every((permission) => next.capabilities.permissions.includes(permission))
        if (!stillAllowed) {
          setRevalidatingResumeSync(false)
          setHiddenPausedSync(false)
          clearState()
          onCloseRef.current()
          return
        }
        if (options?.forResume) {
          setRevalidatingResumeSync(false)
        }
      })
    },
    [allowed, authIdentity, clearState, kind, setHiddenPausedSync, setRevalidatingResumeSync],
  )

  // Actively perceive remote permission revocation (on window focus, tab
  // visibility return, or permission-change notification), while strictly
  // avoiding any background network requests while the tab is hidden: hiding
  // wipes sensitive plaintext and any pending 401 retry wait immediately, and
  // foreground return revalidates permissions before allowing explicit re-view.
  useEffect(() => {
    if (!allowed || !authIdentity) return

    const handlePermissionSignal = (explicitChange: boolean) => {
      if (isDocumentHidden()) {
        const hadWaitingTokenRefresh = waitingTokenRefreshStaleRef.current !== null
        waitingTokenRefreshStaleRef.current = null
        autoRetryConsumedRef.current = false
        if (hasActiveSensitiveStateRef.current || hadWaitingTokenRefresh || errorRef.current !== null) {
          clearState()
          setHiddenPausedSync(true)
        }
        pendingResumeRevalidateRef.current = true
        return
      }
      setIsVisible(true)
      if (!explicitChange && !hasActiveSensitiveStateRef.current && !hiddenPausedRef.current) {
        return
      }
      revalidateAccess({ forResume: hiddenPausedRef.current })
    }

    const handleFocus = () => handlePermissionSignal(false)
    const handleCapabilitiesChanged = () => handlePermissionSignal(true)

    const handleVisibility = () => {
      if (isDocumentHidden()) {
        setIsVisible(false)
        revalidateControllerRef.current?.abort()
        revalidateControllerRef.current = null
        revalidateGenerationRef.current += 1
        setRevalidatingResumeSync(false)
        // Unconditionally clear any 401 waiting-for-token-refresh state on hide
        // and transition into hiddenPaused so foreground return ALWAYS requires
        // fresh permission revalidation + explicit operator click (R5-1).
        const hadWaitingTokenRefresh = waitingTokenRefreshStaleRef.current !== null
        waitingTokenRefreshStaleRef.current = null
        autoRetryConsumedRef.current = false
        if (hasActiveSensitiveStateRef.current || hadWaitingTokenRefresh || errorRef.current !== null) {
          clearState()
          setHiddenPausedSync(true)
        }
        pendingResumeRevalidateRef.current = true
        return
      }
      setIsVisible(true)
      const needsResumeRevalidate =
        pendingResumeRevalidateRef.current
        || hiddenPausedRef.current
        || hasActiveSensitiveStateRef.current
      pendingResumeRevalidateRef.current = false
      if (needsResumeRevalidate) {
        revalidateAccess({ forResume: hiddenPausedRef.current })
      }
    }

    window.addEventListener('focus', handleFocus)
    window.addEventListener(ADMIN_CAPABILITIES_CHANGED_EVENT, handleCapabilitiesChanged)
    document.addEventListener('visibilitychange', handleVisibility)

    let channel: BroadcastChannel | null = null
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        channel = new BroadcastChannel(ADMIN_CAPABILITIES_BROADCAST_CHANNEL)
        channel.onmessage = () => handlePermissionSignal(true)
      } catch {
        channel = null
      }
    }

    return () => {
      revalidateControllerRef.current?.abort()
      revalidateControllerRef.current = null
      revalidateGenerationRef.current += 1
      window.removeEventListener('focus', handleFocus)
      window.removeEventListener(ADMIN_CAPABILITIES_CHANGED_EVENT, handleCapabilitiesChanged)
      document.removeEventListener('visibilitychange', handleVisibility)
      if (channel) {
        channel.onmessage = null
        channel.close()
      }
    }
  }, [allowed, authIdentity, clearState, revalidateAccess, setHiddenPausedSync, setRevalidatingResumeSync])

  // Periodic capability revalidation runs ONLY while the tab is visible and
  // sensitive plaintext (or an in-flight detail fetch) is active, so hidden
  // tabs and `unavailable` panels never poll in the background.
  useEffect(() => {
    if (!allowed || !authIdentity || !isVisible || !hasActiveSensitiveState || revalidateIntervalMs <= 0) {
      return
    }
    const intervalId = window.setInterval(() => {
      if (isDocumentHidden() || !hasActiveSensitiveStateRef.current) return
      revalidateAccess()
    }, revalidateIntervalMs)
    return () => window.clearInterval(intervalId)
  }, [allowed, authIdentity, hasActiveSensitiveState, isVisible, revalidateAccess, revalidateIntervalMs])

  useEffect(() => {
    if (!hasVisiblePlaintext || displayTtlMs <= 0) return
    const timer = window.setTimeout(() => {
      clearState()
      onCloseRef.current()
    }, displayTtlMs)
    return () => window.clearTimeout(timer)
  }, [clearState, displayTtlMs, hasVisiblePlaintext])

  const handleCopy = useCallback(
    async (value: string, label: string) => {
      try {
        if (!navigator.clipboard?.writeText) {
          showToast(`复制${label}失败，请手动选择复制`, 'error')
          return
        }
        await navigator.clipboard.writeText(value)
        // Toast intentionally omits the copied sensitive value.
        showToast(`已复制${label}`)
      } catch {
        showToast(`复制${label}失败，请手动选择复制`, 'error')
      }
    },
    [showToast],
  )

  const handleClose = () => {
    clearState()
    autoRetryConsumedRef.current = false
    onClose()
  }

  return (
    <div
      data-testid="auth-network-detail"
      className="mt-2.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-background)] p-3 text-xs space-y-3"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[11px] text-[var(--color-text-muted)]">
          <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>敏感网络信息（本次查看已记录审计日志，不写入本地缓存）</span>
        </div>
        <button
          type="button"
          aria-label="收起完整网络信息"
          className="icon-btn rounded p-1 text-[var(--color-text-muted)] hover:bg-[var(--color-border)] cursor-pointer"
          onClick={handleClose}
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      {!authIdentity ? (
        <p className="text-[var(--color-text-muted)]">登录状态已失效，已清除敏感信息。</p>
      ) : forbidden ? (
        <ForbiddenNotice what="完整网络信息" />
      ) : hiddenPaused ? (
        <Notice
          tone="info"
          title="页面切到后台已隐藏敏感网络信息"
          testId="network-hidden-paused-notice"
          action={
            <button
              type="button"
              className="btn-tonal"
              disabled={!isVisible || revalidatingResume}
              onClick={() => fetchDetail()}
            >
              {revalidatingResume ? '正在校验权限…' : '重新查看'}
            </button>
          }
        >
          为避免后台滞留敏感明文与后台续签，标签页隐藏时已自动清除内容；返回前台完成权限校验后可重新查看。
        </Notice>
      ) : loading ? (
        <div className="flex items-center gap-2 text-[var(--color-text-muted)]">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          <span>读取完整网络信息…</span>
        </div>
      ) : notFound ? (
        <Notice tone="info" title="记录不存在">
          该记录不存在或不属于当前用户。
        </Notice>
      ) : error ? (
        <Notice
          tone="danger"
          role="alert"
          title="加载完整网络信息失败"
          action={
            <button type="button" className="btn-tonal" onClick={() => fetchDetail()}>
              重试
            </button>
          }
        >
          {error}
        </Notice>
      ) : kind === 'session' && sessionDetail ? (
        sessionDetail.availability === 'unavailable' ? (
          <Notice tone="info" title="暂无可用网络快照" testId="network-unavailable-notice">
            该会话没有可展示的完整网络信息（可能为历史会话、当前环境未启用采集，或已超过 30 天保留期）。
          </Notice>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            <SnapshotCard
              title="首次登录网络"
              emptyLabel="首次登录网络快照缺失或已过期。"
              snapshot={sessionDetail.login}
              slotKey="login"
              onCopy={handleCopy}
            />
            <SnapshotCard
              title="最近续签网络"
              emptyLabel="最近续签网络快照缺失或已过期。"
              snapshot={sessionDetail.latest}
              slotKey="latest"
              onCopy={handleCopy}
            />
          </div>
        )
      ) : kind === 'securityEvent' && eventDetail ? (
        eventDetail.availability === 'unavailable' || !eventDetail.network ? (
          <Notice tone="info" title="暂无可用网络快照" testId="network-unavailable-notice">
            该安全事件没有可展示的完整网络信息（可能为历史记录、系统/后台触发事件、采集未开启，或已超过 30 天保留期）。
          </Notice>
        ) : (
          <SnapshotCard
            title="事件请求网络"
            emptyLabel="事件请求网络快照缺失或已过期。"
            snapshot={eventDetail.network}
            slotKey="event"
            onCopy={handleCopy}
          />
        )
      ) : null}
    </div>
  )
}
