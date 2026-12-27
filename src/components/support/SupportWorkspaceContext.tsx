import { createContext, useContext } from 'react'
import type { UnifiedInboxItem } from '../../types/support'
import type { ThreadPreviewOverlay, ThreadPreviewProjectionUpdate } from './threadPreviewOverlay'

export interface WorkspaceAccessRevocation {
  id: number
  sessionKey: string | null
  scope: 'workspace' | 'thread'
  routePath?: string | null
  status?: number
  message: string
}

/**
 * Watermark emitted by the left inbox rail whenever a valid, non-revoked server snapshot
 * observes the currently active thread row, allowing the detail pane to pull incremental
 * updates immediately when list updates arrive first (never loops on `unreadCount`).
 */
export interface ActiveRowWatermark {
  sessionKey: string | null
  routePath: string
  lastMessageId: number | null
  lastVisibleActivityAt: string
  status: string
  receptionStatus: string
  readByCounterparty: boolean | null
  snapshotStartSeq: number
}

export type BuyerPreviewOverlay = ThreadPreviewOverlay<NonNullable<UnifiedInboxItem['lastMessage']>>
export type BuyerPreviewProjectionUpdate = ThreadPreviewProjectionUpdate<NonNullable<UnifiedInboxItem['lastMessage']>>

/**
 * Compares two workspace thread route paths after stripping trailing slashes and
 * URL-decoding so `/support/TK-1` and `/support/TK-1/` or encoded segments match reliably.
 */
export function matchesWorkspaceRoutePath(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  if (!a || !b) return false
  const na = a.length > 1 ? a.replace(/\/+$/, '') : a
  const nb = b.length > 1 ? b.replace(/\/+$/, '') : b
  if (na === nb) return true
  try {
    return decodeURIComponent(na) === decodeURIComponent(nb)
  } catch {
    return false
  }
}

export function normalizeWorkspaceRouteKey(routePath: string): string {
  const trimmed = routePath.length > 1 ? routePath.replace(/\/+$/, '') : routePath
  try {
    return decodeURIComponent(trimmed)
  } catch {
    return trimmed
  }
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
  /** Monotonic counter incremented ONLY when a previously active workspace revocation explicitly recovers in the same session. */
  inboxRecoverySeq: number
  /** Latest verified list-row watermark matching `activeRoutePath` (list -> detail immediate sync bridge). */
  activeRowWatermark: ActiveRowWatermark | null
  /** Display-only per-route preview overlays published by detail panes (detail -> list single-source projection). */
  previewOverlays: Readonly<Record<string, BuyerPreviewOverlay>>
  /** Allocates a strictly monotonic sequence shared between inbox snapshots and detail/mutation commits. */
  allocateSyncSeq: () => number
  /** Publishes an observed server list watermark for the currently active thread row. */
  notifyActiveRowObserved: (watermark: ActiveRowWatermark) => void
  /** Publishes a display-only 3-domain preview projection for `routePath` (never mutates inbox items/cursors). */
  publishThreadProjection: (
    routePath: string,
    sessionKey: string | null,
    update: BuyerPreviewProjectionUpdate,
  ) => void
  /** Clears any display-only preview overlay for `routePath`. */
  clearThreadProjection: (routePath: string, sessionKey: string | null) => void
  /** Synchronous session-scoped check for active workspace-level revocation (blocks same-tick/in-flight detail commits & `/read`). */
  isWorkspaceRevokedForSession: (sessionKey: string | null) => boolean
  /** Triggers a single-flight background refresh of the mounted left inbox rail after thread read/reply/status changes. */
  notifyThreadMutated: () => void
  /** Persists routePath in workspace-level session revocation registry and synchronously evicts the row from any mounted rail (P1-02 / P1-R2-02). */
  notifyThreadAccessRevoked: (
    routePath: string,
    opts: { sessionKey: string | null; status?: number; message: string },
  ) => void
  /** Clears a previously revoked routePath ONLY after an explicit successful detail response in the same session. */
  notifyThreadAuthorized: (routePath: string, sessionKey: string | null) => void
  /** Synchronous check whether a thread routePath is currently revoked for the given auth session (survives rail unmount across breakpoints). */
  isRoutePathRevoked: (routePath: string, sessionKey: string | null) => boolean
  /** Notifies workspace layout when `/api/support/inbox` returns 401/403/404. */
  notifyInboxAccessRevoked: (opts: { sessionKey: string | null; status?: number; message: string }) => void
  /** Clears active workspace revocation after `/api/support/inbox` subsequently loads cleanly in the same session. */
  notifyInboxRecovered: (sessionKey: string | null) => void
  /** Triggers foreground reload of the mounted workspace inbox rail to verify recovery after a workspace revocation. */
  retryWorkspaceInbox: () => void
}

let fallbackSyncSeq = 0
const EMPTY_OVERLAYS: Readonly<Record<string, BuyerPreviewOverlay>> = {}

const DEFAULT_WORKSPACE_CONTEXT: SupportWorkspaceContextValue = {
  inDesktopWorkspace: false,
  isWideDesktop: false,
  activeRoutePath: null,
  workspaceRevocation: null,
  inboxRecoverySeq: 0,
  activeRowWatermark: null,
  previewOverlays: EMPTY_OVERLAYS,
  allocateSyncSeq: () => ++fallbackSyncSeq,
  notifyActiveRowObserved: () => {},
  publishThreadProjection: () => {},
  clearThreadProjection: () => {},
  isWorkspaceRevokedForSession: () => false,
  notifyThreadMutated: () => {},
  notifyThreadAccessRevoked: () => {},
  notifyThreadAuthorized: () => {},
  isRoutePathRevoked: () => false,
  notifyInboxAccessRevoked: () => {},
  notifyInboxRecovered: () => {},
  retryWorkspaceInbox: () => {},
}

export const SupportWorkspaceContext = createContext<SupportWorkspaceContextValue>(DEFAULT_WORKSPACE_CONTEXT)

export function useSupportWorkspace(): SupportWorkspaceContextValue {
  return useContext(SupportWorkspaceContext)
}
