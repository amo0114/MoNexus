/**
 * Deterministic backend helper for `e2e/paid-customer-service.spec.ts` (Astra run 16 P1-01).
 *
 * Actions (passed as CLI arg 1, optional JSON payload on arg 2):
 * - `snapshot-state`     : snapshots SystemConfig keys, AiRuntimeConfig, merchant pilot flag, and ensures Buyer B exists.
 * - `restore-state`      : restores the snapshot taken by `snapshot-state` (used in `finally`).
 * - `run-preview`        : invokes the REAL `runMerchantCsPreviewSuite()` with a deterministic `setLlmProviderForTests` stub.
 * - `run-worker-target`  : fast-forwards ONLY the target conversation's pending AI task, runs `runCsAiWorkerOnce()`,
 *                          and asserts that exact `taskId` published + decremented quota by 1.
 */
import bcrypt from 'bcryptjs'
import { prisma } from '../src/lib/prisma.js'
import { setLlmProviderForTests, type LlmProvider } from '../src/lib/ai/provider.js'
import { runMerchantCsPreviewSuite } from '../src/modules/merchantCustomerService/preview.js'
import { runCsAiWorkerOnce } from '../src/modules/customerServiceAi/worker.js'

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
  merchantId: number
  merchantUserId: number
  merchantPilot: boolean
  buyerAEmail: string
  buyerAPassword: string
  buyerBEmail: string
  buyerBPassword: string
  systemConfigs: Array<{ key: string; exists: boolean; value: number | null }>
  aiConfig: Record<string, unknown> | null
}

async function snapshotState(): Promise<SavedState> {
  const merchantUser = await prisma.user.findUnique({
    where: { email: 'merchant@moyuan.net' },
    include: { merchant: true },
  })
  if (!merchantUser?.merchant) {
    throw new Error('Seeded merchant@moyuan.net not found')
  }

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

  // Ensure verified Buyer A and Buyer B exist for pre-sales happy path + P0-15 zero-leak test.
  const buyerAEmail = 'buyer-a-cs-e2e@moyuan.net'
  const buyerAPassword = 'buyerA123'
  const passwordHashA = await bcrypt.hash(buyerAPassword, 10)
  const buyerA = await prisma.user.upsert({
    where: { email: buyerAEmail },
    create: {
      email: buyerAEmail,
      password: passwordHashA,
      nickname: 'E2E买家A',
      role: 'user',
      status: 'active',
      emailVerified: new Date(),
    },
    update: {
      password: passwordHashA,
      status: 'active',
      emailVerified: new Date(),
    },
  })
  // Close any leftover open pre-sales conversations for Buyer A so retries start cleanly.
  await prisma.preSalesConversation.updateMany({
    where: { buyerUserId: buyerA.id, status: { in: ['open', 'grace'] } },
    data: { status: 'closed', closeReason: 'buyer_closed', closedAt: new Date() },
  })

  const buyerBEmail = 'buyer-b-cs-e2e@moyuan.net'
  const buyerBPassword = 'buyerB123'
  const passwordHashB = await bcrypt.hash(buyerBPassword, 10)
  await prisma.user.upsert({
    where: { email: buyerBEmail },
    create: {
      email: buyerBEmail,
      password: passwordHashB,
      nickname: 'E2E买家B',
      role: 'user',
      status: 'active',
      emailVerified: new Date(),
    },
    update: {
      password: passwordHashB,
      status: 'active',
      emailVerified: new Date(),
    },
  })

  return {
    merchantId: merchantUser.merchant.id,
    merchantUserId: merchantUser.id,
    merchantPilot: merchantUser.merchant.customerServiceAiPilot,
    buyerAEmail,
    buyerAPassword,
    buyerBEmail,
    buyerBPassword,
    systemConfigs,
    aiConfig: aiConfig ? { ...aiConfig } : null,
  }
}

async function restoreState(saved: SavedState): Promise<void> {
  await prisma.merchant.update({
    where: { id: saved.merchantId },
    data: { customerServiceAiPilot: saved.merchantPilot },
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
    const result = await runMerchantCsPreviewSuite(payload.merchantId, payload.actorUserId, {
      previewProductId: payload.previewProductId ?? null,
    })
    return result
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

  // Fast-forward ONLY this target task's debounce schedule so E2E never sleeps arbitrarily.
  await prisma.customerServiceAiTask.update({
    where: { id: task.id },
    data: { scheduledRunAt: new Date(Date.now() - 5_000) },
  })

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
    let executedTarget = false
    for (let i = 0; i < 6; i++) {
      const out = await runCsAiWorkerOnce()
      if (!out) break
      if (out.taskId === task.id) {
        executedTarget = true
        break
      }
    }
    if (!executedTarget) {
      throw new Error(`Target task ${task.id} was not executed by runCsAiWorkerOnce`)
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
  const [action, rawArg] = process.argv.slice(2)
  const payload = rawArg ? JSON.parse(rawArg) : {}
  let output: unknown
  if (action === 'snapshot-state') {
    output = await snapshotState()
  } else if (action === 'restore-state') {
    await restoreState(payload as SavedState)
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
