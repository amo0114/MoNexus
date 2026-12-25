import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Outlet, useLocation } from 'react-router-dom'
import { getAuthSessionScopeKey } from '../../auth/sessionContext'
import { useIsDesktopViewport, useIsWideDesktopViewport } from '../../hooks/useMediaQuery'
import { useAuthStore } from '../../stores/authStore'
import { RouteErrorBoundary } from '../RouteErrorBoundary'
import { Skeleton } from '../ui/Skeleton'
import SupportInboxPanel from './SupportInboxPanel'
import {
  SupportWorkspaceContext,
  matchesWorkspaceRoutePath,
  type SupportWorkspaceContextValue,
  type WorkspaceAccessRevocation,
} from './SupportWorkspaceContext'

function normalizeActiveThreadRoutePath(pathname: string): string | null {
  const trimmed = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  if (trimmed === '/support' || trimmed === '/support/new' || trimmed === '/pre-sales/new') {
    return null
  }
  if (trimmed.startsWith('/support/') || trimmed.startsWith('/pre-sales/')) {
    return trimmed
  }
  return null
}

function WorkspacePaneFallback({ inDesktopWorkspace }: { inDesktopWorkspace: boolean }) {
  return (
    <div
      className={inDesktopWorkspace ? 'card flex-1 min-h-0 p-5 space-y-3' : 'max-w-3xl mx-auto card p-5 space-y-3'}
      role="status"
      aria-label="正在加载会话"
      data-testid="support-workspace-pane-loading"
    >
      <Skeleton className="h-10 w-2/3 rounded-xl" />
      <Skeleton className="h-24 w-4/5 rounded-xl" />
      <Skeleton className="h-16 w-3/5 rounded-xl ml-auto" />
    </div>
  )
}

/**
 * Shared Telegram-Desktop-style responsive workspace layout for `/support`,
 * `/support/:ticketNo`, and `/pre-sales/:conversationNo` (Phase 2 PR 6):
 * - `>=1280px`: 3-column (left persistent inbox rail + center chat pane + right context rail).
 * - `1024–1279px`: 2-column (left persistent inbox rail + center chat pane + collapsible context drawer).
 * - `<1024px`: transparent `display: contents` passthrough keeping mobile/tablet single-column &
 *   immersive full-screen navigation intact without unmounting `<Outlet />` on viewport resizes.
 */
export default function SupportWorkspaceLayout() {
  const location = useLocation()
  const authEpoch = useAuthStore((s) => s.authEpoch)
  const currentSessionKey = useAuthStore(getAuthSessionScopeKey)
  const isDesktopViewport = useIsDesktopViewport()
  const isWideDesktop = useIsWideDesktopViewport()
  const inDesktopWorkspace = isDesktopViewport
  const activeRoutePath = useMemo(
    () => normalizeActiveThreadRoutePath(location.pathname),
    [location.pathname],
  )

  const railRefreshRef = useRef<(() => void) | null>(null)
  const railRetryRef = useRef<(() => void) | null>(null)
  const railRevokeRowRef = useRef<((routePath: string, sessionKey: string | null) => void) | null>(null)
  const revocationSeqRef = useRef(0)
  // P1-R2-02: Session-scoped revoked thread paths live on SupportWorkspaceLayout (stays mounted
  // across `<1024px` <-> `>=1024px` resizes) so remounted inbox rails never resurrect revoked rows.
  const revokedRoutePathsRef = useRef<{ sessionKey: string | null; paths: Set<string> }>({
    sessionKey: currentSessionKey,
    paths: new Set(),
  })
  // P1-R2-01: Synchronous workspace revocation ref ensures same-tick or in-flight detail requests
  // observe inbox revocation immediately, before React commits the follow-up render.
  const workspaceRevocationRef = useRef<WorkspaceAccessRevocation | null>(null)
  const [workspaceAuthState, setWorkspaceAuthState] = useState<{
    revocation: WorkspaceAccessRevocation | null
    recoverySeq: number
    recoverySessionKey: string | null
  }>({
    revocation: null,
    recoverySeq: 0,
    recoverySessionKey: null,
  })

  if (revokedRoutePathsRef.current.sessionKey !== currentSessionKey) {
    revokedRoutePathsRef.current = { sessionKey: currentSessionKey, paths: new Set() }
  }
  if (
    workspaceRevocationRef.current
    && workspaceRevocationRef.current.sessionKey !== currentSessionKey
  ) {
    workspaceRevocationRef.current = null
  }

  useEffect(() => {
    setWorkspaceAuthState((prev) => {
      if (
        (prev.revocation && prev.revocation.sessionKey !== currentSessionKey)
        || (prev.recoverySessionKey !== null && prev.recoverySessionKey !== currentSessionKey)
      ) {
        return { revocation: null, recoverySeq: 0, recoverySessionKey: null }
      }
      return prev
    })
  }, [currentSessionKey])

  const workspaceRevocation =
    workspaceAuthState.revocation && workspaceAuthState.revocation.sessionKey === currentSessionKey
      ? workspaceAuthState.revocation
      : null
  const inboxRecoverySeq =
    workspaceAuthState.recoverySessionKey === currentSessionKey
      ? workspaceAuthState.recoverySeq
      : 0

  const isWorkspaceRevokedForSession = useCallback((sessionKey: string | null): boolean => {
    const rev = workspaceRevocationRef.current
    return Boolean(rev && rev.scope === 'workspace' && rev.sessionKey === sessionKey)
  }, [])

  const isRoutePathRevoked = useCallback((routePath: string, sessionKey: string | null): boolean => {
    const rec = revokedRoutePathsRef.current
    if (rec.sessionKey !== sessionKey || rec.paths.size === 0) return false
    for (const revokedPath of rec.paths) {
      if (matchesWorkspaceRoutePath(revokedPath, routePath)) return true
    }
    return false
  }, [])

  const notifyThreadMutated = useCallback(() => {
    railRefreshRef.current?.()
  }, [])

  const notifyThreadAccessRevoked = useCallback((
    routePath: string,
    opts: { sessionKey: string | null; status?: number; message: string },
  ) => {
    const liveSession = getAuthSessionScopeKey(useAuthStore.getState())
    if (liveSession !== opts.sessionKey) return
    if (revokedRoutePathsRef.current.sessionKey !== opts.sessionKey) {
      revokedRoutePathsRef.current = { sessionKey: opts.sessionKey, paths: new Set([routePath]) }
    } else {
      revokedRoutePathsRef.current.paths.add(routePath)
    }
    railRevokeRowRef.current?.(routePath, opts.sessionKey)
  }, [])

  const notifyThreadAuthorized = useCallback((routePath: string, sessionKey: string | null) => {
    const liveSession = getAuthSessionScopeKey(useAuthStore.getState())
    if (liveSession !== sessionKey) return
    const rec = revokedRoutePathsRef.current
    if (rec.sessionKey !== sessionKey || rec.paths.size === 0) return
    let removed = false
    for (const revokedPath of Array.from(rec.paths)) {
      if (matchesWorkspaceRoutePath(revokedPath, routePath)) {
        rec.paths.delete(revokedPath)
        removed = true
      }
    }
    if (removed) {
      railRefreshRef.current?.()
    }
  }, [])

  const handleInboxAccessRevoked = useCallback((opts: {
    sessionKey: string | null
    status?: number
    message: string
  }) => {
    const liveSession = getAuthSessionScopeKey(useAuthStore.getState())
    if (liveSession !== opts.sessionKey) return
    const nextId = ++revocationSeqRef.current
    const nextRevocation: WorkspaceAccessRevocation = {
      id: nextId,
      sessionKey: opts.sessionKey,
      scope: 'workspace',
      status: opts.status,
      message: opts.message,
    }
    workspaceRevocationRef.current = nextRevocation
    setWorkspaceAuthState((prev) => ({
      ...prev,
      revocation: nextRevocation,
    }))
  }, [])

  const handleInboxRecovered = useCallback((sessionKey: string | null) => {
    const liveSession = getAuthSessionScopeKey(useAuthStore.getState())
    if (liveSession !== sessionKey) return
    if (
      workspaceRevocationRef.current
      && workspaceRevocationRef.current.sessionKey === sessionKey
    ) {
      workspaceRevocationRef.current = null
    }
    setWorkspaceAuthState((prev) => {
      if (!prev.revocation || prev.revocation.sessionKey !== sessionKey) return prev
      return {
        revocation: null,
        recoverySeq: prev.recoverySeq + 1,
        recoverySessionKey: sessionKey,
      }
    })
  }, [])

  const retryWorkspaceInbox = useCallback(() => {
    railRetryRef.current?.()
  }, [])

  const contextValue = useMemo<SupportWorkspaceContextValue>(() => ({
    inDesktopWorkspace,
    isWideDesktop: inDesktopWorkspace && isWideDesktop,
    activeRoutePath,
    workspaceRevocation,
    inboxRecoverySeq,
    isWorkspaceRevokedForSession,
    notifyThreadMutated,
    notifyThreadAccessRevoked,
    notifyThreadAuthorized,
    isRoutePathRevoked,
    notifyInboxAccessRevoked: handleInboxAccessRevoked,
    notifyInboxRecovered: handleInboxRecovered,
    retryWorkspaceInbox,
  }), [
    inDesktopWorkspace,
    isWideDesktop,
    activeRoutePath,
    workspaceRevocation,
    inboxRecoverySeq,
    isWorkspaceRevokedForSession,
    notifyThreadMutated,
    notifyThreadAccessRevoked,
    notifyThreadAuthorized,
    isRoutePathRevoked,
    handleInboxAccessRevoked,
    handleInboxRecovered,
    retryWorkspaceInbox,
  ])

  return (
    <SupportWorkspaceContext.Provider value={contextValue}>
      <div
        className={inDesktopWorkspace ? 'flex-1 min-h-0 flex items-stretch gap-4 w-full' : 'contents'}
        data-testid={inDesktopWorkspace ? 'support-workspace-layout' : undefined}
        data-workspace-columns={inDesktopWorkspace ? (isWideDesktop ? '3' : '2') : undefined}
      >
        {inDesktopWorkspace ? (
          <aside
            className="w-[308px] xl:w-[336px] shrink-0 min-h-0 flex flex-col"
            aria-label="客服消息列表"
            data-testid="support-workspace-rail"
          >
            <SupportInboxPanel
              mode="rail"
              activeRoutePath={activeRoutePath}
              externalRefreshRef={railRefreshRef}
              externalRetryRef={railRetryRef}
              externalRevokeRowRef={railRevokeRowRef}
              onInboxAccessRevoked={handleInboxAccessRevoked}
              onInboxRecovered={handleInboxRecovered}
            />
          </aside>
        ) : null}

        <div className={inDesktopWorkspace ? 'flex-1 min-w-0 min-h-0 flex flex-col' : 'contents'}>
          <RouteErrorBoundary resetKey={`${location.pathname}:${authEpoch}`}>
            <Suspense fallback={<WorkspacePaneFallback inDesktopWorkspace={inDesktopWorkspace} />}>
              <Outlet />
            </Suspense>
          </RouteErrorBoundary>
        </div>
      </div>
    </SupportWorkspaceContext.Provider>
  )
}
