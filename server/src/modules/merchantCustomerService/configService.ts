import type { Prisma } from '@prisma/client'
import { CS_VALIDATOR_VERSION } from '../../lib/ai/csPolicyCore.js'
import { getAiRuntimeConfig } from '../../lib/ai/runtimeConfig.js'
import {
  lockMerchantCsConfigForUpdate,
  lockMerchantRowShared,
  lockPlatformAiConfigShared,
  readDbClockTimestamp,
} from '../../lib/csLocks.js'
import { conflict, forbidden, HttpError, notFound } from '../../lib/httpError.js'
import { prisma } from '../../lib/prisma.js'
import { isAccountBanned } from '../accountGovernance/status.js'
import { readMerchantConsumptionHealth } from '../customerServiceBilling/consumptionHealth.js'
import { readMerchantActiveServicePeriod } from '../customerServiceBilling/readEntitlement.js'
import { discardActiveTasksForMerchantInTx } from '../customerServiceTasks/index.js'
import {
  CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION,
  isValidCsAiDisclosureVersion,
} from '../legal/documents.js'
import {
  computeDraftHash,
  freezeFaqItemsForVersion,
  normalizeFaqDraftItem,
  normalizeNfcText,
  normalizeOptionalNfcText,
  type NormalizedCsDraft,
} from './contentHash.js'
import {
  hasAllThreePreviewCasesPassed,
  parseStoredMerchantDraft,
} from './preview.js'
import {
  computeEffectivePreviewSuiteVersion,
  CS_PREVIEW_PROMPT_VERSION,
} from './previewAiContext.js'
import { readMerchantCsConfig } from './readConfig.js'
import {
  parsePublishedDraftForRollback,
  parsePublishedFaqItemsSnapshot,
  readPublishedKnowledgeSnapshot,
} from './readPublishedKnowledge.js'
import type {
  PublishKnowledgeInput,
  SaveMerchantCsDraftInput,
  UpdateSwitchesInput,
} from './schema.js'
import {
  assertDraftPassesSensitivePrecheck,
  assertDraftProductScopesValid,
} from './sensitivePrecheck.js'

async function assertOwnerInTx(
  tx: Prisma.TransactionClient,
  merchantId: number,
  ownerUserId: number,
  options: { requireActiveMerchant: boolean },
) {
  const merchant = await tx.merchant.findUnique({
    where: { id: merchantId },
    select: { id: true, userId: true, status: true },
  })
  if (!merchant || merchant.userId !== ownerUserId) throw notFound('店铺不存在')
  if (await isAccountBanned(ownerUserId, tx)) throw forbidden('账号已被封禁')
  if (options.requireActiveMerchant && merchant.status !== 'active') {
    throw forbidden('当前店铺状态不可执行该操作')
  }
  return merchant
}

async function ensureConfigRowLocked(tx: Prisma.TransactionClient, merchantId: number) {
  await tx.$executeRaw`
    INSERT INTO "MerchantCsConfig" ("merchantId", "updatedAt")
    VALUES (${merchantId}, clock_timestamp())
    ON CONFLICT ("merchantId") DO NOTHING
  `
  await lockMerchantCsConfigForUpdate(tx, merchantId)
  return tx.merchantCsConfig.findUniqueOrThrow({ where: { merchantId } })
}

const MERCHANT_CS_KNOWLEDGE_VERSION_SUMMARY_SELECT = {
  id: true,
  merchantId: true,
  versionNo: true,
  snapshotHash: true,
  serviceHoursTextSnapshot: true,
  publishedByUserId: true,
  publishedAt: true,
  previewPassId: true,
  legalConsentVersion: true,
} as const

export async function getMerchantCsConfigDetail(merchantId: number) {
  const dbNow = await readDbClockTimestamp(prisma)
  const [row, published, activePeriod, versions, consumptionHealth, runtime] = await Promise.all([
    prisma.merchantCsConfig.findUnique({ where: { merchantId } }),
    readPublishedKnowledgeSnapshot(prisma, merchantId),
    readMerchantActiveServicePeriod(prisma, merchantId, dbNow),
    prisma.merchantCsKnowledgeVersion.findMany({
      where: { merchantId },
      orderBy: { versionNo: 'desc' },
      take: 20,
      select: MERCHANT_CS_KNOWLEDGE_VERSION_SUMMARY_SELECT,
    }),
    readMerchantConsumptionHealth(prisma, merchantId, dbNow),
    getAiRuntimeConfig(),
  ])

  const effectivePreviewSuiteVersion = computeEffectivePreviewSuiteVersion(runtime)
  const latestMatchingPreviewPass = row?.draftHash
    ? await prisma.merchantCsPreviewPass.findFirst({
        where: {
          merchantId,
          draftHash: row.draftHash,
          promptVersion: CS_PREVIEW_PROMPT_VERSION,
          validatorVersion: CS_VALIDATOR_VERSION,
          previewSuiteVersion: effectivePreviewSuiteVersion,
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      })
    : null

  return {
    merchantId,
    preSalesEnabled: row?.preSalesEnabled ?? false,
    preSalesAiEnabled: row?.preSalesAiEnabled ?? false,
    afterSalesAiEnabled: row?.afterSalesAiEnabled ?? false,
    aiPaused: row?.aiPaused ?? false,
    aiGraceDelaySec: row?.aiGraceDelaySec ?? 20,
    activeKnowledgeVersionId: row?.activeKnowledgeVersionId ?? null,
    authEpoch: row?.authEpoch ?? 1,
    draft: {
      serviceOverview: row?.draftServiceOverview ?? '',
      serviceHoursText: row?.serviceHoursText ?? null,
      policyBoundary: row?.draftPolicyBoundary ?? '',
      handoffRule: row?.draftHandoffRule ?? '',
      faqItems: Array.isArray(row?.draftFaqItems) ? row.draftFaqItems : [],
      draftHash: row?.draftHash ?? null,
      draftUpdatedAt: row?.draftUpdatedAt ?? null,
    },
    currentGateFingerprints: {
      promptVersion: CS_PREVIEW_PROMPT_VERSION,
      validatorVersion: CS_VALIDATOR_VERSION,
      previewSuiteVersion: effectivePreviewSuiteVersion,
      requiredLegalConsentVersion: CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION,
    },
    latestMatchingPreviewPass: latestMatchingPreviewPass
      ? {
          id: latestMatchingPreviewPass.id,
          draftHash: latestMatchingPreviewPass.draftHash,
          allPassed: latestMatchingPreviewPass.allPassed,
          confirmedAt: latestMatchingPreviewPass.confirmedAt,
          caseResults: latestMatchingPreviewPass.caseResults,
          createdAt: latestMatchingPreviewPass.createdAt,
        }
      : null,
    activeKnowledgeVersion: published,
    recentVersions: versions,
    activeService: activePeriod
      ? {
          periodGroupId: activePeriod.periodGroupId,
          logicalStatus: activePeriod.logicalStatus,
          hasEffectiveActiveService: activePeriod.hasEffectiveActiveService,
          activeEntitlementId: activePeriod.activeEntitlement?.id ?? null,
          planType: activePeriod.activeEntitlement?.planType ?? null,
          endsAt: activePeriod.activeEntitlement?.endsAt ?? null,
          remainingReplies: activePeriod.activeEntitlement?.remainingReplies ?? 0,
        }
      : null,
    consumptionHealth,
  }
}

/**
 * Save Tier 0-1 minimum-4 draft with sensitive pre-check, shop/archived
 * product scope validation, and deterministic NFC `draftHash`.
 * Only updates draft columns — never changes published version, switches, or `authEpoch`.
 */
export async function saveMerchantCsDraft(
  merchantId: number,
  ownerUserId: number,
  input: SaveMerchantCsDraftInput,
) {
  const normalized: NormalizedCsDraft = {
    serviceOverview: normalizeNfcText(input.serviceOverview),
    serviceHoursText: normalizeOptionalNfcText(input.serviceHoursText),
    policyBoundary: normalizeNfcText(input.policyBoundary),
    handoffRule: normalizeNfcText(input.handoffRule),
    faqItems: input.faqItems.map(normalizeFaqDraftItem),
  }

  assertDraftPassesSensitivePrecheck(normalized)

  return prisma.$transaction(async (tx) => {
    // Strictly monotonic lock order: Slot 2 SH -> Slot 4 SH -> Slot 6 EX -> Slot 8 EX (P1-R2-05).
    await lockPlatformAiConfigShared(tx) // Slot 2 SH
    const runtime = await getAiRuntimeConfig(tx)
    const expectedPreviewSuiteVersion = computeEffectivePreviewSuiteVersion(runtime)

    await lockMerchantRowShared(tx, merchantId) // Slot 4 SH
    await assertOwnerInTx(tx, merchantId, ownerUserId, { requireActiveMerchant: true })

    await assertDraftProductScopesValid(
      merchantId,
      normalized.faqItems.map((f) => f.productId),
      tx,
    )

    const existing = await ensureConfigRowLocked(tx, merchantId) // Slot 6 EX
    const dbNow = await readDbClockTimestamp(tx)
    const draftHash = computeDraftHash(normalized)

    const updated = await tx.merchantCsConfig.update({
      where: { merchantId: existing.merchantId },
      data: {
        draftServiceOverview: normalized.serviceOverview,
        serviceHoursText: normalized.serviceHoursText,
        draftPolicyBoundary: normalized.policyBoundary,
        draftHandoffRule: normalized.handoffRule,
        draftFaqItems: normalized.faqItems as unknown as Prisma.InputJsonValue,
        draftHash,
        draftUpdatedAt: dbNow,
        updatedByUserId: ownerUserId,
      },
    })

    return {
      merchantId: updated.merchantId,
      draftHash: updated.draftHash!,
      draftUpdatedAt: updated.draftUpdatedAt!,
      draft: normalized,
      authEpoch: updated.authEpoch,
    }
  })
}

/**
 * Publish an immutable `MerchantCsKnowledgeVersion` after passing all 4-fingerprint
 * 3-case preview gates + owner confirmation.
 * Lock order: Slot 4 SH -> Slot 6 EX (`MerchantCsConfig FOR UPDATE`, `authEpoch+1`) -> Slot 8 EX (`discardActiveTasksForMerchantInTx`).
 * Zero fake embedding metadata, zero embedding outbound calls.
 */
export async function publishMerchantCsKnowledge(
  merchantId: number,
  ownerUserId: number,
  input: PublishKnowledgeInput,
) {
  if (!isValidCsAiDisclosureVersion(input.legalConsentVersion)) {
    throw new HttpError(
      409,
      'LEGAL_AGREEMENT_STALE',
      `请确认最新隐私政策版本 v${CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION} 后再发布`,
    )
  }

  return prisma.$transaction(async (tx) => {
    // Strictly monotonic lock order: Slot 2 SH -> Slot 4 SH -> Slot 6 EX -> Slot 8 EX (P1-R2-05).
    await lockPlatformAiConfigShared(tx) // Slot 2 SH
    const runtime = await getAiRuntimeConfig(tx)
    const expectedPreviewSuiteVersion = computeEffectivePreviewSuiteVersion(runtime)

    await lockMerchantRowShared(tx, merchantId) // Slot 4 SH
    await assertOwnerInTx(tx, merchantId, ownerUserId, { requireActiveMerchant: true })

    const csConfig = await ensureConfigRowLocked(tx, merchantId) // Slot 6 EX
    const previewPass = await tx.merchantCsPreviewPass.findUnique({
      where: { id: input.previewPassId },
    })
    // Anti-enumeration FIRST: non-existent or cross-shop preview pass -> 404.
    if (!previewPass || previewPass.merchantId !== merchantId) {
      throw notFound('预览测试记录不存在')
    }

    const { draft, draftHash } = parseStoredMerchantDraft(csConfig)

    if (draftHash !== input.expectedDraftHash) {
      throw conflict('草稿已发生变化，请刷新并针对最新草稿完成 3 类预览确认后再发布')
    }

    assertDraftPassesSensitivePrecheck(draft)
    await assertDraftProductScopesValid(
      merchantId,
      draft.faqItems.map((f) => f.productId),
      tx,
    )

    if (
      !previewPass.allPassed
      || !hasAllThreePreviewCasesPassed(previewPass.caseResults)
      || previewPass.confirmedByUserId === null
      || previewPass.confirmedAt === null
    ) {
      throw conflict('发布前必须完成全部 3 类预览测试并通过店主逐项确认')
    }

    // Strict 4-fingerprint binding (draftHash + promptVersion + validatorVersion + capability-bound previewSuiteVersion).
    if (
      previewPass.draftHash !== draftHash
      || previewPass.promptVersion !== CS_PREVIEW_PROMPT_VERSION
      || previewPass.validatorVersion !== CS_VALIDATOR_VERSION
      || previewPass.previewSuiteVersion !== expectedPreviewSuiteVersion
    ) {
      throw conflict('草稿内容、模型渠道能力、提示词版本、校验器版本或检索策略已变更，原预览门禁已失效，请重新执行 3 类预览测试')
    }

    const latestVersion = await tx.merchantCsKnowledgeVersion.findFirst({
      where: { merchantId },
      orderBy: { versionNo: 'desc' },
      select: { versionNo: true },
    })
    const nextVersionNo = (latestVersion?.versionNo ?? 0) + 1
    const frozenFaqItems = freezeFaqItemsForVersion(nextVersionNo, draft.faqItems)
    const dbNow = await readDbClockTimestamp(tx)

    const version = await tx.merchantCsKnowledgeVersion.create({
      data: {
        merchantId,
        versionNo: nextVersionNo,
        snapshotHash: draftHash,
        serviceOverviewSnapshot: draft.serviceOverview,
        serviceHoursTextSnapshot: draft.serviceHoursText,
        policyBoundarySnapshot: draft.policyBoundary,
        handoffRuleSnapshot: draft.handoffRule,
        faqItemsSnapshot: frozenFaqItems as unknown as Prisma.InputJsonValue,
        publishedByUserId: ownerUserId,
        publishedAt: dbNow,
        previewPassId: previewPass.id,
        legalConsentVersion: CUSTOMER_SERVICE_AI_DISCLOSURE_VERSION,
      },
    })

    const updatedConfig = await tx.merchantCsConfig.update({
      where: { merchantId },
      data: {
        activeKnowledgeVersionId: version.id,
        authEpoch: { increment: 1 },
        updatedByUserId: ownerUserId,
      },
    })

    // Slot 8 EX: invalidate all in-flight AI tasks for this shop immediately.
    const discarded = await discardActiveTasksForMerchantInTx(tx, merchantId, 'config_published', dbNow)

    return {
      version: {
        id: version.id,
        merchantId: version.merchantId,
        versionNo: version.versionNo,
        snapshotHash: version.snapshotHash,
        serviceOverview: version.serviceOverviewSnapshot,
        serviceHoursText: version.serviceHoursTextSnapshot,
        policyBoundary: version.policyBoundarySnapshot,
        handoffRule: version.handoffRuleSnapshot,
        faqItems: frozenFaqItems,
        publishedAt: version.publishedAt,
        previewPassId: version.previewPassId,
        legalConsentVersion: version.legalConsentVersion,
      },
      authEpoch: updatedConfig.authEpoch,
      discardedTasksCount: discarded.count,
    }
  })
}

/**
 * Update channel switches & human-priority grace delay.
 * - Turning ANY channel ON requires active shop + effective active service period
 *   (and turning AI switches ON additionally requires an active published knowledge version).
 * - Turning channels OFF NEVER requires an active service period (owner can always disable automation).
 * - Always increments `authEpoch` and discards active shop AI tasks at Slot 8.
 */
export async function updateMerchantCsSwitches(
  merchantId: number,
  ownerUserId: number,
  input: UpdateSwitchesInput,
) {
  return prisma.$transaction(async (tx) => {
    // Strictly monotonic lock order: Slot 2 SH -> Slot 4 SH -> Slot 6 EX -> Slot 8 EX (P1-R2-05).
    await lockPlatformAiConfigShared(tx) // Slot 2 SH
    const runtime = await getAiRuntimeConfig(tx)
    const expectedPreviewSuiteVersion = computeEffectivePreviewSuiteVersion(runtime)

    await lockMerchantRowShared(tx, merchantId) // Slot 4 SH
    const turningAnyOn =
      input.preSalesEnabled === true
      || input.preSalesAiEnabled === true
      || input.afterSalesAiEnabled === true
    const turningAiOn = input.preSalesAiEnabled === true || input.afterSalesAiEnabled === true

    await assertOwnerInTx(tx, merchantId, ownerUserId, { requireActiveMerchant: turningAnyOn })

    const existing = await ensureConfigRowLocked(tx, merchantId) // Slot 6 EX

    // P1-08: Pass `undefined` for dbNow so `readMerchantActiveServicePeriod` reads
    // `clock_timestamp()` strictly AFTER acquiring Slot 7 `FOR SHARE` locks.
    let dbNow: Date
    if (turningAnyOn) {
      const activePeriod = await readMerchantActiveServicePeriod(tx, merchantId, undefined, {
        lockShare: true, // Slot 7 SH
      })
      if (!activePeriod || !activePeriod.hasEffectiveActiveService) {
        throw conflict('请先开通或续费付费客服服务期后再开启渠道开关')
      }
      if (turningAiOn && existing.activeKnowledgeVersionId === null) {
        throw conflict('开启客服 AI 开关前，请先完成 3 类预览确认并发布知识版本')
      }
      dbNow = activePeriod.evaluatedAt
    } else {
      dbNow = await readDbClockTimestamp(tx)
    }

    const updated = await tx.merchantCsConfig.update({
      where: { merchantId },
      data: {
        ...(input.preSalesEnabled !== undefined ? { preSalesEnabled: input.preSalesEnabled } : {}),
        ...(input.preSalesAiEnabled !== undefined ? { preSalesAiEnabled: input.preSalesAiEnabled } : {}),
        ...(input.afterSalesAiEnabled !== undefined ? { afterSalesAiEnabled: input.afterSalesAiEnabled } : {}),
        ...(input.aiGraceDelaySec !== undefined ? { aiGraceDelaySec: input.aiGraceDelaySec } : {}),
        authEpoch: { increment: 1 },
        updatedByUserId: ownerUserId,
      },
    })

    const discarded = await discardActiveTasksForMerchantInTx(tx, merchantId, 'config_switches_updated', dbNow)

    return {
      merchantId: updated.merchantId,
      preSalesEnabled: updated.preSalesEnabled,
      preSalesAiEnabled: updated.preSalesAiEnabled,
      afterSalesAiEnabled: updated.afterSalesAiEnabled,
      aiPaused: updated.aiPaused,
      aiGraceDelaySec: updated.aiGraceDelaySec,
      activeKnowledgeVersionId: updated.activeKnowledgeVersionId,
      authEpoch: updated.authEpoch,
      discardedTasksCount: discarded.count,
    }
  })
}

/**
 * One-click AI pause / resume.
 * - Pausing (`aiPaused: true`) NEVER requires an active service period.
 * - Both pause AND resume monotonically increment `authEpoch` and discard active shop AI tasks
 *   to prevent `pause -> resume` ABA task reuse (`SPEC-10`).
 */
export async function setMerchantCsAiPaused(
  merchantId: number,
  ownerUserId: number,
  aiPaused: boolean,
) {
  return prisma.$transaction(async (tx) => {
    // Strictly monotonic lock order: Slot 2 SH -> Slot 4 SH -> Slot 6 EX -> Slot 8 EX (P1-R2-05).
    await lockPlatformAiConfigShared(tx) // Slot 2 SH
    const runtime = await getAiRuntimeConfig(tx)
    const expectedPreviewSuiteVersion = computeEffectivePreviewSuiteVersion(runtime)

    await lockMerchantRowShared(tx, merchantId) // Slot 4 SH
    await assertOwnerInTx(tx, merchantId, ownerUserId, { requireActiveMerchant: !aiPaused })

    const existing = await ensureConfigRowLocked(tx, merchantId) // Slot 6 EX

    // P1-08: Read `clock_timestamp()` strictly AFTER acquiring Slot 7 `FOR SHARE` locks.
    let dbNow: Date
    if (!aiPaused && existing.activeKnowledgeVersionId !== null) {
      const activePeriod = await readMerchantActiveServicePeriod(tx, merchantId, undefined, { lockShare: true })
      if (!activePeriod || !activePeriod.hasEffectiveActiveService) {
        throw conflict('当前无有效服务期，无法恢复 AI 自动回复')
      }
      dbNow = activePeriod.evaluatedAt
    } else {
      dbNow = await readDbClockTimestamp(tx)
    }

    const updated = await tx.merchantCsConfig.update({
      where: { merchantId },
      data: {
        aiPaused,
        authEpoch: { increment: 1 },
        updatedByUserId: ownerUserId,
      },
    })

    const discarded = await discardActiveTasksForMerchantInTx(
      tx,
      merchantId,
      aiPaused ? 'config_ai_paused' : 'config_ai_resumed',
      dbNow,
    )

    return {
      merchantId: updated.merchantId,
      aiPaused: updated.aiPaused,
      authEpoch: updated.authEpoch,
      discardedTasksCount: discarded.count,
    }
  })
}

/**
 * Rollback `activeKnowledgeVersionId` to a historical immutable version of THIS shop.
 * - Cross-shop or non-existent version -> 404.
 * - Validates snapshot still complies with current validator/safety rules.
 * - Monotonically increments `authEpoch` and discards all active shop AI tasks
 *   (`v3 -> v2 -> v3` anti-ABA, `SPEC-10`).
 */
export async function rollbackMerchantCsKnowledgeVersion(
  merchantId: number,
  ownerUserId: number,
  targetVersionId: number,
) {
  return prisma.$transaction(async (tx) => {
    // Strictly monotonic lock order: Slot 2 SH -> Slot 4 SH -> Slot 6 EX -> Slot 8 EX (P1-R2-05).
    await lockPlatformAiConfigShared(tx) // Slot 2 SH
    const runtime = await getAiRuntimeConfig(tx)
    const expectedPreviewSuiteVersion = computeEffectivePreviewSuiteVersion(runtime)

    await lockMerchantRowShared(tx, merchantId) // Slot 4 SH
    await assertOwnerInTx(tx, merchantId, ownerUserId, { requireActiveMerchant: true })

    await ensureConfigRowLocked(tx, merchantId) // Slot 6 EX

    const target = await tx.merchantCsKnowledgeVersion.findUnique({
      where: { id: targetVersionId },
    })
    // Anti-enumeration: non-existent or another shop's version -> 404.
    if (!target || target.merchantId !== merchantId) {
      throw notFound('历史知识版本不存在')
    }

    // Strict rollback admission (`P2-01`): only spec-permitted missing optional arrays
    // default to `[]`; rejects malformed entries, invalid/archived product scopes, and
    // policy/safety violations with 409.
    const rollbackDraft = parsePublishedDraftForRollback(target)
    try {
      assertDraftPassesSensitivePrecheck(rollbackDraft)
    } catch {
      throw conflict('该历史知识版本不再满足当前平台安全与合规红线，无法回滚')
    }
    try {
      await assertDraftProductScopesValid(
        merchantId,
        rollbackDraft.faqItems.map((f) => f.productId),
        tx,
      )
    } catch {
      throw conflict('该历史知识版本包含已归档或不可用的关联商品，无法回滚')
    }

    const dbNow = await readDbClockTimestamp(tx)
    const updated = await tx.merchantCsConfig.update({
      where: { merchantId },
      data: {
        activeKnowledgeVersionId: target.id,
        authEpoch: { increment: 1 },
        updatedByUserId: ownerUserId,
      },
    })

    const discarded = await discardActiveTasksForMerchantInTx(tx, merchantId, 'config_rolled_back', dbNow)

    return {
      merchantId: updated.merchantId,
      activeKnowledgeVersionId: updated.activeKnowledgeVersionId,
      activeKnowledgeVersionNo: target.versionNo,
      authEpoch: updated.authEpoch,
      discardedTasksCount: discarded.count,
    }
  })
}

export async function listMerchantCsKnowledgeVersions(merchantId: number) {
  const items = await prisma.merchantCsKnowledgeVersion.findMany({
    where: { merchantId },
    orderBy: { versionNo: 'desc' },
    take: 50,
    select: MERCHANT_CS_KNOWLEDGE_VERSION_SUMMARY_SELECT,
  })
  return { items }
}

export async function getMerchantCsKnowledgeVersion(merchantId: number, versionId: number) {
  const version = await prisma.merchantCsKnowledgeVersion.findUnique({
    where: { id: versionId },
  })
  if (!version || version.merchantId !== merchantId) {
    throw notFound('知识版本不存在')
  }
  return {
    id: version.id,
    merchantId: version.merchantId,
    versionNo: version.versionNo,
    snapshotHash: version.snapshotHash,
    serviceOverview: version.serviceOverviewSnapshot,
    serviceHoursText: version.serviceHoursTextSnapshot,
    policyBoundary: version.policyBoundarySnapshot,
    handoffRule: version.handoffRuleSnapshot,
    faqItems: parsePublishedFaqItemsSnapshot(version.faqItemsSnapshot, version.versionNo),
    publishedByUserId: version.publishedByUserId,
    publishedAt: version.publishedAt,
    previewPassId: version.previewPassId,
    legalConsentVersion: version.legalConsentVersion,
  }
}

/**
 * Staff-safe read-only summary mounted under `/api/merchant-support/customer-service/summary`
 * (in `support/routes.ts` to keep AG-05 acyclic).
 * Never exposes unpublished draft text, purchase orders, or wallet/billing records.
 */
export async function getMerchantStaffCsSummary(merchantId: number) {
  const [cfg, published, activePeriod] = await Promise.all([
    readMerchantCsConfig(prisma, merchantId),
    readPublishedKnowledgeSnapshot(prisma, merchantId),
    readMerchantActiveServicePeriod(prisma, merchantId),
  ])

  return {
    merchantId,
    switches: {
      preSalesEnabled: cfg.preSalesEnabled,
      preSalesAiEnabled: cfg.preSalesAiEnabled,
      afterSalesAiEnabled: cfg.afterSalesAiEnabled,
      aiPaused: cfg.aiPaused,
      aiGraceDelaySec: cfg.aiGraceDelaySec,
    },
    publishedKnowledge: published
      ? {
          knowledgeVersionId: published.knowledgeVersionId,
          versionNo: published.versionNo,
          serviceHoursText: published.serviceHoursText,
          faqCount: published.faqItems.length,
          publishedAt: published.publishedAt,
        }
      : null,
    servicePeriod: activePeriod
      ? {
          periodGroupId: activePeriod.periodGroupId,
          logicalStatus: activePeriod.logicalStatus,
          hasEffectiveActiveService: activePeriod.hasEffectiveActiveService,
          planType: activePeriod.activeEntitlement?.planType ?? null,
          endsAt: activePeriod.activeEntitlement?.endsAt ?? null,
          remainingReplies: activePeriod.activeEntitlement?.remainingReplies ?? 0,
        }
      : {
          periodGroupId: null,
          logicalStatus: 'closed' as const,
          hasEffectiveActiveService: false,
          planType: null,
          endsAt: null,
          remainingReplies: 0,
        },
  }
}
