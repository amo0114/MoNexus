import type { AiModelChannelRegistry, AiRuntimeConfig, Prisma } from '@prisma/client'
import { config } from '../../config/index.js'
import { prisma } from '../prisma.js'
import { getSystemConfigValue } from '../systemConfig.js'
import { decryptAiApiKey } from './credentialsCrypto.js'
import { DEFAULT_AI_BASE_URL, DEFAULT_AI_MODEL } from './endpoint.js'
import {
  buildChannelModelIdentity,
  resolveChannelModelCapabilities,
  type ModelRegistryRowLike,
  type ModelResolution,
} from './modelRegistry.js'
import type { AiChatTokenParameter, AiOutputMode, AiProtocol, AiReasoningMode } from './protocol.js'

export function isAiOutboundHardDisabled(): boolean {
  return config.ai.outboundHardDisabled
}

export function resolveAiRuntimeConfig(
  row: AiRuntimeConfig | null,
  chatSendStoreFalse = false,
  registryRow: ModelRegistryRowLike | null = null,
  registryReadError = false,
) {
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
  const protocol = (row?.protocol ?? 'openai_responses') as AiProtocol
  const baseUrl = row?.baseUrl ?? DEFAULT_AI_BASE_URL
  const model = row?.model ?? DEFAULT_AI_MODEL
  const modelResolution: ModelResolution = resolveChannelModelCapabilities({
    protocol,
    baseUrl,
    model,
    registryRow,
    registryReadError,
  })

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
    baseUrl,
    chatTokenParameter: (row?.chatTokenParameter ?? 'max_tokens') as AiChatTokenParameter,
    chatSendStoreFalse,
    protocol,
    outputMode: (row?.outputMode ?? 'json_schema') as AiOutputMode,
    reasoningMode: (row?.reasoningMode ?? 'none') as AiReasoningMode,
    model,
    apiKey,
    apiKeyConfigured: row ? Boolean(row.apiKeyCiphertext) : Boolean(apiKey),
    apiKeyLast4: row ? row.apiKeyLast4 : apiKey?.slice(-4) ?? null,
    credentialError,
    modelResolution,
  }
}

/** No process cache: saves, key rotation, and channel registry updates apply to the next request on every process. */
export async function getAiRuntimeConfig(tx?: Prisma.TransactionClient) {
  const client = tx ?? prisma
  const [row, chatSendStoreFalseRaw] = await Promise.all([
    client.aiRuntimeConfig.findUnique({ where: { id: 1 } }),
    getSystemConfigValue('aiChatSendStoreFalse', tx),
  ])

  const protocol = (row?.protocol ?? 'openai_responses') as AiProtocol
  const baseUrl = row?.baseUrl ?? DEFAULT_AI_BASE_URL
  const model = row?.model ?? DEFAULT_AI_MODEL
  const identity = buildChannelModelIdentity(protocol, baseUrl, model)

  let registryRow: AiModelChannelRegistry | null = null
  let registryReadError = false
  if (identity) {
    if (tx) {
      registryRow = await client.aiModelChannelRegistry.findUnique({
        where: { channelKeyHash: identity.channelKeyHash },
      })
    } else {
      try {
        registryRow = await client.aiModelChannelRegistry.findUnique({
          where: { channelKeyHash: identity.channelKeyHash },
        })
      } catch {
        // Keep Copilot & Merchant Agent resilient while failing CS AI closed (Astra R1 §6 / R14).
        registryReadError = true
      }
    }
  }

  return resolveAiRuntimeConfig(row, chatSendStoreFalseRaw === 1, registryRow, registryReadError)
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

export function aiCustomerServiceModelSupported(
  resolutionOrSettings: ModelResolution | Pick<AiRuntimeSettings, 'modelResolution'>,
): boolean {
  const res = 'modelResolution' in resolutionOrSettings
    ? resolutionOrSettings.modelResolution
    : resolutionOrSettings
  return res.status === 'trusted' && res.replyEligible
}

/**
 * Whether persisted/resolved AI runtime settings (excluding process-local
 * `AI_OUTBOUND_HARD_DISABLED`) have complete Customer Service AI delivery capability:
 * global AI on, CS AI on, usable API key, no credential error, AND a trusted channel model
 * capability meeting CS auto-reply minimums (`context >= 9728`, `input >= 8192`, `output >= 1024`).
 */
export function aiCustomerServiceConfigReady(
  settings: Pick<
    AiRuntimeSettings,
    'enabled' | 'customerServiceAiEnabled' | 'apiKey' | 'credentialError' | 'modelResolution'
  >,
): boolean {
  return (
    settings.enabled
    && settings.customerServiceAiEnabled
    && Boolean(settings.apiKey)
    && !settings.credentialError
    && settings.modelResolution.status === 'trusted'
    && settings.modelResolution.replyEligible
  )
}

/** Whether current settings satisfy free 3-case preview capability (`output >= 1024`). */
export function aiCustomerServicePreviewReady(
  settings: Pick<
    AiRuntimeSettings,
    'enabled' | 'customerServiceAiEnabled' | 'apiKey' | 'credentialError' | 'modelResolution'
  >,
): boolean {
  return (
    settings.enabled
    && settings.customerServiceAiEnabled
    && Boolean(settings.apiKey)
    && !settings.credentialError
    && settings.modelResolution.status === 'trusted'
    && settings.modelResolution.previewEligible
  )
}

/** Whether current settings satisfy free AI draft assist capability (`output >= 2048`). */
export function aiCustomerServiceDraftReady(
  settings: Pick<
    AiRuntimeSettings,
    'enabled' | 'customerServiceAiEnabled' | 'apiKey' | 'credentialError' | 'modelResolution'
  >,
): boolean {
  return (
    settings.enabled
    && settings.customerServiceAiEnabled
    && Boolean(settings.apiKey)
    && !settings.credentialError
    && settings.modelResolution.status === 'trusted'
    && settings.modelResolution.draftEligible
  )
}

export function aiCustomerServiceEnabled(settings: AiRuntimeSettings): boolean {
  return (
    !isAiOutboundHardDisabled()
    && !settings.outboundHardDisabled
    && aiCustomerServiceConfigReady(settings)
  )
}
