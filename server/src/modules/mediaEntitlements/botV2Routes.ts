import { createHmac } from 'node:crypto'
import express, { Router, type RequestHandler } from 'express'
import rateLimit from 'express-rate-limit'
import { config } from '../../config/index.js'
import {
  abuseProtectionUnavailable,
  badRequest,
  conflict,
  forbidden,
  HttpError,
  unauthenticated,
} from '../../lib/httpError.js'
import {
  notifyMediaGiftEligibilityWorker,
  scheduleMediaGiftEligibilityCheckInTx,
} from '../../lib/mediaGiftEligibilityHook.js'
import { logger } from '../../lib/logger.js'
import { prisma } from '../../lib/prisma.js'
import { getRedis, isRedisConfigured, runRedisCommandWithTimeout } from '../../lib/redis.js'
import { verifyProtocolV2 } from '../../lib/signedProtocolV2.js'
import { isAccountBanned } from '../accountGovernance/status.js'
import { assertPermission } from '../adminAuthorization/service.js'
import { checkinForBot } from '../chatbot/checkinBridge.js'
import * as botService from '../chatbot/service.js'
import { commandInTx, parseRequestKey, writeGovernanceAudit } from '../governance/common.js'
import * as pointService from '../points/service.js'
import { callMediaCore, MediaCoreTransportError } from './coreClient.js'
import { deferPurgeGraceInTx } from './ledger.js'
import { notifyMediaEntitlementWorkers } from './outboxWorker.js'
import { MEDIA_PASS_PROVIDER_ID } from './skuPolicy.js'
import { setOrRenameEmbyUsername } from './tgBindGift.js'

const TG_ID_RE = /^[1-9][0-9]{4,19}$/

function parseTelegramIdentity(body: Record<string, unknown>): string {
  const platform = typeof body.platform === 'string' ? body.platform.trim().toLowerCase() : ''
  if (platform !== 'telegram') {
    throw badRequest('本通道仅接受 platform=telegram')
  }
  const pid = typeof body.platformId === 'string' ? body.platformId.trim() : ''
  if (!TG_ID_RE.test(pid)) {
    throw badRequest('platformId 必须为有效的 Telegram 数字用户 ID')
  }
  return pid
}

const mediaBotHostLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 600,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { code: 'RATE_LIMITED', message: '请求过于频繁，请稍后再试' } },
})

const verifyMediaBotV2Signature: RequestHandler = async (req, res, next) => {
  res.set({ 'Cache-Control': 'private, no-store', Pragma: 'no-cache' })
  try {
    if (!config.tgMediaBot.enabled || !config.tgMediaBot.secret) {
      throw new HttpError(503, 'TG_MEDIA_BOT_NOT_CONFIGURED', 'Telegram 媒体机器人通道未配置')
    }
    const requiredHeaders = [
      'x-monexus-signature-version',
      'x-monexus-timestamp',
      'x-monexus-nonce',
      'x-monexus-signature',
    ]
    for (const name of requiredHeaders) {
      const count = req.rawHeaders.filter((_, i) => i % 2 === 0 && req.rawHeaders[i].toLowerCase() === name).length
      if (count !== 1) throw unauthenticated('机器人签名无效')
    }
    const timestamp = req.get('x-monexus-timestamp') ?? ''
    const nonce = req.get('x-monexus-nonce') ?? ''
    if (
      !Buffer.isBuffer(req.body) ||
      !/^(0|[1-9][0-9]{0,15})$/.test(timestamp) ||
      req.get('x-monexus-signature-version') !== '2' ||
      !/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.get('content-type') ?? '') ||
      req.get('content-encoding')
    ) {
      throw unauthenticated('机器人签名无效')
    }
    if (
      !verifyProtocolV2(
        {
          audience: 'media_bot',
          method: req.method,
          path: req.originalUrl,
          timestampMs: Number(timestamp),
          nonce,
          rawBody: req.body,
        },
        req.get('x-monexus-signature') ?? '',
        config.tgMediaBot.secret,
      )
    ) {
      throw unauthenticated('机器人签名无效')
    }

    if (config.nodeEnv === 'production' && !isRedisConfigured()) {
      throw abuseProtectionUnavailable()
    }
    if (isRedisConfigured()) {
      if (!getRedis()) throw abuseProtectionUnavailable()
      const key = `${config.cacheKeyPrefix}:bot:v2:media:nonce:${createHmac('sha256', config.tgMediaBot.secret).update(nonce).digest('hex')}`
      let consumed: unknown
      try {
        consumed = await runRedisCommandWithTimeout('media_bot_v2_nonce', client =>
          client.set(key, '1', 'PX', 601_000, 'NX'),
        )
      } catch {
        throw abuseProtectionUnavailable()
      }
      if (consumed === null) {
        throw new HttpError(409, 'BOT_REQUEST_REPLAYED', '请求已处理，请使用新的签名重试')
      }
      if (consumed !== 'OK') throw abuseProtectionUnavailable()
    }

    try {
      req.body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(req.body))
    } catch {
      throw new HttpError(400, 'VALIDATION_ERROR', 'JSON 格式无效')
    }
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      throw new HttpError(400, 'VALIDATION_ERROR', '请求体必须为 JSON 对象')
    }
    next()
  } catch (err) {
    next(err)
  }
}

const router = Router()

router.use(mediaBotHostLimiter)
router.use(express.raw({ type: () => true, limit: '16kb' }))
router.use(verifyMediaBotV2Signature)

router.post('/bind/request', async (req, res, next) => {
  try {
    const body = req.body as Record<string, unknown>
    const platformId = parseTelegramIdentity(body)
    const result = await botService.requestBind({ platform: 'telegram', platformId, email: body.email })
    res.json(result)
  } catch (err) {
    next(err)
  }
})

router.post('/bind/confirm', async (req, res, next) => {
  try {
    const body = req.body as Record<string, unknown>
    const platformId = parseTelegramIdentity(body)
    const result = await botService.confirmBind({ platform: 'telegram', platformId, code: body.code })
    const boundUserId = Number(result.userId)
    const liveBinding = await botService.resolveBindingByPlatformId('telegram', platformId)
    let eligibilityChecking = false
    let awaitingUsername = false
    let passQuotaBytes: string | null = null
    let passExpiresAt: string | null = null
    if (Number.isInteger(boundUserId) && boundUserId > 0 && config.mediaPass.enabled) {
      const now = new Date()
      const [check, pass, banned] = await Promise.all([
        prisma.mediaGiftEligibilityCheck.findUnique({
          where: { userId: boundUserId },
          select: { status: true },
        }),
        prisma.mediaPass.findUnique({
          where: { userId: boundUserId },
          select: {
            provisioningState: true,
            lifecycleState: true,
            expiresAt: true,
            effectiveQuotaBytes: true,
          },
        }),
        isAccountBanned(boundUserId),
      ])
      const passAllowed =
        !banned &&
        Boolean(pass?.expiresAt && pass.expiresAt.getTime() > now.getTime()) &&
        pass?.lifecycleState !== 'purging' &&
        pass?.lifecycleState !== 'purged'
      awaitingUsername = passAllowed && pass?.provisioningState === 'awaiting_username'
      eligibilityChecking = !banned && !pass && check?.status === 'pending'
      if (awaitingUsername && pass) {
        passQuotaBytes = pass.effectiveQuotaBytes.toString()
        passExpiresAt = pass.expiresAt ? pass.expiresAt.toISOString() : null
      }
    }
    res.json({
      ...result,
      bindingId: liveBinding?.id ?? null,
      eligibilityChecking,
      awaitingUsername,
      passQuotaBytes,
      passExpiresAt,
    })
  } catch (err) {
    next(err)
  }
})

router.post('/unbind', async (req, res, next) => {
  try {
    const body = req.body as Record<string, unknown>
    const platformId = parseTelegramIdentity(body)
    const expectedUserId = Number(body.expectedUserId)
    const expectedBindingId = Number(body.expectedBindingId)
    if (
      !Number.isSafeInteger(expectedUserId) ||
      expectedUserId <= 0 ||
      !Number.isSafeInteger(expectedBindingId) ||
      expectedBindingId <= 0
    ) {
      throw badRequest('解绑请求缺少有效的绑定版本信息，请重新打开绑定菜单后再试')
    }
    const result = await botService.unbindByPlatformId('telegram', platformId, {
      userId: expectedUserId,
      bindingId: expectedBindingId,
    })
    res.json(result)
  } catch (err) {
    next(err)
  }
})

router.post('/profile', async (req, res, next) => {
  try {
    const body = req.body as Record<string, unknown>
    const platformId = parseTelegramIdentity(body)
    const userId = await botService.resolveUserByPlatformId('telegram', platformId)
    if (!userId) {
      res.json({ bound: false })
      return
    }
    if (await isAccountBanned(userId)) {
      res.json({ bound: true, banned: true, userId })
      return
    }
    const [summary, checkedIn, userRow] = await Promise.all([
      pointService.getAccountSummary(userId),
      pointService.hasCheckedInToday(userId),
      prisma.user.findUnique({ where: { id: userId }, select: { nickname: true, role: true } }),
    ])
    res.json({
      bound: true,
      banned: false,
      userId,
      role: userRow?.role ?? 'user',
      nickname: userRow?.nickname ?? null,
      balance: summary.balance,
      frozenBalance: summary.frozenBalance,
      generalBalance: summary.generalBalance,
      checkinBalance: summary.checkinBalance,
      expiringSoonPoints: summary.expiringSoonPoints,
      nextExpiresAt: summary.nextExpiresAt,
      checkinDeductMaxBps: summary.checkinDeductMaxBps,
      checkedInToday: checkedIn,
      tier: summary.tier,
    })
  } catch (err) {
    next(err)
  }
})

router.post('/checkin', async (req, res, next) => {
  try {
    const body = req.body as Record<string, unknown>
    const platformId = parseTelegramIdentity(body)
    const userId = await botService.resolveUserByPlatformId('telegram', platformId)
    if (!userId) {
      res.json({ bound: false })
      return
    }
    if (await isAccountBanned(userId)) {
      throw forbidden('账号已被封禁，无法签到')
    }
    const result = await checkinForBot(userId, 'telegram')
    res.json({ bound: true, ...result })
  } catch (err) {
    next(err)
  }
})

router.post('/entitlements', async (req, res, next) => {
  try {
    const body = req.body as Record<string, unknown>
    const platformId = parseTelegramIdentity(body)
    const binding = await botService.resolveBindingByPlatformId('telegram', platformId)
    if (!binding) {
      res.json({ bound: false })
      return
    }
    const userId = binding.userId
    const bindingId = binding.id
    const banned = await isAccountBanned(userId)
    const skipWelcomeGift = body.skipWelcomeGift === true
    const baseWeb = config.frontendOrigin.replace(/\/+$/, '')
    const now = new Date()
    const [userRow, pass, offers, existingClaim, existingCheck] = await Promise.all([
      prisma.user.findUnique({ where: { id: userId }, select: { role: true, nickname: true } }),
      prisma.mediaPass.findUnique({
        where: { userId },
        include: {
          grants: {
            where: { status: 'active', kind: 'quota', endsAt: { gt: now } },
            select: { skuSnapshot: true, quotaBytes: true, endsAt: true },
            orderBy: { endsAt: 'asc' },
          },
        },
      }),
      prisma.offer.findMany({
        where: {
          status: 'active',
          externalIntegration: MEDIA_PASS_PROVIDER_ID,
          product: { status: 'active', archivedAt: null },
        },
        select: {
          id: true,
          productId: true,
          name: true,
          price: true,
          validityDays: true,
          externalSku: true,
        },
        orderBy: [{ price: 'asc' }, { id: 'asc' }],
        take: 10,
      }),
      prisma.mediaTgBindGiftClaim.findFirst({
        where: { OR: [{ userId }, { telegramId: platformId }] },
        select: { id: true },
      }),
      prisma.mediaGiftEligibilityCheck.findUnique({
        where: { userId },
        select: { status: true, nextAttemptAt: true },
      }),
    ])

    // Non-blocking fallback trigger: NEVER block /entitlements on synchronous Xboard HTTP!
    let eligibilityChecking = false
    if (!banned && !skipWelcomeGift && config.mediaPass.enabled && !pass && !existingClaim) {
      const shouldSchedule =
        !existingCheck ||
        (existingCheck.status === 'cooldown' && existingCheck.nextAttemptAt.getTime() <= now.getTime())
      if (shouldSchedule) {
        try {
          const scheduled = await prisma.$transaction(tx =>
            scheduleMediaGiftEligibilityCheckInTx(tx, { userId, trigger: 'bot_fallback' }),
          )
          if (scheduled) {
            notifyMediaGiftEligibilityWorker()
            eligibilityChecking = true
          }
        } catch (schedErr) {
          logger.warn({ err: schedErr, userId }, 'failed to schedule fallback media gift eligibility check')
        }
      } else if (existingCheck.status === 'pending') {
        eligibilityChecking = true
      }
    }

    const activeQuotaBytes = (pass?.grants ?? []).reduce((acc, g) => acc + g.quotaBytes, 0n)
    const baseQuotaBytes = pass?.baseQuotaBytes ?? config.mediaPass.baseQuotaBytes
    const effectiveQuotaBytes = baseQuotaBytes + activeQuotaBytes
    const allowed =
      !banned &&
      Boolean(pass?.expiresAt && pass.expiresAt.getTime() > now.getTime()) &&
      pass?.lifecycleState !== 'purging' &&
      pass?.lifecycleState !== 'purged'

    res.json({
      bound: true,
      banned,
      bindingId,
      userId,
      role: userRow?.role ?? 'user',
      nickname: userRow?.nickname ?? null,
      embyPublicUrl: config.mediaPass.embyPublicUrl,
      webMediaUrl: `${baseWeb}/profile?tab=assets`,
      eligibilityChecking,
      pass: pass
        ? {
            lifecycleState: pass.lifecycleState,
            provisioningState: pass.provisioningState,
            embyUsername: pass.embyUsername,
            readyAt: pass.readyAt ? pass.readyAt.toISOString() : null,
            provisioningErrorCode: pass.provisioningErrorCode,
            allowed,
            policyVersion: pass.policyVersion,
            expiresAt: pass.expiresAt ? pass.expiresAt.toISOString() : null,
            graceUntil: pass.graceUntil ? pass.graceUntil.toISOString() : null,
            baseQuotaBytes: baseQuotaBytes.toString(),
            effectiveQuotaBytes: effectiveQuotaBytes.toString(),
            activeQuotaPacks: pass.grants.map(g => ({
              sku: g.skuSnapshot,
              quotaBytes: g.quotaBytes.toString(),
              endsAt: g.endsAt ? g.endsAt.toISOString() : null,
            })),
          }
        : null,
      shopOffers: offers.map(o => ({
        productId: o.productId,
        offerId: o.id,
        sku: o.externalSku,
        name: o.name,
        price: o.price,
        validityDays: o.validityDays,
        url: `${baseWeb}/product/${o.productId}?offerId=${o.id}`,
      })),
    })
  } catch (err) {
    next(err)
  }
})

router.post('/username/set', async (req, res, next) => {
  try {
    const body = req.body as Record<string, unknown>
    const platformId = parseTelegramIdentity(body)
    const binding = await botService.resolveBindingByPlatformId('telegram', platformId)
    if (!binding) {
      throw forbidden('请先绑定你的 MoNexus 账号')
    }
    if (body.expectedBindingId !== undefined && Number(body.expectedBindingId) !== binding.id) {
      throw forbidden('绑定状态已变更，请重新打开菜单后再操作')
    }
    if (body.expectedUserId !== undefined && Number(body.expectedUserId) !== binding.userId) {
      throw forbidden('账号归属已变更，请重新打开菜单后再操作')
    }
    const modeRaw = typeof body.mode === 'string' ? body.mode.trim().toLowerCase() : 'custom'
    if (modeRaw !== 'custom' && modeRaw !== 'auto') {
      throw badRequest('mode 必须为 custom 或 auto')
    }
    const expectedActionRaw =
      typeof body.expectedAction === 'string' ? body.expectedAction.trim().toLowerCase() : undefined
    if (expectedActionRaw !== undefined && expectedActionRaw !== 'onboard' && expectedActionRaw !== 'rename') {
      throw badRequest('expectedAction 必须为 onboard 或 rename')
    }
    const result = await setOrRenameEmbyUsername({
      userId: binding.userId,
      mode: modeRaw,
      username: typeof body.username === 'string' ? body.username : undefined,
      expectedAction: expectedActionRaw,
    })
    res.json({ ok: true, ...result })
  } catch (err) {
    next(err)
  }
})

const TG_PW_RESET_WINDOW_MS = 15 * 60 * 1000
const TG_PW_RESET_MAX = 6
const TG_PW_RESET_LUA = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
return {current, redis.call('PTTL', KEYS[1])}
`
const tgPwResetMemBuckets = new Map<number, number[]>()

async function checkTgPasswordResetRateLimit(userId: number): Promise<void> {
  if (isRedisConfigured() && getRedis()) {
    const key = `${config.cacheKeyPrefix}:media:tg_pw_reset:${userId}`
    try {
      const res = await runRedisCommandWithTimeout('media_tg_pw_reset_rl', client =>
        client.eval(TG_PW_RESET_LUA, 1, key, String(TG_PW_RESET_WINDOW_MS)),
      )
      const count = Array.isArray(res) ? Number(res[0]) : Number(res)
      if (Number.isFinite(count) && count > TG_PW_RESET_MAX) {
        throw new HttpError(429, 'RATE_LIMITED', '重置 Emby 密码过于频繁，请 15 分钟后再试')
      }
      return
    } catch (err) {
      if (err instanceof HttpError) throw err
      // Fall through to in-memory limiter if Redis transiently unavailable; media-core also enforces its own rate limit.
    }
  }
  const now = Date.now()
  const cutoff = now - TG_PW_RESET_WINDOW_MS
  const stamps = (tgPwResetMemBuckets.get(userId) ?? []).filter(t => t > cutoff)
  if (stamps.length >= TG_PW_RESET_MAX) {
    tgPwResetMemBuckets.set(userId, stamps)
    throw new HttpError(429, 'RATE_LIMITED', '重置 Emby 密码过于频繁，请 15 分钟后再试')
  }
  stamps.push(now)
  tgPwResetMemBuckets.set(userId, stamps)
}

async function revalidateBindingAndPassBeforeCredentialRelease(
  platformId: string,
  expectedBindingId: number,
  expectedUserId: number,
): Promise<void> {
  const liveBinding = await botService.resolveBindingByPlatformId('telegram', platformId)
  if (!liveBinding || liveBinding.id !== expectedBindingId || liveBinding.userId !== expectedUserId) {
    throw forbidden('绑定状态已变更，已取消凭据下发')
  }
  if (await isAccountBanned(expectedUserId)) {
    throw forbidden('账号已被封禁，已取消凭据下发')
  }
  const livePass = await prisma.mediaPass.findUnique({
    where: { userId: expectedUserId },
    select: { expiresAt: true, lifecycleState: true, provisioningState: true },
  })
  const now = new Date()
  if (
    !livePass ||
    !livePass.expiresAt ||
    livePass.expiresAt.getTime() <= now.getTime() ||
    ['purging', 'purged'].includes(livePass.lifecycleState) ||
    livePass.provisioningState !== 'ready'
  ) {
    throw conflict('媒体通行证状态已变化，已取消凭据下发')
  }
}

router.post('/password/reset', async (req, res, next) => {
  try {
    if (!config.mediaPass.enabled) {
      throw new HttpError(503, 'MEDIA_SERVICE_UNAVAILABLE', '媒体服务暂未配置')
    }
    const body = req.body as Record<string, unknown>
    const platformId = parseTelegramIdentity(body)
    const binding = await botService.resolveBindingByPlatformId('telegram', platformId)
    if (!binding) {
      throw forbidden('请先绑定你的 MoNexus 账号')
    }
    if (body.expectedBindingId !== undefined && Number(body.expectedBindingId) !== binding.id) {
      throw forbidden('绑定状态已变更，请刷新后重试')
    }
    const userId = binding.userId
    const bindingId = binding.id
    if (await isAccountBanned(userId)) {
      throw forbidden('账号已被封禁，无法重置 Emby 密码')
    }
    const pass = await prisma.mediaPass.findUnique({ where: { userId } })
    const now = new Date()
    if (
      !pass ||
      !pass.expiresAt ||
      pass.expiresAt.getTime() <= now.getTime() ||
      ['purging', 'purged'].includes(pass.lifecycleState)
    ) {
      throw conflict('仅有效的媒体通行证可重置 Emby 密码')
    }
    if (pass.provisioningState !== 'ready') {
      throw conflict('媒体账号尚未完成首次开通，暂无法重置密码')
    }
    await checkTgPasswordResetRateLimit(userId)
    try {
      const reply = await callMediaCore<{
        ok?: boolean
        embyUsername?: string | null
        password?: string
        sessionsRevoked?: boolean
      }>('/internal/password/reset', {
        serviceNamespace: pass.serviceNamespace,
        userId,
      })
      if (reply.ok !== true || typeof reply.password !== 'string' || !reply.password) {
        throw new HttpError(502, 'MEDIA_SERVICE_UNAVAILABLE', '媒体服务生成密码失败，请稍后重试')
      }
      // R4 P1-1: Revalidate exact bindingId, userId, non-banned & active/ready pass AFTER RPC
      // so a concurrent unbind/rebind during the remote call can NEVER leak the generated password!
      await revalidateBindingAndPassBeforeCredentialRelease(platformId, bindingId, userId)
      res.json({
        ok: true,
        embyUsername: typeof reply.embyUsername === 'string' ? reply.embyUsername : pass.embyUsername,
        password: reply.password,
        sessionsRevoked: reply.sessionsRevoked !== false,
      })
    } catch (err) {
      if (err instanceof MediaCoreTransportError) {
        if (err.code === 'RATE_LIMITED') {
          throw new HttpError(429, 'RATE_LIMITED', '重置 Emby 密码过于频繁，请 15 分钟后再试')
        }
        if (err.code === 'PROTECTED_PRINCIPAL') {
          throw forbidden('该受保护账号不支持通过机器人自助重置密码')
        }
        throw new HttpError(502, 'MEDIA_SERVICE_UNAVAILABLE', '媒体服务更新密码失败，请稍后重试')
      }
      throw err
    }
  } catch (err) {
    next(err)
  }
})

router.post('/password/initial', async (req, res, next) => {
  try {
    if (!config.mediaPass.enabled) {
      throw new HttpError(503, 'MEDIA_SERVICE_UNAVAILABLE', '媒体服务暂未配置')
    }
    const body = req.body as Record<string, unknown>
    const platformId = parseTelegramIdentity(body)
    const eventId = typeof body.eventId === 'string' ? body.eventId.trim() : ''
    if (!eventId || eventId.length > 128) {
      throw badRequest('eventId 必填且长度不超过 128')
    }
    const binding = await botService.resolveBindingByPlatformId('telegram', platformId)
    if (!binding) {
      throw forbidden('当前 Telegram 未绑定该 MoNexus 账号')
    }
    if (body.expectedBindingId !== undefined && Number(body.expectedBindingId) !== binding.id) {
      throw forbidden('绑定状态已变更，已取消初始密码领取')
    }
    const userId = binding.userId
    const bindingId = binding.id
    if (await isAccountBanned(userId)) {
      throw forbidden('账号已被封禁，无法领取初始 Emby 密码')
    }
    const pass = await prisma.mediaPass.findUnique({ where: { userId } })
    const now = new Date()
    if (
      !pass ||
      !pass.expiresAt ||
      pass.expiresAt.getTime() <= now.getTime() ||
      ['purging', 'purged'].includes(pass.lifecycleState)
    ) {
      throw conflict('仅有效的媒体通行证可领取初始 Emby 密码')
    }
    if (pass.provisioningState !== 'ready') {
      throw conflict('媒体账号尚未完成首次开通，暂无法领取初始密码')
    }
    await checkTgPasswordResetRateLimit(userId)
    try {
      const reply = await callMediaCore<{
        ok?: boolean
        code?: string
        embyUsername?: string | null
        password?: string
        sessionsRevoked?: boolean
      }>('/internal/password/initial', {
        serviceNamespace: pass.serviceNamespace,
        userId,
        telegramId: platformId,
        eventId,
      })
      // R4 P1-1 + R5 P2-1: Revalidate exact bindingId, userId, non-banned & active/ready pass AFTER RPC
      // BEFORE returning ANY response variant (password OR already-issued account metadata)!
      await revalidateBindingAndPassBeforeCredentialRelease(platformId, bindingId, userId)
      if (reply.ok === false && reply.code === 'INITIAL_PASSWORD_ALREADY_ISSUED') {
        res.json({
          ok: false,
          code: 'INITIAL_PASSWORD_ALREADY_ISSUED',
          embyUsername: typeof reply.embyUsername === 'string' ? reply.embyUsername : pass.embyUsername,
        })
        return
      }
      if (reply.ok !== true || typeof reply.password !== 'string' || !reply.password) {
        throw new HttpError(502, 'MEDIA_SERVICE_UNAVAILABLE', '媒体服务生成初始密码失败，请稍后重试')
      }
      res.json({
        ok: true,
        embyUsername: typeof reply.embyUsername === 'string' ? reply.embyUsername : pass.embyUsername,
        password: reply.password,
        sessionsRevoked: reply.sessionsRevoked !== false,
      })
    } catch (err) {
      if (err instanceof MediaCoreTransportError) {
        if (err.code === 'RATE_LIMITED') {
          throw new HttpError(429, 'RATE_LIMITED', '领取 Emby 密码过于频繁，请稍后再试')
        }
        if (err.code === 'PROTECTED_PRINCIPAL') {
          throw forbidden('该受保护账号不支持通过机器人领取密码')
        }
        throw new HttpError(502, 'MEDIA_SERVICE_UNAVAILABLE', '媒体服务生成初始密码失败，请稍后重试')
      }
      throw err
    }
  } catch (err) {
    next(err)
  }
})

router.post('/admin/defer-purge', async (req, res, next) => {
  try {
    const body = req.body as Record<string, unknown>
    const platformId = parseTelegramIdentity(body)
    const callerUserId = await botService.resolveUserByPlatformId('telegram', platformId)
    if (!callerUserId || await isAccountBanned(callerUserId)) {
      throw forbidden('无管理员权限')
    }
    const targetUserId = Number(body.targetUserId)
    const extraDays = Number(body.extraDays)
    if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
      throw badRequest('targetUserId 无效')
    }
    let requestId: string
    try {
      requestId = parseRequestKey(typeof body.requestId === 'string' ? body.requestId.trim() : '')
    } catch {
      throw badRequest('requestId 必填且须为合法幂等键')
    }

    const result = await prisma.$transaction(async tx => {
      // Enforce the exact same RBAC permission as Web /api/media/admin/defer-purge.
      await assertPermission(callerUserId, 'orders.resolve', tx)
      return commandInTx(
        tx,
        callerUserId,
        'media.defer_purge',
        `tg:${requestId}`,
        { targetUserId, extraDays },
        async () => {
          const updated = await deferPurgeGraceInTx(tx, targetUserId, extraDays)
          await writeGovernanceAudit(tx, callerUserId, 'media.grace.deferred', 'user', targetUserId, {
            channel: 'telegram',
            extraDays,
            requestId,
            graceUntil: updated.graceUntil ? updated.graceUntil.toISOString() : null,
            policyVersion: updated.policyVersion,
          })
          return {
            ok: true,
            userId: updated.userId,
            lifecycleState: updated.lifecycleState,
            graceUntil: updated.graceUntil ? updated.graceUntil.toISOString() : null,
            policyVersion: updated.policyVersion,
          }
        },
      )
    })
    notifyMediaEntitlementWorkers()
    res.json(result)
  } catch (err) {
    next(err)
  }
})

export { router as mediaBotV2Routes }
