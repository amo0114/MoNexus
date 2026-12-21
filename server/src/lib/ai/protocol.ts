import type { LlmStructuredRequest } from './provider.js'

export const AI_PROTOCOLS = ['openai_responses', 'openai_chat', 'anthropic_messages'] as const
export const AI_OUTPUT_MODES = ['json_schema', 'json_object'] as const
export const AI_CHAT_TOKEN_PARAMETERS = ['max_tokens', 'max_completion_tokens'] as const
export type AiChatTokenParameter = typeof AI_CHAT_TOKEN_PARAMETERS[number]
export const AI_REASONING_MODES = ['none', 'default'] as const
export type AiProtocol = typeof AI_PROTOCOLS[number]
export type AiOutputMode = typeof AI_OUTPUT_MODES[number]
export type AiReasoningMode = typeof AI_REASONING_MODES[number]
export type AiWireSettings = {
  outputMode: AiOutputMode
  reasoningMode: AiReasoningMode
  chatTokenParameter?: AiChatTokenParameter
  /** When true, `openai_chat` explicitly sends `store: false`; when false/omitted, omits `store` (never sends `store: true`). */
  chatSendStoreFalse?: boolean
}
export const DEFAULT_AI_WIRE_SETTINGS: AiWireSettings = {
  outputMode: 'json_schema',
  reasoningMode: 'none',
  chatSendStoreFalse: false,
}

export type StructuredWireBodyRequest = Pick<
  LlmStructuredRequest,
  'model' | 'reasoningEffort' | 'schemaName' | 'system' | 'input' | 'outputSchema' | 'maxOutputTokens'
>

// Only the static schema enters the system prompt. User input remains separate.
export function structuredSystem(req: Pick<LlmStructuredRequest, 'system' | 'outputSchema'>, mode: AiOutputMode): string {
  return mode === 'json_schema' ? req.system
    : `${req.system}\nReturn only a JSON object conforming to this JSON Schema. Do not use Markdown fences.\n${JSON.stringify(req.outputSchema)}`
}

/** Pure wire request body builder shared by `compatibleProvider.ts` and context budget metering (`P1-R2-03`). */
export function buildCompatibleWireBody(
  protocol: 'openai_chat' | 'anthropic_messages',
  settings: AiWireSettings,
  req: StructuredWireBodyRequest,
): Record<string, unknown> {
  const system = structuredSystem(req, settings.outputMode)
  if (protocol === 'anthropic_messages') {
    return {
      model: req.model,
      system,
      messages: [{ role: 'user', content: JSON.stringify(req.input) }],
      max_tokens: req.maxOutputTokens,
      ...(settings.outputMode === 'json_schema' ? { output_config: { format: { type: 'json_schema', schema: req.outputSchema } } } : {}),
      ...(settings.reasoningMode === 'none' ? { thinking: { type: 'disabled' } } : {}),
    }
  }
  return {
    model: req.model,
    messages: [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify(req.input) }],
    [settings.chatTokenParameter ?? 'max_tokens']: req.maxOutputTokens,
    stream: false,
    ...(settings.chatSendStoreFalse ? { store: false } : {}),
    response_format: settings.outputMode === 'json_schema'
      ? { type: 'json_schema', json_schema: { name: req.schemaName, schema: req.outputSchema, strict: true } }
      : { type: 'json_object' },
    ...(settings.reasoningMode === 'none' ? { reasoning_effort: 'none' } : {}),
  }
}

/** Pure wire request body builder shared by `openaiProvider.ts` and context budget metering (`P1-R2-03`). */
export function buildOpenAiResponsesWireBody(
  settings: AiWireSettings,
  req: StructuredWireBodyRequest,
) {
  return {
    model: req.model,
    instructions: structuredSystem(req, settings.outputMode),
    input: JSON.stringify(req.input),
    text: {
      format: settings.outputMode === 'json_object'
        ? { type: 'json_object' as const }
        : {
            type: 'json_schema' as const,
            name: req.schemaName,
            schema: req.outputSchema,
            strict: true,
          },
    },
    ...(settings.reasoningMode === 'none' ? { reasoning: { effort: req.reasoningEffort } } : {}),
    store: false,
    max_output_tokens: req.maxOutputTokens,
  }
}

/** Exact JSON wire body string sent to the provider for a given protocol and wire settings. */
export function serializeStructuredWireBody(
  protocol: AiProtocol,
  settings: AiWireSettings,
  req: StructuredWireBodyRequest,
): string {
  if (protocol === 'openai_responses') {
    return JSON.stringify(buildOpenAiResponsesWireBody(settings, req))
  }
  return JSON.stringify(buildCompatibleWireBody(protocol, settings, req))
}

/**
 * Returns the longest exact serialized wire body across all supported protocols
 * and output modes so budget checks hold even before a specific protocol is pinned.
 */
export function serializeWorstCaseStructuredWireBody(req: StructuredWireBodyRequest): string {
  const candidates = [
    serializeStructuredWireBody('openai_responses', { outputMode: 'json_schema', reasoningMode: 'none' }, req),
    serializeStructuredWireBody('openai_responses', { outputMode: 'json_object', reasoningMode: 'none' }, req),
    serializeStructuredWireBody('openai_chat', { outputMode: 'json_schema', reasoningMode: 'none', chatTokenParameter: 'max_completion_tokens', chatSendStoreFalse: true }, req),
    serializeStructuredWireBody('openai_chat', { outputMode: 'json_object', reasoningMode: 'none', chatTokenParameter: 'max_completion_tokens', chatSendStoreFalse: true }, req),
    serializeStructuredWireBody('anthropic_messages', { outputMode: 'json_schema', reasoningMode: 'none' }, req),
    serializeStructuredWireBody('anthropic_messages', { outputMode: 'json_object', reasoningMode: 'none' }, req),
  ]
  let longest = candidates[0]
  for (let i = 1; i < candidates.length; i += 1) {
    if (candidates[i].length > longest.length) longest = candidates[i]
  }
  return longest
}
