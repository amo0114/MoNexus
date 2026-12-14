import { create } from 'zustand'
import { createJSONStorage, persist, type StateStorage } from 'zustand/middleware'
import { AuthUser } from '../types/merchant'
import {
  readAccessTokenIdentity,
  readPersistedAuthIdentity,
  getAuthSessionContext,
  matchesAuthSessionContext,
  type AuthSessionContext,
} from '../auth/sessionContext'
import {
  clearPendingAuthSessionCommit,
  isPendingAuthSessionCommitCurrent,
  readPendingAuthSessionCommit,
  type PendingAuthSessionCommit,
} from '../auth/pendingAuthSession'
import {
  capturePendingAuthRefreshForReplacement,
  clearPendingAuthRefreshForReplacedIdentity,
} from '../auth/pendingAuthRefresh'

interface AuthState {
  user: AuthUser | null
  accessToken: string | null
  sessionId: string | null
  lastCompletedRefreshAttemptId: string | null
  isLoggedIn: boolean
  authEpoch: number
  setUser: (user: AuthUser, context: AuthSessionContext) => boolean
  setAccessTokenForSession: (
    access: string,
    context: AuthSessionContext,
    refreshAttemptId?: string | null,
  ) => boolean
  syncAccessTokenFromStorage: (
    access: string,
    context: AuthSessionContext,
    refreshAttemptId?: string | null,
  ) => boolean
  beginIdentityTransition: () => number
  beginUnpersistedIdentityTransition: () => number
  login: (
    user: AuthUser,
    access: string,
    expectedAuthEpoch: number,
    commitProof: PendingAuthSessionCommit,
  ) => boolean
  logout: (context?: AuthSessionContext) => void
  invalidateLocalSessionFromAnotherTab: () => number
  updatePoints: (
    points: number,
    context: AuthSessionContext,
    buckets?: {
      generalPoints?: number
      checkinPoints?: number
      expiringSoonCheckinPoints?: number
      nextCheckinExpiresAt?: string | null
      checkinDeductMaxBps?: number
    },
  ) => boolean
}

let remotePersistenceFence = false
let allowIdentityReplacementPersistence = false
let allowRefreshTokenCommitPersistence = false
let isProfileOnlyPersistence = false
let suppressStorageWrite = false
let lastStorageWriteSucceeded = true

type PersistedAuthEnvelope = {
  state?: {
    user?: AuthUser | null
    accessToken?: string | null
    sessionId?: string | null
    lastCompletedRefreshAttemptId?: string | null
    isLoggedIn?: boolean
  }
  version?: number
}

function mergePreservingNewerRefreshToken(name: string, nextRawValue: string): string | null {
  try {
    const existingRawValue = localStorage.getItem(name)
    if (isProfileOnlyPersistence) {
      // Profile/points updates from an old tab must NEVER resurrect a logged-out,
      // cleared, corrupted, or different persisted identity.
      if (!existingRawValue) return null
    }
    if (!existingRawValue) return nextRawValue

    const existingIdentity = readPersistedAuthIdentity(existingRawValue)
    const nextIdentity = readPersistedAuthIdentity(nextRawValue)
    if (isProfileOnlyPersistence && (!existingIdentity || !nextIdentity)) {
      return null
    }
    if (!existingIdentity || !nextIdentity) return nextRawValue

    // Never let an ordinary stale-tab write clobber a different persisted login.
    if (
      existingIdentity.userId !== nextIdentity.userId
      || existingIdentity.sessionId !== nextIdentity.sessionId
    ) {
      return null
    }

    const existingParsed = JSON.parse(existingRawValue) as PersistedAuthEnvelope
    const nextParsed = JSON.parse(nextRawValue) as PersistedAuthEnvelope
    const existingToken = typeof existingParsed.state?.accessToken === 'string'
      ? existingParsed.state.accessToken
      : null
    const existingAttemptId = typeof existingParsed.state?.lastCompletedRefreshAttemptId === 'string'
      && existingParsed.state.lastCompletedRefreshAttemptId.length > 0
      ? existingParsed.state.lastCompletedRefreshAttemptId
      : null
    const nextAttemptId = typeof nextParsed.state?.lastCompletedRefreshAttemptId === 'string'
      && nextParsed.state.lastCompletedRefreshAttemptId.length > 0
      ? nextParsed.state.lastCompletedRefreshAttemptId
      : null

    const shouldPreserveExistingToken = existingToken !== null && (
      isProfileOnlyPersistence
      || (existingAttemptId !== null && nextAttemptId !== existingAttemptId)
    )
    if (!shouldPreserveExistingToken || !nextParsed.state) {
      return nextRawValue
    }

    return JSON.stringify({
      ...nextParsed,
      state: {
        ...nextParsed.state,
        accessToken: existingToken,
        lastCompletedRefreshAttemptId: existingAttemptId,
      },
    })
  } catch {
    return isProfileOnlyPersistence ? null : nextRawValue
  }
}

const authStorage: StateStorage = {
  getItem: (name) => localStorage.getItem(name),
  setItem: (name, value) => {
    if (suppressStorageWrite) return
    if (remotePersistenceFence && !allowIdentityReplacementPersistence) return

    let valueToPersist = value
    if (!allowIdentityReplacementPersistence && !allowRefreshTokenCommitPersistence) {
      const merged = mergePreservingNewerRefreshToken(name, value)
      if (merged === null) return
      valueToPersist = merged
    }

    lastStorageWriteSucceeded = false
    try {
      localStorage.setItem(name, valueToPersist)
      lastStorageWriteSucceeded = true
    } catch {
      lastStorageWriteSucceeded = false
      // Persistence read-back in login() and authRefresh detects failed commits
      // so callers preserve coordination guards instead of reporting false success.
    }
  },
  removeItem: (name) => localStorage.removeItem(name),
}

function verifyPersistedLoginCommit(
  userId: number,
  sessionId: string,
  accessToken: string,
): boolean {
  if (!lastStorageWriteSucceeded) return false
  try {
    const raw = localStorage.getItem('monexus-auth')
    if (!raw) return false
    const persistedIdentity = readPersistedAuthIdentity(raw)
    if (!persistedIdentity || persistedIdentity.userId !== userId || persistedIdentity.sessionId !== sessionId) {
      return false
    }
    const parsed = JSON.parse(raw) as PersistedAuthEnvelope
    return parsed.state?.accessToken === accessToken && parsed.state?.isLoggedIn === true
  } catch {
    return false
  }
}

function getSessionIdForUser(accessToken: string, userId: number): string | null {
  const identity = readAccessTokenIdentity(accessToken)
  return identity?.userId === userId ? identity.sessionId : null
}

function clearLocalAuthState(state: AuthState) {
  return {
    user: null,
    accessToken: null,
    sessionId: null,
    lastCompletedRefreshAttemptId: null,
    isLoggedIn: false,
    authEpoch: state.authEpoch + 1,
  }
}

/**
 * 身份作用域缓存的清理钩子（SPEC-CATALOG-VIS-001 §3.5）。
 *
 * 身份切换（登录前重置、退出、跨标签失效）时，所有按身份返回不同内容的缓存
 * （店铺页缓存、分类 registry 模块缓存与 appStore 快照、签到快照等）都必须同步作废。
 * 各缓存模块在自己初始化时注册清理函数，authStore 不反向 import 它们：
 * 反向依赖会形成模块初始化环，且每新增一种缓存都要回来改这里。
 *
 * 为什么不放在 authStore.subscribe 回调里：回调里做额外工作会打乱登录/换账号
 * 那一步的渲染时序，已实测破坏 notification-realtime 的 AC-RT-020（SSE 迟迟不
 * ready）。切换入口是显式动作，在其中同步清理不影响时序。
 */
const identityScopedCleanups = new Set<() => void>()

export function registerIdentityScopedMetadataCleanup(cleanup: () => void): void {
  identityScopedCleanups.add(cleanup)
}

function invalidateIdentityScopedMetadata(): void {
  for (const cleanup of identityScopedCleanups) cleanup()
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set, get) => ({
      user: null,
      accessToken: null,
      sessionId: null,
      lastCompletedRefreshAttemptId: null,
      isLoggedIn: false,
      authEpoch: 0,

      setUser: (user, context) => {
        const currentState = get()
        if (
          user.id !== context.userId
          || !matchesAuthSessionContext(context, getAuthSessionContext(currentState))
        ) {
          return false
        }

        isProfileOnlyPersistence = true
        try {
          set({ user })
        } finally {
          isProfileOnlyPersistence = false
        }
        return true
      },

      setAccessTokenForSession: (access, context, refreshAttemptId) => {
        const currentState = get()
        const identity = readAccessTokenIdentity(access)
        if (
          !matchesAuthSessionContext(context, getAuthSessionContext(currentState))
          || identity?.userId !== context.userId
          || identity.sessionId !== context.sessionId
        ) return false

        allowRefreshTokenCommitPersistence = true
        try {
          set({
            accessToken: access,
            sessionId: identity.sessionId,
            ...(refreshAttemptId !== undefined
              ? { lastCompletedRefreshAttemptId: refreshAttemptId }
              : {}),
          })
        } finally {
          allowRefreshTokenCommitPersistence = false
        }
        return true
      },

      syncAccessTokenFromStorage: (access, context, refreshAttemptId) => {
        const currentState = get()
        const identity = readAccessTokenIdentity(access)
        if (
          !matchesAuthSessionContext(context, getAuthSessionContext(currentState))
          || identity?.userId !== context.userId
          || identity.sessionId !== context.sessionId
        ) return false

        suppressStorageWrite = true
        try {
          set({
            accessToken: access,
            sessionId: identity.sessionId,
            ...(refreshAttemptId !== undefined
              ? { lastCompletedRefreshAttemptId: refreshAttemptId }
              : {}),
          })
        } finally {
          suppressStorageWrite = false
        }
        return true
      },

      beginIdentityTransition: () => {
        let nextAuthEpoch = 0
        set((state) => {
          const clearedState = clearLocalAuthState(state)
          nextAuthEpoch = clearedState.authEpoch
          return clearedState
        })
        invalidateIdentityScopedMetadata()
        return nextAuthEpoch
      },

      beginUnpersistedIdentityTransition: () => {
        invalidateIdentityScopedMetadata()
        remotePersistenceFence = true
        set((state) => clearLocalAuthState(state))
        return get().authEpoch
      },

      login: (user, access, expectedAuthEpoch, commitProof) => {
        const currentState = get()
        if (currentState.authEpoch !== expectedAuthEpoch) return false

        const sessionId = getSessionIdForUser(access, user.id)
        if (
          !sessionId
          || !isPendingAuthSessionCommitCurrent(commitProof, access)
          || commitProof.userId !== user.id
          || commitProof.sessionId !== sessionId
        ) return false

        const replacementIdentity = { userId: user.id, sessionId }
        const capturedOldRefresh = capturePendingAuthRefreshForReplacement(replacementIdentity)

        allowIdentityReplacementPersistence = true
        try {
          set({
            user,
            accessToken: access,
            sessionId,
            lastCompletedRefreshAttemptId: null,
            isLoggedIn: true,
            authEpoch: expectedAuthEpoch,
          })
        } finally {
          allowIdentityReplacementPersistence = false
        }

        if (!verifyPersistedLoginCommit(user.id, sessionId, access)) {
          // Storage write or read-back failed: roll back in-memory state cleanly
          // without modifying shared storage or clearing coordination guards.
          suppressStorageWrite = true
          try {
            set({
              user: currentState.user,
              accessToken: currentState.accessToken,
              sessionId: currentState.sessionId,
              lastCompletedRefreshAttemptId: currentState.lastCompletedRefreshAttemptId,
              isLoggedIn: currentState.isLoggedIn,
              authEpoch: currentState.authEpoch,
            })
          } finally {
            suppressStorageWrite = false
          }
          return false
        }

        clearPendingAuthSessionCommit(commitProof)
        clearPendingAuthRefreshForReplacedIdentity(replacementIdentity, {
          capturedAttempt: capturedOldRefresh,
          verifiedPersistedReplacement: true,
        })
        remotePersistenceFence = false
        return true
      },

      logout: (context) => {
        const currentState = get()
        if (context && !matchesAuthSessionContext(context, getAuthSessionContext(currentState))) return
        const pendingAuthSession = readPendingAuthSessionCommit()
        const currentSession = getAuthSessionContext(currentState)
        if (
          pendingAuthSession
          && (
            currentSession?.userId !== pendingAuthSession.userId
            || currentSession.sessionId !== pendingAuthSession.sessionId
          )
        ) {
          get().invalidateLocalSessionFromAnotherTab()
          return
        }
        let persistedIdentity: ReturnType<typeof readPersistedAuthIdentity> = null
        try {
          persistedIdentity = readPersistedAuthIdentity(localStorage.getItem('monexus-auth'))
        } catch {
          // The in-memory session still needs to be cleared if storage is blocked.
        }
        const currentTokenIdentity = readAccessTokenIdentity(currentState.accessToken)
        const persistedStateBelongsToDifferentSession = persistedIdentity !== null
          && (
            persistedIdentity.userId !== currentState.user?.id
            || persistedIdentity.sessionId !== currentTokenIdentity?.sessionId
          )

        if (persistedStateBelongsToDifferentSession) {
          get().invalidateLocalSessionFromAnotherTab()
          return
        }

        invalidateIdentityScopedMetadata()
        set((state) => clearLocalAuthState(state))
      },

      invalidateLocalSessionFromAnotherTab: () => get().beginUnpersistedIdentityTransition(),

      updatePoints: (points, context, buckets) => {
        const currentState = get()
        if (!matchesAuthSessionContext(context, getAuthSessionContext(currentState))) return false

        isProfileOnlyPersistence = true
        try {
          set((state) => ({
            user: state.user
              ? {
                  ...state.user,
                  points,
                  ...(buckets?.generalPoints !== undefined ? { generalPoints: buckets.generalPoints } : {}),
                  ...(buckets?.checkinPoints !== undefined ? { checkinPoints: buckets.checkinPoints } : {}),
                  ...(buckets?.expiringSoonCheckinPoints !== undefined
                    ? { expiringSoonCheckinPoints: buckets.expiringSoonCheckinPoints }
                    : {}),
                  ...(buckets?.nextCheckinExpiresAt !== undefined
                    ? { nextCheckinExpiresAt: buckets.nextCheckinExpiresAt }
                    : {}),
                  ...(buckets?.checkinDeductMaxBps !== undefined
                    ? { checkinDeductMaxBps: buckets.checkinDeductMaxBps }
                    : {}),
                }
              : null,
          }))
        } finally {
          isProfileOnlyPersistence = false
        }
        return true
      },
    }),
    {
      name: 'monexus-auth',
      storage: createJSONStorage(() => authStorage),
      partialize: (state) => ({
        user: state.user,
        isLoggedIn: state.isLoggedIn,
        accessToken: state.accessToken,
        sessionId: state.sessionId,
        lastCompletedRefreshAttemptId: state.lastCompletedRefreshAttemptId,
      }),
    }
  )
)
