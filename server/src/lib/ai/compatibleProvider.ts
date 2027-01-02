import { createAiFetch, normalizeAiBaseUrl } from './endpoint.js'
import {
  classifyProbeError,
  extractUpstreamErrorFromBody,
  readBoundedErrorBody,
  type LlmUpstreamErrorSummary,
} from './probeError.js'
import { LlmError, parseStructuredText, type LlmProvider, type LlmStructuredRequest } from './provider.js'
import { buildCompatibleWireBody, type AiWireSettings } from './protocol.js'

type Protocol = 'openai_chat' | 'anthropic_messages'
type JsonObject = Record<string, unknown>

interface CompatibleProviderOptions {
  /** Opt-in ONLY for zero-business-data admin probes to preserve sanitized upstream error summaries. */
  captureUpstreamError?: boolean
}
const object = (value: unknown): JsonObject => value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {}
const tokens = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 2_147_483_647 ? value : null

function headers(protocol: Protocol, apiKey: string): Record<string, string> {
  return protocol === 'anthropic_messages'
    ? { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
    : { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` }
}

/** Shared guarded fetch. No retries, redirects, raw error bodies or logging. */
async function fetchJson(
  fetcher: typeof fetch,
  url: string,
  init: RequestInit,
  options?: { captureUpstreamError?: boolean; apiKey?: string },
): Promise<{ status: number; body: JsonObject }> {
  try {
    const response = await fetcher(url, init)
    if (!response.ok) {
      const code = response.status === 429 ? 'rate_limited' : response.status >= 500 ? 'unavailable' : 'bad_request'
      let upstreamError: LlmUpstreamErrorSummary | undefined
      if (options?.captureUpstreamError) {
        const { text: rawErrorText, truncated } = await readBoundedErrorBody(response, init.signal ?? undefined)
        if (init.signal?.aborted) throw new LlmError('timeout')
        upstreamError = extractUpstreamErrorFromBody(rawErrorText, options.apiKey, {
          contentType: response.headers.get('content-type'),
          truncated,
        })
      } else {
        await response.body?.cancel()
      }
      throw new LlmError(code, response.status, undefined, upstreamError)
    }
    const probeStatus = options?.captureUpstreamError ? response.status : undefined
    // Bound even an uncooperative gateway's response before parsing it.
    const reader = response.body?.getReader()
    if (!reader) throw new LlmError('output_unparseable', probeStatus, 'body_missing')
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > 2 * 1024 * 1024) {
          await reader.cancel()
          throw new LlmError('output_unparseable', probeStatus, 'body_too_large')
        }
        chunks.push(value)
      }
    } finally { reader.releaseLock() }
    try { return { status: response.status, body: object(JSON.parse(Buffer.concat(chunks).toString('utf8'))) } }
    catch { throw new LlmError('output_unparseable', probeStatus, 'body_not_json') }
  } catch (err) {
    if (init.signal?.aborted) throw new LlmError('timeout')
    throw err instanceof LlmError ? err : new LlmError('unavailable')
  }
}

export function createCompatibleProvider(
  protocol: Protocol,
  apiKey: string,
  baseUrl: string,
  settings: AiWireSettings,
  fetcher = createAiFetch(baseUrl),
  options?: CompatibleProviderOptions,
): LlmProvider {
  const base = normalizeAiBaseUrl(baseUrl)
  const anthropic = protocol === 'anthropic_messages'
  const fetchOpts = options?.captureUpstreamError ? { captureUpstreamError: true, apiKey } : undefined
  return {
    name: `${protocol}:${settings.outputMode}:${settings.reasoningMode}${anthropic ? '' : ':' + (settings.chatTokenParameter ?? 'max_tokens')}`,
    async generateStructured(req: LlmStructuredRequest) {
      const body = buildCompatibleWireBody(protocol, settings, req)
      const { status: httpStatus, body: response } = await fetchJson(fetcher, `${base}/${anthropic ? 'messages' : 'chat/completions'}`, {
        method: 'POST', headers: headers(protocol, apiKey), body: JSON.stringify(body), signal: req.signal,
      }, fetchOpts)
      // R15 P2-02: preserve actual 2xx HTTP status (e.g. 200) on admin probe structural/refusal errors
      // while leaving business AI (`captureUpstreamError` omitted/false) unchanged.
      const probeStatus = options?.captureUpstreamError ? httpStatus : undefined
      let text: string
      if (anthropic) {
        if (response.stop_reason === 'refusal') throw new LlmError('refused', probeStatus)
        if (response.stop_reason === 'max_tokens') throw new LlmError('output_unparseable', probeStatus, 'finish_length')
        if (response.stop_reason !== 'end_turn') throw new LlmError('output_unparseable', probeStatus, 'finish_other')
        if (!Array.isArray(response.content)) throw new LlmError('output_unparseable', probeStatus, 'content_blocks')
        const blocks = response.content.map(object)
        if (blocks.some(block => !['text', 'thinking', 'redacted_thinking'].includes(String(block.type)))) throw new LlmError('output_unparseable', probeStatus, 'content_blocks')
        const parts = blocks.filter(block => block.type === 'text')
        if (!parts.length || parts.some(part => typeof part.text !== 'string')) throw new LlmError('output_unparseable', probeStatus, 'empty_text')
        text = parts.map(part => part.text).join('')
      } else {
        if (!Array.isArray(response.choices) || response.choices.length !== 1) throw new LlmError('output_unparseable', probeStatus, 'choices_count')
        const choice = object(response.choices[0])
        const message = object(choice.message)
        if (message.refusal || choice.finish_reason === 'content_filter') throw new LlmError('refused', probeStatus)
        if (message.tool_calls || message.function_call) throw new LlmError('output_unparseable', probeStatus, 'tool_call')
        if (choice.finish_reason === 'length') throw new LlmError('output_unparseable', probeStatus, 'finish_length')
        if (choice.finish_reason !== 'stop') throw new LlmError('output_unparseable', probeStatus, 'finish_other')
        if (typeof message.content !== 'string') throw new LlmError('output_unparseable', probeStatus, 'content_not_text')
        text = message.content
      }
      let parsed: ReturnType<typeof parseStructuredText>
      try {
        parsed = parseStructuredText(text)
      } catch (err) {
        if (probeStatus !== undefined && err instanceof LlmError && err.providerStatus === undefined) {
          throw new LlmError(err.code, probeStatus, err.detail)
        }
        throw err
      }
      const { output, compat } = parsed
      const usage = object(response.usage)
      if (typeof response.model !== 'string' || !response.model || response.model.length > 200) throw new LlmError('output_unparseable', probeStatus, 'model_missing')
      return { output, model: response.model, ...(compat ? { outputCompat: compat } : {}), ...(probeStatus !== undefined ? { probeHttpStatus: probeStatus } : {}), usage: {
        inputTokens: tokens(anthropic ? usage.input_tokens : usage.prompt_tokens),
        outputTokens: tokens(anthropic ? usage.output_tokens : usage.completion_tokens),
      } }
    },
  }
}

/** Retrieval avoids treating a partial model-list page as proof of absence. */
export async function probeAnthropicConnection(apiKey: string, model: string, baseUrl: string, fetcher = createAiFetch(baseUrl)): Promise<void> {
  let response: JsonObject
  try {
    const res = await fetchJson(
      fetcher,
      `${normalizeAiBaseUrl(baseUrl)}/models/${encodeURIComponent(model)}`,
      {
        headers: headers('anthropic_messages', apiKey),
        signal: AbortSignal.timeout(10_000),
      },
      { captureUpstreamError: true, apiKey },
    )
    response = res.body
  } catch (err) {
    if (err instanceof LlmError) {
      // Classify internally from bounded error body, then strip upstream free-text before throwing.
      const classified = classifyProbeError(err, { apiKey })
      throw new LlmError(err.code, err.providerStatus, err.detail, undefined, classified.code)
    }
    throw err
  }
  if (typeof response.id !== 'string' || !response.id) throw new LlmError('bad_request', undefined, undefined, undefined, 'model_unavailable')
}
