import { Prisma } from '@prisma/client'
import { aiCustomerServiceEnabled, getAiRuntimeConfig } from '../../lib/ai/runtimeConfig.js'
import { businessNumber } from '../../lib/businessNumber.js'
import {
  loadPreSalesBuyerListSummariesBatch,
  type ConversationListSummary,
  type PreSalesLastMessagePreview,
} from '../../lib/conversationListSummaries.js'
import {
  countPreSalesUnreadByConversationIds,
  getPublicReceiptMessageId,
  type PeerReadReceipt,
  upsertReadCursorMonotonic,
} from '../../lib/conversationReadState.js'
import {
  lockAccountGovernanceSharedAsc,
  lockMerchantRowShared,
  lockPlatformAiConfigShared,
  lockPreSalesBuyerCreate,
  lockPreSalesConversationForUpdate,
  lockPreSalesWriteIdempotency,
  readDbClockTimestamp,
} from '../../lib/csLocks.js'
import { readBuyerShopCsStatus } from '../../lib/csPresenceSync.js'
import { badRequest, conflict, forbidden, HttpError, notFound, tooManyRequests } from '../../lib/httpError.js'
import { csPreSalesEventsTotal } from '../../lib/metrics.js'
import { resolvePagination } from '../../lib/pagination.js'
import { prisma } from '../../lib/prisma.js'
import {
  isCurrentlyPubliclyVisible,
  resolveProductAudience,
} from '../../lib/productCatalog/visibility.js'
import { publishCsSyncBestEffort } from '../../lib/realtimeCsSync.js'
import {
  getCsRolloutMode,
  getSystemConfigValue,
  getSystemConfigValues,
  isRolloutModeCoveringMerchant,
} from '../../lib/systemConfig.js'
import type { AuthPayload } from '../../middlewares/auth.js'
import { isAccountBanned } from '../accountGovernance/status.js'
import {
  readMerchantActiveServicePeriod,
  readPeriodGroupLogicalState,
  readPeriodGroupLogicalStatesBatch,
  type LogicalPeriodGroupState,
} from '../customerServiceBilling/index.js'
import { enqueueCsAiTaskInTx, supersedeActiveTasksInTx } from '../customerServiceTasks/index.js'
import {
  CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION,
  CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT,
} from '../legal/documents.js'
import {
  readMerchantCsConfig,
  readMerchantCsServiceHoursBatch,
} from '../merchantCustomerService/index.js'
import { isOperatingMerchant } from '../merchantGovernance/accessPolicy.js'
import {
  appendPreSalesEvent,
  checkPreSalesAiEnqueueEligibility,
  contentHash,
  emitPreSalesCsSyncInTx,
  idempotencyReused,
  isAiAudienceCoveringMerchant,
  normalizeAiDisclosureVersion,
  notifyPreSalesMerchantSide,
  type Tx,
} from './core.js'
import type { BuyerPreSalesMessageInput, CreatePreSalesInput } from './schema.js'
import {
  PRE_SALES_CONVERSATION_INCLUDE,
  PRE_SALES_MESSAGE_INCLUDE,
  serializeBuyerDetail,
  serializeBuyerListItem,
} from './serializers.js'

const PRODUCT_VISIBILITY_SELECT = {
  id: true,
  name: true,
  merchantId: true,
  status: true,
  archivedAt: true,
  visibility: true,
  publicContentRevision: true,
  merchant: {
    select: {
      id: true,
      userId: true,
      name: true,
      status: true,
      customerServiceAiPilot: true,
      user: { select: { role: true } },
    },
  },
  category: { select: { id: true, guestVisibility: true } },
  guestEligibility: { select: { decision: true, reviewedRevision: true } },
} satisfies Prisma.ProductSelect

/**
 * Shared in-transaction buyer write eligibility guard (P1-07).
 * Must be called AFTER holding Slot 3 (`lockAccountGovernanceSharedAsc`) so it
 * serializes strictly against `createBan` and `acceptInvite` (`20260727`).
 */
async function assertBuyerPreSalesWriteEligibleInTx(
  tx: Tx,
  input: {
    buyerUserId: number
    merchantId: number
    ownerUserId: number
    emailRequiredMessage: string
  },
): Promise<{ ownerBanned: boolean }> {
  const [buyer, buyerBanned, ownerBanned, buyerStaffRow] = await Promise.all([
    tx.user.findUnique({ where: { id: input.buyerUserId }, select: { role: true, emailVerified: true } }),
    isAccountBanned(input.buyerUserId, tx),
    isAccountBanned(input.ownerUserId, tx),
    tx.merchantStaff.findFirst({
      where: { merchantId: input.merchantId, userId: input.buyerUserId, status: 'active' },
      select: { id: true },
    }),
  ])
  if (!buyer || buyerBanned) throw forbidden('账号已被封禁')
  if (buyer.emailVerified == null) {
    throw new HttpError(403, 'EMAIL_VERIFICATION_REQUIRED', input.emailRequiredMessage)
  }
  if (buyer.role === 'admin') {
    throw forbidden('平台管理员不能发起或参与买家售前咨询')
  }
  if (input.buyerUserId === input.ownerUserId || buyerStaffRow) {
    throw forbidden('店主与本店在职客服不能以买家身份向本店发起或发送售前消息')
  }
  return { ownerBanned }
}

/**
 * Enforce buyer-wide per-minute pre-sales message limit under Slot 0 lock (P2-03).
 * Covers BOTH initial conversation messages and follow-up messages; replays never call this.
 */
async function assertBuyerPreSalesRateLimitInTx(
  tx: Tx,
  buyerUserId: number,
  limitPerMin: number,
  dbNow: Date,
): Promise<void> {
  const oneMinAgo = new Date(dbNow.getTime() - 60_000)
  const recentCount = await tx.preSalesMessage.count({
    where: {
      authorUserId: buyerUserId,
      authorRole: 'buyer',
      kind: 'message',
      createdAt: { gte: oneMinAgo },
    },
  })
  if (recentCount >= limitPerMin) {
    throw tooManyRequests('发送过于频繁，请稍后再试', 60)
  }
}

function existingPreSalesConflict(conversationNo: string) {
  return new HttpError(409, 'CONFLICT', '你在该店铺已有进行中的售前咨询', [
    { field: 'conversationNo', message: conversationNo },
  ])
}

/**
 * Evaluate pre-sales entry visibility on `/shops/:merchantId` or `/product/:id`.
 * Never leaks archived/inactive/private products or self-operated items.
 */
export async function getPreSalesEntry(
  authUser: AuthPayload | undefined,
  query: { merchantId?: number; productId?: number },
) {
  if (!query.merchantId && !query.productId) {
    throw badRequest('请提供 merchantId 或 productId')
  }

  const audience = resolveProductAudience(authUser)
  let merchantId = query.merchantId ?? null
  let productRow: Prisma.ProductGetPayload<{ select: typeof PRODUCT_VISIBILITY_SELECT }> | null = null

  if (query.productId) {
    productRow = await prisma.product.findUnique({
      where: { id: query.productId },
      select: PRODUCT_VISIBILITY_SELECT,
    })
    if (
      !productRow
      || productRow.merchantId == null
      || !isCurrentlyPubliclyVisible(productRow, audience)
      || (query.merchantId !== undefined && query.merchantId !== productRow.merchantId)
    ) {
      return { available: false, reason: 'product_unavailable' as const }
    }
    merchantId = productRow.merchantId
  }

  const merchant = productRow?.merchant
    ?? (merchantId
      ? await prisma.merchant.findUnique({
          where: { id: merchantId },
          select: {
            id: true,
            userId: true,
            name: true,
            status: true,
            customerServiceAiPilot: true,
            user: { select: { role: true } },
          },
        })
      : null)

  if (!merchant || !isOperatingMerchant(merchant.user.role, merchant.status)) {
    return { available: false, reason: 'merchant_unavailable' as const }
  }

  const dbNow = await readDbClockTimestamp(prisma)
  const [rolloutMode, ownerBanned, csConfig, activePeriod] = await Promise.all([
    getCsRolloutMode('csPreSalesMode'),
    isAccountBanned(merchant.userId),
    readMerchantCsConfig(prisma, merchant.id),
    readMerchantActiveServicePeriod(prisma, merchant.id, dbNow),
  ])

  if (
    !isRolloutModeCoveringMerchant(rolloutMode, merchant.customerServiceAiPilot)
    || ownerBanned
    || !csConfig.preSalesEnabled
    || !activePeriod
  ) {
    return { available: false, reason: 'service_unavailable' as const }
  }

  const runtime = await getAiRuntimeConfig()
  const aiEnabled = Boolean(
    aiCustomerServiceEnabled(runtime)
    && isAiAudienceCoveringMerchant(runtime.customerServiceAiAudience, merchant.customerServiceAiPilot)
    && csConfig.preSalesAiEnabled
    && !csConfig.aiPaused
    && csConfig.activeKnowledgeVersionId != null
    && (activePeriod.activeEntitlement?.remainingReplies ?? 0) >= 1,
  )

  const shopCsStatus = await readBuyerShopCsStatus(merchant.id)

  if (!authUser) {
    return {
      available: true,
      merchantId: merchant.id,
      merchantName: merchant.name,
      serviceHoursText: csConfig.serviceHoursText,
      aiEnabled,
      aiDisclosureVersion: CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION,
      requiresLogin: true,
      requiresEmailVerification: false,
      canStart: false,
      existingConversationNo: null,
      shopCsStatus,
    }
  }

  const [buyer, staffMembership, existing] = await Promise.all([
    prisma.user.findUnique({
      where: { id: authUser.userId },
      select: { role: true, emailVerified: true },
    }),
    prisma.merchantStaff.findFirst({
      where: { merchantId: merchant.id, userId: authUser.userId, status: 'active' },
      select: { id: true },
    }),
    prisma.preSalesConversation.findFirst({
      where: {
        buyerUserId: authUser.userId,
        merchantId: merchant.id,
        servicePeriodGroupId: activePeriod.periodGroupId,
        status: 'open',
      },
      select: { conversationNo: true, sourceProductId: true },
    }),
  ])

  const isShopParticipant = authUser.userId === merchant.userId || Boolean(staffMembership)
  const isAdmin = buyer?.role === 'admin'
  const requiresEmailVerification = buyer?.emailVerified == null

  return {
    available: true,
    merchantId: merchant.id,
    merchantName: merchant.name,
    serviceHoursText: csConfig.serviceHoursText,
    aiEnabled,
    aiDisclosureVersion: CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION,
    requiresLogin: false,
    requiresEmailVerification,
    canStart: !isAdmin && !isShopParticipant && !requiresEmailVerification,
    existingConversationNo: existing?.conversationNo ?? null,
    existingSourceProductId: existing?.sourceProductId ?? null,
    shopCsStatus,
  }
}

export async function listBuyerConversations(
  buyerUserId: number,
  query: { status: 'active' | 'closed' | 'all'; page?: number; pageSize?: number },
) {
  const { page, pageSize } = await resolvePagination(query.page, query.pageSize)
  const where: Prisma.PreSalesConversationWhereInput = {
    buyerUserId,
    ...(query.status === 'active'
      ? { status: { in: ['open', 'grace'] } }
      : query.status === 'closed'
        ? { status: 'closed' }
        : {}),
  }

  // P1-02: read conversation rows, logical states, unread counts, previews, and receipts within a single
  // REPEATABLE READ snapshot so concurrent merchant replies never yield torn status/unread/lastMessage state.
  const { rows, total, logicalStates, serviceHours, unreadCounts, summaryMap } = await prisma.$transaction(
    async (tx) => {
      const [dbNow, rows, total, receiptsEnabled] = await Promise.all([
        readDbClockTimestamp(tx),
        tx.preSalesConversation.findMany({
          where,
          include: PRE_SALES_CONVERSATION_INCLUDE,
          orderBy: [{ lastActivityAt: 'desc' }, { id: 'desc' }],
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        tx.preSalesConversation.count({ where }),
        getSystemConfigValue('csReadReceiptsEnabled', tx),
      ])

      if (rows.length === 0) {
        return {
          rows,
          total,
          logicalStates: new Map<number, LogicalPeriodGroupState>(),
          serviceHours: new Map<number, string | null>(),
          unreadCounts: new Map<number, number>(),
          summaryMap: new Map<number, ConversationListSummary<PreSalesLastMessagePreview>>(),
        }
      }

      const [logicalStates, serviceHours, unreadCounts, summaryMap] = await Promise.all([
        readPeriodGroupLogicalStatesBatch(tx, rows.map((r) => r.servicePeriodGroupId), dbNow),
        readMerchantCsServiceHoursBatch(tx, rows.map((r) => r.merchantId)),
        countPreSalesUnreadByConversationIds(tx, buyerUserId, 'buyer', rows.map((r) => r.id)),
        loadPreSalesBuyerListSummariesBatch(tx, {
          conversations: rows,
          receiptsEnabled: receiptsEnabled === 1,
          receiptEffectiveAt: CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT,
        }),
      ])
      return { rows, total, logicalStates, serviceHours, unreadCounts, summaryMap }
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  )

  return {
    items: rows.map((conv) =>
      serializeBuyerListItem(
        conv,
        logicalStates.get(conv.servicePeriodGroupId),
        serviceHours.get(conv.merchantId) ?? null,
        unreadCounts.get(conv.id) ?? 0,
        summaryMap.get(conv.id) ?? { lastMessage: null, readByCounterparty: null },
      ),
    ),
    total,
    page,
    pageSize,
  }
}

export async function getBuyerConversation(
  buyerUserId: number,
  conversationNo: string,
  afterMessageId?: number,
) {
  const conv = await prisma.preSalesConversation.findFirst({
    where: { conversationNo, buyerUserId },
    include: PRE_SALES_CONVERSATION_INCLUDE,
  })
  if (!conv) throw notFound('售前会话不存在')

  const dbNow = await readDbClockTimestamp(prisma)
  const [messages, logicalState, csConfig, unreadMap, runtime, merchantPilot, rolloutMode, receiptsEnabled] = await Promise.all([
    prisma.preSalesMessage.findMany({
      where: {
        conversationId: conv.id,
        ...(afterMessageId != null ? { id: { gt: afterMessageId } } : {}),
      },
      include: PRE_SALES_MESSAGE_INCLUDE,
      orderBy: [{ id: 'asc' }],
    }),
    readPeriodGroupLogicalState(prisma, conv.servicePeriodGroupId, dbNow),
    readMerchantCsConfig(prisma, conv.merchantId),
    countPreSalesUnreadByConversationIds(prisma, buyerUserId, 'buyer', [conv.id]),
    getAiRuntimeConfig(),
    prisma.merchant.findUnique({
      where: { id: conv.merchantId },
      select: { userId: true, customerServiceAiPilot: true, status: true, user: { select: { role: true } } },
    }),
    getCsRolloutMode('csPreSalesMode'),
    getSystemConfigValue('csReadReceiptsEnabled'),
  ])

  let peerReadReceipt: PeerReadReceipt | null = null
  if (receiptsEnabled === 1) {
    const receiptMessageId = await getPublicReceiptMessageId(prisma, 'pre_sales', conv.id)
    if (receiptMessageId !== null) {
      // Defense-in-depth read check: stored watermark must point to an eligible post-cutoff buyer human message.
      const verified = await prisma.preSalesMessage.findFirst({
        where: {
          id: receiptMessageId,
          conversationId: conv.id,
          kind: 'message',
          authorRole: 'buyer',
          senderType: 'human',
          authorUserId: conv.buyerUserId,
          createdAt: { gte: CUSTOMER_SERVICE_READ_RECEIPT_EFFECTIVE_AT },
        },
        select: { id: true },
      })
      if (verified) {
        peerReadReceipt = { lastReadMessageId: verified.id }
      }
    }
  }

  const ownerBanned = merchantPilot ? await isAccountBanned(merchantPilot.userId) : true

  const aiEnabled = Boolean(
    conv.status === 'open'
    && logicalState?.logicalStatus === 'active'
    && merchantPilot
    && isOperatingMerchant(merchantPilot.user.role, merchantPilot.status)
    && !ownerBanned
    && isRolloutModeCoveringMerchant(rolloutMode, Boolean(merchantPilot.customerServiceAiPilot))
    && aiCustomerServiceEnabled(runtime)
    && isAiAudienceCoveringMerchant(runtime.customerServiceAiAudience, Boolean(merchantPilot.customerServiceAiPilot))
    && csConfig.preSalesEnabled
    && csConfig.preSalesAiEnabled
    && !csConfig.aiPaused
    && csConfig.activeKnowledgeVersionId != null
    && (logicalState.activeEntitlement?.remainingReplies ?? 0) >= 1,
  )

  const shopCsStatus = await readBuyerShopCsStatus(conv.merchantId)

  return serializeBuyerDetail(
    conv,
    messages,
    logicalState,
    csConfig.serviceHoursText,
    unreadMap.get(conv.id) ?? 0,
    aiEnabled,
    peerReadReceipt,
    shopCsStatus,
  )
}

/**
 * Create a new pre-sales conversation.
 * Global lock order: 0 (buyer create) -> 2 (platform config SHARE) ->
 * 3 (buyer & owner uid ASC SHARE) -> 4 (Merchant SHARE) -> 6 (MerchantCsConfig SHARE) ->
 * 7 (PeriodGroup/Entitlement SHARE) -> 8 (optional AI task enqueue).
 */
export async function createPreSalesConversation(
  buyerUserId: number,
  input: CreatePreSalesInput,
  requestKey: string,
) {
  const disclosureVersion = normalizeAiDisclosureVersion(input.aiDisclosureVersion)

  // Pure structural validation ONLY (no live product/shop DB visibility checks before replay & rollout check!).
  if (input.sourceType === 'product') {
    if (!input.productId) throw badRequest('从商品页发起售前必须提供 productId')
  } else {
    if (input.productId !== undefined) throw badRequest('从店铺页发起售前不能携带 productId')
    if (!input.merchantId) throw badRequest('从店铺页发起售前必须提供 merchantId')
  }

  // P2-04: compute idempotency hash purely from caller intent so retrying an already-succeeded
  // creation replays cleanly even if the product was subsequently unpublished or archived.
  const hash = contentHash({
    op: 'pre_sales_create',
    sourceType: input.sourceType,
    merchantId: input.merchantId ?? null,
    productId: input.productId ?? null,
    body: input.body,
    aiDisclosureVersion: disclosureVersion,
  })

  // Fast-path replay check BEFORE rollout/product visibility lookups (P2-04).
  const preReplay = await prisma.preSalesConversation.findUnique({
    where: { buyerUserId_requestKey: { buyerUserId, requestKey } },
    select: { conversationNo: true, requestHash: true, sourceType: true, initialProductId: true },
  })
  if (preReplay) {
    if (
      preReplay.requestHash !== hash
      || preReplay.sourceType !== input.sourceType
      || preReplay.initialProductId !== (input.productId ?? null)
    ) {
      throw idempotencyReused()
    }
    return getBuyerConversation(buyerUserId, preReplay.conversationNo)
  }

  let resolvedMerchantIdForP2002: number | null = input.merchantId ?? null

  try {
    const conversationNo = await prisma.$transaction(async (tx) => {
      // Slot 0: buyer creation + buyer-wide rate-limit advisory lock (P2-03).
      await lockPreSalesBuyerCreate(tx, buyerUserId)

      // Authoritative replay check under Slot 0 lock BEFORE rollout & live visibility checks (P2-04).
      const raced = await tx.preSalesConversation.findUnique({
        where: { buyerUserId_requestKey: { buyerUserId, requestKey } },
        select: { conversationNo: true, requestHash: true, sourceType: true, initialProductId: true },
      })
      if (raced) {
        if (
          raced.requestHash !== hash
          || raced.sourceType !== input.sourceType
          || raced.initialProductId !== (input.productId ?? null)
        ) {
          throw idempotencyReused()
        }
        return raced.conversationNo
      }

      // Slot 2: platform config shared lock (serializes against rollout/AI switches).
      await lockPlatformAiConfigShared(tx)
      const [rolloutMode, sysCfg] = await Promise.all([
        getCsRolloutMode('csPreSalesMode', tx),
        getSystemConfigValues(
          ['csPreSalesMaxOpenPerBuyer', 'csAiDebounceSec', 'csAiMaxDebounceWaitSec', 'csPreSalesBuyerRateLimitPerMin'],
          tx,
        ),
      ])

      // P1-10: fail closed on globally disabled feature BEFORE any product/merchant probing.
      if (rolloutMode === 'off') {
        throw new HttpError(409, 'CS_FEATURE_DISABLED', '当前暂未开放售前咨询功能')
      }

      // P1-10: resolve & validate product visibility FIRST; hidden/archived/inactive/platform -> unified 404.
      let resolvedMerchantId: number
      let initialProductId: number | null = null
      let shopOwnerUserId: number

      if (input.sourceType === 'product') {
        const product = await tx.product.findUnique({
          where: { id: input.productId! },
          select: PRODUCT_VISIBILITY_SELECT,
        })
        if (
          !product
          || product.merchantId == null
          || !product.merchant
          || !isCurrentlyPubliclyVisible(product, 'member')
        ) {
          throw notFound('商品不存在或已下架')
        }
        if (input.merchantId !== undefined && input.merchantId !== product.merchantId) {
          throw badRequest('商品与店铺不匹配')
        }
        resolvedMerchantId = product.merchantId
        initialProductId = product.id
        shopOwnerUserId = product.merchant.userId
      } else {
        const shopPointer = await tx.merchant.findUnique({
          where: { id: input.merchantId! },
          select: { id: true, userId: true },
        })
        if (!shopPointer) throw notFound('店铺不存在')
        resolvedMerchantId = shopPointer.id
        shopOwnerUserId = shopPointer.userId
      }
      resolvedMerchantIdForP2002 = resolvedMerchantId

      // Slot 3: account governance shared locks (buyer & shop owner, deduplicated ASC).
      await lockAccountGovernanceSharedAsc(tx, [buyerUserId, shopOwnerUserId])
      const { ownerBanned } = await assertBuyerPreSalesWriteEligibleInTx(tx, {
        buyerUserId,
        merchantId: resolvedMerchantId,
        ownerUserId: shopOwnerUserId,
        emailRequiredMessage: '请先完成邮箱验证后再发起售前咨询',
      })

      // Slot 4: Merchant row FOR SHARE (serializes against suspend/ban/lifecycle).
      await lockMerchantRowShared(tx, resolvedMerchantId)
      const merchant = await tx.merchant.findUnique({
        where: { id: resolvedMerchantId },
        select: {
          id: true,
          userId: true,
          status: true,
          customerServiceAiPilot: true,
          user: { select: { role: true } },
        },
      })
      if (!merchant || !isOperatingMerchant(merchant.user.role, merchant.status) || ownerBanned) {
        throw conflict('店铺当前暂不可发起售前咨询')
      }
      if (!isRolloutModeCoveringMerchant(rolloutMode, merchant.customerServiceAiPilot)) {
        throw new HttpError(409, 'CS_FEATURE_DISABLED', '该店铺暂未开放售前咨询功能')
      }

      // Re-verify product visibility after locking Merchant row (race with product archive/unpublish).
      if (initialProductId != null) {
        const freshProduct = await tx.product.findUnique({
          where: { id: initialProductId },
          select: PRODUCT_VISIBILITY_SELECT,
        })
        if (
          !freshProduct
          || freshProduct.merchantId !== merchant.id
          || !isCurrentlyPubliclyVisible(freshProduct, 'member')
        ) {
          throw notFound('商品不存在或已下架')
        }
      }

      // Slot 6: MerchantCsConfig FOR SHARE.
      const csConfig = await readMerchantCsConfig(tx, merchant.id, { lockShare: true })
      if (!csConfig.preSalesEnabled) {
        throw conflict('店铺尚未开启售前咨询渠道')
      }

      // Slot 7: active PeriodGroup & Entitlement FOR SHARE + post-lock authoritative clock (P2-02).
      const activePeriod = await readMerchantActiveServicePeriod(tx, merchant.id, undefined, { lockShare: true })
      if (!activePeriod || !activePeriod.activeEntitlement) {
        throw conflict('店铺当前无有效客服服务期，无法发起新售前咨询')
      }
      const dbNow = activePeriod.evaluatedAt

      // P2-03: buyer-wide per-minute rate limit serialized under Slot 0 (covers initial message too).
      await assertBuyerPreSalesRateLimitInTx(tx, buyerUserId, sysCfg.csPreSalesBuyerRateLimitPerMin, dbNow)

      // Same-shop same-period-group single open conversation check (backed by partial unique index).
      const existingInGroup = await tx.preSalesConversation.findFirst({
        where: {
          buyerUserId,
          merchantId: merchant.id,
          servicePeriodGroupId: activePeriod.periodGroupId,
          status: 'open',
        },
        select: { conversationNo: true },
      })
      if (existingInGroup) {
        throw existingPreSalesConflict(existingInGroup.conversationNo)
      }

      // Global logically-open pre-sales cap (excludes stale stored-open rows whose period group already entered grace/closed).
      const storedOpenRows = await tx.preSalesConversation.findMany({
        where: { buyerUserId, status: 'open' },
        select: { id: true, servicePeriodGroupId: true },
      })
      if (storedOpenRows.length > 0) {
        const states = await readPeriodGroupLogicalStatesBatch(
          tx,
          storedOpenRows.map((r) => r.servicePeriodGroupId),
          dbNow,
        )
        const logicallyOpenCount = storedOpenRows.filter(
          (r) => states.get(r.servicePeriodGroupId)?.logicalStatus === 'active',
        ).length
        if (logicallyOpenCount >= sysCfg.csPreSalesMaxOpenPerBuyer) {
          throw conflict(`最多同时保留 ${sysCfg.csPreSalesMaxOpenPerBuyer} 个进行中的售前咨询`)
        }
      }

      const conv = await tx.preSalesConversation.create({
        data: {
          conversationNo: businessNumber('MNPS', dbNow),
          merchantId: merchant.id,
          buyerUserId,
          servicePeriodGroupId: activePeriod.periodGroupId,
          sourceType: input.sourceType,
          initialProductId,
          sourceProductId: initialProductId,
          status: 'open',
          receptionStatus: 'unclaimed',
          buyerMessageEpoch: 1,
          lastActivityAt: dbNow,
          requestKey,
          requestHash: hash,
          createdAt: dbNow,
        },
      })

      const message = await tx.preSalesMessage.create({
        data: {
          conversationId: conv.id,
          authorUserId: buyerUserId,
          authorRole: 'buyer',
          senderType: 'human',
          kind: 'message',
          body: input.body,
          contextProductIdSnapshot: initialProductId,
          aiDisclosureVersion: disclosureVersion,
          createdAt: dbNow,
        },
      })

      await tx.preSalesConversation.update({
        where: { id: conv.id },
        data: { latestBuyerMessageId: message.id },
      })

      // Slot 8: optional AI task enqueue if full AI predicate (incl. S4 & rolloutMode) & disclosure are satisfied.
      const aiCheck = await checkPreSalesAiEnqueueEligibility(tx, {
        merchantId: merchant.id,
        buyerUserId,
        rolloutMode,
        merchantPilot: merchant.customerServiceAiPilot,
        csConfig,
        remainingReplies: activePeriod.activeEntitlement.remainingReplies,
        aiDisclosureVersion: disclosureVersion,
        dbNow,
      })
      if (aiCheck.eligible && csConfig.activeKnowledgeVersionId) {
        await enqueueCsAiTaskInTx(tx, {
          channel: 'pre_sales',
          conversationId: conv.id,
          merchantId: merchant.id,
          triggerMessageId: message.id,
          buyerMessageEpoch: 1,
          entitlementId: activePeriod.activeEntitlement.id,
          knowledgeVersionIdSnapshot: csConfig.activeKnowledgeVersionId,
          configAuthEpochSnapshot: csConfig.authEpoch,
          runtimeConfigVersionSnapshot: aiCheck.runtimeVersion,
          sourceProductIdSnapshot: initialProductId,
          receptionStatus: 'unclaimed',
          isFollowUp: false,
          graceDelaySec: csConfig.aiGraceDelaySec,
          debounceSec: sysCfg.csAiDebounceSec,
          maxDebounceWaitSec: sysCfg.csAiMaxDebounceWaitSec,
          now: dbNow,
        })
      }

      await notifyPreSalesMerchantSide(tx, conv, 'presales.created_merchant', message.id, { everyone: true })
      await emitPreSalesCsSyncInTx(tx, conv, 'presales_created')
      csPreSalesEventsTotal.inc({ event: 'create', outcome: 'created' })
      return conv.conversationNo
    })

    return getBuyerConversation(buyerUserId, conversationNo)
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      const target = String((err.meta as { target?: unknown } | undefined)?.target ?? '')
      if (target.includes('requestKey')) throw idempotencyReused()
      if (resolvedMerchantIdForP2002 != null) {
        const existing = await prisma.preSalesConversation.findFirst({
          where: { buyerUserId, merchantId: resolvedMerchantIdForP2002, status: 'open' },
          orderBy: { id: 'desc' },
          select: { conversationNo: true },
        })
        if (existing) throw existingPreSalesConflict(existing.conversationNo)
      }
      throw conflict('当前已有进行中的售前会话')
    }
    throw err
  }
}

/**
 * Buyer sends a plain-text pre-sales message.
 * Global lock order: 0 (buyer rate-limit EX) -> 0.5 (presales-idemp EX) ->
 * 2 (platform config SH) -> 3 (buyer & owner ASC SH) -> 4 (Merchant SH) ->
 * 5 (PreSalesConversation EX) -> 6 (MerchantCsConfig SH) ->
 * 7 (PeriodGroup/Entitlement SH) -> 8 (CustomerServiceAiTask EX).
 */
export async function sendBuyerMessage(
  buyerUserId: number,
  conversationNo: string,
  input: BuyerPreSalesMessageInput,
  requestKey: string,
) {
  const disclosureVersion = normalizeAiDisclosureVersion(input.aiDisclosureVersion)
  const pointer = await prisma.preSalesConversation.findFirst({
    where: { conversationNo, buyerUserId },
    select: { id: true, merchantId: true, merchant: { select: { userId: true } } },
  })
  if (!pointer) throw notFound('售前会话不存在')

  const hash = contentHash({
    op: 'pre_sales_message',
    conversationId: pointer.id,
    body: input.body,
    aiDisclosureVersion: disclosureVersion,
  })

  try {
    await prisma.$transaction(async (tx) => {
      // Slot 0: serialize buyer-wide per-minute rate limit across concurrent conversations (P2-03).
      await lockPreSalesBuyerCreate(tx, buyerUserId)

      // Slot 0.5: shared cross-table idempotency mutex with context-product switch.
      await lockPreSalesWriteIdempotency(tx, buyerUserId, requestKey)

      // Cross-table check against PreSalesContextSwitchReceipt FIRST.
      const switchConflict = await tx.preSalesContextSwitchReceipt.findUnique({
        where: { buyerUserId_requestKey: { buyerUserId, requestKey } },
        select: { id: true },
      })
      if (switchConflict) throw idempotencyReused()

      // Replay / conflict check on PreSalesMessage (replays never consume rate limit).
      const priorMsg = await tx.preSalesMessage.findFirst({
        where: { authorUserId: buyerUserId, requestKey },
        select: { id: true, conversationId: true, requestHash: true },
      })
      if (priorMsg) {
        if (priorMsg.conversationId !== pointer.id || priorMsg.requestHash !== hash) {
          throw idempotencyReused()
        }
        return
      }

      // Slot 2: platform config shared lock so follow-up AI enqueue honors `csPreSalesMode` (P1-08).
      await lockPlatformAiConfigShared(tx)
      const [rolloutMode, sysCfg] = await Promise.all([
        getCsRolloutMode('csPreSalesMode', tx),
        getSystemConfigValues(
          ['csPreSalesBuyerRateLimitPerMin', 'csReceptionIdleTimeoutMin', 'csAiDebounceSec', 'csAiMaxDebounceWaitSec'],
          tx,
        ),
      ])

      // Slot 3: buyer & owner account governance shared locks ASC + full buyer write eligibility (P1-07).
      await lockAccountGovernanceSharedAsc(tx, [buyerUserId, pointer.merchant.userId])
      const { ownerBanned } = await assertBuyerPreSalesWriteEligibleInTx(tx, {
        buyerUserId,
        merchantId: pointer.merchantId,
        ownerUserId: pointer.merchant.userId,
        emailRequiredMessage: '请先完成邮箱验证后再发送售前消息',
      })
      if (ownerBanned) {
        throw conflict('该店铺已被封禁，当前售前会话仅支持只读查看')
      }

      // Slot 4: Merchant FOR SHARE.
      await lockMerchantRowShared(tx, pointer.merchantId)
      const merchant = await tx.merchant.findUniqueOrThrow({
        where: { id: pointer.merchantId },
        select: { id: true, status: true, customerServiceAiPilot: true, user: { select: { role: true } } },
      })

      // Slot 5: PreSalesConversation FOR UPDATE.
      await lockPreSalesConversationForUpdate(tx, pointer.id)
      const conv = await tx.preSalesConversation.findFirst({
        where: { id: pointer.id, buyerUserId },
      })
      if (!conv) throw notFound('售前会话不存在')

      // Slot 6: MerchantCsConfig FOR SHARE.
      const csConfig = await readMerchantCsConfig(tx, conv.merchantId, { lockShare: true })

      // Slot 7: PeriodGroup/Entitlement FOR SHARE & post-lock authoritative DB clock (P2-02).
      const logicalPeriod = await readPeriodGroupLogicalState(tx, conv.servicePeriodGroupId, undefined, { lockShare: true })
      const dbNow = logicalPeriod?.evaluatedAt ?? (await readDbClockTimestamp(tx))
      if (conv.status === 'closed' || !logicalPeriod || logicalPeriod.logicalStatus === 'closed') {
        throw conflict('该售前会话已关闭，无法继续发送消息')
      }

      // P2-03: buyer-wide per-minute rate limit serialized under Slot 0.
      await assertBuyerPreSalesRateLimitInTx(tx, buyerUserId, sysCfg.csPreSalesBuyerRateLimitPerMin, dbNow)

      const message = await tx.preSalesMessage.create({
        data: {
          conversationId: conv.id,
          authorUserId: buyerUserId,
          authorRole: 'buyer',
          senderType: 'human',
          kind: 'message',
          body: input.body,
          contextProductIdSnapshot: conv.sourceProductId,
          aiDisclosureVersion: disclosureVersion,
          requestKey,
          requestHash: hash,
          createdAt: dbNow,
        },
      })

      const nextEpoch = conv.buyerMessageEpoch + 1
      const idleMs = sysCfg.csReceptionIdleTimeoutMin * 60_000
      const nextClaimExpiresAt = conv.receptionStatus === 'human_active'
        ? (conv.claimExpiresAt ?? new Date(dbNow.getTime() + idleMs))
        : null

      // If period group already logically entered grace while stored status is still 'open', sync status -> 'grace'.
      const shouldSyncGrace = conv.status === 'open' && logicalPeriod.logicalStatus === 'grace'

      await tx.preSalesConversation.update({
        where: { id: conv.id },
        data: {
          ...(shouldSyncGrace
            ? { status: 'grace', graceCloseAt: logicalPeriod.effectiveGraceCloseAt }
            : {}),
          latestBuyerMessageId: message.id,
          buyerMessageEpoch: nextEpoch,
          claimExpiresAt: nextClaimExpiresAt,
          lastActivityAt: dbNow,
          version: { increment: 1 },
        },
      })

      // Slot 8: AI task scheduling or invalidation per §3.2 reception table & rollout mode (P1-08).
      const isLogicallyOpenAndActiveShop = conv.status === 'open'
        && logicalPeriod.logicalStatus === 'active'
        && Boolean(logicalPeriod.activeEntitlement)
        && isOperatingMerchant(merchant.user.role, merchant.status)

      if (!isLogicallyOpenAndActiveShop) {
        await supersedeActiveTasksInTx(tx, 'pre_sales', conv.id, 'superseded_by_grace_or_suspended', dbNow)
      } else if (conv.receptionStatus === 'unclaimed' || conv.receptionStatus === 'ai_replied') {
        const aiCheck = await checkPreSalesAiEnqueueEligibility(tx, {
          merchantId: conv.merchantId,
          buyerUserId,
          rolloutMode,
          merchantPilot: merchant.customerServiceAiPilot,
          csConfig,
          remainingReplies: logicalPeriod.activeEntitlement!.remainingReplies,
          aiDisclosureVersion: disclosureVersion,
          dbNow,
        })
        if (aiCheck.eligible && csConfig.activeKnowledgeVersionId) {
          await enqueueCsAiTaskInTx(tx, {
            channel: 'pre_sales',
            conversationId: conv.id,
            merchantId: conv.merchantId,
            triggerMessageId: message.id,
            buyerMessageEpoch: nextEpoch,
            entitlementId: logicalPeriod.activeEntitlement!.id,
            knowledgeVersionIdSnapshot: csConfig.activeKnowledgeVersionId,
            configAuthEpochSnapshot: csConfig.authEpoch,
            runtimeConfigVersionSnapshot: aiCheck.runtimeVersion,
            sourceProductIdSnapshot: conv.sourceProductId,
            receptionStatus: conv.receptionStatus,
            isFollowUp: true,
            graceDelaySec: csConfig.aiGraceDelaySec,
            debounceSec: sysCfg.csAiDebounceSec,
            maxDebounceWaitSec: sysCfg.csAiMaxDebounceWaitSec,
            now: dbNow,
          })
        } else {
          await supersedeActiveTasksInTx(tx, 'pre_sales', conv.id, 'superseded_ai_ineligible', dbNow)
        }
      }

      await notifyPreSalesMerchantSide(tx, conv, 'presales.buyer_replied_merchant', message.id, {
        actorUserId: buyerUserId,
      })
      await emitPreSalesCsSyncInTx(tx, conv, 'presales_buyer_message')
      csPreSalesEventsTotal.inc({ event: 'buyer_message', outcome: 'sent' })
    })
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw idempotencyReused()
    }
    throw err
  }

  return getBuyerConversation(buyerUserId, conversationNo)
}

/**
 * Same-shop product context switch (`POST /api/pre-sales/:conversationNo/context-product`, E4).
 * Global lock order: 0.5 (presales-idemp EXCLUSIVE) -> 2 (PlatformConfig SHARE) ->
 * 3 (buyer & owner ASC SHARE) -> 4 (Merchant SHARE) -> 5 (PreSalesConversation EXCLUSIVE) ->
 * 6 (MerchantCsConfig SHARE) -> 7 (PeriodGroup/Entitlement SHARE) -> 8 (CustomerServiceAiTask EXCLUSIVE).
 */
export async function switchContextProduct(
  buyerUserId: number,
  conversationNo: string,
  productId: number,
  requestKey: string,
) {
  const pointer = await prisma.preSalesConversation.findFirst({
    where: { conversationNo, buyerUserId },
    select: { id: true, merchantId: true, merchant: { select: { userId: true } } },
  })
  if (!pointer) throw notFound('售前会话不存在')

  const hash = contentHash({
    op: 'pre_sales_context_product',
    conversationId: pointer.id,
    productId,
  })

  let outcomeResult: { outcome: 'switched' | 'unchanged'; messageId: number | null; replayed: boolean }

  try {
    outcomeResult = await prisma.$transaction(async (tx) => {
      // Slot 0.5: cross-table idempotency lock shared with ordinary pre-sales messages.
      await lockPreSalesWriteIdempotency(tx, buyerUserId, requestKey)

      // Slot 2: platform rollout config shared lock.
      await lockPlatformAiConfigShared(tx)
      const rolloutMode = await getCsRolloutMode('csPreSalesMode', tx)

      // Slot 3: buyer & owner account governance shared locks ASC + full buyer write eligibility (P1-07).
      await lockAccountGovernanceSharedAsc(tx, [buyerUserId, pointer.merchant.userId])
      const { ownerBanned } = await assertBuyerPreSalesWriteEligibleInTx(tx, {
        buyerUserId,
        merchantId: pointer.merchantId,
        ownerUserId: pointer.merchant.userId,
        emailRequiredMessage: '请先完成邮箱验证后再切换咨询商品',
      })
      if (ownerBanned) {
        throw conflict('该店铺已被封禁，无法切换咨询商品')
      }

      // Slot 4: Merchant FOR SHARE.
      await lockMerchantRowShared(tx, pointer.merchantId)
      const merchant = await tx.merchant.findUniqueOrThrow({
        where: { id: pointer.merchantId },
        select: { id: true, status: true, customerServiceAiPilot: true, user: { select: { role: true } } },
      })

      // Slot 5: PreSalesConversation FOR UPDATE.
      await lockPreSalesConversationForUpdate(tx, pointer.id)
      const conv = await tx.preSalesConversation.findFirst({
        where: { id: pointer.id, buyerUserId },
      })
      if (!conv) throw notFound('售前会话不存在')

      // Priority 1: check PreSalesContextSwitchReceipt & cross-check PreSalesMessage FIRST!
      const priorReceipt = await tx.preSalesContextSwitchReceipt.findUnique({
        where: { buyerUserId_requestKey: { buyerUserId, requestKey } },
      })
      if (priorReceipt) {
        if (priorReceipt.conversationId !== conv.id || priorReceipt.requestHash !== hash) {
          throw idempotencyReused()
        }
        return {
          outcome: priorReceipt.outcome as 'switched' | 'unchanged',
          messageId: priorReceipt.messageId,
          replayed: true,
        }
      }
      const msgKeyConflict = await tx.preSalesMessage.findFirst({
        where: { authorUserId: buyerUserId, requestKey },
        select: { id: true },
      })
      if (msgKeyConflict) {
        throw idempotencyReused()
      }

      // Slot 6: MerchantCsConfig FOR SHARE.
      const csConfig = await readMerchantCsConfig(tx, conv.merchantId, { lockShare: true })

      // Slot 7: PeriodGroup/Entitlement FOR SHARE & post-lock authoritative DB clock (P2-02).
      const logicalPeriod = await readPeriodGroupLogicalState(tx, conv.servicePeriodGroupId, undefined, { lockShare: true })
      const dbNow = logicalPeriod?.evaluatedAt ?? (await readDbClockTimestamp(tx))

      if (
        conv.status !== 'open'
        || !logicalPeriod
        || logicalPeriod.logicalStatus !== 'active'
        || !isOperatingMerchant(merchant.user.role, merchant.status)
        || !isRolloutModeCoveringMerchant(rolloutMode, merchant.customerServiceAiPilot)
        || !csConfig.preSalesEnabled
      ) {
        throw conflict('当前售前会话不支持切换商品上下文')
      }

      // Verify target product belongs to this shop (cross-shop/missing -> 404) and is active + unarchived (else -> 409).
      const targetProduct = await tx.product.findUnique({
        where: { id: productId },
        select: PRODUCT_VISIBILITY_SELECT,
      })
      if (!targetProduct || targetProduct.merchantId !== conv.merchantId) {
        throw notFound('商品不存在或不属于当前店铺')
      }
      if (!isCurrentlyPubliclyVisible(targetProduct, 'member')) {
        throw conflict('该商品已下架或已归档，无法切换咨询')
      }

      // No-op switch (same product): record `unchanged` receipt without mutating epoch/messages/AI tasks.
      if (conv.sourceProductId === targetProduct.id) {
        await tx.preSalesContextSwitchReceipt.create({
          data: {
            buyerUserId,
            conversationId: conv.id,
            requestKey,
            requestHash: hash,
            outcome: 'unchanged',
            messageId: null,
            createdAt: dbNow,
          },
        })
        csPreSalesEventsTotal.inc({ event: 'context_product', outcome: 'unchanged' })
        return { outcome: 'unchanged' as const, messageId: null, replayed: false }
      }

      // Real switch: preserve immutable initialProductId/sourceType, advance sourceProductId & buyerMessageEpoch, write product_card, supersede old AI task.
      const cardMsg = await tx.preSalesMessage.create({
        data: {
          conversationId: conv.id,
          authorUserId: buyerUserId,
          authorRole: 'buyer',
          senderType: 'human',
          kind: 'product_card',
          body: targetProduct.name,
          contextProductIdSnapshot: targetProduct.id,
          createdAt: dbNow,
        },
      })

      await tx.preSalesConversation.update({
        where: { id: conv.id },
        data: {
          sourceProductId: targetProduct.id,
          buyerMessageEpoch: { increment: 1 },
          lastActivityAt: dbNow,
          version: { increment: 1 },
        },
      })

      await tx.preSalesContextSwitchReceipt.create({
        data: {
          buyerUserId,
          conversationId: conv.id,
          requestKey,
          requestHash: hash,
          outcome: 'switched',
          messageId: cardMsg.id,
          createdAt: dbNow,
        },
      })

      // Slot 8: immediately supersede any active AI task for the old product; do NOT auto-enqueue new AI.
      await supersedeActiveTasksInTx(tx, 'pre_sales', conv.id, 'superseded_by_product_switch', dbNow)
      await emitPreSalesCsSyncInTx(tx, conv, 'presales_context_product')
      csPreSalesEventsTotal.inc({ event: 'context_product', outcome: 'switched' })
      return { outcome: 'switched' as const, messageId: cardMsg.id, replayed: false }
    })
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw idempotencyReused()
    }
    throw err
  }

  const conversation = await getBuyerConversation(buyerUserId, conversationNo)
  return {
    ...conversation,
    switchOutcome: outcomeResult.outcome,
    switchMessageId: outcomeResult.messageId,
    replayed: outcomeResult.replayed,
  }
}

/**
 * Buyer one-click handoff to human (`POST /api/pre-sales/:conversationNo/handoff`, E3).
 * Global lock order: 3 (buyer & owner ASC SHARE) -> 4 (Merchant SHARE) ->
 * 5 (PreSalesConversation EXCLUSIVE) -> 7 (PeriodGroup/Entitlement SHARE) -> 8 (CustomerServiceAiTask EXCLUSIVE).
 */
export async function handoffPreSalesToHuman(buyerUserId: number, conversationNo: string) {
  const pointer = await prisma.preSalesConversation.findFirst({
    where: { conversationNo, buyerUserId },
    select: { id: true, merchantId: true, merchant: { select: { userId: true } } },
  })
  if (!pointer) throw notFound('售前会话不存在')

  const handoffApplied = await prisma.$transaction(async (tx) => {
    // Slot 3: buyer & owner account governance shared locks ASC + full buyer write eligibility (P1-07).
    await lockAccountGovernanceSharedAsc(tx, [buyerUserId, pointer.merchant.userId])
    const { ownerBanned } = await assertBuyerPreSalesWriteEligibleInTx(tx, {
      buyerUserId,
      merchantId: pointer.merchantId,
      ownerUserId: pointer.merchant.userId,
      emailRequiredMessage: '请先完成邮箱验证后再操作',
    })
    if (ownerBanned) {
      throw conflict('该店铺已被封禁，无法转人工客服')
    }

    // Slot 4: Merchant FOR SHARE (suspended is allowed for existing manual wrap-up).
    await lockMerchantRowShared(tx, pointer.merchantId)

    // Slot 5: PreSalesConversation FOR UPDATE.
    await lockPreSalesConversationForUpdate(tx, pointer.id)
    const conv = await tx.preSalesConversation.findFirst({
      where: { id: pointer.id, buyerUserId },
    })
    if (!conv) throw notFound('售前会话不存在')

    // Slot 7: verify conversation is not logically closed using post-lock DB clock (P2-02).
    const logicalPeriod = await readPeriodGroupLogicalState(tx, conv.servicePeriodGroupId, undefined, { lockShare: true })
    const dbNow = logicalPeriod?.evaluatedAt ?? (await readDbClockTimestamp(tx))
    if (conv.status === 'closed' || !logicalPeriod || logicalPeriod.logicalStatus === 'closed') {
      throw conflict('该售前会话已关闭，无法转人工')
    }

    // Slot 8: supersede any active AI task in all non-closed states.
    await supersedeActiveTasksInTx(tx, 'pre_sales', conv.id, 'superseded_by_buyer_handoff', dbNow)

    // Idempotent guard: NEVER kick an active human agent; no duplicate event/notification if already waiting_human.
    if (conv.receptionStatus === 'human_active' || conv.receptionStatus === 'waiting_human') {
      return false
    }

    await tx.preSalesConversation.update({
      where: { id: conv.id },
      data: {
        receptionStatus: 'waiting_human',
        claimedByUserId: null,
        claimedAt: null,
        claimExpiresAt: null,
        lastActivityAt: dbNow,
        version: { increment: 1 },
      },
    })
    const event = await appendPreSalesEvent(
      tx,
      conv.id,
      'buyer_requested_human',
      '买家已申请转人工客服接待',
      dbNow,
    )
    await notifyPreSalesMerchantSide(tx, conv, 'presales.buyer_handoff_merchant', event.id, {
      actorUserId: buyerUserId,
      everyone: true,
    })
    await emitPreSalesCsSyncInTx(tx, conv, 'presales_buyer_handoff')
    csPreSalesEventsTotal.inc({ event: 'buyer_handoff', outcome: 'applied' })
    return true
  })

  const conversation = await getBuyerConversation(buyerUserId, conversationNo)
  return { ...conversation, handoffApplied }
}

export async function closePreSalesByBuyer(buyerUserId: number, conversationNo: string) {
  const pointer = await prisma.preSalesConversation.findFirst({
    where: { conversationNo, buyerUserId },
    select: { id: true, merchantId: true, merchant: { select: { userId: true } } },
  })
  if (!pointer) throw notFound('售前会话不存在')

  await prisma.$transaction(async (tx) => {
    await lockAccountGovernanceSharedAsc(tx, [buyerUserId, pointer.merchant.userId])
    const [buyerBanned, ownerBanned] = await Promise.all([
      isAccountBanned(buyerUserId, tx),
      isAccountBanned(pointer.merchant.userId, tx),
    ])
    if (buyerBanned) throw forbidden('账号已被封禁')
    // P1-R2-02: owner ban transitions pre-sales to read-only history; reject manual buyer close.
    if (ownerBanned) throw conflict('该店铺已被封禁，当前售前会话仅支持只读查看')
    await lockMerchantRowShared(tx, pointer.merchantId)
    await lockPreSalesConversationForUpdate(tx, pointer.id)

    const conv = await tx.preSalesConversation.findFirst({
      where: { id: pointer.id, buyerUserId },
    })
    if (!conv) throw notFound('售前会话不存在')
    if (conv.status === 'closed') return

    // P2-02: reject manual buyer close once the 7-day grace window has logically ended so `service_grace_ended` is never overwritten.
    const logicalPeriod = await readPeriodGroupLogicalState(tx, conv.servicePeriodGroupId, undefined, { lockShare: true })
    const dbNow = logicalPeriod?.evaluatedAt ?? (await readDbClockTimestamp(tx))
    if (!logicalPeriod || logicalPeriod.logicalStatus === 'closed') {
      throw conflict('该售前会话已因服务期收尾结束关闭')
    }

    await tx.preSalesConversation.update({
      where: { id: conv.id },
      data: {
        status: 'closed',
        closeReason: 'buyer_closed',
        closedAt: dbNow,
        receptionStatus: conv.receptionStatus === 'human_active' ? 'waiting_human' : conv.receptionStatus,
        claimedByUserId: null,
        claimedAt: null,
        claimExpiresAt: null,
        lastHandledByUserId:
          conv.receptionStatus === 'human_active' && conv.claimedByUserId !== null
            ? conv.claimedByUserId
            : conv.lastHandledByUserId,
        lastHandledStaffId: conv.lastHandledStaffId,
        claimEpoch: { increment: 1 },
        lastActivityAt: dbNow,
        version: { increment: 1 },
      },
    })
    await appendPreSalesEvent(tx, conv.id, 'closed_by_buyer', '买家已结束本次售前咨询', dbNow)
    await supersedeActiveTasksInTx(tx, 'pre_sales', conv.id, 'superseded_by_close', dbNow)
    await emitPreSalesCsSyncInTx(tx, conv, 'presales_closed')
  })

  return getBuyerConversation(buyerUserId, conversationNo)
}

export async function markBuyerPreSalesRead(
  buyerUserId: number,
  conversationNo: string,
  requestedLastReadMessageId: number,
) {
  const conv = await prisma.preSalesConversation.findFirst({
    where: { conversationNo, buyerUserId },
    select: { id: true },
  })
  if (!conv) throw notFound('售前会话不存在')

  const latest = await prisma.preSalesMessage.findFirst({
    where: { conversationId: conv.id },
    orderBy: { id: 'desc' },
    select: { id: true },
  })
  const clamped = Math.min(requestedLastReadMessageId, latest?.id ?? 0)
  const saved = await upsertReadCursorMonotonic(prisma, {
    principalUserId: buyerUserId,
    participantRole: 'buyer',
    conversationType: 'pre_sales',
    conversationId: conv.id,
    clampedLastReadMessageId: clamped,
  })
  if (saved.advanced) {
    await publishCsSyncBestEffort(buyerUserId, 'buyer', 'read_cursor')
  }
  return {
    conversationNo,
    lastReadMessageId: saved.lastReadMessageId,
    lastReadAt: saved.lastReadAt.toISOString(),
  }
}
