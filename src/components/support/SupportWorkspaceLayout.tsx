import { Suspense, useCallback, useMemo, useRef, useState } from 'react'
import { Outlet, useLocation } from 'react-router-dom'
import { getAuthSessionScopeKey } from '../../auth/sessionContext'
import { useIsDesktopViewport, useIsWideDesktopViewport } from '../../hooks/useMediaQuery'
import { useAuthStore } from '../../stores/authStore'
import { RouteErrorBoundary } from '../RouteErrorBoundary'
import { Skeleton } from '../ui/Skeleton'
import SupportInboxPanel from './SupportInboxPanel'
import {
  SupportWorkspaceContext,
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
  const railRevokeRowRef = useRef<((routePath: string, sessionKey: string | null) => void) | null>(null)
  const revocationSeqRef = useRef(0)
  const [revocationState, setRevocationState] = useState<WorkspaceAccessRevocation | null>(null)

  const workspaceRevocation =
    revocationState && revocationState.sessionKey === currentSessionKey
      ? revocationState
      : null

  const notifyThreadMutated = useCallback(() => {
    railRefreshRef.current?.()
  }, [])

  const notifyThreadAccessRevoked = useCallback((
    routePath: string,
    opts: { sessionKey: string | null; status?: number; message: string },
  ) => {
    railRevokeRowRef.current?.(routePath, opts.sessionKey)
  }, [])

  const handleInboxAccessRevoked = useCallback((opts: {
    sessionKey: string | null
    status?: number
    message: string
  }) => {
    const nextId = ++revocationSeqRef.current
    setRevocationState({
      id: nextId,
      sessionKey: opts.sessionKey,
      scope: 'workspace',
      status: opts.status,
      message: opts.message,
    })
  }, [])

  const handleInboxRecovered = useCallback((sessionKey: string | null) => {
    setRevocationState((prev) => (prev && prev.sessionKey === sessionKey ? null : prev))
  }, [])

  const contextValue = useMemo<SupportWorkspaceContextValue>(() => ({
    inDesktopWorkspace,
    isWideDesktop: inDesktopWorkspace && isWideDesktop,
    activeRoutePath,
    workspaceRevocation,
    notifyThreadMutated,
    notifyThreadAccessRevoked,
  }), [
    inDesktopWorkspace,
    isWideDesktop,
    activeRoutePath,
    workspaceRevocation,
    notifyThreadMutated,
    notifyThreadAccessRevoked,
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
