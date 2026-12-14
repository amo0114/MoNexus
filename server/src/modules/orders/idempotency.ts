import { createHmac, randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { prisma } from '../../lib/prisma.js'
import { HttpError } from '../../lib/httpError.js'
import { config } from '../../config/index.js'

// processing 记录的孤儿窗口：正常请求几秒内终态化（completed 或删除），
// 超过该窗口仍是 processing 的只可能是进程崩溃残留，允许同 key 重试接管。
const PROCESSING_TTL_MS = 15 * 60 * 1000
// completed 记录的重放保留期：期内同 key 重放返回原订单，期满由 cron 清理。
export const COMPLETED_RETENTION_MS = 24 * 60 * 60 * 1000

export type IdempotencyClaim =
  | { kind: 'claimed'; claimToken: string }
  | { kind: 'replay'; orderId: number }

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002'
}

function keyMismatch(): HttpError {
  return new HttpError(
    409,
    'CONFLICT',
    '该幂等键已用于内容不同的兑换请求，请先在订单中心确认结果后重试'
  )
}

function inFlight(): HttpError {
  return new HttpError(409, 'CONFLICT', '相同的兑换请求正在处理中，请稍后查看订单')
}

/** 对外暴露的 in-flight 冲突（peek 分类后由 service 层抛出）。 */
export function idempotencyInFlight(): HttpError {
  return inFlight()
}

export type IdempotencyFingerprint = {
  expectedHttpFulfillmentRevisionId?: string
  extensionInput?: Record<string, unknown>
  xboardAccountLinkId?: string
  expectedXboardTargetVersion?: string
  productId: number
  // 购买的规格（P4a）。null/未传（单 SKU 默认路径）不写入 canonical，
  // 保证升级前签发的 digest 在重放窗口内完全不变（零兼容成本）。
  offerId?: number
  expectedPrice?: number
  purchaseFormVersion?: string
  // Offer 结算版本（P4b）。与 offerId 同一兼容策略：未传不写入 canonical。
  checkoutVersion?: string
  formAnswers?: Record<string, string>
  // P6a：续费关联（同兼容策略：未传不写入 canonical，存量摘要不变）。
  // 同 key 换续费目标（或续费↔普通购买互换）视为不同意图，必须 409。
  renewalOfOrderId?: number
  // SPEC-LEGAL-001：协议确认版本（未传不写入 canonical）。同 key 换协议
  // 版本 = 不同意图（用户确认的是不同文本），必须 409 而非静默重放。
  agreementVersions?: Record<string, string>
  // SPEC-VALUE-POLICY-P1-001：未传不写入 canonical，旧客户端 digest 不变。
  expectedValuePolicyId?: string
  // SPEC-PRODUCT-COMMERCE-002 §3.3：两个新字段必须同时出现才进入 canonical；
  // 同时省略时旧请求摘要字节保持不变。
  expectedProductContentVersion?: number
  expectedAssuranceGrantId?: number | null
  // 双余额抵扣确认参数：未传不写入 canonical，保持旧客户端 digest 字节兼容。
  useCheckinPoints?: boolean
  expectedCheckinCapBps?: number
  expectedGeneralPointsUsed?: number
}

/**
 * 请求指纹：同一 key 只能对应一份提交内容。答案 A 超时后改成答案 B 重试，
 * 必须 409 提示检查订单，而不是静默重放 A 的订单（人工履约场景下
 * "买家以为提交了 B、商家收到 A"比重复扣款更危险）。
 * 用 HMAC 而非明文/裸哈希存储，低熵答案无法通过本表被枚举还原。
 */
export function computeRequestDigest(fingerprint: IdempotencyFingerprint): string {
  const answers = fingerprint.formAnswers ?? {}
  const canonicalAnswers = Object.keys(answers)
    .sort()
    .map(key => [key, (answers[key] ?? '').trim()])
    .filter(([, value]) => value !== '')
  // 协议版本同 answers 的排序归一化：键序不同但内容相同的确认不判异。
  const agreements = fingerprint.agreementVersions ?? {}
  const canonicalAgreements = Object.keys(agreements)
    .sort()
    .map(key => [key, (agreements[key] ?? '').trim()])
    .filter(([, value]) => value !== '')
  const extensionInput = fingerprint.extensionInput ?? {}
  const canonicalExtension = Object.keys(extensionInput).sort()
    .filter(key => extensionInput[key] !== undefined)
    .map(key => [key, extensionInput[key]])
  const canonical = JSON.stringify({
    ...(fingerprint.xboardAccountLinkId != null ? { xboardAccountLinkId: fingerprint.xboardAccountLinkId } : {}),
    ...(fingerprint.expectedXboardTargetVersion != null ? { expectedXboardTargetVersion: fingerprint.expectedXboardTargetVersion } : {}),
    productId: fingerprint.productId,
    // 仅显式选择规格时进入指纹：同 key 换 SKU 与换商品同理必须 409。
    ...(fingerprint.offerId != null ? { offerId: fingerprint.offerId } : {}),
    expectedPrice: fingerprint.expectedPrice ?? null,
    purchaseFormVersion: fingerprint.purchaseFormVersion ?? null,
    // 同兼容策略：旧客户端不传 → digest 不变；新客户端换版本重试 → 409。
    ...(fingerprint.checkoutVersion != null ? { checkoutVersion: fingerprint.checkoutVersion } : {}),
    ...(fingerprint.expectedHttpFulfillmentRevisionId != null
      ? { expectedHttpFulfillmentRevisionId: fingerprint.expectedHttpFulfillmentRevisionId }
      : {}),
    // P6a：续费单与普通购买是不同意图，同 key 互换必须 409。
    ...(fingerprint.renewalOfOrderId != null ? { renewalOfOrderId: fingerprint.renewalOfOrderId } : {}),
    // SPEC-LEGAL-001：{} 与未传等价（归一化后为空即省略字段），旧客户端
    // digest 不变；复审修复：空数组落库会让语义相同的重试误报 CONFLICT。
    ...(canonicalAgreements.length > 0 ? { agreementVersions: canonicalAgreements } : {}),
    ...(fingerprint.expectedValuePolicyId != null
      ? { expectedValuePolicyId: fingerprint.expectedValuePolicyId }
      : {}),
    ...(fingerprint.expectedProductContentVersion != null
      ? {
          expectedProductContentVersion: fingerprint.expectedProductContentVersion,
          expectedAssuranceGrantId: fingerprint.expectedAssuranceGrantId ?? null,
        }
      : {}),
    ...(fingerprint.useCheckinPoints !== undefined
      ? { useCheckinPoints: fingerprint.useCheckinPoints }
      : {}),
    ...(fingerprint.expectedCheckinCapBps != null
      ? { expectedCheckinCapBps: fingerprint.expectedCheckinCapBps }
      : {}),
    ...(fingerprint.expectedGeneralPointsUsed != null
      ? { expectedGeneralPointsUsed: fingerprint.expectedGeneralPointsUsed }
      : {}),
    // ORD-004: same key with a different provider target must never replay the old order.
    // Omit empty input to preserve fingerprints for all existing Xboard/plain callers.
    ...(canonicalExtension.length > 0 ? { extensionInput: canonicalExtension } : {}),
    answers: canonicalAnswers,
  })
  return createHmac('sha256', config.jwtSecret).update(canonical).digest('hex')
}

/**
 * Claim a checkout intent before opening the order transaction. The database
 * unique constraint on (userId, key) is the concurrency backstop; this
 * function only classifies the conflict:
 * - fresh key            -> claimed, caller proceeds to create the order
 * - completed record     -> replay, caller returns the original order
 * - live processing      -> 409, a concurrent submit of the same intent is running
 * - expired processing   -> orphan from a crashed process, taken over in place
 *
 * Every claim (fresh or takeover) carries a new random claimToken lease.
 * complete / release only act when the token still matches, so a holder that
 * stalled past the TTL and lost its lease can neither finish its order nor
 * delete the record of the request that took over.
 *
 * The claim also pins the full request fingerprint (see computeRequestDigest):
 * the same key arriving with a different product, price, form version or
 * answers is rejected instead of silently replaying an unrelated submission.
 */
export async function claimIdempotencyKey(
  userId: number,
  key: string,
  fingerprint: IdempotencyFingerprint
): Promise<IdempotencyClaim> {
  const now = new Date()
  const claimToken = randomUUID()
  const requestDigest = computeRequestDigest(fingerprint)
  try {
    await prisma.idempotencyRecord.create({
      data: {
        userId,
        key,
        productId: fingerprint.productId,
        requestDigest,
        claimToken,
        status: 'processing',
        expiresAt: new Date(now.getTime() + PROCESSING_TTL_MS),
      },
    })
    return { kind: 'claimed', claimToken }
  } catch (err) {
    if (!isUniqueViolation(err)) throw err
  }

  const existing = await prisma.idempotencyRecord.findUnique({
    where: { userId_key: { userId, key } },
  })
  // The record was deleted between the failed insert and this read (the
  // competing request failed and released its claim). Retrying is safe.
  if (!existing) return claimIdempotencyKey(userId, key, fingerprint)

  // P1 遗留记录（迁移为既有行回填 requestDigest = ''）没有 HMAC 指纹，
  // 直接比较摘要会让部署后仍在重放窗口内的旧 key 误判为"内容不同"。
  // 空摘要即哨兵：退回 P1 语义，仅按 productId 校验——商品不同则冲突，
  // 商品相同则照常重放/继续。新记录始终写入非空摘要，不会命中此分支。
  if (existing.requestDigest === '') {
    if (existing.productId !== fingerprint.productId) throw keyMismatch()
  } else if (existing.requestDigest !== requestDigest) {
    throw keyMismatch()
  }

  if (existing.status === 'completed' && existing.orderId != null) {
    // 复审 P2-2：重放窗口以记录 expiresAt 为准（清理 cron 是 24h 粒度的
    // 兜底，不是边界）。过期的 completed 记录绝不落入下方"接管租约重新
    // 执行"分支——那会对同一 key 重复下单；直接拒绝并指引查订单列表。
    if (existing.expiresAt <= now) {
      throw new HttpError(409, 'IDEMPOTENCY_KEY_EXPIRED', '幂等键已过期，请在订单列表确认结果后重新发起')
    }
    return { kind: 'replay', orderId: existing.orderId }
  }

  if (existing.expiresAt <= now) {
    // Conditional update: only one of several waiters becomes the new lease
    // holder, and the token swap revokes the stalled holder's lease.
    const takeover = await prisma.idempotencyRecord.updateMany({
      where: {
        id: existing.id,
        status: 'processing',
        claimToken: existing.claimToken,
        expiresAt: existing.expiresAt,
      },
      data: { claimToken, expiresAt: new Date(now.getTime() + PROCESSING_TTL_MS) },
    })
    if (takeover.count === 1) return { kind: 'claimed', claimToken }
  }

  throw inFlight()
}

/**
 * SPEC-LEGAL-001 复审 P1：既有幂等记录的无副作用分类，先于一切请求内容
 * 校验（协议版本、价格等"随部署变化的校验规则"）。
 *
 * 部署把协议从 1.0 升到 1.1 后，客户端用原 key + 原版本重试：
 * - 旧请求已成功（completed）→ 必须重放原订单，而不是 STALE——否则前端
 *   换新幂等键重确认，同一意图产生第二笔订单；
 * - 旧请求仍在旧实例上处理（processing 未过期）→ 必须返回 in-flight
 *   冲突（前端保留原 key 等待结果），同样不能 STALE 触发换键。
 *
 * 指纹不匹配、记录不存在、或已过期的记录一律返回 null，走正常校验/claim
 * 分类（过期 processing 可被接管重新执行、过期 completed 得
 * IDEMPOTENCY_KEY_EXPIRED、指纹不符得 keyMismatch）。peek 与后续 claim 不
 * 原子是安全的：漏判只回落到 claim 的完整分类逻辑。
 */
export type IdempotencyPeek =
  | { kind: 'replay'; orderId: number }
  | { kind: 'in_flight' }

export async function peekIdempotencyOutcome(
  userId: number,
  key: string,
  fingerprint: IdempotencyFingerprint
): Promise<IdempotencyPeek | null> {
  const existing = await prisma.idempotencyRecord.findUnique({
    where: { userId_key: { userId, key } },
  })
  if (!existing) return null

  // 指纹一致性：空摘要哨兵（P1 迁移行）只能按 productId 判定。
  const fingerprintMatches = existing.requestDigest === ''
    ? existing.productId === fingerprint.productId
    : existing.requestDigest === computeRequestDigest(fingerprint)
  if (!fingerprintMatches) return null

  const now = new Date()
  if (existing.status === 'completed' && existing.orderId != null) {
    // 过期的 completed 记录返回 null：落入 claim 路径拿到 IDEMPOTENCY_KEY_EXPIRED。
    if (existing.expiresAt <= now) return null
    return { kind: 'replay', orderId: existing.orderId }
  }
  if (existing.status === 'processing') {
    // 过期的 processing 是崩溃残留，返回 null 由 claim 路径接管重新执行。
    if (existing.expiresAt <= now) return null
    return { kind: 'in_flight' }
  }
  return null
}

/**
 * Mark the claim completed inside the order transaction so that "order exists"
 * and "key is replayable" commit atomically. Throws (rolling the order back)
 * when the lease token no longer matches — the claim was taken over while this
 * request was stalled, and the takeover's order is the one that must win.
 */
export async function completeIdempotencyClaim(
  tx: Prisma.TransactionClient,
  userId: number,
  key: string,
  claimToken: string,
  orderId: number
) {
  const completed = await tx.idempotencyRecord.updateMany({
    where: { userId, key, status: 'processing', claimToken },
    data: {
      status: 'completed',
      orderId,
      expiresAt: new Date(Date.now() + COMPLETED_RETENTION_MS),
    },
  })
  if (completed.count !== 1) throw inFlight()
}

/**
 * Free the key after the order transaction rolled back (insufficient stock,
 * price change, ...) so the user can retry the same intent. Token-scoped: a
 * revoked holder cannot delete the record now owned by the takeover request.
 * Best-effort — a leaked processing record is reclaimed via the TTL anyway.
 */
export async function releaseIdempotencyClaim(userId: number, key: string, claimToken: string) {
  try {
    await prisma.idempotencyRecord.deleteMany({
      where: { userId, key, claimToken, status: 'processing' },
    })
  } catch {
    // 泄漏的 processing 记录会在 TTL 后被接管，这里不再向上抛错。
  }
}

/** Cron helper: drop records whose replay window is over. */
export async function cleanupExpiredIdempotencyRecords(): Promise<number> {
  const result = await prisma.idempotencyRecord.deleteMany({
    where: { status: 'completed', expiresAt: { lt: new Date() } },
  })
  return result.count
}
