import { createHash } from 'node:crypto'
import type { NextFunction, Request, Response } from 'express'
import type { Prisma } from '@prisma/client'
import { checkBuyerChannelDailyLimit } from '../../lib/ai/csBuyerDailyLimit.js'
import {
  checkCsCircuitReadOnly,
  merchantBurnCircuitScope,
  merchantCircuitScope,
  PLATFORM_CIRCUIT_SCOPE,
} from '../../lib/ai/csCircuitBreaker.js'
import {
  aiCustomerServiceEnabled,
  getAiRuntimeConfig,
  isAiOutboundHardDisabled,
} from '../../lib/ai/runtimeConfig.js'
import { HttpError } from '../../lib/httpError.js'
import { emitCsSyncInTx } from '../../lib/realtimeCsSync.js'
import { isRolloutModeCoveringMerchant, type CustomerServiceRolloutMode } from '../../lib/systemConfig.js'
import { isAccountBanned } from '../accountGovernance/status.js'
import {
  CUSTOMER_SERVICE_AI_DISCLOSURE_EFFECTIVE_AT,
  CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION,
  isValidCsAiDisclosureVersion,
} from '../legal/documents.js'
import type { MerchantCsConfigReadSnapshot } from '../merchantCustomerService/index.js'
import { merchantCapabilities } from '../merchantGovernance/accessPolicy.js'
import { NotificationDispatcher, type PreSalesNotificationType } from '../notifications/dispatcher.js'
import { merchantMemberIds } from '../support/merchantMembers.js'

export type Tx = Prisma.TransactionClient

/** Stable canonical SHA-256 hash for idempotency payload comparison. */
export function contentHash(value: unknown): string {
  const canonical = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(canonical)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.keys(v as Record<string, unknown>)
              .sort()
              .map((k) => [k, canonical((v as Record<string, unknown>)[k])]),
          )
        : v
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex')
}

export function idempotencyReused() {
  return new HttpError(409, 'IDEMPOTENCY_KEY_REUSED', '同一幂等键不能用于不同内容')
}

/**
 * V1 pre-sales is strictly plain-text only (Owner 2026-12-19 decision, E4 ⑤).
 * Reject multipart uploads or any attachment/image/file payload at entry.
 */
export function rejectPreSalesAttachments(req: Request, _res: Response, next: NextFunction) {
  const contentType = req.header('content-type') ?? ''
  if (/multipart\/form-data/i.test(contentType)) {
    next(new HttpError(400, 'CS_ATTACHMENTS_NOT_SUPPORTED', 'V1 售前咨询仅支持纯文本消息，不支持上传图片或文件附件'))
    return
  }
  const body = req.body as Record<string, unknown> | undefined
  if (body && typeof body === 'object') {
    for (const forbiddenKey of ['attachments', 'images', 'files', 'attachmentIds', 'imageUrls']) {
      if (Object.prototype.hasOwnProperty.call(body, forbiddenKey) && body[forbiddenKey] !== undefined) {
        next(new HttpError(400, 'CS_ATTACHMENTS_NOT_SUPPORTED', 'V1 售前咨询仅支持纯文本消息，不支持上传图片或文件附件'))
        return
      }
    }
  }
  next()
}

/**
 * Validate optional `aiDisclosureVersion`.
 * - Omitted / undefined -> null (legacy client; human loop works normally, AI disabled for this message).
 * - Provided -> must match current `privacy` v1.2, else 409 `LEGAL_AGREEMENT_STALE`.
 */
export function normalizeAiDisclosureVersion(raw: string | undefined): string | null {
  if (raw === undefined) return null
  if (!isValidCsAiDisclosureVersion(raw)) {
    throw new HttpError(
      409,
      'LEGAL_AGREEMENT_STALE',
      `客服 AI 告知版本已更新，请确认隐私政策 v${CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION} 后重试`,
    )
  }
  return CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION
}

export async function appendPreSalesEvent(
  tx: Tx,
  conversationId: number,
  eventCode: string,
  body: string,
  now = new Date(),
) {
  return tx.preSalesMessage.create({
    data: {
      conversationId,
      authorUserId: null,
      authorRole: 'system',
      senderType: 'system',
      kind: 'event',
      body,
      eventCode,
      createdAt: now,
    },
  })
}

export async function readAiRuntimeForCs(tx: Tx) {
  const settings = await getAiRuntimeConfig(tx)
  return {
    enabled: settings.enabled,
    customerServiceAiEnabled: settings.customerServiceAiEnabled,
    customerServiceAiAudience: settings.customerServiceAiAudience,
    apiKeyConfigured: Boolean(settings.apiKey) && !settings.credentialError,
    ready: aiCustomerServiceEnabled(settings),
    version: settings.version,
  }
}

export function isAiAudienceCoveringMerchant(audience: string, isPilotMerchant: boolean): boolean {
  return audience === 'all' || (audience === 'pilot' && isPilotMerchant)
}

/**
 * Evaluate whether a buyer pre-sales message may enqueue an AI auto-reply task (Checkpoint ① / S4).
 * Checks:
 * - `!AI_OUTBOUND_HARD_DISABLED`
 * - rollout mode, full pre-sales AI predicate (`preSalesEnabled && preSalesAiEnabled && !aiPaused`)
 * - published knowledge version & remaining quota >= 1
 * - valid disclosure version & effectiveAt
 * - platform `AiRuntimeConfig` + decryptable API key (`aiCustomerServiceEnabled`)
 * - shared 3-scope circuit breaker read-only (`merchant:<id>`, `merchant_burn:<id>`, `platform`)
 * - quick cross-shop pre-sales buyer daily limit pre-check
 */
export async function checkPreSalesAiEnqueueEligibility(
  tx: Tx,
  input: {
    merchantId: number
    buyerUserId: number
    rolloutMode: CustomerServiceRolloutMode
    merchantPilot: boolean
    csConfig: MerchantCsConfigReadSnapshot
    remainingReplies: number
    aiDisclosureVersion: string | null
    dbNow: Date
  },
): Promise<{ eligible: boolean; runtimeVersion: number }> {
  if (isAiOutboundHardDisabled()) {
    return { eligible: false, runtimeVersion: 0 }
  }
  if (!isRolloutModeCoveringMerchant(input.rolloutMode, input.merchantPilot)) {
    return { eligible: false, runtimeVersion: 0 }
  }
  if (!input.csConfig.preSalesEnabled || !input.csConfig.preSalesAiEnabled || input.csConfig.aiPaused) {
    return { eligible: false, runtimeVersion: 0 }
  }
  if (!input.csConfig.activeKnowledgeVersionId || input.remainingReplies < 1) {
    return { eligible: false, runtimeVersion: 0 }
  }
  if (
    !isValidCsAiDisclosureVersion(input.aiDisclosureVersion)
    || input.dbNow.getTime() < CUSTOMER_SERVICE_AI_DISCLOSURE_EFFECTIVE_AT.getTime()
  ) {
    return { eligible: false, runtimeVersion: 0 }
  }
  const runtime = await readAiRuntimeForCs(tx)
  if (
    !runtime.ready
    || !isAiAudienceCoveringMerchant(runtime.customerServiceAiAudience, input.merchantPilot)
  ) {
    return { eligible: false, runtimeVersion: runtime.version }
  }

  const [circuit, dailyLimit] = await Promise.all([
    checkCsCircuitReadOnly(
      [
        merchantCircuitScope(input.merchantId),
        merchantBurnCircuitScope(input.merchantId),
        PLATFORM_CIRCUIT_SCOPE,
      ],
      tx,
      input.dbNow,
    ),
    checkBuyerChannelDailyLimit(tx, {
      channel: 'pre_sales',
      buyerUserId: input.buyerUserId,
      dbNow: input.dbNow,
    }),
  ])
  if (circuit.open || !dailyLimit.allowed) {
    return { eligible: false, runtimeVersion: runtime.version }
  }

  return { eligible: true, runtimeVersion: runtime.version }
}

/**
 * Emit zero-body `cs.sync` to the buyer (if unbanned) and to eligible shop
 * members (`history.read`, excluding buyerUserId and banned accounts) in-tx.
 */
export async function emitPreSalesCsSyncInTx(
  tx: Tx,
  conv: { merchantId: number; buyerUserId: number },
  trigger: string,
): Promise<void> {
  if (!(await isAccountBanned(conv.buyerUserId, tx))) {
    await emitCsSyncInTx(tx, conv.buyerUserId, 'buyer', trigger)
  }

  const merchant = await tx.merchant.findUnique({
    where: { id: conv.merchantId },
    select: { id: true, userId: true, status: true, user: { select: { role: true } } },
  })
  if (!merchant) return
  const ownerBanned = await isAccountBanned(merchant.userId, tx)
  if (!merchantCapabilities(merchant.status, ownerBanned, merchant.user.role).includes('history.read')) {
    return
  }
  const members = await merchantMemberIds(tx, conv.merchantId)
  const eligibleMembers: number[] = []
  for (const uid of members) {
    if (uid === conv.buyerUserId) continue
    if (await isAccountBanned(uid, tx)) continue
    eligibleMembers.push(uid)
  }
  if (eligibleMembers.length > 0) {
    await emitCsSyncInTx(tx, eligibleMembers, 'merchant', trigger)
  }
}

export async function notifyPreSalesMerchantSide(
  tx: Tx,
  conv: {
    id: number
    conversationNo: string
    merchantId: number
    buyerUserId: number
    receptionStatus?: string
    claimedByUserId?: number | null
  },
  type: PreSalesNotificationType,
  occurrenceId: number | string,
  options: { actorUserId?: number | null; everyone?: boolean } = {},
): Promise<void> {
  const members = await merchantMemberIds(tx, conv.merchantId)
  const activeClaimant =
    conv.claimedByUserId
    && (conv.receptionStatus === undefined || conv.receptionStatus === 'human_active')
    && members.includes(conv.claimedByUserId)
      ? conv.claimedByUserId
      : null
  const recipients = options.everyone || !activeClaimant ? members : [activeClaimant]
  for (const userId of new Set(recipients)) {
    if (!userId || userId === options.actorUserId || userId === conv.buyerUserId) continue
    if (await isAccountBanned(userId, tx)) continue
    await NotificationDispatcher.emitPreSales(
      {
        type,
        recipientUserId: userId,
        recipientRole: 'merchant',
        conversation: { id: conv.id, conversationNo: conv.conversationNo, merchantId: conv.merchantId },
        occurrenceId,
      },
      tx,
    )
  }
}
