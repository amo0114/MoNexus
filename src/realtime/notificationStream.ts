/**
 * SPEC-NOTIFY-RT-001 — fetch-based SSE stream manager (T-FE-001 / spec 7.1).
 *
 * State machine: idle -> connecting -> healthy | degraded | polling_only |
 * auth_blocked | logged_out. One active fetch per tab/user; every reconnect
 * path aborts the old request first. 401 -> single-flight refresh (reuse the
 * existing authRefresh single-flight), 403 -> auth_blocked, 404 -> polling_only,
 * 429/503/network -> exponential backoff + 30s fallback; healthy -> 5min
 * calibration. No Last-Event-ID is ever sent (CHK-FE-014).
 */
import { SseParser, type SseFrame } from './sseParser.js'
import type { RealtimeNotificationData } from './notificationInvalidation.js'
import type { CsSyncScope } from '../types/notification.js'
import type { AuthSessionContext } from '../auth/sessionContext.js'
import {
  AUTH_REFRESH_RELEASED_EVENT,
  AUTH_REFRESH_STORAGE_CHANGED_EVENT,
  isAuthRefreshUncertainError,
  isObservedReleasedAttempt,
  isPendingAuthRefreshFor,
  PENDING_AUTH_REFRESH_KEY,
  readPendingAuthRefreshStorageState,
  type AuthRefreshIdentity,
} from '../auth/pendingAuthRefresh.js'

export type NotificationStreamState = 'idle' | 'connecting' | 'healthy' | 'degraded' | 'polling_only' | 'auth_blocked' | 'logged_out'

export const STREAM_BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000]
export const STREAM_FALLBACK_MS = 30_000
export const STREAM_CALIBRATION_MS = 5 * 60_000
/** Consecutive 401→refresh cycles allowed before falling back to degraded backoff. */
export const STREAM_AUTH_RETRY_LIMIT = 3

export interface NotificationStreamEvents {
  onStateChange?: (state: NotificationStreamState) => void
  onReady?: () => void
  onNotification?: (n: RealtimeNotificationData) => void
  /** PR-5：同用户其他连接已读失效提示（control event，无业务 payload）。 */
  onReadInvalidation?: () => void
  /** add-paid-customer-service-v1：零正文客服实时同步与重鉴权控制帧。 */
  onCsSync?: (scope: CsSyncScope) => void
  onAuthExpiring?: (context: AuthSessionContext | null, token: string | null) => void
  onDegraded?: (reason: string) => void
  onFallbackTick?: () => void
  onCalibrationTick?: () => void
  onTerminalLogout?: () => void
}

interface RefreshOutcome {
  ok: boolean
  terminal: boolean
  uncertain: boolean
  token: string | null
  uncertainIdentity?: AuthRefreshIdentity | null
  uncertainAttemptId?: string | null
}

export class NotificationStream {
  private state: NotificationStreamState = 'idle'
  private controller: AbortController | null = null
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null
  private backoffTimer: ReturnType<typeof setTimeout> | null = null
  private fallbackTimer: ReturnType<typeof setTimeout> | null = null
  private calibrationTimer: ReturnType<typeof setTimeout> | null = null
  private backoffIndex = 0
  private authRetryCount = 0
  private userId: number | null = null
  private token: string | null = null
  private authContext: AuthSessionContext | null = null
  private stopped = false
  private paused = false
  private pendingReconnectOnResume = false
  private authBlockReason: 'forbidden' | 'refresh_uncertain' | null = null
  private blockedRefreshAttempt: { identity: AuthRefreshIdentity | null; attemptId: string } | null = null
  private detachRefreshListeners: (() => void) | null = null
  private generation = 0
  private readyGeneration = 0

  constructor(private readonly events: NotificationStreamEvents) {}

  getState(): NotificationStreamState {
    return this.state
  }

  /** login / user change / token change entry. */
  start(userId: number, token: string, authContext: AuthSessionContext | null = null): void {
    const userChanged = this.userId !== null && this.userId !== userId
    this.userId = userId
    this.token = token
    this.authContext = authContext
    this.stopped = false
    this.authBlockReason = null
    this.blockedRefreshAttempt = null
    this.ensureRefreshReleaseListeners()
    if (userChanged) {
      this.backoffIndex = 0
      this.authRetryCount = 0
      this.clearTimers()
    }
    if (userChanged || this.state === 'logged_out' || this.state === 'auth_blocked' || this.state === 'polling_only' || this.state === 'idle') {
      this.enterConnecting()
    }
  }

  /** Abort + reconnect when the access token changes but the user is stable. */
  onAccessTokenChanged(token: string): void {
    const tokenChanged = token !== this.token
    if (
      !tokenChanged
      && !this.pendingReconnectOnResume
      && (this.state === 'healthy' || this.state === 'connecting')
    ) {
      return
    }
    this.token = token
    this.authRetryCount = 0
    if (this.state === 'auth_blocked') {
      if (this.authBlockReason !== 'refresh_uncertain' || !tokenChanged) {
        return
      }
      if (this.isHidden()) {
        // Keep `authBlockReason = 'refresh_uncertain'` until we actually
        // transition into `enterConnecting()` on visible resume.
        this.pendingReconnectOnResume = true
        return
      }
      this.authBlockReason = null
      this.blockedRefreshAttempt = null
      this.pendingReconnectOnResume = false
      this.enterConnecting()
      return
    }
    if (this.isHidden()) {
      this.pendingReconnectOnResume = true
      return
    }
    if (this.state === 'healthy' || this.state === 'connecting' || this.state === 'degraded') {
      this.pendingReconnectOnResume = false
      this.enterConnecting()
    }
  }

  /** Pause stream reconnects while refresh confirmation is uncertain (distinct from terminal 403). */
  markRefreshUncertain(options?: {
    visible?: boolean
    identity?: AuthRefreshIdentity | null
    attemptId?: string | null
  }): void {
    if (this.stopped) return
    if (options?.visible === true) {
      this.paused = false
    }
    // Never downgrade an existing terminal HTTP 403 block into a recoverable
    // refresh-uncertain block.
    if (this.state === 'auth_blocked' && this.authBlockReason === 'forbidden') {
      return
    }
    const effectiveIdentity: AuthRefreshIdentity | null = options?.identity
      ?? (this.authContext ? { userId: this.authContext.userId, sessionId: this.authContext.sessionId } : null)
    const attemptId = typeof options?.attemptId === 'string' && options.attemptId.length > 0
      ? options.attemptId
      : null

    // If this exact competing attempt was already confirmed safely released
    // (e.g. HTTP 429) before this late failure arrived and no blocking guard
    // remains, enter controlled degraded backoff + fallback per §7.1.
    if (
      attemptId
      && effectiveIdentity
      && isObservedReleasedAttempt(effectiveIdentity, attemptId)
      && !isPendingAuthRefreshFor(effectiveIdentity)
      && readPendingAuthRefreshStorageState().status !== 'unavailable'
    ) {
      this.authBlockReason = null
      this.blockedRefreshAttempt = null
      // Match direct 401→429 degraded handling: schedule backoff + visible-only
      // fallback without synchronously firing `onDegraded` (which would fan out
      // protected REST refreshes before backoff and even while hidden — R5-05).
      this.enterDegraded(0)
      return
    }

    this.authBlockReason = 'refresh_uncertain'
    this.blockedRefreshAttempt = attemptId ? { identity: effectiveIdentity, attemptId } : null
    this.invalidateConnection()
    this.clearTimers()
    this.setState('auth_blocked')
  }

  /**
   * Recover from a competing-claim `refresh_uncertain` block into controlled
   * degraded backoff + visible fallback once that exact attemptId is confirmed
   * released without cookie rotation (e.g. HTTP 429). Never unblocks genuine
   * HTTP 403 or unconfirmed/timed-out rotations.
   */
  onAuthRefreshReleased(identity: AuthRefreshIdentity, attemptId: string): void {
    if (
      this.stopped
      || this.state !== 'auth_blocked'
      || this.authBlockReason !== 'refresh_uncertain'
      || !this.blockedRefreshAttempt
      || this.blockedRefreshAttempt.attemptId !== attemptId
    ) {
      return
    }
    const expectedIdentity = this.blockedRefreshAttempt.identity
      ?? (this.authContext ? { userId: this.authContext.userId, sessionId: this.authContext.sessionId } : null)
    if (expectedIdentity) {
      if (expectedIdentity.userId !== identity.userId || expectedIdentity.sessionId !== identity.sessionId) {
        return
      }
    } else if (this.userId !== null && this.userId !== identity.userId) {
      return
    }
    if (
      isPendingAuthRefreshFor(identity)
      || readPendingAuthRefreshStorageState().status === 'unavailable'
    ) {
      return
    }
    this.authBlockReason = null
    this.blockedRefreshAttempt = null
    // Enter controlled degraded backoff + visible-only fallback without
    // synchronously firing `onDegraded` / `all.visible` before backoff (R5-05).
    this.enterDegraded(0)
  }

  /** Pause auth-refresh reconnects while hidden; resume with latest token when visible. */
  setVisible(
    visible: boolean,
    latestToken?: string | null,
    options?: { allowReconnect?: boolean },
  ): void {
    if (!visible) {
      this.paused = true
      return
    }

    this.paused = false
    if (this.stopped || this.userId === null) return

    const tokenChanged = Boolean(latestToken && latestToken !== this.token)
    if (tokenChanged && latestToken) {
      this.token = latestToken
      this.authRetryCount = 0
    }

    if (this.state === 'auth_blocked') {
      if (
        this.authBlockReason === 'refresh_uncertain'
        && (tokenChanged || this.pendingReconnectOnResume)
        && options?.allowReconnect !== false
      ) {
        this.authBlockReason = null
        this.blockedRefreshAttempt = null
        this.pendingReconnectOnResume = false
        this.enterConnecting()
      }
      return
    }

    if (
      this.state === 'logged_out'
      || this.state === 'polling_only'
      || this.state === 'idle'
    ) {
      this.pendingReconnectOnResume = false
      return
    }

    if (options?.allowReconnect === false) {
      return
    }

    if (tokenChanged || this.pendingReconnectOnResume) {
      this.pendingReconnectOnResume = false
      this.enterConnecting()
    }
  }

  /** Full cleanup on logout / user change / unmount. */
  stop(): void {
    this.generation++
    this.stopped = true
    this.paused = false
    this.pendingReconnectOnResume = false
    this.authBlockReason = null
    this.blockedRefreshAttempt = null
    this.detachRefreshListeners?.()
    this.detachRefreshListeners = null
    this.userId = null
    this.token = null
    this.authContext = null
    this.backoffIndex = 0
    this.authRetryCount = 0
    this.readyGeneration = 0
    this.clearTimers()
    this.abortFetch()
    this.setState('idle')
  }

  private ensureRefreshReleaseListeners(): void {
    if (this.detachRefreshListeners || typeof window === 'undefined') return
    const tryRecoverReleased = () => {
      if (
        this.stopped
        || this.state !== 'auth_blocked'
        || this.authBlockReason !== 'refresh_uncertain'
        || !this.blockedRefreshAttempt
      ) {
        return
      }
      const identity = this.blockedRefreshAttempt.identity
        ?? (this.authContext ? { userId: this.authContext.userId, sessionId: this.authContext.sessionId } : null)
      if (!identity) return
      if (isObservedReleasedAttempt(identity, this.blockedRefreshAttempt.attemptId)) {
        this.onAuthRefreshReleased(identity, this.blockedRefreshAttempt.attemptId)
      }
    }
    const onReleasedEvent = (event: Event) => {
      const detail = (event as CustomEvent<{
        identity?: AuthRefreshIdentity | null
        attemptId?: string | null
      }>).detail
      if (detail?.identity && typeof detail.attemptId === 'string' && detail.attemptId.length > 0) {
        this.onAuthRefreshReleased(detail.identity, detail.attemptId)
      }
      tryRecoverReleased()
    }
    const onStorageEvent = (event: StorageEvent) => {
      if (event.key === PENDING_AUTH_REFRESH_KEY || event.key === null) {
        tryRecoverReleased()
      }
    }
    window.addEventListener(AUTH_REFRESH_RELEASED_EVENT, onReleasedEvent)
    window.addEventListener(AUTH_REFRESH_STORAGE_CHANGED_EVENT, tryRecoverReleased)
    window.addEventListener('storage', onStorageEvent)
    this.detachRefreshListeners = () => {
      window.removeEventListener(AUTH_REFRESH_RELEASED_EVENT, onReleasedEvent)
      window.removeEventListener(AUTH_REFRESH_STORAGE_CHANGED_EVENT, tryRecoverReleased)
      window.removeEventListener('storage', onStorageEvent)
    }
  }

  private isHidden(): boolean {
    return this.paused || (typeof document !== 'undefined' && document.visibilityState === 'hidden')
  }

  private enterConnecting(): void {
    const preserveFallback = this.state === 'degraded'
    this.authBlockReason = null
    this.blockedRefreshAttempt = null
    this.clearBackoff()
    this.clearCalibration()
    if (!preserveFallback) this.clearFallback()
    this.abortFetch()
    this.setState('connecting')
    void this.connect()
  }

  private setState(state: NotificationStreamState): void {
    if (this.state === state) return
    this.state = state
    this.events.onStateChange?.(state)
  }

  private abortFetch(): void {
    if (this.reader) {
      this.reader.cancel().catch(() => {})
      this.reader = null
    }
    if (this.controller) {
      this.controller.abort()
      this.controller = null
    }
  }

  private clearTimers(): void {
    this.clearBackoff()
    this.clearFallback()
    this.clearCalibration()
  }

  private clearBackoff(): void {
    if (this.backoffTimer) clearTimeout(this.backoffTimer)
    this.backoffTimer = null
  }

  private clearFallback(): void {
    if (this.fallbackTimer) clearTimeout(this.fallbackTimer)
    this.fallbackTimer = null
  }

  private clearCalibration(): void {
    if (this.calibrationTimer) clearTimeout(this.calibrationTimer)
    this.calibrationTimer = null
  }

  private isCurrent(generation: number, controller: AbortController, token?: string): boolean {
    return !this.stopped
      && generation === this.generation
      && controller === this.controller
      && (token === undefined || token === this.token)
  }

  private invalidateConnection(): void {
    this.generation++
    this.abortFetch()
  }

  private async connect(): Promise<void> {
    if (this.stopped || this.userId === null || this.token === null) return
    const generation = ++this.generation
    this.abortFetch()
    const controller = new AbortController()
    this.controller = controller
    const token = this.token
    let res: Response
    try {
      res = await fetch('/api/notifications/stream', {
        method: 'GET',
        headers: {
          Accept: 'text/event-stream',
          'Cache-Control': 'no-cache',
          Authorization: `Bearer ${token}`,
        },
        credentials: 'same-origin',
        signal: controller.signal,
      })
    } catch (err) {
      if ((err as Error).name === 'AbortError') return
      if (!this.isCurrent(generation, controller, token)) return
      this.enterDegraded(0)
      return
    }

    if (!this.isCurrent(generation, controller, token)) return
    if (res.status === 200) {
      this.onStreamOpened(res, generation, controller)
      return
    }

    // Non-200: all decisions happen before any SSE bytes.
    if (res.status === 401) {
      if (this.isHidden()) {
        this.pendingReconnectOnResume = true
        this.invalidateConnection()
        this.clearCalibration()
        this.clearBackoff()
        this.setState('degraded')
        this.startFallback()
        return
      }
      const outcome = await this.refreshOnce(token)
      if (!this.isCurrent(generation, controller, token)) return
      if (outcome.ok) {
        this.token = outcome.token
        this.authRetryCount += 1
        if (this.authRetryCount >= STREAM_AUTH_RETRY_LIMIT) {
          // Break the tight 401→refresh→reconnect loop: fall back to exponential
          // backoff (degraded) so the next attempt is rate-limited, not immediate.
          this.enterDegraded(0, 'auth_retry_exhausted')
        } else {
          this.enterConnecting()
        }
      } else if (outcome.uncertain) {
        this.markRefreshUncertain({
          identity: outcome.uncertainIdentity,
          attemptId: outcome.uncertainAttemptId,
        })
      } else if (outcome.terminal) {
        this.invalidateConnection()
        this.clearTimers()
        this.setState('logged_out')
        this.events.onTerminalLogout?.()
      } else {
        this.enterDegraded(0)
      }
      return
    }
    if (res.status === 403) {
      this.authBlockReason = 'forbidden'
      this.blockedRefreshAttempt = null
      this.pendingReconnectOnResume = false
      this.invalidateConnection()
      this.clearTimers()
      this.setState('auth_blocked')
      return
    }
    if (res.status === 404) {
      this.invalidateConnection()
      this.clearTimers()
      this.setState('polling_only')
      this.startFallback()
      return
    }
    // 429 / 503 / other retryable.
    const retryAfter = parseRetryAfter(res.headers.get('retry-after'))
    this.enterDegraded(retryAfter ?? 0)
  }

  private onStreamOpened(res: Response, generation: number, controller: AbortController): void {
    if (!this.isCurrent(generation, controller)) return
    const contentType = res.headers.get('content-type') ?? ''
    if (!contentType.includes('text/event-stream')) {
      this.enterDegraded(0)
      return
    }
    const body = res.body
    if (!body) {
      this.enterDegraded(0)
      return
    }
    const parser = new SseParser()
    const decoder = new TextDecoder()
    this.reader = body.getReader()
    void this.readLoop(this.reader, generation, controller, parser, decoder)
  }

  private async readLoop(reader: ReadableStreamDefaultReader<Uint8Array>, generation: number, controller: AbortController, parser: SseParser, decoder: TextDecoder): Promise<void> {
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        if (this.stopped || generation !== this.generation || this.controller !== controller) return
        const frames = parser.feed(decoder.decode(value, { stream: true }))
        for (const frame of frames) {
          if (this.stopped || generation !== this.generation || this.controller !== controller) return
          this.handleFrame(frame, generation)
        }
      }
    } catch (err) {
      if ((err as Error).name === 'AbortError') return
      // Read error -> degrade.
    }
    if (this.stopped || generation !== this.generation || this.controller !== controller) return
    this.enterDegraded(0)
  }

  private handleFrame(frame: SseFrame, generation: number): void {
    if (generation !== this.generation || this.stopped) return
    if (frame.comment) return
    if (frame.tooLarge) {
      this.enterDegraded(0, 'frame_too_large')
      return
    }
    if (frame.event === 'stream.ready') {
      if (this.readyGeneration === generation) return
      this.readyGeneration = generation
      this.setState('healthy')
      this.backoffIndex = 0
      this.authRetryCount = 0
      this.clearTimers()
      this.startCalibration()
      this.events.onReady?.()
      return
    }
    if (this.readyGeneration !== generation) {
      this.enterDegraded(0, 'frame_before_ready')
      return
    }
    if (frame.event === 'notification.created') {
      if (!frame.data) return
      let parsed: { v?: number; notification?: RealtimeNotificationData }
      try {
        parsed = JSON.parse(frame.data) as { v?: number; notification?: RealtimeNotificationData }
      } catch {
        this.enterDegraded(0, 'malformed')
        return
      }
      const notification = parsed.notification
      // NRT-026: frame id must equal data.notification.id, else drop + resync.
      if (!notification || typeof notification.id !== 'number') {
        this.enterDegraded(0, 'invalid_envelope')
        return
      }
      if (frame.id === undefined || String(frame.id) !== String(notification.id)) {
        this.enterDegraded(0, 'id_mismatch')
        return
      }
      this.events.onNotification?.(notification)
      return
    }
    if (frame.event === 'auth.expiring') {
      this.events.onAuthExpiring?.(this.authContext, this.token)
      return
    }
    // PR-5：同用户其他连接的已读提示——控制事件，只刷未读数，绝不弹 Toast。
    if (frame.event === 'notification.read') {
      this.events.onReadInvalidation?.()
      return
    }
    if (frame.event === 'cs.sync') {
      const scope = parseCsSyncScope(frame.data)
      if (!scope) {
        this.enterDegraded(0, 'invalid_cs_sync')
        return
      }
      this.events.onCsSync?.(scope)
      return
    }
    if (frame.event === 'stream.degraded') {
      const { reason, retryAfterMs } = parseDegradedFrame(frame.data)
      this.enterDegraded(retryAfterMs, reason)
    }
  }

  private async refreshOnce(staleToken: string): Promise<RefreshOutcome> {
    try {
      // authRefresh already owns the application-wide single-flight promise.
      const { refreshAccessToken } = await import('../api/authRefresh.js')
      const token = this.authContext
        ? await refreshAccessToken(staleToken, this.authContext)
        : await refreshAccessToken(staleToken)
      return { ok: true, terminal: false, uncertain: false, token }
    } catch (error) {
      if (isAuthRefreshUncertainError(error)) {
        return {
          ok: false,
          terminal: false,
          uncertain: true,
          token: null,
          uncertainIdentity: error.identity,
          uncertainAttemptId: error.attemptId,
        }
      }
      // refreshAccessToken already logs out on terminal errors.
      const { useAuthStore } = await import('../stores/authStore.js')
      const authState = useAuthStore.getState()
      const stillOwnsConnection = authState.isLoggedIn
        && (!this.authContext || (authState.user?.id === this.authContext.userId
          && authState.authEpoch === this.authContext.authEpoch))
      return { ok: false, terminal: !stillOwnsConnection, uncertain: false, token: null }
    }
  }

  private enterDegraded(retryAfterFloorMs: number, reason?: string): void {
    if (this.stopped) return
    this.invalidateConnection()
    this.clearCalibration()
    this.setState('degraded')
    this.startFallback()
    this.scheduleBackoff(retryAfterFloorMs)
    if (reason) this.events.onDegraded?.(reason)
  }

  private startFallback(): void {
    if (this.fallbackTimer) return
    this.fallbackTimer = setTimeout(() => {
      this.fallbackTimer = null
      if (!this.stopped && !this.isHidden()) this.events.onFallbackTick?.()
      this.startFallback()
    }, STREAM_FALLBACK_MS)
  }

  private startCalibration(): void {
    if (this.calibrationTimer) return
    this.calibrationTimer = setTimeout(() => {
      this.calibrationTimer = null
      if (!this.stopped && !this.isHidden()) this.events.onCalibrationTick?.()
      this.startCalibration()
    }, STREAM_CALIBRATION_MS)
  }

  private scheduleBackoff(retryAfterFloorMs: number): void {
    if (this.backoffTimer) return
    const base = STREAM_BACKOFF_MS[Math.min(this.backoffIndex, STREAM_BACKOFF_MS.length - 1)] ?? 30_000
    const jitter = 0.8 + Math.random() * 0.4
    const delay = Math.max(retryAfterFloorMs ?? 0, Math.round(base * jitter))
    this.backoffIndex = Math.min(this.backoffIndex + 1, STREAM_BACKOFF_MS.length - 1)
    this.backoffTimer = setTimeout(() => {
      this.backoffTimer = null
      if (!this.stopped && this.state === 'degraded') {
        if (this.isHidden()) {
          this.pendingReconnectOnResume = true
          return
        }
        this.enterConnecting()
      }
    }, delay)
  }
}

function parseRetryAfter(value: string | null): number | null {
  if (!value) return null
  const seconds = Number(value)
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null
}

/**
 * Parse `stream.degraded` frame data produced by the server serializer
 * (`{ v, reason, retryAfterMs }`). Falls back to `'server'` + no floor when the
 * payload is missing, not JSON, or carries a non-string reason.
 */
function parseCsSyncScope(data: string | undefined): CsSyncScope | null {
  if (!data) return null
  try {
    const parsed = JSON.parse(data) as { v?: unknown; scope?: unknown }
    if (parsed.v !== 1) return null
    if (parsed.scope === 'buyer' || parsed.scope === 'merchant' || parsed.scope === 'admin') {
      return parsed.scope
    }
  } catch {
    // Fall through to null.
  }
  return null
}

function parseDegradedFrame(data: string | undefined): { reason: string; retryAfterMs: number } {
  if (data) {
    try {
      const parsed = JSON.parse(data) as { reason?: unknown; retryAfterMs?: unknown }
      const reason = typeof parsed.reason === 'string' ? parsed.reason : 'server'
      const retryAfterMs = typeof parsed.retryAfterMs === 'number'
        && Number.isFinite(parsed.retryAfterMs)
        && parsed.retryAfterMs > 0
        ? Math.floor(parsed.retryAfterMs)
        : 0
      return { reason, retryAfterMs }
    } catch {
      // Fall through to the safe defaults.
    }
  }
  return { reason: 'server', retryAfterMs: 0 }
}
