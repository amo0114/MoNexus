import { isAccountBanned } from '../modules/accountGovernance/status.js'
import { isOperatingMerchant } from '../modules/merchantGovernance/accessPolicy.js'
import { authorizeAdminRoute } from '../modules/adminAuthorization/routesPolicy.js'
import { Request, Response, NextFunction } from 'express'
import jwt from 'jsonwebtoken'
import { config } from '../config/index.js'
import {
  emailVerificationRequired,
  forbidden,
  mfaRequired,
  sessionRevoked,
  unauthenticated,
} from '../lib/httpError.js'
import { prisma } from '../lib/prisma.js'
import { getSystemConfigValue } from '../lib/systemConfig.js'
import { recordActiveDay } from '../lib/activeDay.js'
import { legacyAdminSessionStartCutoff } from '../modules/auth/sessionPolicy.js'

export interface AuthPayload {
  userId: number
  role: string
  /** Stable refresh-token family ID for newly issued access tokens. */
  sid?: string
  /** Present only after an administrator completed an MFA factor. */
  mfaVerified?: boolean
  /** Invalidates prior administrator access tokens after MFA security changes. */
  mfaVersion?: number
  /** JWT standard `exp` claim (seconds since epoch) — used for SSE auth timers. */
  exp?: number
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthPayload
    }
  }
}

export function authenticate(req: Request, _res: Response, next: NextFunction) {
  const header = req.headers.authorization
  if (!header?.startsWith('Bearer ')) {
    next(unauthenticated('未登录'))
    return
  }

  try {
    const token = header.slice(7)
    const payload = jwt.verify(token, config.jwtSecret) as AuthPayload
    req.user = payload
    recordActiveDay(payload.userId)
    next()
  } catch (err) {
    // Same status/code either way (the client refresh path keys off 401),
    // but say what actually happened: only a genuinely expired token is
    // "expired"; tampered / malformed / wrong-key tokens are "invalid".
    if (err instanceof jwt.TokenExpiredError) {
      next(unauthenticated('Token 已过期，请重新登录'))
      return
    }
    next(unauthenticated('登录凭证无效，请重新登录'))
  }
}

/**
 * Populate req.user when a bearer token is supplied, while keeping endpoints
 * accessible to visitors without one. A malformed or expired supplied token
 * still receives the normal 401 response so the client can refresh it.
 */
export function authenticateIfPresent(req: Request, res: Response, next: NextFunction) {
  if (!req.headers.authorization) {
    next()
    return
  }
  authenticate(req, res, next)
}

/**
 * When a bearer token was accepted, require the current user to still be
 * active. Banned/missing accounts keep the original auth error instead of
 * silently falling through as a guest audience.
 */
export async function requireActiveUserIfPresent(req: Request, res: Response, next: NextFunction) {
  if (!req.user) {
    next()
    return
  }
  await requireActiveUser(req, res, next)
}

export function requireAdmin(req: Request, _res: Response, next: NextFunction) {
  if (!req.user || req.user.role !== 'admin') {
    next(forbidden('需要管理员权限'))
    return
  }
  next()
}

export type AdminMfaSessionState = 'allowed' | 'mfa_required' | 'session_revoked' | 'forbidden'

/**
 * Resolves the complete administrator MFA/session invariant once so routes
 * outside `/api/admin` can delegate instead of reinventing a weaker check.
 * It returns a state (rather than throwing) because the public announcements
 * endpoint must safely downgrade an invalid admin token to visitor audience.
 */
export async function getAdminMfaSessionState(payload: AuthPayload): Promise<AdminMfaSessionState> {
  if (payload.role !== 'admin') return 'forbidden'
  if (typeof payload.sid !== 'string' || payload.sid.length === 0) return 'session_revoked'
  const mfaVersion = payload.mfaVersion
  if (
    payload.mfaVerified !== true ||
    typeof mfaVersion !== 'number' ||
    !Number.isSafeInteger(mfaVersion) ||
    mfaVersion < 0
  ) {
    return 'mfa_required'
  }

  const user = await prisma.user.findUnique({
    where: { id: payload.userId },
    select: { role: true, status: true, mfaEnabled: true, mfaVersion: true },
  })
  if (!user) return 'session_revoked'
  if (await isAccountBanned(payload.userId)) return 'forbidden'
  if (user.role !== 'admin') return 'forbidden'
  if (!user.mfaEnabled || user.mfaVersion !== mfaVersion) return 'mfa_required'

  const now = new Date()
  const adminLegacyCutoff = legacyAdminSessionStartCutoff(now)
  const activeSession = await prisma.refreshToken.findFirst({
    where: {
      userId: payload.userId,
      sessionId: payload.sid,
      revoked: false,
      expiresAt: { gt: now },
      OR: [
        { absoluteExpiresAt: { gt: now } },
        { absoluteExpiresAt: null, sessionStartedAt: { gt: adminLegacyCutoff } },
      ],
    },
    select: { id: true },
  })
  return activeSession ? 'allowed' : 'session_revoked'
}

export async function requireAdminMfa(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) {
    next(unauthenticated('未登录'))
    return
  }

  try {
    const state = await getAdminMfaSessionState(req.user)
    if (state === 'allowed') {
      await authorizeAdminRoute(req)
      next()
      return
    }
    if (state === 'session_revoked') {
      next(sessionRevoked())
      return
    }
    if (state === 'mfa_required') {
      next(mfaRequired())
      return
    }
    next(forbidden('需要管理员权限'))
  } catch (err) {
    next(err)
  }
}

/**
 * Buyer and merchant file access must retain their current semantics, while
 * the special administrator evidence path gets the exact same MFA guard as
 * `/api/admin`. This must be placed before file-access controller work.
 */
export function requireMfaIfAdmin(req: Request, res: Response, next: NextFunction) {
  if (req.user?.role !== 'admin') {
    next()
    return
  }
  void requireAdminMfa(req, res, next)
}

export async function requireActiveUser(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) {
    next(unauthenticated('未登录'))
    return
  }

  try {
    // The legacy process-local status cache cannot observe bans or session
    // revocation on another replica. Authorization always reads current facts.
    const user = await prisma.user.findUnique({
      where: { id: req.user.userId },
      select: { id: true, role: true },
    })
    if (!user) {
      next(unauthenticated('未登录'))
      return
    }
    if (await isAccountBanned(user.id)) {
      next(forbidden('账号已被封禁'))
      return
    }
    if (req.user.sid) {
      const now = new Date()
      const live = await prisma.refreshToken.findFirst({
        where: {
          userId: user.id,
          sessionId: req.user.sid,
          revoked: false,
          expiresAt: { gt: now },
          OR: user.role === 'admin'
            ? [
                { absoluteExpiresAt: { gt: now } },
                { absoluteExpiresAt: null, sessionStartedAt: { gt: legacyAdminSessionStartCutoff(now) } },
              ]
            : [
                { absoluteExpiresAt: null },
                { absoluteExpiresAt: { gt: now } },
              ],
        },
        select: { id: true },
      })
      if (!live) {
        next(sessionRevoked())
        return
      }
    } else if (await prisma.accountBan.count({ where: { userId: user.id } })) {
      next(sessionRevoked())
      return
    }

    next()
  } catch (err) {
    next(err)
  }
}

/**
 * Gate the small set of value-bearing writes that are explicitly covered by
 * SPEC-RAP-001.  The flag and verification timestamp are deliberately read
 * from PostgreSQL for every request: neither a JWT claim nor a client-side
 * profile cache is an authorization source.
 *
 * Routes still place `requireActiveUser` before this middleware.  Rechecking
 * status here keeps the middleware safe when reused directly and, more
 * importantly, preserves the existing ban/not-found result before exposing
 * an email-verification state.
 */
export async function requireVerifiedEmail(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) {
    next(unauthenticated('未登录'))
    return
  }

  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user.userId },
      select: { status: true, emailVerified: true },
    })

    if (!user) {
      next(unauthenticated('未登录'))
      return
    }

    // Keep the established active-user/ban semantics ahead of the value gate.
    if (await isAccountBanned(req.user.userId)) {
      next(forbidden('账号已被封禁'))
      return
    }

    const gateEnabled = (await getSystemConfigValue('emailVerificationRequiredForValue')) === 1
    // Treat an absent value as unverified as well.  Prisma returns `null` for
    // this nullable column, but the nullish check keeps the authorization
    // decision fail-closed if a test double or future projection omits it.
    if (!gateEnabled || user.emailVerified != null) {
      next()
      return
    }

    next(emailVerificationRequired())
  } catch (err) {
    // Deliberately forward the original error so the global handler emits the
    // generic INTERNAL_SERVER_ERROR response without leaking DB details.
    next(err)
  }
}

/**
 * Unconditional email verification guard required by Owner decision #1 for
 * pre-sales customer service: ignores `emailVerificationRequiredForValue=0`,
 * checks account ban FIRST, and rejects unverified accounts with 403
 * `EMAIL_VERIFICATION_REQUIRED`.
 */
export async function requireVerifiedEmailStrict(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) {
    next(unauthenticated('未登录'))
    return
  }

  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user.userId },
      select: { status: true, emailVerified: true },
    })

    if (!user) {
      next(unauthenticated('未登录'))
      return
    }

    // Preserve ban precedence before exposing email verification state.
    if (await isAccountBanned(req.user.userId)) {
      next(forbidden('账号已被封禁'))
      return
    }

    if (user.emailVerified != null) {
      next()
      return
    }

    next(emailVerificationRequired('请先完成邮箱验证后再发起售前咨询'))
  } catch (err) {
    next(err)
  }
}

export async function requireMerchant(req: Request, _res: Response, next: NextFunction) {
  if (!req.user || req.user.role !== 'merchant') {
    next(forbidden('需要商家权限'))
    return
  }

  try {
    const merchant = await prisma.merchant.findUnique({
      where: { userId: req.user.userId },
      select: { status: true },
    })

    if (!isOperatingMerchant(req.user.role, merchant?.status ?? null)) {
      next(forbidden('需要已激活商家权限'))
      return
    }

    next()
  } catch (err) {
    next(err)
  }
}
