import type { Prisma } from '@prisma/client'
import type { CsPolicyReasonCode } from '../../lib/csAccessPolicy.js'
import {
  lockAccountGovernanceSharedAsc,
  lockMerchantCsConfigForUpdate,
  lockMerchantRowShared,
  lockMerchantStaffExclusive,
  readDbClockTimestamp,
} from '../../lib/csLocks.js'
import { forbidden } from '../../lib/httpError.js'
import { prisma } from '../../lib/prisma.js'
import { emitCsSyncInTx } from '../../lib/realtimeCsSync.js'
import { isAccountBanned } from '../accountGovernance/status.js'
import { isOperatingMerchant, merchantCapabilities } from '../merchantGovernance/accessPolicy.js'
import { publishReadInvalidation } from '../notifications/dispatcher.js'
import { merchantMemberIds, type MerchantMember } from './merchantMembers.js'
import type { Tx } from './core.js'

const AUDIT_INCLUDE = {
  actor: { select: { id: true, nickname: true } },
  previousClaimant: { select: { id: true, nickname: true } },
  nextClaimant: { select: { id: true, nickname: true } },
} satisfies Prisma.MerchantCsPolicyAuditInclude

function serializeAudit(row: Prisma.MerchantCsPolicyAuditGetPayload<{ include: typeof AUDIT_INCLUDE }>) {
  return {
    id: row.id,
    action: row.action,
    previousMode: row.previousMode,
    nextMode: row.nextMode,
    targetRef: row.targetRef,
    previousClaimant: row.previousClaimant,
    nextClaimant: row.nextClaimant,
    reasonCode: row.reasonCode,
    actor: row.actor,
    createdAt: row.createdAt.toISOString(),
  }
}

/**
 * Append one immutable owner force-takeover audit entry inside the caller's takeover transaction.
 */
export async function recordOwnerTakeoverAuditInTx(
  tx: Tx,
  input: {
    merchantId: number
    actorUserId: number
    channel: 'pre_sales' | 'after_sales'
    targetRef: string
    previousClaimantUserId: number
    nextClaimantUserId: number
    now: Date
  },
): Promise<void> {
  if (input.previousClaimantUserId === input.nextClaimantUserId) return
  await tx.merchantCsPolicyAudit.create({
    data: {
      merchantId: input.merchantId,
      actorUserId: input.actorUserId,
      action: input.channel === 'pre_sales' ? 'owner_takeover_pre_sales' : 'owner_takeover_after_sales',
      previousMode: null,
      nextMode: null,
      targetRef: input.targetRef,
      previousClaimantUserId: input.previousClaimantUserId,
      nextClaimantUserId: input.nextClaimantUserId,
      reasonCode: 'owner_force_takeover',
      createdAt: input.now,
    },
  })
}

export async function getMerchantCsTeamSettings(member: MerchantMember) {
  if (member.memberRole !== 'owner' || !member.canRead) {
    throw forbidden('只有店主可以查看店铺协作设置')
  }
  const [configRow, audits] = await Promise.all([
    prisma.merchantCsConfig.findUnique({
      where: { merchantId: member.merchantId },
      select: {
        staffSharedReadEnabled: true,
        staffSharedReadUpdatedAt: true,
        staffSharedReadUpdatedBy: { select: { id: true, nickname: true } },
      },
    }),
    prisma.merchantCsPolicyAudit.findMany({
      where: { merchantId: member.merchantId },
      include: AUDIT_INCLUDE,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 20,
    }),
  ])

  return {
    sharedReadEnabled: configRow?.staffSharedReadEnabled ?? false,
    updatedAt: configRow?.staffSharedReadUpdatedAt?.toISOString() ?? null,
    updatedBy: configRow?.staffSharedReadUpdatedBy ?? null,
    canEnableSharedRead: member.canInviteStaff,
    recentAudits: audits.map(serializeAudit),
  }
}

/**
 * Owner-only D1 same-shop shared-read toggle.
 * Canonical lock order:
 *   Slot 3 SH (owner) -> Slot 3.5 EX (merchant-staff, linearizes against ALL in-flight reads/writes!) ->
 *   Slot 4 SH (Merchant) -> Slot 6 EX (MerchantCsConfig).
 * - Disabling (`enabled=false`) is allowed for ANY unbanned owner with `history.read` (including suspended & read-only owners).
 * - Enabling (`enabled=true`) requires an operating shop (`isOperatingMerchant`).
 * - NEVER increments `MerchantCsConfig.authEpoch` or discards AI tasks.
 */
export async function updateMerchantSharedRead(
  member: MerchantMember,
  input: {
    enabled: boolean
    reasonCode?: Extract<CsPolicyReasonCode, 'owner_enable_collaboration' | 'owner_disable_strict_default' | 'owner_policy_update'>
  },
) {
  if (member.memberRole !== 'owner') {
    throw forbidden('只有店主可以修改同店会话共享设置')
  }

  let staffUserIdsToInvalidate: number[] = []
  let changed = false

  await prisma.$transaction(async (tx) => {
    await lockAccountGovernanceSharedAsc(tx, [member.userId])
    await lockMerchantStaffExclusive(tx, member.merchantId)
    await lockMerchantRowShared(tx, member.merchantId)

    const merchant = await tx.merchant.findUnique({
      where: { id: member.merchantId },
      select: { id: true, userId: true, status: true, user: { select: { role: true } } },
    })
    if (!merchant || merchant.userId !== member.userId) {
      throw forbidden('只有店主可以修改同店会话共享设置')
    }
    const ownerBanned = await isAccountBanned(member.userId, tx)
    if (ownerBanned) {
      throw forbidden('账号已被封禁')
    }
    const capabilities = merchantCapabilities(merchant.status, ownerBanned, merchant.user.role)
    if (!capabilities.includes('history.read')) {
      throw forbidden('当前店铺状态不可修改协作设置')
    }
    if (input.enabled && !isOperatingMerchant(merchant.user.role, merchant.status)) {
      throw forbidden('仅正常营业中的店铺可开启同店共享只读模式')
    }

    const now = await readDbClockTimestamp(tx)
    // Lazy-create MerchantCsConfig row with required `updatedAt`, compatible with non-paid shops.
    await tx.$executeRaw`
      INSERT INTO "MerchantCsConfig" ("merchantId", "updatedAt")
      VALUES (${member.merchantId}, ${now})
      ON CONFLICT ("merchantId") DO NOTHING
    `
    await lockMerchantCsConfigForUpdate(tx, member.merchantId)
    const configRow = await tx.merchantCsConfig.findUniqueOrThrow({
      where: { merchantId: member.merchantId },
      select: { staffSharedReadEnabled: true },
    })

    if (configRow.staffSharedReadEnabled === input.enabled) {
      changed = false
      return
    }

    changed = true
    const previousMode = configRow.staffSharedReadEnabled ? 'shared_read' : 'strict'
    const nextMode = input.enabled ? 'shared_read' : 'strict'
    const reasonCode: CsPolicyReasonCode =
      input.reasonCode ?? (input.enabled ? 'owner_enable_collaboration' : 'owner_disable_strict_default')

    // Deliberately does NOT touch `authEpoch`.
    await tx.merchantCsConfig.update({
      where: { merchantId: member.merchantId },
      data: {
        staffSharedReadEnabled: input.enabled,
        staffSharedReadUpdatedAt: now,
        staffSharedReadUpdatedByUserId: member.userId,
        updatedAt: now,
      },
    })

    await tx.merchantCsPolicyAudit.create({
      data: {
        merchantId: member.merchantId,
        actorUserId: member.userId,
        action: 'shared_read_toggled',
        previousMode,
        nextMode,
        targetRef: null,
        previousClaimantUserId: null,
        nextClaimantUserId: null,
        reasonCode,
        createdAt: now,
      },
    })

    const memberIds = await merchantMemberIds(tx, member.merchantId)
    const eligible: number[] = []
    for (const uid of new Set(memberIds)) {
      if (!(await isAccountBanned(uid, tx))) {
        eligible.push(uid)
      }
    }
    if (eligible.length > 0) {
      await emitCsSyncInTx(
        tx,
        eligible,
        'merchant',
        input.enabled ? 'shared_read_enabled' : 'shared_read_disabled',
      )
    }
    if (!input.enabled) {
      staffUserIdsToInvalidate = eligible.filter((uid) => uid !== member.userId)
    }
  })

  // Best-effort notification bell unread invalidation for staff when shared-read is turned OFF.
  for (const uid of staffUserIdsToInvalidate) {
    await publishReadInvalidation(uid)
  }

  const freshSettings = await getMerchantCsTeamSettings(member)
  return { ...freshSettings, changed }
}
