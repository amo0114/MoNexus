import { Prisma } from '@prisma/client'
import bcrypt from 'bcryptjs'
import { config } from '../../config/index.js'
import type { NetworkRequestMetadata } from '../../lib/authNetworkMetadata.js'
import { clearPresenceForRevokedSessions } from '../../lib/csPresenceSync.js'
import { generateDefaultNickname, normalizeUserNickname } from '../../lib/defaultNickname.js'
import { maskEmailAddress } from '../../lib/emailMask.js'
import {
  badRequest,
  HttpError,
  notFound,
  registrationDisabled,
  registrationMailerUnavailable,
} from '../../lib/httpError.js'
import { normalizeInviteCode } from '../../lib/inviteCode.js'
import { passwordPolicyIssue } from '../../lib/passwordPolicy.js'
import { prisma } from '../../lib/prisma.js'
import { getRefreshTokenMaxAgeMs, getSystemConfigValue } from '../../lib/systemConfig.js'
import { isAccountBanned } from '../accountGovernance/status.js'
import { claimInviteCodeForRegistration } from '../invite/service.js'
import { getLegalRequirement, recordUserConsents, resolveConsentEvidence } from '../legal/service.js'
import { ensureAccountInTx } from '../wallet/index.js'
import { recordAbuseEvent } from './abuseEvents.js'
import {
  consumeRegistrationAttempt,
  consumeRegistrationCompleteIp,
  consumeRegistrationCompleteToken,
  consumeRegistrationInspect,
  consumeRegistrationProviderPreflight,
} from './abusePolicy.js'
import {
  consumeAbuseBucket,
  enforceHumanVerification,
  registrationProtectionIsEnforced,
} from './authProtection.js'
import {
  hashAuthToken,
  normalizeEmailAddress,
  PASSWORD_BCRYPT_ROUNDS,
} from './credentialPrimitives.js'
import {
  createClaimedReferralGrowthReward,
  createRegistrationGrowthReward,
  holdGrowthRewardsAfterEmailVerification,
} from './growthRewards.js'
import { publicChallengeDescriptor, type HumanVerificationRequest } from './humanVerification.js'
import {
  isRegistrationMailReady,
  lockRegistrationEmail,
  notifyRegistrationMailWorker,
} from './registrationLock.js'
import {
  buildAuthUser,
  createStoredRefreshToken,
  generateAccessToken,
  hashRefreshToken,
} from './sessionIssuance.js'
import {
  lockUserRefreshSessionMutations,
  revokeSameUserRefreshCookieSessionInTx,
} from './sessionService.js'

const INVALID_PENDING_LINK_MESSAGE = '注册确认链接无效或已过期'

/**
 * REG-01 / C2：开关判定的唯一定义。fail-closed——只有恰好为 1 才算开启，
 * 被手工写坏的值（例如 2）一律按关闭处理；缺记录时 `getSystemConfigValue`
 * 回落默认 1，保证升级站点默认仍开放注册。
 *
 * 刻意不缓存：REG-05 要求"改开关成功之后开始处理的请求必须读到新值"，
 * 一次主键读换取即时性。
 */
export async function isRegistrationEnabled(): Promise<boolean> {
  return (await getSystemConfigValue('registrationEnabled')) === 1
}

/**
 * REG-03/REG-04 的强制边界。放在 service 而不是 controller/路由，是为了让
 * 未来的 CLI、内部调用共享同一道门；删路由式的"关闭"做不到这点，也留不下
 * 运营审计记录。
 */
export async function assertRegistrationEnabled() {
  if (!(await isRegistrationEnabled())) throw registrationDisabled()
}

async function enforceRegistrationProtection(input: {
  email: string
  ip?: string
  proof?: HumanVerificationRequest | string
}) {
  if (!registrationProtectionIsEnforced()) return

  // First side effect after the registration gate: stop provider floods before
  // verifying challenges or enqueueing PendingRegistration work.
  await consumeAbuseBucket(
    () => consumeRegistrationProviderPreflight(input.ip ?? ''),
    'registration-preflight',
  )

  await enforceHumanVerification({
    proof: input.proof,
    ip: input.ip,
    action: 'register',
  })

  // Consume shared IP + email (1/60s cooldown + 2/24h) buckets identically for
  // new, existing, and banned emails before any account lookup or DB write.
  await consumeAbuseBucket(
    () => consumeRegistrationAttempt({
      ip: input.ip ?? '',
      email: input.email,
    }),
    'registration',
  )
}

function humanVerificationIsConfigured() {
  if (!config.redisEnabled || !config.redisRequired || !config.abuseHashKey) return false
  if (config.humanVerificationProvider === 'altcha') return Boolean(config.altcha.hmacKey)
  if (config.humanVerificationProvider === 'turnstile') {
    return Boolean(
      config.turnstile.siteKey
      && config.turnstile.secretKey
      && config.turnstile.allowedHostnames.length > 0,
    )
  }
  return false
}

/**
 * SPEC-INVITE-001 IV-08：invite-only 开关，读法与 registrationEnabled 同款
 * fail-closed（恰为 1 才算开启）且刻意不缓存。
 */
export async function isInviteOnlyRegistration(): Promise<boolean> {
  return (await getSystemConfigValue('registrationInviteOnly')) === 1
}

/**
 * Public status intentionally reports only a safe browser challenge
 * descriptor and coarse availability booleans. Operational mail decryption
 * errors collapse safely into `registrationAvailable: false` without exposing
 * internal diagnostics, while still emitting the browser challenge descriptor.
 */
export async function getPublicRegistrationStatus() {
  const [registrationEnabled, inviteRequired, mailReady] = await Promise.all([
    isRegistrationEnabled(),
    isInviteOnlyRegistration(),
    isRegistrationMailReady(),
  ])

  // SPEC-LEGAL-001：注册勾选项的协议要求（页面关闭 = null，前端隐藏勾选区）。
  const legalRequirement = getLegalRequirement('registration')

  if (!registrationProtectionIsEnforced()) {
    return {
      registrationEnabled,
      registrationAvailable: registrationEnabled && mailReady,
      inviteRequired,
      challenge: null,
      legalRequirement,
    }
  }

  if (!humanVerificationIsConfigured()) {
    return {
      registrationEnabled,
      registrationAvailable: false,
      inviteRequired,
      challenge: null,
      legalRequirement,
    }
  }

  return {
    registrationEnabled,
    registrationAvailable: registrationEnabled && mailReady,
    inviteRequired,
    challenge: publicChallengeDescriptor('register'),
    legalRequirement,
  }
}

export interface StartRegistrationInput {
  email: string
  inviteCode?: string
  ip?: string
  proof?: HumanVerificationRequest | string
}

/**
 * Phase 1 of two-phase email-proof registration (`POST /api/auth/register/start`).
 * Executes an identical code path for new, existing, and banned emails with
 * zero User lookup, zero InviteCode DB lookup, and zero synchronous SMTP wait
 * so status code, body, headers, and latency reveal nothing about account
 * existence.
 */
export async function startRegistration(input: StartRegistrationInput) {
  await assertRegistrationEnabled()

  const normalizedEmail = normalizeEmailAddress(input.email)
  const hasInviteCodeInput = typeof input.inviteCode === 'string' && input.inviteCode.trim() !== ''
  const normalizedInvite = hasInviteCodeInput ? normalizeInviteCode(input.inviteCode) : null
  if (hasInviteCodeInput && normalizedInvite === null) {
    throw badRequest('邀请码格式不正确')
  }

  await enforceRegistrationProtection({
    email: normalizedEmail,
    ip: input.ip,
    proof: input.proof,
  })

  // SPEC-INVITE-001 IV-08: invite-only presence check runs after abuse
  // protection and performs zero DB lookup on the InviteCode row itself.
  if (!normalizedInvite && (await isInviteOnlyRegistration())) {
    throw badRequest('当前仅限邀请注册')
  }

  // Fail closed when transactional mail cannot be delivered (e.g. production
  // without configured SMTP or broken encrypted runtime mail credentials).
  if (!(await isRegistrationMailReady())) {
    throw registrationMailerUnavailable()
  }

  const now = new Date()
  const expiresAt = new Date(now.getTime() + config.pendingRegistrationTokenMaxAgeMs)
  await prisma.pendingRegistration.create({
    data: {
      email: normalizedEmail,
      inviteCode: normalizedInvite,
      deliveryStatus: 'pending',
      nextAttemptAt: now,
      expiresAt,
    },
  })

  await notifyRegistrationMailWorker()

  return {
    status: 'verification_required' as const,
    message: '注册请求已受理。如果该邮箱可用，请留意查收邮件并在 30 分钟内完成注册。',
  }
}

export interface InspectPendingRegistrationInput {
  token: string
  ip?: string
}

export async function inspectPendingRegistration(input: InspectPendingRegistrationInput) {
  await assertRegistrationEnabled()

  const rawToken = typeof input.token === 'string' ? input.token.trim() : ''
  if (!rawToken || rawToken.length > 4_096) {
    throw badRequest(INVALID_PENDING_LINK_MESSAGE)
  }
  const tokenHash = hashAuthToken(rawToken)

  if (registrationProtectionIsEnforced()) {
    await consumeAbuseBucket(
      () => consumeRegistrationInspect({ ip: input.ip ?? '', tokenHash }),
      'registration-inspect',
    )
  }

  const now = new Date()
  const pending = await prisma.pendingRegistration.findUnique({
    where: { tokenHash },
    select: {
      email: true,
      inviteCode: true,
      active: true,
      consumedAt: true,
      expiresAt: true,
    },
  })
  if (!pending || !pending.active || pending.consumedAt !== null || pending.expiresAt <= now) {
    throw badRequest(INVALID_PENDING_LINK_MESSAGE)
  }

  const existingUser = await prisma.user.findUnique({
    where: { email: pending.email },
    select: { id: true },
  })
  if (existingUser) {
    throw badRequest(INVALID_PENDING_LINK_MESSAGE)
  }

  return {
    maskedEmail: maskEmailAddress(pending.email),
    hasInviteCode: Boolean(pending.inviteCode),
    expiresAt: pending.expiresAt.toISOString(),
  }
}

export interface CompleteRegistrationInput {
  token: string
  password: string
  nickname?: string
  /**
   * `undefined`: keep invite code carried from phase 1;
   * `null`: explicitly clear any pre-filled invite code;
   * `string`: replace with the supplied 8-char invite code.
   */
  inviteCode?: string | null
  agreements?: Record<string, string>
  ip?: string
  userAgent?: string
  existingRefreshToken?: string
  network?: NetworkRequestMetadata | null
}

function isUserEmailUniqueConflict(err: unknown): boolean {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2002') {
    return false
  }
  const target = err.meta?.target
  if (Array.isArray(target)) {
    return target.length === 1 && target[0] === 'email'
  }
  return target === 'email' || target === 'User_email_key'
}

export async function completeRegistration(input: CompleteRegistrationInput) {
  await assertRegistrationEnabled()

  const rawToken = typeof input.token === 'string' ? input.token.trim() : ''
  if (!rawToken || rawToken.length > 4_096) {
    throw badRequest(INVALID_PENDING_LINK_MESSAGE)
  }
  const tokenHash = hashAuthToken(rawToken)

  if (registrationProtectionIsEnforced()) {
    await consumeAbuseBucket(
      () => consumeRegistrationCompleteIp(input.ip ?? ''),
      'registration-complete',
    )
  }

  const preCheckNow = new Date()
  const pending = await prisma.pendingRegistration.findUnique({
    where: { tokenHash },
    select: {
      id: true,
      email: true,
      inviteCode: true,
      active: true,
      consumedAt: true,
      expiresAt: true,
    },
  })

  if (!pending || !pending.active || pending.consumedAt !== null || pending.expiresAt <= preCheckNow) {
    if (registrationProtectionIsEnforced()) {
      await consumeAbuseBucket(
        () => consumeRegistrationCompleteToken(tokenHash),
        'registration-complete',
      )
    }
    throw badRequest(INVALID_PENDING_LINK_MESSAGE)
  }

  let chosenNickname: string
  try {
    chosenNickname = normalizeUserNickname(input.nickname) ?? ''
  } catch (err) {
    if (err instanceof Error && err.message === 'NICKNAME_TOO_LONG') {
      throw badRequest('昵称最多 20 字')
    }
    throw badRequest('昵称格式无效')
  }

  // Validate password policy and legal consent BEFORE burning the per-token
  // completion bucket or claiming the PendingRegistration row, so users can
  // fix weak passwords or stale agreement versions without invalidating their link.
  const passwordIssue = passwordPolicyIssue(input.password, {
    email: pending.email,
    nickname: chosenNickname || undefined,
  })
  if (passwordIssue) {
    throw new HttpError(400, 'VALIDATION_ERROR', '参数校验失败', [
      { field: 'body.password', message: passwordIssue },
    ])
  }

  const consentEvidence = resolveConsentEvidence('registration', input.agreements)

  let claimCode: string | null
  if (input.inviteCode === null) {
    claimCode = null
  } else if (typeof input.inviteCode === 'string') {
    const trimmed = input.inviteCode.trim()
    if (trimmed === '') {
      claimCode = pending.inviteCode
    } else {
      const normalized = normalizeInviteCode(trimmed)
      if (!normalized) throw badRequest('邀请码格式不正确')
      claimCode = normalized
    }
  } else {
    claimCode = pending.inviteCode
  }

  if (!claimCode && (await isInviteOnlyRegistration())) {
    throw badRequest('当前仅限邀请注册')
  }

  // Consume the per-token completion bucket immediately before bcrypt + DB commit
  // so repeated invalid-invite attempts against one token are strictly bounded.
  if (registrationProtectionIsEnforced()) {
    await consumeAbuseBucket(
      () => consumeRegistrationCompleteToken(tokenHash),
      'registration-complete',
    )
  }

  const hashedPassword = await bcrypt.hash(input.password, PASSWORD_BCRYPT_ROUNDS)

  const result = await prisma.$transaction(async tx => {
    // Lock order: lockRegistrationEmail -> PendingRegistration -> User -> InviteCode -> issuer User.
    await lockRegistrationEmail(tx, pending.email)

    if ((await getSystemConfigValue('registrationEnabled', tx)) !== 1) {
      throw registrationDisabled()
    }
    if (!claimCode && (await getSystemConfigValue('registrationInviteOnly', tx)) === 1) {
      throw badRequest('当前仅限邀请注册')
    }

    const now = new Date()
    const claimed = await tx.pendingRegistration.updateMany({
      where: {
        id: pending.id,
        tokenHash,
        active: true,
        consumedAt: null,
        expiresAt: { gt: now },
      },
      data: {
        active: false,
        consumedAt: now,
      },
    })
    if (claimed.count !== 1) {
      throw badRequest(INVALID_PENDING_LINK_MESSAGE)
    }

    await tx.pendingRegistration.updateMany({
      where: {
        email: pending.email,
        id: { not: pending.id },
        active: true,
      },
      data: { active: false },
    })

    const existing = await tx.user.findUnique({
      where: { email: pending.email },
      select: { id: true },
    })
    if (existing) {
      throw badRequest(INVALID_PENDING_LINK_MESSAGE)
    }

    const registerReward = await getSystemConfigValue('registerReward', tx)

    let finalNickname = chosenNickname
    if (!finalNickname) {
      for (let attempt = 0; attempt < 12; attempt += 1) {
        const candidate = generateDefaultNickname()
        const clash = await tx.user.findFirst({
          where: { nickname: candidate },
          select: { id: true },
        })
        if (!clash) {
          finalNickname = candidate
          break
        }
      }
      if (!finalNickname) {
        finalNickname = generateDefaultNickname()
      }
    }

    let newUser
    try {
      newUser = await tx.user.create({
        data: {
          email: pending.email,
          password: hashedPassword,
          nickname: finalNickname,
          nicknameIsGenerated: !chosenNickname,
          // Email ownership was already proven by the single-use registration link.
          emailVerified: now,
        },
      })
    } catch (err) {
      if (isUserEmailUniqueConflict(err)) {
        throw badRequest(INVALID_PENDING_LINK_MESSAGE)
      }
      throw err
    }

    await ensureAccountInTx(tx, newUser.id)
    await createRegistrationGrowthReward(tx, newUser.id, registerReward)

    // SPEC-LEGAL-001: consent evidence commits atomically with user creation.
    await recordUserConsents(tx, {
      userId: newUser.id,
      evidences: consentEvidence,
      ip: input.ip,
      userAgent: input.userAgent,
    })

    if (claimCode) {
      // IV-03/IV-07/IV-09: one-time code is claimed atomically in this tx; any
      // invalid/used/expired code rolls back the entire transaction including
      // PendingRegistration consumption.
      const claimedInvite = await claimInviteCodeForRegistration(tx, {
        code: claimCode,
        usedByUserId: newUser.id,
      })
      await createClaimedReferralGrowthReward(tx, {
        inviterId: claimedInvite.issuerId,
        inviteeId: newUser.id,
      })
    }

    // Transition registration & referral rewards into the standard held cooldown
    // immediately via the existing email-verification pipeline.
    await holdGrowthRewardsAfterEmailVerification(tx, {
      userId: newUser.id,
      verifiedAt: now,
    })
    await recordAbuseEvent({
      type: 'email_verification_succeeded',
      userId: newUser.id,
    }, tx)

    return { user: newUser }
  })

  // Tx 2: issue first refresh session & AuthNetworkSnapshot (unchanged contract).
  const maxAgeMs = await getRefreshTokenMaxAgeMs()
  const issued = await prisma.$transaction(async tx => {
    await lockUserRefreshSessionMutations(tx, result.user.id)
    const currentUser = await tx.user.findUnique({ where: { id: result.user.id } })
    if (!currentUser) throw notFound('用户不存在')
    if (await isAccountBanned(currentUser.id, tx)) throw badRequest('账号已被封禁')

    const now = new Date()
    const replaced = await revokeSameUserRefreshCookieSessionInTx(tx, {
      userId: currentUser.id,
      tokenHash: input.existingRefreshToken ? hashRefreshToken(input.existingRefreshToken) : null,
      now,
      metadata: { ip: input.ip, userAgent: input.userAgent, network: input.network },
    })
    const session = await createStoredRefreshToken(
      currentUser.id,
      input.ip,
      input.userAgent,
      tx,
      maxAgeMs,
      undefined,
      currentUser.role,
      now,
      input.network,
    )
    const revokedSessionIds = [
      ...(replaced.revokedSessionId ? [replaced.revokedSessionId] : []),
      ...session.evictedSessionIds,
    ]
    return { user: currentUser, session, revokedSessionIds }
  })
  if (issued.revokedSessionIds.length > 0) {
    await clearPresenceForRevokedSessions(issued.user.id, issued.revokedSessionIds, {
      trigger: 'register_replaced',
    })
  }
  const accessToken = generateAccessToken(
    issued.user.id,
    issued.user.role,
    issued.session.sessionId,
    undefined,
    issued.session.expiresAt,
  )

  return {
    accessToken,
    refreshToken: issued.session.refreshToken,
    refreshTokenExpiresAt: issued.session.expiresAt,
    user: buildAuthUser(issued.user, 0),
  }
}
