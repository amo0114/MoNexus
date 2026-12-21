import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import { z } from 'zod'
import { config } from '../../config/index.js'
import { prisma } from '../../lib/prisma.js'
import { badRequest, conflict, forbidden, tooManyRequests } from '../../lib/httpError.js'
import { validate } from '../../middlewares/validate.js'
import { encryptAiApiKey } from '../../lib/ai/credentialsCrypto.js'
import {
  aiCustomerServiceConfigReady,
  getAiRuntimeConfig,
  isAiOutboundHardDisabled,
  resolveAiRuntimeConfig,
  type AiRuntimeSettings,
} from '../../lib/ai/runtimeConfig.js'
import { LlmError } from '../../lib/ai/provider.js'
import { AI_PROTOCOLS, AI_OUTPUT_MODES, AI_REASONING_MODES, AI_CHAT_TOKEN_PARAMETERS } from '../../lib/ai/protocol.js'
import { probeAnthropicConnection } from '../../lib/ai/compatibleProvider.js'
import { probeOpenAiConnection } from '../../lib/ai/openaiProvider.js'
import { normalizeAiBaseUrl } from '../../lib/ai/endpoint.js'
import {
  fromCustomerServiceRolloutMode,
  getCsRolloutMode,
  systemConfigDescriptions,
  type CustomerServiceRolloutMode,
} from '../../lib/systemConfig.js'

const CONFIG_LOCK_CLASS = 20261008
const versionSchema = z.number().int().min(0).max(2147483646)
const updateSchema = z.object({
  expectedVersion: versionSchema,
  enabled: z.boolean(),
  productCopilotEnabled: z.boolean(),
  // Optional so older clients keep working: missing = preserve (see below for AI-off).
  merchantAgentEnabled: z.boolean().optional(),
  merchantAgentReasoningMode: z.enum(AI_REASONING_MODES).optional(),
  merchantAgentAudience: z.enum(['pilot', 'all']).optional(),
  customerServiceAiEnabled: z.boolean().optional(),
  customerServiceAiReasoningMode: z.enum(AI_REASONING_MODES).optional(),
  customerServiceAiAudience: z.enum(['pilot', 'all']).optional(),
  chatTokenParameter: z.enum(AI_CHAT_TOKEN_PARAMETERS).optional(),
  protocol: z.enum(AI_PROTOCOLS).optional(),
  outputMode: z.enum(AI_OUTPUT_MODES).optional(),
  reasoningMode: z.enum(AI_REASONING_MODES).optional(),
  baseUrl: z.string().trim().min(8).max(2048).optional(),
  model: z.string().trim().min(1).max(200).regex(/^[A-Za-z0-9][A-Za-z0-9._:/@+\-]*$/, '模型名称格式不正确').optional(),
  // Missing = preserve, null = clear, string = replace. Never accept a masked value.
  apiKey: z.string().trim().min(16).max(512).regex(/^[A-Za-z0-9_-]+$/, 'API Key 格式不正确').nullable().optional(),
}).strict()

function publicSettings(settings: AiRuntimeSettings) {
  return {
    version: settings.version,
    source: settings.source,
    enabled: settings.enabled,
    productCopilotEnabled: settings.productCopilotEnabled,
    merchantAgentEnabled: settings.merchantAgentEnabled,
    merchantAgentReasoningMode: settings.merchantAgentReasoningMode,
    merchantAgentAudience: settings.merchantAgentAudience,
    customerServiceAiEnabled: settings.customerServiceAiEnabled,
    customerServiceAiReasoningMode: settings.customerServiceAiReasoningMode,
    customerServiceAiAudience: settings.customerServiceAiAudience,
    // Deployment env of this API process, read-only here (does not represent remote worker replicas).
    aiOutboundHardDisabled: settings.outboundHardDisabled,
    // Deployment env, read-only here: changing it requires a backend restart.
    merchantWorkbenchEnabled: config.merchantWorkbenchEnabled,
    apiKeyConfigured: settings.apiKeyConfigured,
    apiKeyLast4: settings.apiKeyLast4,
    credentialError: settings.credentialError,
    encryptionReady: Boolean(config.ai.credentialsEncKey),
    chatTokenParameter: settings.chatTokenParameter,
    protocol: settings.protocol,
    outputMode: settings.outputMode,
    reasoningMode: settings.reasoningMode,
    baseUrl: settings.baseUrl,
    model: settings.model,
  }
}

function requireVersion(actual: number, expected: number) {
  if (actual !== expected) throw conflict('AI 配置已被其他管理员更新，请重新加载后再保存或测试')
}

export async function updateAiSettings(adminUserId: number, input: z.infer<typeof updateSchema>) {
  return prisma.$transaction(async tx => {
    // Also serializes concurrent first saves, when there is no singleton row yet.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${CONFIG_LOCK_CLASS}::int4, 1::int4)`
    const row = await tx.aiRuntimeConfig.findUnique({ where: { id: 1 } })
    const previous = resolveAiRuntimeConfig(row)
    requireVersion(previous.version, input.expectedVersion)
    const baseUrl = normalizeAiBaseUrl(input.baseUrl ?? previous.baseUrl)
    const model = input.model ?? previous.model
    const chatTokenParameter = input.chatTokenParameter ?? previous.chatTokenParameter
    const protocol = input.protocol ?? previous.protocol
    const outputMode = input.outputMode ?? previous.outputMode
    const reasoningMode = input.reasoningMode ?? previous.reasoningMode
    const merchantAgentReasoningMode = input.merchantAgentReasoningMode ?? previous.merchantAgentReasoningMode
    const merchantAgentAudience = input.merchantAgentAudience ?? previous.merchantAgentAudience
    const customerServiceAiReasoningMode = input.customerServiceAiReasoningMode ?? previous.customerServiceAiReasoningMode
    const customerServiceAiAudience = input.customerServiceAiAudience ?? previous.customerServiceAiAudience
    if (baseUrl !== previous.baseUrl && previous.apiKeyConfigured && input.apiKey === undefined) {
      throw badRequest('更换 API 地址时，请同时填写该服务的 API Key，或清除旧密钥')
    }
    let ciphertext = row?.apiKeyCiphertext ?? null
    let last4 = previous.apiKeyLast4
    const keyToEncrypt = typeof input.apiKey === 'string'
      ? input.apiKey
      : !row && input.apiKey !== null ? previous.apiKey : null
    if (keyToEncrypt) {
      if (!config.ai.credentialsEncKey) throw forbidden('服务器尚未配置 AI_CREDENTIALS_ENC_KEY，暂不能保存密钥')
      ciphertext = encryptAiApiKey(keyToEncrypt)
      last4 = keyToEncrypt.slice(-4)
    } else if (input.apiKey === null) {
      ciphertext = null
      last4 = null
    }
    const enabled = input.apiKey === null ? false : input.enabled
    const productCopilotEnabled = input.apiKey === null ? false : input.productCopilotEnabled
    // Turning AI off (or clearing the key) also switches sub-features off unless the client said otherwise.
    const merchantAgentEnabled = input.apiKey === null ? false
      : input.merchantAgentEnabled ?? (enabled ? previous.merchantAgentEnabled : false)
    const customerServiceAiEnabled = input.apiKey === null ? false
      : input.customerServiceAiEnabled ?? (enabled ? previous.customerServiceAiEnabled : false)
    if ((productCopilotEnabled || merchantAgentEnabled || customerServiceAiEnabled) && !enabled) throw badRequest('请先开启 AI 总开关')
    if (enabled && (!ciphertext || (!keyToEncrypt && previous.credentialError))) {
      throw badRequest('请先配置可用的 API Key')
    }
    const data = {
      enabled,
      productCopilotEnabled,
      merchantAgentEnabled,
      merchantAgentReasoningMode,
      merchantAgentAudience,
      customerServiceAiEnabled,
      customerServiceAiReasoningMode,
      customerServiceAiAudience,
      baseUrl,
      model,
      protocol,
      outputMode,
      reasoningMode,
      chatTokenParameter,
      apiKeyCiphertext: ciphertext,
      apiKeyLast4: last4,
      updatedBy: adminUserId,
    }
    const updated = await tx.aiRuntimeConfig.upsert({
      where: { id: 1 },
      create: { id: 1, version: 1, ...data },
      update: { version: { increment: 1 }, ...data },
    })

    // Under Slot 2 EX (20261008): atomically downgrade csPaidPurchaseMode and csTrialMode if the
    // resulting AI configuration (including verified model context window, P1-R4-01) can no longer
    // deliver paid/trial CS coverage. Never auto-upgrade or re-enable commercial modes from ai.manage.
    const nextRuntime = resolveAiRuntimeConfig(updated)
    const nextCsAiReady = aiCustomerServiceConfigReady(nextRuntime)
    const [currentPaidMode, currentTrialMode, currentPreSalesMode] = await Promise.all([
      getCsRolloutMode('csPaidPurchaseMode', tx),
      getCsRolloutMode('csTrialMode', tx),
      getCsRolloutMode('csPreSalesMode', tx),
    ])
    const computeDowngradedMode = (current: CustomerServiceRolloutMode): CustomerServiceRolloutMode => {
      if (!nextCsAiReady && current !== 'off') return 'off'
      if (nextCsAiReady && customerServiceAiAudience === 'pilot' && current === 'all') {
        return currentPreSalesMode === 'off' ? 'off' : 'pilot'
      }
      return current
    }
    let downgradedCsPaidPurchaseMode: { from: CustomerServiceRolloutMode; to: CustomerServiceRolloutMode } | null = null
    let downgradedCsTrialMode: { from: CustomerServiceRolloutMode; to: CustomerServiceRolloutMode } | null = null
    const targetPaidMode = computeDowngradedMode(currentPaidMode)
    const targetTrialMode = computeDowngradedMode(currentTrialMode)
    if (targetPaidMode !== currentPaidMode) {
      const nextValue = fromCustomerServiceRolloutMode(targetPaidMode)
      await tx.systemConfig.upsert({
        where: { key: 'csPaidPurchaseMode' },
        create: {
          key: 'csPaidPurchaseMode',
          value: nextValue,
          description: systemConfigDescriptions.csPaidPurchaseMode,
          updatedBy: adminUserId,
        },
        update: {
          value: nextValue,
          description: systemConfigDescriptions.csPaidPurchaseMode,
          updatedBy: adminUserId,
        },
      })
      downgradedCsPaidPurchaseMode = { from: currentPaidMode, to: targetPaidMode }
    }
    if (targetTrialMode !== currentTrialMode) {
      const nextValue = fromCustomerServiceRolloutMode(targetTrialMode)
      await tx.systemConfig.upsert({
        where: { key: 'csTrialMode' },
        create: {
          key: 'csTrialMode',
          value: nextValue,
          description: systemConfigDescriptions.csTrialMode,
          updatedBy: adminUserId,
        },
        update: {
          value: nextValue,
          description: systemConfigDescriptions.csTrialMode,
          updatedBy: adminUserId,
        },
      })
      downgradedCsTrialMode = { from: currentTrialMode, to: targetTrialMode }
    }

    // Only operation metadata; neither plaintext, ciphertext nor even key suffixes.
    await tx.adminLog.create({ data: {
      adminUserId, action: '更新 AI 配置', targetType: 'aiRuntimeConfig', targetId: 1,
      detail: JSON.stringify({
        version: updated.version,
        enabled,
        productCopilotEnabled,
        merchantAgentEnabled,
        merchantAgentReasoningMode,
        merchantAgentAudience,
        customerServiceAiEnabled,
        customerServiceAiReasoningMode,
        customerServiceAiAudience,
        protocol,
        outputMode,
        reasoningMode,
        chatTokenParameter,
        endpointChanged: baseUrl !== previous.baseUrl,
        modelChanged: model !== previous.model,
        keyAction: input.apiKey === null ? 'clear' : keyToEncrypt ? 'replace' : 'preserve',
        ...(downgradedCsPaidPurchaseMode ? { downgradedCsPaidPurchaseMode } : {}),
        ...(downgradedCsTrialMode ? { downgradedCsTrialMode } : {}),
      }),
    } })
    return publicSettings(nextRuntime)
  })
}

function probeResult(err?: unknown) {
  if (!err) return { ok: true, code: 'ok', message: '连接成功，服务商已返回所选模型的信息。生成权限、效果和账户余额仍需单独验证。' }
  if (err instanceof LlmError) {
    if (err.providerStatus === 401) return { ok: false, code: 'unauthorized', message: 'API Key 无效或已失效，请更换密钥。' }
    if (err.providerStatus === 403 || err.providerStatus === 404) return { ok: false, code: 'model_unavailable', message: '未能确认所选模型可用，请检查模型名称、密钥权限及服务商的模型信息接口。' }
    if (err.code === 'timeout') return { ok: false, code: 'timeout', message: '连接超时，请检查服务器网络后重试。' }
    if (err.code === 'rate_limited') return { ok: false, code: 'rate_limited', message: 'AI 服务暂时限制请求，请稍后重试。' }
  }
  return { ok: false, code: 'unavailable', message: '连接失败，请检查服务器网络、API 地址和服务状态。' }
}

export async function testAiConnection(adminUserId: number, expectedVersion: number) {
  const settings = await getAiRuntimeConfig()
  requireVersion(settings.version, expectedVersion)
  if (!settings.apiKey || settings.credentialError) throw badRequest('请先保存可用的 API Key')
  if (isAiOutboundHardDisabled()) {
    const result = {
      ok: false,
      code: 'unavailable',
      message: 'AI 外呼已由进程级硬熔断开关（AI_OUTBOUND_HARD_DISABLED）禁用，暂不发起连接测试。',
    }
    await prisma.adminLog.create({ data: {
      adminUserId, action: '测试 AI 连接', targetType: 'aiRuntimeConfig', targetId: 1,
      detail: JSON.stringify({ version: settings.version, code: result.code, hardDisabled: true, latencyMs: 0 }),
    } })
    return { ...result, testedVersion: settings.version, latencyMs: 0 }
  }
  const started = Date.now()
  let result
  try {
    if (settings.protocol === 'anthropic_messages') await probeAnthropicConnection(settings.apiKey, settings.model, settings.baseUrl)
    else await probeOpenAiConnection(settings.apiKey, settings.model, settings.baseUrl)
    result = probeResult()
  } catch (err) {
    result = probeResult(err)
  }
  const latencyMs = Date.now() - started
  await prisma.adminLog.create({ data: {
    adminUserId, action: '测试 AI 连接', targetType: 'aiRuntimeConfig', targetId: 1,
    detail: JSON.stringify({ version: settings.version, code: result.code, latencyMs }),
  } })
  return { ...result, testedVersion: settings.version, latencyMs }
}

export function createAiTestLimiter(skipInTests = true) {
  return rateLimit({
    windowMs: 60_000, limit: 5, standardHeaders: true, legacyHeaders: false,
    skip: () => skipInTests && config.nodeEnv === 'test',
    keyGenerator: req => `admin:${req.user!.userId}`,
    handler: (_req, _res, next) => next(tooManyRequests('连接测试过于频繁，请稍后重试')),
  })
}

/** Mounted only below the admin router's authentication/active-user/admin/MFA chain. */
export const aiSettingsRoutes = Router()
aiSettingsRoutes.use('/ai', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next() })
aiSettingsRoutes.get('/ai/config', async (_req, res, next) => {
  try { res.json(publicSettings(await getAiRuntimeConfig())) } catch (err) { next(err) }
})
aiSettingsRoutes.put('/ai/config', validate(updateSchema), async (req, res, next) => {
  try { res.json(await updateAiSettings(req.user!.userId, req.body)) } catch (err) { next(err) }
})
aiSettingsRoutes.post('/ai/test', createAiTestLimiter(), validate(z.object({ expectedVersion: versionSchema }).strict()), async (req, res, next) => {
  try { res.json(await testAiConnection(req.user!.userId, req.body.expectedVersion)) } catch (err) { next(err) }
})
