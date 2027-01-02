import { randomUUID } from 'node:crypto'
import bcrypt from 'bcryptjs'
import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import { config } from '../../config/index.js'
import {
  badRequest,
  conflict,
  forbidden,
  HttpError,
  mfaRequired,
  sessionRevoked,
  unauthenticated,
} from '../../lib/httpError.js'
import { prisma } from '../../lib/prisma.js'
import {
  authenticate,
  getAdminMfaSessionState,
  requireActiveUser,
  requireAdmin,
  requireMfaIfAdmin,
} from '../../middlewares/auth.js'
import { isAccountBanned } from '../accountGovernance/status.js'
import { commandInTx, governanceConflict, parseRequestKey, requestHash, writeGovernanceAudit } from '../governance/common.js'
import { callMediaCore, MediaCoreTransportError } from './coreClient.js'
import { deferPurgeGraceInTx, grantLegacyPassInTx } from './ledger.js'
import { reconcileMediaPasses } from './lifecycleCron.js'
import { notifyMediaEntitlementWorkers } from './outboxWorker.js'
import { MEDIA_PASS_PROVIDER_ID } from './skuPolicy.js'

const passwordRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 8,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { code: 'RATE_LIMITED', message: '修改 Emby 密码过于频繁，请 15 分钟后再试' } },
})

function extractIdempotencyKey(req: { body?: unknown; get: (name: string) => string | undefined }, fallbackField: string): string {
  const body = (req.body ?? {}) as Record<string, unknown>
  const raw =
    (typeof body[fallbackField] === 'string' && body[fallbackField]) ||
    (typeof body.operationKey === 'string' && body.operationKey) ||
    req.get('idempotency-key') ||
    ''
  try {
    return parseRequestKey(raw.trim())
  } catch {
    throw badRequest('操作需要合法的 operationKey / Idempotency-Key（1–128 位字母数字或 :._-）')
  }
}

const router = Router()

router.use(authenticate, requireActiveUser)

router.get('/me', async (req, res, next) => {
  res.set({ 'Cache-Control': 'private, no-store', Pragma: 'no-cache' })
  try {
    const userId = req.user!.userId
    const now = new Date()
    const [pass, tgBinding, offers] = await Promise.all([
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
      prisma.chatBinding.findUnique({
        where: { platform_userId: { platform: 'telegram', userId } },
        select: { platformId: true },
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
    ])

    const extraQuota = (pass?.grants ?? []).reduce((acc, g) => acc + g.quotaBytes, 0n)
    const baseQuotaBytes = pass?.baseQuotaBytes ?? config.mediaPass.baseQuotaBytes
    const effectiveQuotaBytes = baseQuotaBytes + extraQuota
    const allowed =
      Boolean(pass?.expiresAt && pass.expiresAt.getTime() > now.getTime()) &&
      pass?.lifecycleState !== 'purging' &&
      pass?.lifecycleState !== 'purged'

    let principal = {
      available: false,
      provisioned: false,
      embyUsername: null as string | null,
      usedBytes: null as string | null,
      reservedBytes: null as string | null,
      observedDisabled: null as boolean | null,
    }

    if (config.mediaPass.enabled && pass) {
      try {
        const coreStatus = await callMediaCore<{
          provisioned?: boolean
          embyUsername?: string | null
          usedBytes?: string | null
          reservedBytes?: string | null
          observedDisabled?: boolean | null
        }>('/internal/principal/status', {
          serviceNamespace: pass.serviceNamespace,
          userId,
        })
        principal = {
          available: true,
          provisioned: Boolean(coreStatus.provisioned),
          embyUsername: typeof coreStatus.embyUsername === 'string' ? coreStatus.embyUsername : null,
          usedBytes: coreStatus.usedBytes != null ? String(coreStatus.usedBytes) : '0',
          reservedBytes: coreStatus.reservedBytes != null ? String(coreStatus.reservedBytes) : '0',
          observedDisabled: typeof coreStatus.observedDisabled === 'boolean' ? coreStatus.observedDisabled : null,
        }
      } catch {
        principal.available = false
      }
    }

    res.json({
      configured: config.mediaPass.enabled,
      embyPublicUrl: config.mediaPass.embyPublicUrl,
      tgBotUsername: config.mediaPass.tgBotUsername,
      telegramBound: Boolean(tgBinding),
      telegramId: tgBinding?.platformId ?? null,
      pass: {
        hasPass: Boolean(pass),
        lifecycleState: pass?.lifecycleState ?? 'inactive',
        provisioningState: pass?.provisioningState ?? 'ready',
        embyUsername: pass?.embyUsername ?? null,
        readyAt: pass?.readyAt ? pass.readyAt.toISOString() : null,
        provisioningErrorCode: pass?.provisioningErrorCode ?? null,
        allowed,
        expiresAt: pass?.expiresAt ? pass.expiresAt.toISOString() : null,
        graceUntil: pass?.graceUntil ? pass.graceUntil.toISOString() : null,
        baseQuotaBytes: baseQuotaBytes.toString(),
        effectiveQuotaBytes: effectiveQuotaBytes.toString(),
        activeQuotaPacks: (pass?.grants ?? []).map(g => ({
          sku: g.skuSnapshot,
          quotaBytes: g.quotaBytes.toString(),
          endsAt: g.endsAt ? g.endsAt.toISOString() : null,
        })),
      },
      principal,
      shopOffers: offers.map(o => ({
        productId: o.productId,
        offerId: o.id,
        sku: o.externalSku,
        name: o.name,
        price: o.price,
        validityDays: o.validityDays,
      })),
    })
  } catch (err) {
    next(err)
  }
})

router.post('/password', passwordRateLimiter, async (req, res, next) => {
  res.set({ 'Cache-Control': 'private, no-store', Pragma: 'no-cache' })
  try {
    if (!config.mediaPass.enabled) {
      throw new HttpError(503, 'MEDIA_SERVICE_UNAVAILABLE', '媒体服务暂未配置')
    }
    if (req.user!.role === 'admin') {
      const mfaState = await getAdminMfaSessionState(req.user!)
      if (mfaState === 'session_revoked') throw sessionRevoked()
      if (mfaState === 'mfa_required') throw mfaRequired()
      if (mfaState !== 'allowed') throw forbidden('需要管理员权限')
    }

    const userId = req.user!.userId
    const body = (req.body ?? {}) as Record<string, unknown>
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : ''
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : ''

    if (!currentPassword) {
      throw badRequest('请输入当前 MoNexus 登录密码进行身份确认')
    }
    if (newPassword.length < 8 || newPassword.length > 64 || /[\u0000-\u001f\u007f]/.test(newPassword) || !newPassword.trim()) {
      throw badRequest('新 Emby 密码长度须为 8–64 位，且不能包含控制字符')
    }
    if (newPassword === currentPassword) {
      throw badRequest('Emby 独立密码不能与 MoNexus 登录密码相同')
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, password: true },
    })
    if (!user) throw unauthenticated('未登录')
    if (await isAccountBanned(userId)) throw forbidden('账号已被封禁')

    const ok = await bcrypt.compare(currentPassword, user.password)
    if (!ok) {
      throw new HttpError(401, 'VERIFICATION_FAILED', '当前 MoNexus 登录密码不正确')
    }

    const pass = await prisma.mediaPass.findUnique({ where: { userId } })
    const now = new Date()
    if (!pass || !pass.expiresAt || pass.expiresAt.getTime() <= now.getTime() || ['purging', 'purged'].includes(pass.lifecycleState)) {
      throw conflict('仅有效的媒体通行证可设置或重置 Emby 密码')
    }
    if (pass.provisioningState !== 'ready') {
      throw conflict(
        pass.provisioningState === 'awaiting_username'
          ? '请先在 Telegram 机器人完成 Emby 用户名选择后再设置密码'
          : '媒体账号正在首次开通初始化中，请稍候数秒后再设置 Emby 密码',
      )
    }

    try {
      const reply = await callMediaCore<{
        ok?: boolean
        embyUsername?: string | null
        sessionsRevoked?: boolean
      }>('/internal/password/set', {
        serviceNamespace: pass.serviceNamespace,
        userId,
        newPassword,
      })
      res.json({
        ok: true,
        embyUsername: typeof reply.embyUsername === 'string' ? reply.embyUsername : null,
        sessionsRevoked: reply.sessionsRevoked !== false,
      })
    } catch (err) {
      if (err instanceof MediaCoreTransportError) {
        throw new HttpError(502, 'MEDIA_SERVICE_UNAVAILABLE', '媒体服务更新密码失败，请稍后重试')
      }
      throw err
    }
  } catch (err) {
    next(err)
  }
})

router.post('/admin/legacy-grant', requireAdmin, requireMfaIfAdmin, async (req, res, next) => {
  try {
    const actorId = req.user!.userId
    const body = (req.body ?? {}) as Record<string, unknown>
    const targetUserId = Number(body.userId)
    const durationDays = Number(body.durationDays ?? 30)
    const operationKey = extractIdempotencyKey(req, 'operationKey')
    const legacyFolder = typeof body.legacyFolder === 'string' ? body.legacyFolder.trim() : ''
    const embyUserId = typeof body.embyUserId === 'string' ? body.embyUserId.trim() : ''
    const embyUsername = typeof body.embyUsername === 'string' ? body.embyUsername.trim() : ''

    if (!Number.isInteger(targetUserId) || targetUserId <= 0) throw badRequest('userId 无效')
    if (!Number.isInteger(durationDays) || durationDays < 1 || durationDays > 3650) {
      throw badRequest('durationDays 须为 1–3650 整数')
    }
    const providedImportFields = [Boolean(legacyFolder), Boolean(embyUserId), Boolean(embyUsername)]
    const hasAnyImport = providedImportFields.some(Boolean)
    const hasAllImport = providedImportFields.every(Boolean)
    if (hasAnyImport && !hasAllImport) {
      throw badRequest('legacyFolder、embyUserId、embyUsername 必须同时提供或同时留空')
    }
    if (hasAllImport && !config.mediaPass.enabled) {
      throw new HttpError(503, 'MEDIA_SERVICE_UNAVAILABLE', '媒体履约服务未启用，无法执行远端迁移导入')
    }

    const targetUser = await prisma.user.findUnique({ where: { id: targetUserId }, select: { id: true } })
    if (!targetUser) throw badRequest('目标用户不存在')

    // Global atomic idempotency claim BEFORE touching remote media-core (serializes concurrent
    // calls and cross-admin replays on the same operationKey).
    const cmdInput = { targetUserId, durationDays, legacyFolder, embyUserId, embyUsername }
    const receiptId = `media:legacy_grant:${operationKey}`
    const expectedHash = requestHash({ scope: 'media.legacy_grant', input: cmdInput })
    const claimToken = randomUUID()
    const claimNowMs = Date.now()
    const claimOutcome = await prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`governance-command:${receiptId}`}, 0))`
      const existingReceipt = await tx.adminCommandReceipt.findUnique({ where: { id: receiptId } })
      if (existingReceipt) {
        if (existingReceipt.scope !== 'media.legacy_grant' || existingReceipt.requestHash !== expectedHash) {
          throw governanceConflict('IDEMPOTENCY_KEY_REUSED', '幂等键已经用于另一项操作')
        }
        const safe = (existingReceipt.resultSafe ?? {}) as Record<string, unknown>
        if (safe.state === 'completed' && safe.response) {
          return { mode: 'replay' as const, response: safe.response }
        }
        const leaseUntilMs = Number(safe.leaseUntilMs ?? 0)
        if (safe.state === 'in_progress' && leaseUntilMs > claimNowMs) {
          throw conflict('相同的迁移操作正在执行中，请稍后重试')
        }
        await tx.adminCommandReceipt.update({
          where: { id: receiptId },
          data: {
            actorUserId: actorId,
            resultSafe: { state: 'in_progress', claimToken, leaseUntilMs: claimNowMs + 60_000 },
          },
        })
        return { mode: 'claimed' as const }
      }

      const existingGrant = await tx.mediaEntitlementGrant.findUnique({
        where: { operationKey },
        include: { pass: { select: { userId: true } } },
      })
      if (existingGrant) {
        throw conflict('迁移幂等键已被历史记录占用且缺少原始参数凭据，请使用新的 operationKey')
      }

      await tx.adminCommandReceipt.create({
        data: {
          id: receiptId,
          actorUserId: actorId,
          scope: 'media.legacy_grant',
          requestHash: expectedHash,
          resultSafe: { state: 'in_progress', claimToken, leaseUntilMs: claimNowMs + 60_000 },
        },
      })
      return { mode: 'claimed' as const }
    })

    if (claimOutcome.mode === 'replay') {
      res.json(claimOutcome.response)
      return
    }

    const releaseClaim = async (removeRow: boolean) => {
      await prisma.$transaction(async tx => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`governance-command:${receiptId}`}, 0))`
        const cur = await tx.adminCommandReceipt.findUnique({ where: { id: receiptId } })
        const safe = (cur?.resultSafe ?? {}) as Record<string, unknown>
        if (!cur || safe.state !== 'in_progress' || safe.claimToken !== claimToken) return
        if (removeRow) {
          await tx.adminCommandReceipt.delete({ where: { id: receiptId } })
        } else {
          await tx.adminCommandReceipt.update({
            where: { id: receiptId },
            data: { resultSafe: { state: 'in_progress', claimToken, leaseUntilMs: 0 } },
          })
        }
      })
    }

    // Import remote principal first in DISABLED/inactive state (and verify Emby disabled)
    // so a local PG rollback can never leave an unauthorized enabled principal on media-core.
    if (hasAllImport) {
      if (!config.mediaPass.enabled) {
        await releaseClaim(true)
        throw new HttpError(503, 'MEDIA_SERVICE_UNAVAILABLE', '媒体履约服务未启用，无法执行远端迁移导入')
      }
      try {
        await callMediaCore('/internal/migration/import', {
          serviceNamespace: config.mediaPass.namespace,
          userId: targetUserId,
          pikpakRootPath: legacyFolder,
          embyUserId,
          embyUsername,
          enforceDisabled: true,
        })
      } catch (err) {
        if (err instanceof MediaCoreTransportError) {
          const definitive4xx = err.httpStatus === 400 || err.httpStatus === 403 || err.httpStatus === 409
          await releaseClaim(definitive4xx)
          if (err.httpStatus === 409) throw conflict('远端媒体主体映射冲突，请人工核验')
          if (err.httpStatus === 403) throw forbidden('受保护的 Emby 账号或目录禁止迁移导入')
          if (err.httpStatus === 400) throw badRequest('远端迁移参数校验未通过')
          throw new HttpError(502, 'MEDIA_SERVICE_UNAVAILABLE', '远端媒体迁移导入失败，请稍后重试')
        }
        await releaseClaim(false)
        throw err
      }
    }

    let result: Record<string, unknown>
    try {
      result = await prisma.$transaction(async tx => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`governance-command:${receiptId}`}, 0))`
        const cur = await tx.adminCommandReceipt.findUnique({ where: { id: receiptId } })
        const safe = (cur?.resultSafe ?? {}) as Record<string, unknown>
        if (!cur || cur.requestHash !== expectedHash) {
          throw governanceConflict('IDEMPOTENCY_KEY_REUSED', '幂等键状态已变化')
        }
        if (safe.state === 'completed' && safe.response) {
          return safe.response as Record<string, unknown>
        }
        if (safe.claimToken !== claimToken) {
          throw conflict('迁移操作认领租约已变更，请重试')
        }
        const granted = await grantLegacyPassInTx(tx, {
          userId: targetUserId,
          durationDays,
          operationKey,
        })
        await writeGovernanceAudit(tx, actorId, 'media.legacy_grant.created', 'user', targetUserId, {
          durationDays,
          operationKey,
          legacyFolder: legacyFolder || null,
          policyVersion: granted.pass.policyVersion,
        })
        const response = {
          ok: true,
          created: granted.created,
          userId: granted.pass.userId,
          expiresAt: granted.pass.expiresAt ? granted.pass.expiresAt.toISOString() : null,
          policyVersion: granted.pass.policyVersion,
        }
        await tx.adminCommandReceipt.update({
          where: { id: receiptId },
          data: { resultSafe: { state: 'completed', response } },
        })
        return response
      })
    } catch (err) {
      await releaseClaim(false).catch(() => {})
      throw err
    }
    notifyMediaEntitlementWorkers()

    res.json(result)
  } catch (err) {
    next(err)
  }
})

router.post('/admin/defer-purge', requireAdmin, requireMfaIfAdmin, async (req, res, next) => {
  try {
    const actorId = req.user!.userId
    const body = (req.body ?? {}) as Record<string, unknown>
    const targetUserId = Number(body.userId)
    const extraDays = Number(body.extraDays)
    const operationKey = extractIdempotencyKey(req, 'requestId')
    if (!Number.isInteger(targetUserId) || targetUserId <= 0) throw badRequest('userId 无效')

    const result = await prisma.$transaction(tx =>
      commandInTx(
        tx,
        actorId,
        'media.defer_purge',
        operationKey,
        { targetUserId, extraDays },
        async () => {
          const updated = await deferPurgeGraceInTx(tx, targetUserId, extraDays)
          await writeGovernanceAudit(tx, actorId, 'media.grace.deferred', 'user', targetUserId, {
            extraDays,
            operationKey,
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
      ),
    )
    notifyMediaEntitlementWorkers()
    res.json(result)
  } catch (err) {
    next(err)
  }
})

router.post('/admin/reconcile', requireAdmin, requireMfaIfAdmin, async (req, res, next) => {
  try {
    const actorId = req.user!.userId
    const body = (req.body ?? {}) as Record<string, unknown>
    const targetUserId = body.userId !== undefined ? Number(body.userId) : undefined
    if (targetUserId !== undefined && (!Number.isInteger(targetUserId) || targetUserId <= 0)) {
      throw badRequest('userId 无效')
    }
    const redriveFailedOutbox = body.redriveFailedOutbox !== false
    const syncRemoteVersions = body.syncRemoteVersions !== false
    const paidJobCursor = body.paidJobCursor !== undefined ? Number(body.paidJobCursor) : undefined
    if (paidJobCursor !== undefined && (!Number.isSafeInteger(paidJobCursor) || paidJobCursor < 0)) {
      throw badRequest('paidJobCursor 无效')
    }

    const summary = await reconcileMediaPasses({
      userId: targetUserId,
      redriveFailedOutbox,
      syncRemoteVersions,
      paidJobCursor,
    })
    await prisma.$transaction(tx =>
      writeGovernanceAudit(tx, actorId, 'media.reconcile.executed', 'user', targetUserId ?? null, {
        redriveFailedOutbox,
        syncRemoteVersions,
        ...summary,
      }),
    )
    res.json({ ok: true, ...summary })
  } catch (err) {
    next(err)
  }
})

export { router as mediaWebRoutes }
