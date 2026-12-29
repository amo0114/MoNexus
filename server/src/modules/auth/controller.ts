import { Request, Response, NextFunction } from 'express'
import { extractRequestNetworkMetadata } from '../../lib/authNetworkMetadata.js'
import { refreshTokenCookieName, setRefreshTokenCookie, clearRefreshTokenCookie } from '../../lib/cookies.js'
import { HttpError, registrationFlowUpgraded, sessionChanged, unauthenticated } from '../../lib/httpError.js'
import { logger } from '../../lib/logger.js'
import * as authService from './service.js'
import * as registrationService from './registrationService.js'
import { issueHumanChallenge, registrationProtectionIsEnforced } from './authProtection.js'
import * as passwordService from './passwordService.js'
import * as emailVerificationService from './emailVerificationService.js'
import * as mfaService from './mfaService.js'
import * as sessionService from './sessionService.js'
import { publicChallengeDescriptor, type HumanVerificationAction } from './humanVerification.js'

function currentSessionId(req: Request) {
  if (typeof req.user?.sid !== 'string') throw unauthenticated('登录会话已失效，请重新登录')
  return req.user.sid
}

const PASSWORD_RESET_PROTECTION_ERRORS = new Set([
  'HUMAN_VERIFICATION_REQUIRED',
  'HUMAN_VERIFICATION_FAILED',
  'HUMAN_VERIFICATION_UNAVAILABLE',
  'ABUSE_PROTECTION_UNAVAILABLE',
])

function isPasswordResetProtectionError(error: unknown): error is HttpError {
  return error instanceof HttpError && PASSWORD_RESET_PROTECTION_ERRORS.has(error.code)
}

function presentedRefreshToken(req: Request): string | undefined {
  const value = req.cookies?.[refreshTokenCookieName]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

export async function register(_req: Request, _res: Response, next: NextFunction) {
  try {
    // REG-03 stays ahead of legacy retirement: closed registration still returns 403.
    await registrationService.assertRegistrationEnabled()
    next(registrationFlowUpgraded())
  } catch (err) {
    next(err)
  }
}

export async function registerStart(req: Request, res: Response, next: NextFunction) {
  try {
    const { email, inviteCode, turnstileToken, humanVerification } = req.body
    const result = await registrationService.startRegistration({
      email,
      inviteCode,
      ip: req.ip,
      proof: { humanVerification, turnstileToken },
    })
    res.status(202).json(result)
  } catch (err) {
    next(err)
  }
}

export async function registerInspect(req: Request, res: Response, next: NextFunction) {
  try {
    const result = await registrationService.inspectPendingRegistration({
      token: req.body.token,
      ip: req.ip,
    })
    res.set('Cache-Control', 'no-store')
    res.json(result)
  } catch (err) {
    next(err)
  }
}

export async function registerComplete(req: Request, res: Response, next: NextFunction) {
  try {
    const { token, password, nickname, inviteCode, agreements } = req.body
    const network = extractRequestNetworkMetadata(req)
    const result = await registrationService.completeRegistration({
      token,
      password,
      nickname,
      inviteCode,
      agreements,
      ip: req.ip,
      userAgent: req.headers['user-agent'],
      existingRefreshToken: presentedRefreshToken(req),
      network,
    })
    setRefreshTokenCookie(res, result.refreshToken, result.refreshTokenExpiresAt)
    res.status(201).json({ user: result.user, accessToken: result.accessToken })
  } catch (err) {
    next(err)
  }
}

export async function registrationStatus(_req: Request, res: Response, next: NextFunction) {
  try {
    const status = await registrationService.getPublicRegistrationStatus()
    // 开关是运营实时状态：任何中间缓存都会让访客看到已经作废的注册入口。
    res.set('Cache-Control', 'no-store')
    res.json(status)
  } catch (err) {
    next(err)
  }
}

export function loginVerification(_req: Request, res: Response) {
  res.set('Cache-Control', 'no-store').json({
    challenge: registrationProtectionIsEnforced() ? publicChallengeDescriptor('login') : null,
  })
}

export function forgotPasswordVerification(_req: Request, res: Response) {
  res.set('Cache-Control', 'no-store').json({
    challenge: registrationProtectionIsEnforced() ? publicChallengeDescriptor('forgot_password') : null,
  })
}

export async function humanChallenge(req: Request, res: Response, next: NextFunction) {
  res.set('Cache-Control', 'no-store')
  try {
    const challenge = await issueHumanChallenge(
      req.query.action as HumanVerificationAction,
      req.ip,
    )
    res.json(challenge)
  } catch (err) {
    next(err)
  }
}

export async function login(req: Request, res: Response, next: NextFunction) {
  try {
    const { email, password, humanVerification } = req.body
    const network = extractRequestNetworkMetadata(req)
    const result = await authService.loginUser(
      email, password,
      req.ip, req.headers['user-agent'], humanVerification,
      presentedRefreshToken(req),
      network,
    )
    if (result.kind === 'mfa_challenge') {
      // A password-authenticated administrator remains pre-authenticated
      // until MFA succeeds. In particular, never set the refresh cookie here.
      res.status(202).json({
        status: result.status,
        challengeId: result.challengeId,
        expiresAt: result.expiresAt.toISOString(),
      })
      return
    }
    if (result.kind === 'banned') {
      // Same status and message as before; the token only reaches /api/ban-appeal.
      res.status(400).json({
        ...(req.requestId ? { requestId: req.requestId } : {}),
        error: {
          code: 'ACCOUNT_BANNED',
          message: '账号已被封禁',
          details: {
            appealToken: result.appealToken,
            appealTokenExpiresAt: result.appealTokenExpiresAt?.toISOString() ?? null,
          },
        },
      })
      return
    }
    setRefreshTokenCookie(res, result.refreshToken, result.refreshTokenExpiresAt)
    res.json({ user: result.user, accessToken: result.accessToken })
  } catch (err) {
    next(err)
  }
}

export async function startMfaEnrollment(req: Request, res: Response, next: NextFunction) {
  try {
    const result = await mfaService.startAdminMfaEnrollment(req.body.challengeId)
    res.json({
      provisioningUri: result.provisioningUri,
      manualKey: result.manualKey,
      expiresAt: result.expiresAt.toISOString(),
    })
  } catch (err) {
    next(err)
  }
}

export async function confirmMfaEnrollment(req: Request, res: Response, next: NextFunction) {
  try {
    const result = await mfaService.confirmAdminMfaEnrollment({
      challengeId: req.body.challengeId,
      code: req.body.code,
      ip: req.ip,
      userAgent: req.headers['user-agent'],
      network: extractRequestNetworkMetadata(req),
    })
    setRefreshTokenCookie(res, result.refreshToken, result.refreshTokenExpiresAt)
    res.status(201).json({
      user: result.user,
      accessToken: result.accessToken,
      recoveryCodes: result.recoveryCodes,
    })
  } catch (err) {
    next(err)
  }
}

export async function verifyMfa(req: Request, res: Response, next: NextFunction) {
  try {
    const result = await mfaService.verifyAdminMfaLogin({
      challengeId: req.body.challengeId,
      method: req.body.method,
      code: req.body.code,
      ip: req.ip,
      userAgent: req.headers['user-agent'],
      existingRefreshToken: presentedRefreshToken(req),
      network: extractRequestNetworkMetadata(req),
    })
    setRefreshTokenCookie(res, result.refreshToken, result.refreshTokenExpiresAt)
    res.json({
      user: result.user,
      accessToken: result.accessToken,
      ...(result.recoveryCodeRemaining === undefined ? {} : { recoveryCodeRemaining: result.recoveryCodeRemaining }),
    })
  } catch (err) {
    next(err)
  }
}

export async function refresh(req: Request, res: Response, next: NextFunction) {
  try {
    const refreshToken = req.cookies?.[refreshTokenCookieName]
    if (!refreshToken) throw unauthenticated('Refresh Token 缺失')

    const result = await authService.refreshAccessToken(
      refreshToken,
      req.ip,
      req.headers['user-agent'],
      req.body?.expectedSessionId,
      extractRequestNetworkMetadata(req),
    )
    setRefreshTokenCookie(res, result.refreshToken, result.refreshTokenExpiresAt)
    res.json({ accessToken: result.accessToken })
  } catch (err) {
    next(err)
  }
}

export async function logout(req: Request, res: Response, next: NextFunction) {
  try {
    const refreshToken = req.cookies?.[refreshTokenCookieName]
    const expectedSessionId = req.body?.expectedSessionId
    if (typeof expectedSessionId !== 'string') {
      throw sessionChanged('请刷新页面后再退出登录')
    }
    if (refreshToken) {
      await authService.revokeRefreshToken(
        refreshToken,
        req.ip,
        req.headers['user-agent'],
        expectedSessionId,
        extractRequestNetworkMetadata(req),
      )
    }
    clearRefreshTokenCookie(res)
    res.json({ ok: true })
  } catch (err) {
    next(err)
  }
}

export async function me(req: Request, res: Response, next: NextFunction) {
  try {
    const profile = await authService.getUserProfile(req.user!.userId)
    res.json(profile)
  } catch (err) {
    next(err)
  }
}

export async function updateMe(req: Request, res: Response, next: NextFunction) {
  try {
    const profile = await authService.updateUserProfile(req.user!.userId, req.body)
    res.json(profile)
  } catch (err) {
    next(err)
  }
}

export async function sessions(req: Request, res: Response, next: NextFunction) {
  try {
    const items = await sessionService.listActiveSessions(req.user!.userId, currentSessionId(req))
    res.json({ items })
  } catch (err) {
    next(err)
  }
}

export async function revokeSession(req: Request, res: Response, next: NextFunction) {
  try {
    await sessionService.revokeOwnedNonCurrentSession({
      userId: req.user!.userId,
      currentSessionId: currentSessionId(req),
      targetSessionId: String(req.params.sessionId),
      metadata: {
        ip: req.ip,
        userAgent: req.headers['user-agent'],
        network: extractRequestNetworkMetadata(req),
      },
    })
    res.status(204).send()
  } catch (err) {
    next(err)
  }
}

export async function revokeOtherSessions(req: Request, res: Response, next: NextFunction) {
  try {
    const result = await sessionService.revokeOtherSessions({
      userId: req.user!.userId,
      currentSessionId: currentSessionId(req),
      metadata: {
        ip: req.ip,
        userAgent: req.headers['user-agent'],
        network: extractRequestNetworkMetadata(req),
      },
    })
    res.json(result)
  } catch (err) {
    next(err)
  }
}

// Always returns 200 with the same payload, whether or not the email
// exists. Hiding the result prevents account enumeration via this
// endpoint while still letting real users get a reset link.
export async function forgotPassword(req: Request, res: Response, next: NextFunction) {
  try {
    await passwordService.requestPasswordReset(req.body.email, req.ip, {
      humanVerification: req.body.humanVerification,
      turnstileToken: req.body.turnstileToken,
    })
  } catch (err) {
    if (isPasswordResetProtectionError(err)) {
      next(err)
      return
    }
    // This endpoint is intentionally indistinguishable for known/unknown
    // addresses, throttles, database errors, and SMTP failures. Security
    // dependency errors above are the exception: the client must be able to
    // distinguish a missing/failed challenge from an account-independent
    // operational failure and retry appropriately. Do not attach the caught
    // error: provider and SMTP details can include sensitive request context.
    logger.warn({ flow: 'password_reset', outcome: 'suppressed' }, 'password reset request suppressed')
  }
  res.json({ message: '如果该邮箱已注册，重置链接已发送' })
}

export async function resetPassword(req: Request, res: Response, next: NextFunction) {
  try {
    await passwordService.resetPasswordWithToken(req.body.token, req.body.password, {
      ip: req.ip,
      userAgent: req.headers['user-agent'],
      network: extractRequestNetworkMetadata(req),
    })
    res.json({ ok: true })
  } catch (err) {
    next(err)
  }
}

export async function changePassword(req: Request, res: Response, next: NextFunction) {
  try {
    const result = await passwordService.changePassword(
      req.user!.userId,
      req.body.currentPassword,
      req.body.newPassword,
      {
        ip: req.ip,
        userAgent: req.headers['user-agent'],
        network: extractRequestNetworkMetadata(req),
        currentSessionId: typeof req.user?.sid === 'string' ? req.user.sid : undefined,
        expectedSessionId: req.body.expectedSessionId,
        clearCookie: req.body.clearCookie,
        presentedRefreshToken: presentedRefreshToken(req),
      },
    )
    if (result.shouldClearCookie) {
      clearRefreshTokenCookie(res)
    }
    res.json({ message: '密码已修改，请重新登录' })
  } catch (err) {
    next(err)
  }
}

export async function sendVerification(req: Request, res: Response, next: NextFunction) {
  try {
    await emailVerificationService.sendEmailVerification(req.user!.userId, req.ip)
    res.json({ ok: true })
  } catch (err) {
    next(err)
  }
}

export async function verifyEmail(req: Request, res: Response, next: NextFunction) {
  try {
    await emailVerificationService.verifyEmailWithToken(req.user!.userId, req.body.token)
    res.json({ ok: true })
  } catch (err) {
    next(err)
  }
}

/**
 * Old emails can contain a query token, but accepting it here would let mail
 * scanners or a different browser verify an account anonymously. Deliberately
 * return a token-free terminal response and make no service/database call.
 */
export function legacyVerifyEmail(_req: Request, res: Response) {
  res.set('Cache-Control', 'no-store')
  res.status(410).json({
    error: {
      code: 'BAD_REQUEST',
      message: '验证链接已失效，请登录后重新发送验证邮件',
    },
  })
}
