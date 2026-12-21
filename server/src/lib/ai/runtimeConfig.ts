import type { AiRuntimeConfig, Prisma } from '@prisma/client'
import { config } from '../../config/index.js'
import { prisma } from '../prisma.js'
import { getSystemConfigValue } from '../systemConfig.js'
import { decryptAiApiKey } from './credentialsCrypto.js'
import type { AiProtocol, AiOutputMode, AiReasoningMode, AiChatTokenParameter } from './protocol.js'
import { DEFAULT_AI_BASE_URL, DEFAULT_AI_MODEL } from './endpoint.js'
import { resolveTrustedModelContextWindowTokens } from './modelWindows.js'

export function isAiOutboundHardDisabled(): boolean {
  return config.ai.outboundHardDisabled
}

export function resolveAiRuntimeConfig(row: AiRuntimeConfig | null, chatSendStoreFalse = false) {
  let apiKey = row ? null : config.ai.openaiApiKey ?? null
  let credentialError = !row && config.ai.enabled && !apiKey
  if (row?.apiKeyCiphertext) {
    try {
      apiKey = decryptAiApiKey(row.apiKeyCiphertext)
    } catch {
      // Fail closed for AI while keeping the manual product editor usable.
      credentialError = true
    }
  }
  return {
    version: row?.version ?? 0,
    source: row ? 'database' as const : 'environment' as const,
    outboundHardDisabled: config.ai.outboundHardDisabled,
    enabled: row?.enabled ?? config.ai.enabled,
    productCopilotEnabled: row?.productCopilotEnabled ?? config.ai.productCopilotEnabled,
    // No env bootstrap: the agent and customer service AI can only be switched on from admin settings.
    merchantAgentEnabled: row?.merchantAgentEnabled ?? false,
    merchantAgentReasoningMode: (row?.merchantAgentReasoningMode ?? 'default') as AiReasoningMode,
    merchantAgentAudience: (row?.merchantAgentAudience ?? 'pilot') as 'pilot' | 'all',
    customerServiceAiEnabled: row?.customerServiceAiEnabled ?? false,
    customerServiceAiReasoningMode: (row?.customerServiceAiReasoningMode ?? 'default') as AiReasoningMode,
    customerServiceAiAudience: (row?.customerServiceAiAudience ?? 'pilot') as 'pilot' | 'all',
    baseUrl: row?.baseUrl ?? DEFAULT_AI_BASE_URL,
    chatTokenParameter: (row?.chatTokenParameter ?? 'max_tokens') as AiChatTokenParameter,
    chatSendStoreFalse,
    protocol: (row?.protocol ?? 'openai_responses') as AiProtocol,
    outputMode: (row?.outputMode ?? 'json_schema') as AiOutputMode,
    reasoningMode: (row?.reasoningMode ?? 'none') as AiReasoningMode,
    model: row?.model ?? DEFAULT_AI_MODEL,
    apiKey,
    apiKeyConfigured: row ? Boolean(row.apiKeyCiphertext) : Boolean(apiKey),
    apiKeyLast4: row ? row.apiKeyLast4 : apiKey?.slice(-4) ?? null,
    credentialError,
  }
}

/** No process cache: saves and key rotation apply to the next request on every process. */
export async function getAiRuntimeConfig(tx?: Prisma.TransactionClient) {
  const client = tx ?? prisma
  const [row, chatSendStoreFalseRaw] = await Promise.all([
    client.aiRuntimeConfig.findUnique({ where: { id: 1 } }),
    getSystemConfigValue('aiChatSendStoreFalse', tx),
  ])
  return resolveAiRuntimeConfig(row, chatSendStoreFalseRaw === 1)
}

export type AiRuntimeSettings = Awaited<ReturnType<typeof getAiRuntimeConfig>>

export function aiProductCopilotEnabled(settings: AiRuntimeSettings): boolean {
  return !isAiOutboundHardDisabled() && !settings.outboundHardDisabled
    && settings.enabled && settings.productCopilotEnabled && Boolean(settings.apiKey) && !settings.credentialError
}

/** The agent reads workbench facts, so it also needs MERCHANT_WORKBENCH_ENABLED (env, restart to change). */
export function aiMerchantAgentEnabled(settings: AiRuntimeSettings): boolean {
  return !isAiOutboundHardDisabled() && !settings.outboundHardDisabled
    && settings.enabled && settings.merchantAgentEnabled && Boolean(settings.apiKey) && !settings.credentialError
    && config.merchantWorkbenchEnabled
}

export function aiCustomerServiceModelSupported(model: string | null | undefined): boolean {
  return resolveTrustedModelContextWindowTokens(model) !== null
}

/**
 * Whether persisted/resolved AI runtime settings (excluding process-local
 * `AI_OUTBOUND_HARD_DISABLED`) have complete Customer Service AI delivery capability:
 * global AI on, CS AI on, usable API key, no credential error, AND a verified model
 * context window registered in `modelWindows.ts` (`P1-R4-01`).
 */
export function aiCustomerServiceConfigReady(
  settings: Pick<
    AiRuntimeSettings,
    'enabled' | 'customerServiceAiEnabled' | 'apiKey' | 'credentialError' | 'model'
  >,
): boolean {
  return (
    settings.enabled
    && settings.customerServiceAiEnabled
    && Boolean(settings.apiKey)
    && !settings.credentialError
    && aiCustomerServiceModelSupported(settings.model)
  )
}

export function aiCustomerServiceEnabled(settings: AiRuntimeSettings): boolean {
  return (
    !isAiOutboundHardDisabled()
    && !settings.outboundHardDisabled
    && aiCustomerServiceConfigReady(settings)
  )
}
