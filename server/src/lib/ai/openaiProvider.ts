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
  pickPreferredUpstreamCode,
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
  const code = pickPreferredUpstreamCode([preSdk.code, fromSdk.code])
  const type = pickPreferredUpstreamCode([preSdk.type, fromSdk.type])
  const param = preSdk.param ?? fromSdk.param
  const summary = preSdk.summary ?? fromSdk.summary
  const extras: string[] = []
  for (const part of [preSdk.extraSignals, fromSdk.summary, fromSdk.extraSignals]) {
    if (part && part !== summary && !extras.includes(part)) {
      extras.push(part)
    }
  }
  const extraSignals = extras.length > 0 ? extras.join(' | ') : undefined
  if (!code && !type && !param && !summary && !extraSignals) return undefined
  return extraSignals
    ? { code, type, param, summary, extraSignals }
    : { code, type, param, summary }
}

function mapSdkError(
  err: unknown,
  options?: {
    captureUpstreamError?: boolean
    apiKey?: string
    preSdkCaptured?: boolean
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
    // R14 P0-01: when the bounded pre-SDK fetch already inspected the raw HTTP error body
    // (`preSdkCaptured === true`) and intentionally rejected it as unsafe/truncated/unrecognized JSON
    // (`preSdkUpstreamError === undefined`), NEVER fall back to scraping `err.message`.
    const upstreamError = options?.captureUpstreamError
      ? (options.preSdkCaptured && !options.preSdkUpstreamError
          ? undefined
          : mergeUpstreamErrors(
              options.preSdkUpstreamError,
              extractUpstreamErrorFromSdkError(err, options.apiKey),
            ))
      : undefined
    if (status === 429) return new LlmError('rate_limited', status, undefined, upstreamError)
    if (status != null && status >= 500) return new LlmError('unavailable', status, undefined, upstreamError)
    return new LlmError('bad_request', status, undefined, upstreamError)
  }
  return new LlmError('unavailable')
}

function readStructuredText(response: OpenAI.Responses.Response): string {
  if (!response || typeof response !== 'object') {
    throw new LlmError('output_unparseable', undefined, 'body_not_json')
  }
  if (response.status === 'incomplete') throw new LlmError('output_unparseable', undefined, 'incomplete')
  if (!Array.isArray(response.output)) {
    throw new LlmError('output_unparseable', undefined, 'body_not_json')
  }
  for (const item of response.output) {
    if (!item || typeof item !== 'object' || item.type !== 'message') continue
    if (!Array.isArray(item.content)) continue
    for (const part of item.content) {
      if (part && typeof part === 'object' && part.type === 'refusal') throw new LlmError('refused')
    }
  }
  if (response.status !== 'completed') throw new LlmError('output_unparseable', undefined, 'not_completed')
  if (typeof response.output_text !== 'string' || !response.output_text) {
    throw new LlmError('output_unparseable', undefined, 'empty_text')
  }
  return response.output_text
}

function createClient(
  apiKey: string,
  baseUrl: string,
  options?: {
    boundedErrorBody?: boolean
    fetcher?: typeof globalThis.fetch
    onErrorBody?: (info: {
      status: number
      bodyText: string
      contentType: string | null
      truncated: boolean
      signal?: AbortSignal | null
    }) => void
    onResponseStatus?: (status: number) => void
  },
) {
  return new OpenAI({
    apiKey,
    baseURL: normalizeAiBaseUrl(baseUrl),
    fetch: options?.boundedErrorBody
      ? createBoundedErrorAiFetch(
          baseUrl,
          MAX_UPSTREAM_ERROR_BYTES,
          options.fetcher,
          options.onErrorBody,
          options.onResponseStatus,
        )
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
  // Business calls (`captureEnabled === false`) share one client with default `createAiFetch`.
  // Probe calls (`captureEnabled === true`, when no mock `client` is injected) allocate a
  // per-call bounded-fetch client inside `generateStructured` so concurrent calls on a reused
  // provider instance never cross-talk pre-SDK error state (R5 P2-02).
  const sharedSdk: OpenAiClient | undefined =
    client ?? (!captureEnabled ? createClient(apiKey, baseUrl, { boundedErrorBody: false, fetcher: options?.fetcher }) : undefined)

  return {
    name: `openai_responses:${settings.outputMode}:${settings.reasoningMode}`,
    async generateStructured(req: LlmStructuredRequest): Promise<LlmStructuredResult> {
      let preSdkCaptured = false
      let preSdkUpstreamError: LlmUpstreamErrorSummary | undefined
      let probeResponseStatus: number | undefined
      const sdk: OpenAiClient = sharedSdk ?? createClient(apiKey, baseUrl, {
        boundedErrorBody: true,
        fetcher: options?.fetcher,
        onErrorBody: ({ bodyText, contentType, truncated }) => {
          preSdkCaptured = true
          preSdkUpstreamError = extractUpstreamErrorFromBody(bodyText, apiKey, { contentType, truncated })
        },
        onResponseStatus: (status) => {
          probeResponseStatus = status
        },
      })
      let response: OpenAI.Responses.Response
      try {
        response = await sdk.responses.create(
          buildOpenAiResponsesWireBody(settings, req),
          { signal: req.signal },
        )
      } catch (err) {
        // R16 P2-02: if the server already returned a 2xx HTTP response on an admin probe and the
        // SDK failed while parsing an invalid body (e.g. non-JSON 200), report `output_unparseable`
        // with the actual 2xx HTTP status instead of misclassifying as a network `unavailable` error.
        if (
          captureEnabled
          && probeResponseStatus !== undefined
          && probeResponseStatus >= 200
          && probeResponseStatus < 300
          && !req.signal?.aborted
          && !(err instanceof LlmError)
          && !(err instanceof OpenAI.APIUserAbortError)
          && !(err instanceof OpenAI.APIConnectionTimeoutError)
          && !(err instanceof OpenAI.APIError)
        ) {
          throw new LlmError('output_unparseable', probeResponseStatus, 'body_not_json')
        }
        throw mapSdkError(
          err,
          captureEnabled
            ? { captureUpstreamError: true, apiKey, preSdkCaptured, preSdkUpstreamError }
            : undefined,
        )
      }

      try {
        const text = readStructuredText(response)
        // `output_text` joins every message; some gateways repeat the message.
        const messages = response.output.filter(item => item && typeof item === 'object' && item.type === 'message').length
        const { output, compat } = parseStructuredText(text, messages > 1 ? 'multiple_messages' : undefined)
        if (typeof response.model !== 'string' || !response.model) {
          throw new LlmError('output_unparseable', undefined, 'model_missing')
        }
        return {
          output,
          usage: {
            inputTokens: response.usage?.input_tokens ?? null,
            outputTokens: response.usage?.output_tokens ?? null,
          },
          model: response.model,
          ...(compat ? { outputCompat: compat } : {}),
          ...(captureEnabled && probeResponseStatus !== undefined ? { probeHttpStatus: probeResponseStatus } : {}),
        }
      } catch (err) {
        // R15/R16 P2-02: preserve actual 2xx HTTP status (e.g. 200/201) on admin probe structural/refusal errors,
        // including any unexpected non-LlmError structural parse failure after a 2xx HTTP response.
        if (captureEnabled && probeResponseStatus !== undefined) {
          if (err instanceof LlmError) {
            if (err.providerStatus === undefined) {
              throw new LlmError(err.code, probeResponseStatus, err.detail)
            }
            throw err
          }
          throw new LlmError('output_unparseable', probeResponseStatus, 'body_not_json')
        }
        throw err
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
  let preSdkCaptured = false
  let preSdkUpstreamError: LlmUpstreamErrorSummary | undefined
  try {
    const sdk = client ?? createClient(apiKey, baseUrl, {
      boundedErrorBody: true,
      fetcher,
      onErrorBody: ({ bodyText, contentType, truncated }) => {
        preSdkCaptured = true
        preSdkUpstreamError = extractUpstreamErrorFromBody(bodyText, apiKey, { contentType, truncated })
      },
    })
    const models = await sdk.models.list({ signal: controller.signal })
    if (!models.data.some(item => item.id === model)) throw new LlmError('bad_request', undefined, undefined, undefined, 'model_unavailable')
  } catch (err) {
    if (controller.signal.aborted) throw new LlmError('timeout')
    const mapped = mapSdkError(err, { captureUpstreamError: true, apiKey, preSdkCaptured, preSdkUpstreamError })
    // Classify internally using bounded upstream error details, then discard free-text before
    // throwing so SPEC-AI-001 connection probes never retain raw upstream error bodies on LlmError.
    const classified = classifyProbeError(mapped, { apiKey })
    throw new LlmError(mapped.code, mapped.providerStatus, mapped.detail, undefined, classified.code)
  } finally {
    clearTimeout(timer)
  }
}
