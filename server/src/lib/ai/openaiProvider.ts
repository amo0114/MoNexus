// SPEC-AI-001 §6.3 — Responses adapter. Legacy defaults stay unchanged;
// output and reasoning modes are explicit runtime settings. No tools, retries,
// background mode or content logging; store=false is always sent.

import OpenAI from 'openai'
import { LlmError, parseStructuredText, type LlmProvider, type LlmStructuredRequest, type LlmStructuredResult } from './provider.js'
import { createAiFetch, createBoundedErrorAiFetch, DEFAULT_AI_BASE_URL, normalizeAiBaseUrl } from './endpoint.js'
import {
  classifyProbeError,
  extractUpstreamErrorFromBody,
  extractUpstreamErrorFromSdkError,
  MAX_UPSTREAM_ERROR_BYTES,
  type LlmUpstreamErrorSummary,
} from './probeError.js'
import { buildOpenAiResponsesWireBody, DEFAULT_AI_WIRE_SETTINGS, type AiWireSettings } from './protocol.js'

type OpenAiClient = Pick<OpenAI, 'responses'>

interface OpenAiProviderOptions {
  /** Opt-in ONLY for zero-business-data admin probes to preserve sanitized upstream error summaries. */
  captureUpstreamError?: boolean
  /** Test-only underlying fetch hook wrapped by `createBoundedErrorAiFetch` when probing. */
  fetcher?: typeof globalThis.fetch
}

function mergeUpstreamErrors(
  preSdk: LlmUpstreamErrorSummary | undefined,
  fromSdk: LlmUpstreamErrorSummary | undefined,
): LlmUpstreamErrorSummary | undefined {
  if (!preSdk) return fromSdk
  if (!fromSdk) return preSdk
  const code = preSdk.code ?? fromSdk.code
  const type = preSdk.type ?? fromSdk.type
  const param = preSdk.param ?? fromSdk.param
  const summary = preSdk.summary ?? fromSdk.summary
  if (!code && !type && !param && !summary) return undefined
  return { code, type, param, summary }
}

function mapSdkError(
  err: unknown,
  options?: {
    captureUpstreamError?: boolean
    apiKey?: string
    preSdkUpstreamError?: LlmUpstreamErrorSummary
  },
): LlmError {
  if (err instanceof LlmError) return err
  if (err instanceof OpenAI.APIUserAbortError || err instanceof OpenAI.APIConnectionTimeoutError) {
    return new LlmError('timeout')
  }
  if (err instanceof OpenAI.APIConnectionError) return new LlmError('unavailable')
  if (err instanceof OpenAI.APIError) {
    const status = typeof err.status === 'number' ? err.status : undefined
    const upstreamError = options?.captureUpstreamError
      ? mergeUpstreamErrors(
          options.preSdkUpstreamError,
          extractUpstreamErrorFromSdkError(err, options.apiKey),
        )
      : undefined
    if (status === 429) return new LlmError('rate_limited', status, undefined, upstreamError)
    if (status != null && status >= 500) return new LlmError('unavailable', status, undefined, upstreamError)
    return new LlmError('bad_request', status, undefined, upstreamError)
  }
  return new LlmError('unavailable')
}

function readStructuredText(response: OpenAI.Responses.Response): string {
  if (response.status === 'incomplete') throw new LlmError('output_unparseable', undefined, 'incomplete')
  for (const item of response.output) {
    if (item.type !== 'message') continue
    for (const part of item.content) {
      if (part.type === 'refusal') throw new LlmError('refused')
    }
  }
  if (response.status !== 'completed') throw new LlmError('output_unparseable', undefined, 'not_completed')
  if (!response.output_text) throw new LlmError('output_unparseable', undefined, 'empty_text')
  return response.output_text
}

function createClient(
  apiKey: string,
  baseUrl: string,
  options?: {
    boundedErrorBody?: boolean
    fetcher?: typeof globalThis.fetch
    onErrorBody?: (info: { status: number; bodyText: string; signal?: AbortSignal | null }) => void
  },
) {
  return new OpenAI({
    apiKey,
    baseURL: normalizeAiBaseUrl(baseUrl),
    fetch: options?.boundedErrorBody
      ? createBoundedErrorAiFetch(baseUrl, MAX_UPSTREAM_ERROR_BYTES, options.fetcher, options.onErrorBody)
      : (options?.fetcher ?? createAiFetch(baseUrl)),
    maxRetries: 0,
    logLevel: 'off',
  })
}

export function createOpenAiProvider(
  client?: OpenAiClient,
  apiKey = '',
  baseUrl = DEFAULT_AI_BASE_URL,
  settings: AiWireSettings = DEFAULT_AI_WIRE_SETTINGS,
  options?: OpenAiProviderOptions,
): LlmProvider {
  const captureEnabled = Boolean(options?.captureUpstreamError)
  // R4 P1-01: extract strictly sanitized upstream fields from the pre-SDK 16 KiB bounded body
  // BEFORE OpenAI SDK drops top-level `code`/`message` on flat `{ error: "string", code, message }` bodies.
  const preSdkBySignal = new WeakMap<AbortSignal, LlmUpstreamErrorSummary>()
  let lastPreSdkUpstream: LlmUpstreamErrorSummary | undefined
  const onErrorBody = captureEnabled
    ? ({ bodyText, signal }: { status: number; bodyText: string; signal?: AbortSignal | null }) => {
        const extracted = extractUpstreamErrorFromBody(bodyText, apiKey)
        lastPreSdkUpstream = extracted
        if (signal && extracted) preSdkBySignal.set(signal, extracted)
      }
    : undefined

  const sdk: OpenAiClient = client ?? createClient(apiKey, baseUrl, {
    boundedErrorBody: captureEnabled,
    fetcher: options?.fetcher,
    onErrorBody,
  })

  return {
    name: `openai_responses:${settings.outputMode}:${settings.reasoningMode}`,
    async generateStructured(req: LlmStructuredRequest): Promise<LlmStructuredResult> {
      let response: OpenAI.Responses.Response
      lastPreSdkUpstream = undefined
      try {
        response = await sdk.responses.create(
          buildOpenAiResponsesWireBody(settings, req),
          { signal: req.signal },
        )
      } catch (err) {
        const preSdkUpstreamError = captureEnabled
          ? (preSdkBySignal.get(req.signal) ?? lastPreSdkUpstream)
          : undefined
        lastPreSdkUpstream = undefined
        throw mapSdkError(
          err,
          captureEnabled ? { captureUpstreamError: true, apiKey, preSdkUpstreamError } : undefined,
        )
      }

      const text = readStructuredText(response)
      // `output_text` joins every message; some gateways repeat the message.
      const messages = response.output.filter(item => item.type === 'message').length
      const { output, compat } = parseStructuredText(text, messages > 1 ? 'multiple_messages' : undefined)
      return {
        output,
        usage: {
          inputTokens: response.usage?.input_tokens ?? null,
          outputTokens: response.usage?.output_tokens ?? null,
        },
        model: response.model,
        ...(compat ? { outputCompat: compat } : {}),
      }
    },
  }
}

/** Model lists are widely supported by OpenAI-compatible gateways. No product data is sent. */
export async function probeOpenAiConnection(
  apiKey: string,
  model: string,
  baseUrl = DEFAULT_AI_BASE_URL,
  client?: Pick<OpenAI, 'models'>,
  fetcher?: typeof globalThis.fetch,
): Promise<void> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 10_000)
  let preSdkUpstreamError: LlmUpstreamErrorSummary | undefined
  try {
    const sdk = client ?? createClient(apiKey, baseUrl, {
      boundedErrorBody: true,
      fetcher,
      onErrorBody: ({ bodyText }) => {
        preSdkUpstreamError = extractUpstreamErrorFromBody(bodyText, apiKey)
      },
    })
    const models = await sdk.models.list({ signal: controller.signal })
    if (!models.data.some(item => item.id === model)) throw new LlmError('bad_request', undefined, undefined, undefined, 'model_unavailable')
  } catch (err) {
    if (controller.signal.aborted) throw new LlmError('timeout')
    const mapped = mapSdkError(err, { captureUpstreamError: true, apiKey, preSdkUpstreamError })
    // Classify internally using bounded upstream error details, then discard free-text before
    // throwing so SPEC-AI-001 connection probes never retain raw upstream error bodies on LlmError.
    const classified = classifyProbeError(mapped, { apiKey })
    throw new LlmError(mapped.code, mapped.providerStatus, mapped.detail, undefined, classified.code)
  } finally {
    clearTimeout(timer)
  }
}
