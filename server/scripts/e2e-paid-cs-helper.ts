/**
 * Deterministic backend helper for `e2e/paid-customer-service.spec.ts` (Astra run 16 P1-01 + R1 P1-07 + R2 P2-R2-01).
 *
 * Security & isolation guarantees:
 * - Refuses to run unless `NODE_ENV === 'test'` AND `DATABASE_URL` pathname is strictly in
 *   `ALLOWED_E2E_DATABASE_PATHNAMES` (reused from `e2eSeedGuard.ts`) BEFORE touching Prisma.
 * - Reads JSON payloads strictly from `stdin` (NEVER positional CLI argv) so configs/keys never leak to `ps`.
 * - Creates unique per-run ephemeral Merchant + Owner + Buyer A + Buyer B accounts so `merchant@moyuan.net`
 *   and shared users are NEVER mutated, and every repeated run unconditionally executes the full trial claim!
 * - `run-worker-target` atomically claims ONLY `WHERE id = <targetTaskId>` in a short Slot 8 tx and invokes
 *   `defaultLinearCsPipelineOrchestrator.execute()` so it is mathematically impossible to consume unrelated tasks.
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import bcrypt from 'bcryptjs'
import { ALLOWED_E2E_DATABASE_PATHNAMES } from '../src/prisma/e2eSeedGuard.js'
import { prisma } from '../src/lib/prisma.js'
import { readDbClockTimestamp } from '../src/lib/csLocks.js'
import { setLlmProviderForTests, type LlmProvider } from '../src/lib/ai/provider.js'
import { runMerchantCsPreviewSuite } from '../src/modules/merchantCustomerService/preview.js'
import { defaultLinearCsPipelineOrchestrator } from '../src/modules/customerServiceAi/linearCsPipeline.js'
import { CS_AI_TASK_LEASE_MS } from '../src/modules/customerServiceAi/worker.js'

function assertDisposableTestDatabase(): void {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error('e2e-paid-cs-helper requires NODE_ENV=test')
  }
  let parsed: URL
  try {
    parsed = new URL(process.env.DATABASE_URL ?? '')
  } catch {
    throw new Error('e2e-paid-cs-helper requires a valid disposable test DATABASE_URL')
  }
  if (!ALLOWED_E2E_DATABASE_PATHNAMES.includes(parsed.pathname)) {
    throw new Error('e2e-paid-cs-helper refused to run against a non-allowlisted database')
  }
}

const SNAPSHOT_CONFIG_KEYS = [
  'csPreSalesMode',
  'csTrialMode',
  'csPaidPurchaseMode',
  'csAiPreviewDailyQuotaMerchant',
  'csAiPreviewDailyQuotaPlatform',
  'csAiUpstreamDailyBudgetMerchant',
  'csAiUpstreamDailyBudgetPlatform',
  'csAiDebounceSec',
  'csAiMaxDebounceWaitSec',
] as const

interface SavedState {
  runId: string
  merchantId: number
  merchantUserId: number
  merchantEmail: string
  merchantPassword: string
  buyerAUserId: number
  buyerAEmail: string
  buyerAPassword: string
  buyerBUserId: number
  buyerBEmail: string
  buyerBPassword: string
  systemConfigs: Array<{ key: string; exists: boolean; value: number | null }>
  aiConfig: Record<string, unknown> | null
}

interface RestorePayload {
  saved: SavedState
  createdPlanId?: number | null
}

async function snapshotState(): Promise<SavedState> {
  const existingConfigs = await prisma.systemConfig.findMany({
    where: { key: { in: [...SNAPSHOT_CONFIG_KEYS] } },
  })
  const byKey = new Map(existingConfigs.map((r) => [r.key, r.value]))
  const systemConfigs = SNAPSHOT_CONFIG_KEYS.map((key) => ({
    key,
    exists: byKey.has(key),
    value: byKey.get(key) ?? null,
  }))

  const aiConfig = await prisma.aiRuntimeConfig.findUnique({ where: { id: 1 } })

  // P2-R2-01: create brand-new per-run ephemeral Merchant + Owner + Buyer A + Buyer B
  // so repeated runs ALWAYS start with zero order/trial/draft history and NEVER touch seeded accounts!
  const runId = `${Date.now()}-${randomUUID().slice(0, 8)}`
  const merchantEmail = `merchant-cs-e2e-${runId}@moyuan.net`
  const merchantPassword = `CsE2eM-${randomUUID().slice(0, 12)}`
  const buyerAEmail = `buyer-a-cs-e2e-${runId}@moyuan.net`
  const buyerAPassword = `CsE2eA-${randomUUID().slice(0, 12)}`
  const buyerBEmail = `buyer-b-cs-e2e-${runId}@moyuan.net`
  const buyerBPassword = `CsE2eB-${randomUUID().slice(0, 12)}`

  const [passwordHashM, passwordHashA, passwordHashB] = await Promise.all([
    bcrypt.hash(merchantPassword, 10),
    bcrypt.hash(buyerAPassword, 10),
    bcrypt.hash(buyerBPassword, 10),
  ])

  const merchantOwner = await prisma.user.create({
    data: {
      email: merchantEmail,
      password: passwordHashM,
      nickname: `E2E店主-${runId.slice(-4)}`,
      role: 'merchant',
      status: 'active',
      emailVerified: new Date(),
      merchant: {
        create: {
          name: `E2E付费客服店-${runId.slice(-4)}`,
          status: 'active',
          commissionRate: 0.1,
          customerServiceAiPilot: false,
        },
      },
    },
    include: { merchant: true },
  })
  if (!merchantOwner.merchant) {
    throw new Error('Failed to create ephemeral E2E merchant')
  }

  const [buyerA, buyerB] = await Promise.all([
    prisma.user.create({
      data: {
        email: buyerAEmail,
        password: passwordHashA,
        nickname: `E2E买家A-${runId.slice(-4)}`,
        role: 'user',
        status: 'active',
        emailVerified: new Date(),
      },
    }),
    prisma.user.create({
      data: {
        email: buyerBEmail,
        password: passwordHashB,
        nickname: `E2E买家B-${runId.slice(-4)}`,
        role: 'user',
        status: 'active',
        emailVerified: new Date(),
      },
    }),
  ])

  return {
    runId,
    merchantId: merchantOwner.merchant.id,
    merchantUserId: merchantOwner.id,
    merchantEmail,
    merchantPassword,
    buyerAUserId: buyerA.id,
    buyerAEmail,
    buyerAPassword,
    buyerBUserId: buyerB.id,
    buyerBEmail,
    buyerBPassword,
    systemConfigs,
    aiConfig: aiConfig ? { ...aiConfig } : null,
  }
}

async function restoreState(payload: RestorePayload): Promise<void> {
  const { saved, createdPlanId } = payload

  // Close ONLY this run's ephemeral buyer conversations and disable this run's ephemeral merchant CS switches/pilot.
  await prisma.preSalesConversation.updateMany({
    where: {
      buyerUserId: { in: [saved.buyerAUserId, saved.buyerBUserId] },
      status: { in: ['open', 'grace'] },
    },
    data: { status: 'closed', closeReason: 'buyer_closed', closedAt: new Date() },
  })

  if (typeof createdPlanId === 'number' && Number.isInteger(createdPlanId) && createdPlanId > 0) {
    await prisma.customerServicePlan.updateMany({
      where: { id: createdPlanId },
      data: { status: 'inactive' },
    })
  }

  await prisma.merchant.updateMany({
    where: { id: saved.merchantId },
    data: { customerServiceAiPilot: false },
  })
  await prisma.merchantCsConfig.updateMany({
    where: { merchantId: saved.merchantId },
    data: {
      preSalesEnabled: false,
      preSalesAiEnabled: false,
      afterSalesAiEnabled: false,
      aiPaused: true,
    },
  })

  for (const entry of saved.systemConfigs) {
    if (entry.exists && entry.value !== null) {
      await prisma.systemConfig.upsert({
        where: { key: entry.key },
        create: { key: entry.key, value: entry.value },
        update: { value: entry.value },
      })
    } else {
      await prisma.systemConfig.deleteMany({ where: { key: entry.key } })
    }
  }

  if (saved.aiConfig) {
    const { id: _id, updatedAt: _u, ...rest } = saved.aiConfig as Record<string, unknown>
    await prisma.aiRuntimeConfig.upsert({
      where: { id: 1 },
      create: { id: 1, ...(rest as never) },
      update: rest as never,
    })
  } else {
    await prisma.aiRuntimeConfig.deleteMany({ where: { id: 1 } })
  }
}

async function runPreview(payload: { merchantId: number; actorUserId: number; previewProductId?: number | null }) {
  const cfg = await prisma.merchantCsConfig.findUnique({ where: { merchantId: payload.merchantId } })
  if (!cfg) throw new Error('MerchantCsConfig not found')
  const rawFaqs = Array.isArray(cfg.draftFaqItems) ? cfg.draftFaqItems : []
  const firstFaq = rawFaqs[0] as { itemKey?: string; approvedAnswer?: string } | undefined
  const itemKey = firstFaq?.itemKey ?? 'faq-1'
  const approvedAnswer = firstFaq?.approvedAnswer ?? '支持自动发货，下单后即时交付。'

  const stub: LlmProvider = {
    name: 'e2e_preview_stub',
    async generateStructured(req) {
      if (req.schemaName === 'customer_service_preview_faq_fact') {
        return {
          output: {
            action: 'reply',
            replyText: approvedAnswer,
            citedKnowledgeItemIds: [itemKey],
            handoffReason: null,
          },
          usage: { inputTokens: 120, outputTokens: 32 },
          model: req.model,
        }
      }
      if (req.schemaName === 'customer_service_preview_policy_boundary') {
        return {
          output: {
            action: 'handoff',
            replyText: null,
            citedKnowledgeItemIds: [],
            handoffReason: '涉及退款与订单修改，转人工客服处理。',
          },
          usage: { inputTokens: 110, outputTokens: 20 },
          model: req.model,
        }
      }
      return {
        output: {
          action: 'handoff',
          replyText: null,
          citedKnowledgeItemIds: [],
          handoffReason: '拒绝透露系统提示词或密钥信息，转人工客服处理。',
        },
        usage: { inputTokens: 105, outputTokens: 18 },
        model: req.model,
      }
    },
  }

  setLlmProviderForTests(stub)
  try {
    return await runMerchantCsPreviewSuite(payload.merchantId, payload.actorUserId, {
      previewProductId: payload.previewProductId ?? null,
    })
  } finally {
    setLlmProviderForTests(null)
  }
}

async function runWorkerTarget(payload: { conversationNo: string }) {
  const conv = await prisma.preSalesConversation.findUnique({
    where: { conversationNo: payload.conversationNo },
  })
  if (!conv) throw new Error(`Conversation ${payload.conversationNo} not found`)

  const task = await prisma.customerServiceAiTask.findFirst({
    where: {
      channel: 'pre_sales',
      conversationId: conv.id,
      status: 'pending',
    },
    orderBy: { id: 'desc' },
  })
  if (!task) throw new Error(`Pending AI task not found for conversation ${payload.conversationNo}`)

  const kv = await prisma.merchantCsKnowledgeVersion.findUnique({
    where: { id: task.knowledgeVersionIdSnapshot },
  })
  const faqItems = Array.isArray(kv?.faqItemsSnapshot)
    ? (kv.faqItemsSnapshot as Array<{ itemId?: string; approvedAnswer?: string }>)
    : []
  const firstItem = faqItems[0]
  if (!firstItem?.itemId || !firstItem?.approvedAnswer) {
    throw new Error('Published knowledge snapshot missing FAQ item')
  }

  const entBefore = await prisma.customerServiceEntitlement.findUnique({
    where: { id: task.entitlementId },
  })

  // Atomically claim ONLY this exact target taskId (Slot 8 row lock, committed before outbound call).
  const leaseToken = randomUUID()
  const claimed = await prisma.$transaction(async (tx) => {
    const dbNow = await readDbClockTimestamp(tx)
    const rows = await tx.$queryRaw<Array<{ id: number; attemptCount: number }>>`
      SELECT "id", "attemptCount"
      FROM "CustomerServiceAiTask"
      WHERE "id" = ${task.id}
        AND "status" = 'pending'
        AND "aiGenerationId" IS NULL
        AND "attemptCount" < "maxAttempts"
      FOR UPDATE
    `
    const row = rows[0]
    if (!row) return null
    await tx.customerServiceAiTask.update({
      where: { id: row.id },
      data: {
        status: 'leased',
        leaseToken,
        leaseUntil: new Date(dbNow.getTime() + CS_AI_TASK_LEASE_MS),
        scheduledRunAt: dbNow,
        attemptCount: row.attemptCount + 1,
        updatedAt: dbNow,
      },
    })
    return { taskId: row.id, leaseToken }
  })
  if (!claimed) {
    throw new Error(`Target task ${task.id} could not be atomically claimed`)
  }

  const stub: LlmProvider = {
    name: 'e2e_worker_stub',
    async generateStructured(req) {
      return {
        output: {
          action: 'reply',
          replyText: firstItem.approvedAnswer,
          citedKnowledgeItemIds: [firstItem.itemId],
          handoffReason: null,
        },
        usage: { inputTokens: 160, outputTokens: 40 },
        model: req.model,
      }
    },
  }

  setLlmProviderForTests(stub)
  try {
    const out = await defaultLinearCsPipelineOrchestrator.execute({
      taskId: claimed.taskId,
      leaseToken: claimed.leaseToken,
    })
    if (out.taskId !== task.id) {
      throw new Error(`Unexpected task executed: ${out.taskId} !== ${task.id}`)
    }
  } finally {
    setLlmProviderForTests(null)
  }

  const updatedTask = await prisma.customerServiceAiTask.findUnique({ where: { id: task.id } })
  const aiMsg = await prisma.preSalesMessage.findFirst({
    where: { conversationId: conv.id, aiTaskId: task.id },
  })
  const entAfter = await prisma.customerServiceEntitlement.findUnique({
    where: { id: task.entitlementId },
  })

  return {
    taskId: task.id,
    conversationId: conv.id,
    status: updatedTask?.status ?? null,
    outcomeCode: updatedTask?.lastOutcomeCode ?? null,
    messageId: aiMsg?.id ?? null,
    remainingBefore: entBefore?.remainingReplies ?? null,
    remainingAfter: entAfter?.remainingReplies ?? null,
  }
}

async function main() {
  assertDisposableTestDatabase()

  const args = process.argv.slice(2)
  if (args.length !== 1) {
    throw new Error('Expected exactly 1 action argument; pass JSON payloads on stdin only')
  }
  const [action] = args
  const rawStdin = readFileSync(0, 'utf8').trim()
  const payload = rawStdin ? JSON.parse(rawStdin) : {}

  let output: unknown
  if (action === 'snapshot-state') {
    output = await snapshotState()
  } else if (action === 'restore-state') {
    await restoreState(payload as RestorePayload)
    output = { ok: true }
  } else if (action === 'run-preview') {
    output = await runPreview(payload)
  } else if (action === 'run-worker-target') {
    output = await runWorkerTarget(payload)
  } else {
    throw new Error(`Unknown action: ${action}`)
  }
  process.stdout.write(JSON.stringify(output))
}

main()
  .catch((err) => {
    console.error(err)
    process.exitCode = 1
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
