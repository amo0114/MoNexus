import { randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { config } from '../../config/index.js'
import { callResetPreview } from '../../lib/fakaBridge/resetV2.js'
import { getMailer } from '../../lib/mailer/index.js'
import { getMailRuntimeConfig } from '../../lib/mailer/runtimeConfig.js'
import { renderMail } from '../../lib/mailer/templates/render.js'
import { activeFakaSnapshot, currentFakaSnapshot, fakaMountedInTx } from '../../lib/runtimeSettings/fakaBridge.js'
import { prisma } from '../../lib/prisma.js'
import { isAccountBanned } from '../accountGovernance/status.js'
import { requireInstance } from '../xboardAccounts/settings.js'
import {
  eligibleSourceForAccountLink,
  NEWYEAR_2027_BENEFIT_CODE,
  NEWYEAR_2027_EXPIRES_AT,
  NEWYEAR_2027_PLAN_ID,
  NEWYEAR_2027_PRODUCT_ID,
} from './benefits.js'

const MAIL_LEASE_MS = 90_000
const POSITIVE_INT_RE = /^[1-9][0-9]{0,18}$/

/** Frozen production holder snapshot approved on 2027-01-01 (excludes unlinked XBoard #10). */
export const FROZEN_NEWYEAR_2027_XBOARD_IDS = ['3', '4', '7', '8', '9', '12', '14', '156'] as const
export const FORBIDDEN_NEWYEAR_2027_XBOARD_IDS = new Set<string>(['10'])

export class GrantBatchError extends Error {
  constructor(public readonly code: string) {
    super(code)
    this.name = 'GrantBatchError'
  }
}

export function parseAllowedXboardUserIds(rawIds: readonly string[] | undefined): string[] {
  if (!rawIds || rawIds.length === 0) {
    throw new GrantBatchError('ALLOWLIST_REQUIRED')
  }
  const seen = new Set<string>()
  const parsed: string[] = []
  for (const raw of rawIds) {
    const id = raw.trim()
    if (!id || !POSITIVE_INT_RE.test(id)) {
      throw new GrantBatchError('ALLOWLIST_INVALID_ID')
    }
    if (FORBIDDEN_NEWYEAR_2027_XBOARD_IDS.has(id)) {
      throw new GrantBatchError('ALLOWLIST_CONTAINS_FORBIDDEN_ID')
    }
    if (seen.has(id)) {
      throw new GrantBatchError('ALLOWLIST_DUPLICATE_ID')
    }
    seen.add(id)
    parsed.push(id)
  }
  return parsed
}

export interface GrantSnapshotCandidate {
  grantId: string | null
  userId: number
  accountLinkId: string
  xboardUserId: string
  sourceOrderId: number
  expiresAtUnix: number
  usedBytes: string
  hasVerifiedEmail: boolean
  outcome: 'would_grant' | 'granted' | 'already_granted'
}

export interface GrantSnapshotSkipped {
  userId: number | null
  accountLinkId: string | null
  xboardUserId: string
  reason: string
}

export interface GrantSnapshotReport {
  dryRun: boolean
  instanceId: string
  configRevisionId: string | null
  requestedCount: number
  scannedLinks: number
  eligibleCount: number
  grantedNow: number
  alreadyGranted: number
  skippedCount: number
  grantIds: string[]
  candidates: GrantSnapshotCandidate[]
  skipped: GrantSnapshotSkipped[]
}

export interface MailDispatchItem {
  mailId: string
  grantId: string
  userId: number
  status: 'would_send' | 'sent' | 'uncertain' | 'skipped'
  reason?: string
}

export interface MailDispatchReport {
  dryRun: boolean
  mailGateEnabled: boolean
  mailSource: 'smtp' | 'console' | 'unknown'
  requestedGrantCount: number
  staleSendingRecovered: number
  processed: number
  sent: number
  uncertain: number
  skipped: number
  items: MailDispatchItem[]
}

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002'
}

/**
 * Controlled, strictly-allowlisted, atomic & idempotent snapshot granter for the
 * 2027 New Year web-only traffic reset benefit (`newyear_2027_web_reset_v1`).
 *
 * - REQUIRES an explicit non-empty `allowedXboardUserIds` allowlist (never scans all users).
 * - Explicitly forbids XBoard #10 and refuses execution past `NEWYEAR_2027_EXPIRES_AT`.
 * - Enforces `requiredProductId` (default `NEWYEAR_2027_PRODUCT_ID = 3`) and verifies
 *   `targetAccountLinkId === link.id` across existing, in-tx duplicate, and conflict paths.
 * - Executes Phase 2 writes inside a SINGLE atomic PostgreSQL transaction ordered by
 *   `userId ASC` so any mid-batch source change, target mismatch, or FakaBridge config
 *   change rolls back the entire batch with ZERO partial grants or mail rows.
 */
export async function grantNewYear2027Snapshot(options: {
  dryRun?: boolean
  allowedXboardUserIds: readonly string[]
  expectedCount?: number
  requireExactMatch?: boolean
  requiredProductId?: number
  now?: Date
}): Promise<GrantSnapshotReport> {
  const dryRun = options.dryRun !== false
  const requireExactMatch = options.requireExactMatch ?? !dryRun
  const requiredProductId = options.requiredProductId ?? NEWYEAR_2027_PRODUCT_ID
  const now = options.now ?? new Date()
  if (now.getTime() >= NEWYEAR_2027_EXPIRES_AT.getTime()) {
    throw new GrantBatchError('CAMPAIGN_EXPIRED')
  }
  const allowedIds = parseAllowedXboardUserIds(options.allowedXboardUserIds)
  if (options.expectedCount !== undefined && allowedIds.length !== options.expectedCount) {
    throw new GrantBatchError('EXPECTED_COUNT_MISMATCH')
  }

  const nowSec = BigInt(Math.floor(now.getTime() / 1000))
  const { instanceId } = await requireInstance()
  const activeSnap = currentFakaSnapshot()

  const links = await prisma.xboardAccountLink.findMany({
    where: {
      instanceId,
      status: 'active',
      xboardUserId: { in: allowedIds },
    },
    include: {
      user: { select: { id: true, status: true, email: true, emailVerified: true } },
    },
    orderBy: [{ userId: 'asc' }, { id: 'asc' }],
  })

  const linksByXboardId = new Map<string, typeof links>()
  for (const link of links) {
    const bucket = linksByXboardId.get(link.xboardUserId) ?? []
    bucket.push(link)
    linksByXboardId.set(link.xboardUserId, bucket)
  }

  interface BatchGrantItem {
    link: (typeof links)[number]
    sourceOrderId: number
    expiresAtUnix: number
    usedBytes: string
    hasVerifiedEmail: boolean
    existingGrantId: string | null
  }

  const candidates: GrantSnapshotCandidate[] = []
  const batchItems: BatchGrantItem[] = []
  const skipped: GrantSnapshotSkipped[] = []
  const seenUsers = new Set<number>()
  let alreadyGranted = 0

  // Phase 1: validate every allowlisted XBoard ID before opening the atomic write tx.
  for (const xboardId of allowedIds) {
    const matchedLinks = linksByXboardId.get(xboardId) ?? []
    if (matchedLinks.length === 0) {
      skipped.push({ userId: null, accountLinkId: null, xboardUserId: xboardId, reason: 'LINK_NOT_FOUND' })
      continue
    }
    if (matchedLinks.length > 1) {
      skipped.push({ userId: matchedLinks[0].userId, accountLinkId: matchedLinks[0].id, xboardUserId: xboardId, reason: 'AMBIGUOUS_ACTIVE_LINKS' })
      continue
    }
    const link = matchedLinks[0]
    if (seenUsers.has(link.userId)) {
      skipped.push({ userId: link.userId, accountLinkId: link.id, xboardUserId: link.xboardUserId, reason: 'DUPLICATE_USER_LINK' })
      continue
    }
    if (link.user.status !== 'active' || await isAccountBanned(link.userId)) {
      skipped.push({ userId: link.userId, accountLinkId: link.id, xboardUserId: link.xboardUserId, reason: 'USER_UNAVAILABLE' })
      continue
    }

    const existing = await prisma.trafficResetBenefitGrant.findUnique({
      where: { userId_benefitCode: { userId: link.userId, benefitCode: NEWYEAR_2027_BENEFIT_CODE } },
    })
    if (existing) {
      if (existing.channel !== 'web' || existing.targetAccountLinkId !== link.id) {
        skipped.push({
          userId: link.userId,
          accountLinkId: link.id,
          xboardUserId: link.xboardUserId,
          reason: 'TARGET_ACCOUNT_LINK_MISMATCH',
        })
        continue
      }
      if (existing.status === 'revoked') {
        skipped.push({
          userId: link.userId,
          accountLinkId: link.id,
          xboardUserId: link.xboardUserId,
          reason: 'GRANT_REVOKED',
        })
        continue
      }
      const verifiedExistingSource = await prisma.$transaction(tx =>
        eligibleSourceForAccountLink(tx, link.userId, link.id, requiredProductId),
      )
      if (!verifiedExistingSource) {
        skipped.push({
          userId: link.userId,
          accountLinkId: link.id,
          xboardUserId: link.xboardUserId,
          reason: 'NO_QUALIFYING_ORDER_EVIDENCE',
        })
        continue
      }
      seenUsers.add(link.userId)
      batchItems.push({
        link,
        sourceOrderId: existing.sourceOrderId,
        expiresAtUnix: 0,
        usedBytes: '0',
        hasVerifiedEmail: Boolean(link.user.email && link.user.emailVerified),
        existingGrantId: existing.id,
      })
      continue
    }

    const sourceOrderId = await prisma.$transaction(tx =>
      eligibleSourceForAccountLink(tx, link.userId, link.id, requiredProductId),
    )
    if (!sourceOrderId) {
      skipped.push({ userId: link.userId, accountLinkId: link.id, xboardUserId: link.xboardUserId, reason: 'NO_QUALIFYING_ORDER_EVIDENCE' })
      continue
    }

    const previewRes = await callResetPreview(link.xboardUserId)
    if (!previewRes.ok) {
      skipped.push({ userId: link.userId, accountLinkId: link.id, xboardUserId: link.xboardUserId, reason: 'REMOTE_PREVIEW_UNAVAILABLE' })
      continue
    }
    const preview = previewRes.body.preview
    const snap = preview.snapshot
    if (snap.plan_id !== NEWYEAR_2027_PLAN_ID) {
      skipped.push({ userId: link.userId, accountLinkId: link.id, xboardUserId: link.xboardUserId, reason: `PLAN_MISMATCH_${snap.plan_id ?? 'NONE'}` })
      continue
    }
    if (snap.expired_at === null || BigInt(snap.expired_at) <= nowSec) {
      skipped.push({ userId: link.userId, accountLinkId: link.id, xboardUserId: link.xboardUserId, reason: 'SUBSCRIPTION_EXPIRED' })
      continue
    }
    if (preview.block_reason !== null && preview.block_reason !== 'NOTHING_TO_RESET') {
      skipped.push({ userId: link.userId, accountLinkId: link.id, xboardUserId: link.xboardUserId, reason: `REMOTE_${preview.block_reason}` })
      continue
    }

    seenUsers.add(link.userId)
    batchItems.push({
      link,
      sourceOrderId,
      expiresAtUnix: Number(snap.expired_at),
      usedBytes: (BigInt(snap.u) + BigInt(snap.d)).toString(),
      hasVerifiedEmail: Boolean(link.user.email && link.user.emailVerified),
      existingGrantId: null,
    })
  }

  if (dryRun) {
    for (const item of batchItems) {
      if (item.existingGrantId) alreadyGranted++
      candidates.push({
        grantId: item.existingGrantId,
        userId: item.link.userId,
        accountLinkId: item.link.id,
        xboardUserId: item.link.xboardUserId,
        sourceOrderId: item.sourceOrderId,
        expiresAtUnix: item.expiresAtUnix,
        usedBytes: item.usedBytes,
        hasVerifiedEmail: item.hasVerifiedEmail,
        outcome: item.existingGrantId ? 'already_granted' : 'would_grant',
      })
    }
    return {
      dryRun: true,
      instanceId,
      configRevisionId: activeSnap.revisionId,
      requestedCount: allowedIds.length,
      scannedLinks: links.length,
      eligibleCount: candidates.length,
      grantedNow: 0,
      alreadyGranted,
      skippedCount: skipped.length,
      grantIds: candidates.map(c => c.grantId).filter((id): id is string => Boolean(id)),
      candidates,
      skipped,
    }
  }

  if (requireExactMatch && (skipped.length > 0 || batchItems.length !== allowedIds.length)) {
    throw new GrantBatchError('ALLOWLIST_EXACT_MATCH_FAILED')
  }

  // Phase 2: SINGLE atomic PostgreSQL transaction across the ENTIRE allowlist
  // (BOTH existing-grant AND new-grant members), sorted by userId ASC.
  // Any source loss (even on an already-granted member), revoked grant, target
  // link mismatch, or Faka config drift rolls back ALL grants and mail rows.
  const orderedBatch = [...batchItems].sort((a, b) => a.link.userId - b.link.userId)
  let grantedNow = 0

  if (orderedBatch.length > 0) {
    try {
      const txOutcomes = await prisma.$transaction(async tx => {
        if (!await fakaMountedInTx(tx)) throw new GrantBatchError('FAKA_PLUGIN_NOT_MOUNTED')
        const currentActive = await activeFakaSnapshot(tx)
        if (
          currentActive.revisionId !== activeSnap.revisionId
          || currentActive.instanceId !== activeSnap.instanceId
          || currentActive.bridge.url !== activeSnap.bridge.url
          || currentActive.clientId !== activeSnap.clientId
        ) {
          throw new GrantBatchError('FAKA_CONFIG_CHANGED')
        }

        const results: Array<{
          item: BatchGrantItem
          kind: 'granted' | 'already_granted'
          grantId: string
          sourceOrderId: number
        }> = []

        for (const item of orderedBatch) {
          await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${item.link.userId} FOR UPDATE`
          await tx.$queryRaw`
            SELECT "id" FROM "TrafficResetBenefitGrant"
            WHERE "userId" = ${item.link.userId} AND "benefitCode" = ${NEWYEAR_2027_BENEFIT_CODE}
            FOR UPDATE
          `
          const currentUser = await tx.user.findUnique({ where: { id: item.link.userId }, select: { status: true } })
          if (!currentUser || currentUser.status !== 'active' || await isAccountBanned(item.link.userId, tx)) {
            throw new GrantBatchError('ALLOWLIST_USER_UNAVAILABLE')
          }

          const verifiedSource = await eligibleSourceForAccountLink(tx, item.link.userId, item.link.id, requiredProductId)
          if (!verifiedSource) {
            throw new GrantBatchError('ALLOWLIST_SOURCE_CHANGED')
          }

          const dup = await tx.trafficResetBenefitGrant.findUnique({
            where: { userId_benefitCode: { userId: item.link.userId, benefitCode: NEWYEAR_2027_BENEFIT_CODE } },
          })
          if (dup) {
            if (dup.channel !== 'web' || dup.targetAccountLinkId !== item.link.id) {
              throw new GrantBatchError('TARGET_ACCOUNT_LINK_MISMATCH')
            }
            if (dup.status === 'revoked') {
              throw new GrantBatchError('ALLOWLIST_GRANT_REVOKED')
            }
            results.push({ item, kind: 'already_granted', grantId: dup.id, sourceOrderId: dup.sourceOrderId })
            continue
          }

          const grantId = randomUUID()
          await tx.trafficResetBenefitGrant.create({
            data: {
              id: grantId,
              userId: item.link.userId,
              benefitCode: NEWYEAR_2027_BENEFIT_CODE,
              channel: 'web',
              expiresAt: NEWYEAR_2027_EXPIRES_AT,
              targetAccountLinkId: item.link.id,
              granted: 1,
              reserved: 0,
              consumed: 0,
              status: 'active',
              sourceOrderId: verifiedSource,
            },
          })
          await tx.trafficResetGrantMail.create({
            data: {
              id: randomUUID(),
              grantId,
              userId: item.link.userId,
              benefitCode: NEWYEAR_2027_BENEFIT_CODE,
              status: 'pending',
              nextAttemptAt: now,
            },
          })
          await tx.notification.createMany({
            data: [{
              recipientUserId: item.link.userId,
              recipientRole: 'user',
              eventType: 'benefit.newyear_2027_traffic_reset_granted',
              category: 'system',
              title: '新年礼遇 · 战斗老母鸡免费流量重置 1 次',
              body: '2027 新年礼遇已入账，有效至 2 月 20 日（含当天），中途过期续费仍保留，仅限站内 Web 使用。',
              payload: {
                benefitCode: NEWYEAR_2027_BENEFIT_CODE,
                grantId,
                productName: '战斗老母鸡套餐',
                expiresAt: NEWYEAR_2027_EXPIRES_AT.toISOString(),
              },
              deeplink: '/?newyearReset=1',
              level: 'success',
              status: 'unread',
              dedupeKey: `traffic_reset:newyear_2027:${grantId}`,
              relatedOrderId: null,
              relatedMerchantId: null,
              expiresAt: NEWYEAR_2027_EXPIRES_AT,
            }],
            skipDuplicates: true,
          })
          results.push({ item, kind: 'granted', grantId, sourceOrderId: verifiedSource })
        }

        return results
      })

      for (const outcome of txOutcomes) {
        if (outcome.kind === 'granted') grantedNow++
        else alreadyGranted++
        candidates.push({
          grantId: outcome.grantId,
          userId: outcome.item.link.userId,
          accountLinkId: outcome.item.link.id,
          xboardUserId: outcome.item.link.xboardUserId,
          sourceOrderId: outcome.sourceOrderId,
          expiresAtUnix: outcome.item.expiresAtUnix,
          usedBytes: outcome.item.usedBytes,
          hasVerifiedEmail: outcome.item.hasVerifiedEmail,
          outcome: outcome.kind,
        })
      }
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new GrantBatchError('GRANT_UNIQUE_CONFLICT')
      }
      throw err
    }
  }

  return {
    dryRun: false,
    instanceId,
    configRevisionId: activeSnap.revisionId,
    requestedCount: allowedIds.length,
    scannedLinks: links.length,
    eligibleCount: candidates.length,
    grantedNow,
    alreadyGranted,
    skippedCount: skipped.length,
    grantIds: candidates.map(c => c.grantId).filter((id): id is string => Boolean(id)),
    candidates,
    skipped,
  }
}

/**
 * Dispatch pending notification emails strictly scoped to an explicit `allowedGrantIds` set.
 *
 * - Recovers any expired `sending` lease to `uncertain` (NEVER auto-resends stale leases).
 * - Refuses live dispatch if runtime mail configuration resolves to `console` (prevents
 *   false `sent` ledger records when SMTP is unconfigured).
 * - Verifies CAS `updateMany.count === 1` on EVERY writeback branch (`sent`, `failed`, `uncertain`).
 */
export async function dispatchNewYear2027GrantMails(options: {
  dryRun?: boolean
  allowedGrantIds: readonly string[]
  expectedCount?: number
  allowNonSmtpForTests?: boolean
  now?: Date
}): Promise<MailDispatchReport> {
  const dryRun = options.dryRun !== false
  const now = options.now ?? new Date()
  const mailGateEnabled = config.trafficReset.newyear2027MailEnabled
  const uniqueGrantIds = Array.from(new Set(options.allowedGrantIds.map(s => s.trim()).filter(Boolean)))

  if (options.expectedCount !== undefined && uniqueGrantIds.length !== options.expectedCount) {
    throw new GrantBatchError('MAIL_EXPECTED_COUNT_MISMATCH')
  }

  if (uniqueGrantIds.length === 0) {
    return {
      dryRun,
      mailGateEnabled,
      mailSource: 'unknown',
      requestedGrantCount: 0,
      staleSendingRecovered: 0,
      processed: 0,
      sent: 0,
      uncertain: 0,
      skipped: 0,
      items: [],
    }
  }

  // Transition expired `sending` leases within this scope to `uncertain` for manual audit.
  let staleSendingRecovered = 0
  if (!dryRun) {
    const recovered = await prisma.trafficResetGrantMail.updateMany({
      where: {
        benefitCode: NEWYEAR_2027_BENEFIT_CODE,
        grantId: { in: uniqueGrantIds },
        status: 'sending',
        leaseUntil: { lte: now },
      },
      data: {
        status: 'uncertain',
        lastErrorCode: 'LEASE_EXPIRED_UNCERTAIN',
        leaseToken: null,
        leaseUntil: null,
      },
    })
    staleSendingRecovered = recovered.count
  }

  const pending = await prisma.trafficResetGrantMail.findMany({
    where: {
      benefitCode: NEWYEAR_2027_BENEFIT_CODE,
      grantId: { in: uniqueGrantIds },
      status: 'pending',
      nextAttemptAt: { lte: now },
      OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }],
    },
    orderBy: { createdAt: 'asc' },
    include: {
      user: { select: { id: true, status: true, email: true, emailVerified: true } },
      grant: { select: { id: true, status: true, consumed: true, expiresAt: true } },
    },
  })

  const runtime = await getMailRuntimeConfig()
  const mailSource = runtime.mailer.kind === 'smtp' ? 'smtp' : 'console'

  const items: MailDispatchItem[] = []
  let sent = 0
  let uncertain = 0
  let skipped = 0

  if (dryRun) {
    for (const row of pending) {
      if (row.user.status !== 'active' || !row.user.email || !row.user.emailVerified || await isAccountBanned(row.userId)) {
        skipped++
        items.push({ mailId: row.id, grantId: row.grantId, userId: row.userId, status: 'skipped', reason: 'USER_OR_EMAIL_UNVERIFIED' })
      } else if (row.grant.status !== 'active' || row.grant.consumed >= 1 || (row.grant.expiresAt && row.grant.expiresAt.getTime() <= now.getTime())) {
        skipped++
        items.push({ mailId: row.id, grantId: row.grantId, userId: row.userId, status: 'skipped', reason: 'GRANT_NOT_ACTIVE' })
      } else {
        items.push({ mailId: row.id, grantId: row.grantId, userId: row.userId, status: 'would_send' })
      }
    }
    return {
      dryRun: true,
      mailGateEnabled,
      mailSource,
      requestedGrantCount: uniqueGrantIds.length,
      staleSendingRecovered,
      processed: pending.length,
      sent: 0,
      uncertain: 0,
      skipped,
      items,
    }
  }

  if (!mailGateEnabled) {
    return {
      dryRun: false,
      mailGateEnabled: false,
      mailSource,
      requestedGrantCount: uniqueGrantIds.length,
      staleSendingRecovered,
      processed: 0,
      sent: 0,
      uncertain: 0,
      skipped: pending.length,
      items: [],
    }
  }

  if (runtime.mailer.kind !== 'smtp' && !(config.nodeEnv === 'test' && options.allowNonSmtpForTests)) {
    throw new GrantBatchError('SMTP_NOT_CONFIGURED')
  }

  const portalUrl = `${config.frontendOrigin.replace(/\/+$/, '')}/?newyearReset=1`

  for (const row of pending) {
    const token = randomUUID()
    const claimed = await prisma.trafficResetGrantMail.updateMany({
      where: {
        id: row.id,
        grantId: row.grantId,
        status: 'pending',
        OR: [{ leaseUntil: null }, { leaseUntil: { lte: new Date() } }],
      },
      data: {
        status: 'sending',
        leaseToken: token,
        leaseUntil: new Date(Date.now() + MAIL_LEASE_MS),
        attempts: { increment: 1 },
      },
    })
    if (claimed.count !== 1) continue

    const fresh = await prisma.trafficResetGrantMail.findUnique({
      where: { id: row.id },
      include: {
        user: { select: { id: true, status: true, email: true, emailVerified: true } },
        grant: { select: { id: true, status: true, consumed: true, expiresAt: true } },
      },
    })
    if (!fresh || fresh.leaseToken !== token) continue

    const userValid = fresh.user.status === 'active'
      && Boolean(fresh.user.email)
      && Boolean(fresh.user.emailVerified)
      && !await isAccountBanned(fresh.userId)
    const grantValid = fresh.grant.status === 'active'
      && fresh.grant.consumed < 1
      && (!fresh.grant.expiresAt || fresh.grant.expiresAt.getTime() > Date.now())

    if (!userValid || !grantValid) {
      const reason = !userValid ? 'USER_OR_EMAIL_UNVERIFIED' : 'GRANT_NOT_ACTIVE'
      const failedUpdate = await prisma.trafficResetGrantMail.updateMany({
        where: { id: row.id, status: 'sending', leaseToken: token },
        data: {
          status: 'failed',
          lastErrorCode: reason,
          leaseToken: null,
          leaseUntil: null,
        },
      })
      if (failedUpdate.count === 1) {
        skipped++
        items.push({ mailId: row.id, grantId: row.grantId, userId: row.userId, status: 'skipped', reason })
      } else {
        uncertain++
        items.push({ mailId: row.id, grantId: row.grantId, userId: row.userId, status: 'uncertain', reason: 'CAS_WRITEBACK_LOST' })
      }
      continue
    }

    try {
      const mailer = await getMailer(runtime)
      const msg = renderMail('newyear_2027_traffic_reset_grant', {
        to: fresh.user.email!,
        productLabel: '战斗老母鸡套餐',
        portalUrl,
        expiresAtLabel: '2027-02-20 23:59（含当天，北京时间）',
      })
      await mailer.send(msg)
      const finalized = await prisma.trafficResetGrantMail.updateMany({
        where: { id: row.id, status: 'sending', leaseToken: token },
        data: {
          status: 'sent',
          sentAt: new Date(),
          lastErrorCode: null,
          leaseToken: null,
          leaseUntil: null,
        },
      })
      if (finalized.count === 1) {
        sent++
        items.push({ mailId: row.id, grantId: row.grantId, userId: row.userId, status: 'sent' })
      } else {
        uncertain++
        items.push({ mailId: row.id, grantId: row.grantId, userId: row.userId, status: 'uncertain', reason: 'CAS_WRITEBACK_LOST' })
      }
    } catch (err) {
      const code = err instanceof Error ? err.name.slice(0, 48) : 'MAIL_SEND_ERROR'
      const errored = await prisma.trafficResetGrantMail.updateMany({
        where: { id: row.id, status: 'sending', leaseToken: token },
        data: {
          status: 'uncertain',
          lastErrorCode: code,
          leaseToken: null,
          leaseUntil: null,
        },
      })
      uncertain++
      items.push({
        mailId: row.id,
        grantId: row.grantId,
        userId: row.userId,
        status: 'uncertain',
        reason: errored.count === 1 ? code : `${code}:CAS_WRITEBACK_LOST`,
      })
    }
  }

  return {
    dryRun: false,
    mailGateEnabled: true,
    mailSource,
    requestedGrantCount: uniqueGrantIds.length,
    staleSendingRecovered,
    processed: items.length,
    sent,
    uncertain,
    skipped,
    items,
  }
}
