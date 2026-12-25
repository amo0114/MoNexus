import { createContext, useContext } from 'react'

export interface WorkspaceAccessRevocation {
  id: number
  sessionKey: string | null
  scope: 'workspace' | 'thread'
  routePath?: string | null
  status?: number
  message: string
}

export interface SupportWorkspaceContextValue {
  /** True when mounted inside the desktop multi-column SupportWorkspaceLayout (`>=1024px`). */
  inDesktopWorkspace: boolean
  /** True at `>=1280px` (3-column: fixed right context rail visible); false at `1024–1279px` (2-column + collapsible drawer). */
  isWideDesktop: boolean
  /** Normalized route path of the currently opened conversation/ticket, or null on bare `/support`. */
  activeRoutePath: string | null
  /** Latest workspace-level access revocation (e.g. inbox returned 401/403/404) scoped by sessionKey. */
  workspaceRevocation: WorkspaceAccessRevocation | null
  /** Triggers a single-flight background refresh of the mounted left inbox rail after thread read/reply/status changes. */
  notifyThreadMutated: () => void
  /** Synchronously evicts a revoked thread row from the left inbox rail and reconciles unread/inbox state (P1-02). */
  notifyThreadAccessRevoked: (
    routePath: string,
    opts: { sessionKey: string | null; status?: number; message: string },
  ) => void
}

const DEFAULT_WORKSPACE_CONTEXT: SupportWorkspaceContextValue = {
  inDesktopWorkspace: false,
  isWideDesktop: false,
  activeRoutePath: null,
  workspaceRevocation: null,
  notifyThreadMutated: () => {},
  notifyThreadAccessRevoked: () => {},
}

export const SupportWorkspaceContext = createContext<SupportWorkspaceContextValue>(DEFAULT_WORKSPACE_CONTEXT)

export function useSupportWorkspace(): SupportWorkspaceContextValue {
  return useContext(SupportWorkspaceContext)
}
