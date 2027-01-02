import type { Prisma } from '@prisma/client'
import { config } from '../../config/index.js'
import type { FulfillmentProvider } from '../../extension-contracts/fulfillment.js'
import { lockUserGovernanceInTx } from '../../lib/accountGovernanceHooks.js'
import { badRequest, conflict } from '../../lib/httpError.js'
import { notifyMediaGiftEligibilityWorker } from '../../lib/mediaGiftEligibilityHook.js'
import { prisma } from '../../lib/prisma.js'
import { createJobFulfillmentProvider } from '../../modules/fulfillment/jobProvider.js'
import {
  ensureAndLockMediaPassInTx,
  grantMediaEntitlementInTx,
  revokeMediaGrantForOrderInTx,
} from '../../modules/mediaEntitlements/ledger.js'
import {
  startMediaGiftEligibilityWorker,
  stopMediaGiftEligibilityWorker,
} from '../../modules/mediaEntitlements/giftEligibilityWorker.js'
import {
  startMediaLifecycleCron,
  stopMediaLifecycleCron,
} from '../../modules/mediaEntitlements/lifecycleCron.js'
import {
  notifyMediaEntitlementWorkers,
  startMediaEntitlementOutboxWorker,
  stopMediaEntitlementOutboxWorker,
} from '../../modules/mediaEntitlements/outboxWorker.js'
import { MEDIA_PASS_PROVIDER_ID, resolveMediaSku, type MediaSkuSpec } from '../../modules/mediaEntitlements/skuPolicy.js'
import { hasOutstandingPaidMediaOrder } from '../../modules/mediaEntitlements/tgBindGift.js'
import { mediaPassAdapter } from './adapter.js'

/**
 * Determine whether an expired/inactive unready MediaPass can be recovered via a base-pass
 * (`pass_days`) checkout without bypassing active provisioning or `needs_manual` gates:
 * - Expired unprovisioned welcome pass (`awaiting_username`)
 * - Expired/refunded pass whose Emby principal was already durably prepared (`principalPreparedAt != null`)
 *   and has NO outstanding (`pending`/`failed`) `provision_and_sync` or `policy_sync` outbox events.
 * Renewal still enters `provisioning` until enabled `policy_sync` strictly confirms readiness!
 */
async function isRecoverableExpiredPass(
  db: typeof prisma | Prisma.TransactionClient,
  pass: {
    id: number
    lifecycleState: string
    provisioningState: string
    principalPreparedAt: Date | null
    expiresAt: Date | null
  },
  spec: MediaSkuSpec,
  now: Date,
): Promise<boolean> {
  if (spec.kind !== 'pass_days') return false
  if (pass.expiresAt && pass.expiresAt.getTime() > now.getTime()) return false
  if (['purging', 'purged'].includes(pass.lifecycleState)) return false
  if (pass.provisioningState === 'awaiting_username') return true
  if (
    (pass.provisioningState === 'provisioning' || pass.provisioningState === 'retrying') &&
    pass.principalPreparedAt !== null
  ) {
    const activeProvisionOrSync = await db.mediaEntitlementOutbox.findFirst({
      where: {
        passId: pass.id,
        eventType: { in: ['provision_and_sync', 'policy_sync'] },
        status: { in: ['pending', 'failed'] },
      },
      select: { id: true },
    })
    return activeProvisionOrSync === null
  }
  return false
}

async function reopenDeferredGiftEligibilityInTx(
  tx: Prisma.TransactionClient,
  userId: number,
  excludeOrderId: number,
): Promise<void> {
  await lockUserGovernanceInTx(tx, userId)
  if (await hasOutstandingPaidMediaOrder(tx, userId, excludeOrderId)) return
  await tx.mediaGiftEligibilityCheck.updateMany({
    where: {
      userId,
      OR: [
        { status: 'cooldown', lastError: 'PAID_ORDER_IN_PROGRESS' },
        { status: 'pending' },
      ],
    },
    data: {
      status: 'pending',
      nextAttemptAt: new Date(),
      lastError: null,
      generation: { increment: 1 },
    },
  })
}

export function createMediaPassProvider(): FulfillmentProvider {
  const base = createJobFulfillmentProvider(mediaPassAdapter)
  const baseCheckout = base.checkout!

  return {
    ...base,
    ownsExpiryReminders: true,

    checkout: {
      async preview({ userId, offer, extensionInput, purchaseForm }) {
        if (Object.keys(extensionInput).length > 0) {
          throw badRequest('媒体通行证商品不接收扩展购买参数')
        }
        const basePreview = await baseCheckout.preview!({ userId, offer, extensionInput, purchaseForm })
        if (basePreview.unpurchasableReason) return basePreview

        const spec = resolveMediaSku(offer.externalSku)
        if (!spec) {
          return { unpurchasableReason: '该媒体商品 SKU 配置不受支持，请联系管理员' }
        }
        const pass = await prisma.mediaPass.findUnique({
          where: { userId },
          select: {
            id: true,
            lifecycleState: true,
            provisioningState: true,
            principalPreparedAt: true,
            readyAt: true,
            expiresAt: true,
            effectiveQuotaBytes: true,
          },
        })
        if (pass?.lifecycleState === 'purging') {
          return { unpurchasableReason: '您的媒体空间正在清理锁定中，请稍后再试或联系管理员' }
        }
        const now = new Date()
        if (pass && pass.provisioningState !== 'ready' && !(await isRecoverableExpiredPass(prisma, pass, spec, now))) {
          return {
            unpurchasableReason:
              pass.provisioningState === 'awaiting_username'
                ? '媒体账号尚未完成首次用户名设置，请先在 Telegram 完成设置后再下单'
                : '媒体账号正在首次开通处理中或待核验，请完成初始化后再下单',
          }
        }
        if ((!pass || !pass.readyAt) && await hasOutstandingPaidMediaOrder(prisma, userId)) {
          return { unpurchasableReason: '您已有一笔媒体通行证开通订单正在处理中，请稍候完成后再下单' }
        }
        const passActive = Boolean(pass?.expiresAt && pass.expiresAt.getTime() > now.getTime())
        if (spec.kind === 'quota' && !passActive) {
          return { unpurchasableReason: '请先开通或续费有效的媒体通行证，再购买云盘扩容包' }
        }
        return {
          fields: {
            mediaPass: {
              sku: spec.sku,
              kind: spec.kind,
              durationDays: spec.durationDays,
              quotaBytes: spec.quotaBytes.toString(),
              currentExpiresAt: pass?.expiresAt ? pass.expiresAt.toISOString() : null,
              currentLifecycleState: pass?.lifecycleState ?? 'inactive',
              passShorterThanQuotaPack:
                spec.kind === 'quota' &&
                pass?.expiresAt != null &&
                pass.expiresAt.getTime() - now.getTime() < spec.durationDays * 24 * 60 * 60 * 1000,
            },
          },
        }
      },

      async prepare({ userId, offer, extensionInput, idempotencyKey }) {
        if (!config.mediaPass.enabled) {
          throw badRequest('媒体通行证服务暂不可用，请稍后再试')
        }
        if (Object.keys(extensionInput).length > 0) {
          throw badRequest('媒体通行证商品不接收扩展购买参数')
        }
        if (!idempotencyKey) {
          throw badRequest('媒体通行证下单需要 Idempotency-Key')
        }
        const spec = resolveMediaSku(offer.externalSku)
        if (!spec) {
          throw badRequest('该媒体商品 SKU 配置不受支持，请联系管理员')
        }
        return {
          monexusUserId: userId,
          sku: spec.sku,
          serviceNamespace: config.mediaPass.namespace,
        }
      },

      async validateInTx(tx, args) {
        const target = await baseCheckout.validateInTx(tx, args) as { sku: string; input: Record<string, unknown> }
        const spec = resolveMediaSku(target.sku)
        if (!spec) throw badRequest('媒体商品 SKU 配置无效')

        const pass = await tx.mediaPass.findUnique({
          where: { userId: args.userId },
          select: {
            id: true,
            lifecycleState: true,
            provisioningState: true,
            principalPreparedAt: true,
            readyAt: true,
            expiresAt: true,
          },
        })
        const now = new Date()
        if (pass?.lifecycleState === 'purging') {
          throw conflict('您的媒体空间正在清理锁定中，暂无法下单')
        }
        if (pass && pass.provisioningState !== 'ready' && !(await isRecoverableExpiredPass(tx, pass, spec, now))) {
          throw conflict(
            pass.provisioningState === 'awaiting_username'
              ? '请先在 Telegram 完成 Emby 用户名设置后再下单'
              : '媒体账号尚未完成首次开通初始化，请稍候完成后再下单',
          )
        }
        if (spec.kind === 'quota') {
          if (!pass?.expiresAt || pass.expiresAt.getTime() <= now.getTime()) {
            throw conflict('购买扩容包需要先持有有效的媒体通行证')
          }
        }
        return target
      },

      async createTaskInTx(tx, args) {
        const target = args.target as { sku: string; input: Record<string, unknown> }
        const spec = resolveMediaSku(target.sku)
        if (!spec) throw badRequest('媒体商品 SKU 配置无效')
        const userId = Number(target.input?.monexusUserId)
        if (!Number.isInteger(userId) || userId <= 0) {
          throw conflict('媒体商品下单缺少有效用户归属')
        }
        const now = new Date()

        // Lock order: PointAccount (already held by checkout) -> Governance -> MediaPass -> Offer -> FulfillmentJob.
        // Serializes first-time paid checkout cleanly against concurrent TG welcome-gift grants!
        await lockUserGovernanceInTx(tx, userId)
        const existingPass = await tx.mediaPass.findUnique({
          where: { userId },
          select: { id: true },
        })
        if (existingPass) {
          await tx.$queryRaw`SELECT "id" FROM "MediaPass" WHERE "id" = ${existingPass.id} FOR UPDATE`
        }
        const pass = existingPass
          ? await tx.mediaPass.findUnique({
              where: { id: existingPass.id },
              select: {
                id: true,
                lifecycleState: true,
                provisioningState: true,
                principalPreparedAt: true,
                readyAt: true,
                expiresAt: true,
              },
            })
          : null

        if (pass?.lifecycleState === 'purging') {
          throw conflict('您的媒体空间正在清理锁定中，暂无法下单')
        }
        if (pass && pass.provisioningState !== 'ready' && !(await isRecoverableExpiredPass(tx, pass, spec, now))) {
          throw conflict(
            pass.provisioningState === 'awaiting_username'
              ? '请先在 Telegram 完成 Emby 用户名设置后再下单'
              : '媒体账号尚未完成首次开通初始化，请稍候完成后再下单',
          )
        }
        if ((!pass || !pass.readyAt) && await hasOutstandingPaidMediaOrder(tx, userId, args.orderId)) {
          throw conflict('已有媒体通行证首次开通订单正在处理中，请稍候完成后再下单')
        }
        if (spec.kind === 'quota' && (!pass?.expiresAt || pass.expiresAt.getTime() <= now.getTime())) {
          throw conflict('购买扩容包需要先持有有效的媒体通行证')
        }

        return baseCheckout.createTaskInTx(tx, args)
      },
    },

    async prepareDeliveryInTx(tx, { orderId, operationKey, sku, inputSnapshot, evidence }) {
      const userId = Number(inputSnapshot.monexusUserId)
      if (!Number.isInteger(userId) || userId <= 0) {
        throw conflict('履约任务缺少有效的用户归属快照')
      }
      const ref = typeof evidence.reference === 'string' ? evidence.reference.trim() : ''
      if (!ref) {
        // Blocks operator manual confirmation unless remote resource prep evidence was recorded.
        throw conflict('媒体订单交付前必须具备远端资源准备凭据')
      }
      const res = await grantMediaEntitlementInTx(tx, {
        userId,
        orderId,
        operationKey,
        sku,
      })
      // Populate initial Emby username ONLY when PostgreSQL has no established or renamed
      // username yet (never let a delayed paid fulfillment evidence overwrite a completed rename!).
      const embyUsername = typeof evidence.embyUsername === 'string' && evidence.embyUsername.trim()
        ? evidence.embyUsername.trim()
        : undefined
      if (
        embyUsername &&
        !res.pass.embyUsername &&
        !res.pass.pendingRenameUsername &&
        res.pass.renameGeneration === 0
      ) {
        await tx.mediaPass.update({
          where: { id: res.pass.id },
          data: { embyUsername },
        })
      }
      return { expiresAtOverride: res.expiresAtOverride }
    },

    async afterOrderDelivered(_orderId) {
      notifyMediaEntitlementWorkers()
    },

    async onOrderRefundedInTx(tx, orderId) {
      await base.onOrderRefundedInTx(tx, orderId)
      await revokeMediaGrantForOrderInTx(tx, orderId, 'order_refunded')
      // If an undelivered media_pass job was manually cancelled/refunded after a remote dispatch
      // (job.status === 'cancelled' so jobProvider will no longer claim it), durably enqueue a
      // transactional `fulfillment_cancel` outbox event so media-core reliably persists
      // `cancel_requested_at` with automatic retries even across media-core outages.
      const job = await tx.fulfillmentJob.findUnique({
        where: { orderId },
        select: {
          providerId: true,
          status: true,
          attempts: true,
          remoteAcceptedAt: true,
          operationKey: true,
          inputSnapshot: true,
          order: { select: { userId: true } },
        },
      })
      if (
        job &&
        job.providerId === MEDIA_PASS_PROVIDER_ID &&
        job.status === 'cancelled' &&
        (job.attempts > 0 || job.remoteAcceptedAt != null)
      ) {
        const snap = (job.inputSnapshot ?? {}) as Record<string, unknown>
        const userId = Number(snap.monexusUserId ?? job.order.userId)
        if (Number.isInteger(userId) && userId > 0) {
          const pass = await ensureAndLockMediaPassInTx(tx, userId)
          const eventId = `fulfillment_cancel:${job.operationKey}`
          await tx.mediaEntitlementOutbox.upsert({
            where: { eventId },
            create: {
              eventId,
              passId: pass.id,
              policyVersion: pass.policyVersion,
              eventType: 'fulfillment_cancel',
              payload: {
                operationKey: job.operationKey,
                orderId,
                userId,
              },
            },
            update: {
              status: 'pending',
              nextAttemptAt: new Date(),
              leaseToken: null,
              leaseUntil: null,
              lastError: null,
            },
          })
        }
      }
      // If a first-time paid order was refunded before granting a pass, immediately release any
      // gift eligibility check that was deferred due to PAID_ORDER_IN_PROGRESS under governance lock.
      const orderOwnerId = job?.order.userId
      if (orderOwnerId) {
        await reopenDeferredGiftEligibilityInTx(tx, orderOwnerId, orderId)
      }
    },

    async onUndeliveredRefundInTx(tx, orderId) {
      const order = await tx.order.findUnique({
        where: { id: orderId },
        select: { userId: true },
      })
      if (order) {
        await reopenDeferredGiftEligibilityInTx(tx, order.userId, orderId)
      }
    },

    async afterOrderRefunded(orderId) {
      await base.afterOrderRefunded?.(orderId)
      notifyMediaEntitlementWorkers()
      notifyMediaGiftEligibilityWorker()
    },

    startBackgroundJobs() {
      startMediaEntitlementOutboxWorker()
      startMediaGiftEligibilityWorker()
      startMediaLifecycleCron()
    },

    async stopBackgroundJobs() {
      stopMediaLifecycleCron()
      await stopMediaGiftEligibilityWorker()
      await stopMediaEntitlementOutboxWorker()
    },
  }
}

export { MEDIA_PASS_PROVIDER_ID }
