import { lookup } from 'node:dns'
import type { LookupAddress } from 'node:dns'
import { isIP } from 'node:net'
import { Agent } from 'undici'
import { config } from '../../config/index.js'
import { badRequest } from '../httpError.js'
import { isPubliclyRoutableIp } from '../outboundWebhook.js'
import { MAX_UPSTREAM_ERROR_BYTES, readBoundedErrorBody } from './probeError.js'

export const DEFAULT_AI_BASE_URL = 'https://api.openai.com/v1'
export const DEFAULT_AI_MODEL = 'gpt-6-luna'

export function normalizeAiBaseUrl(value: string): string {
  let url: URL
  try { url = new URL(value.trim()) } catch { throw badRequest('API 地址格式不正确') }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw badRequest('API 地址必须使用 HTTPS，且不能携带账号、密码、查询参数或片段')
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost') || (isIP(host) && !isPubliclyRoutableIp(host))) {
    throw badRequest('API 地址不能指向本机、内网或保留地址')
  }
  return url.toString().replace(/\/+$/, '')
}

/** Validate at the actual socket lookup, preventing DNS rebinding between validation and connection. */
export function lookupAiEndpoint(
  hostname: string,
  options: { all?: boolean },
  callback: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void,
): void {
  lookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
    if (err) return callback(new Error('AI endpoint DNS lookup failed'), '')
    if (!addresses.length || addresses.some(a => !isPubliclyRoutableIp(a.address))) {
      return callback(new Error('AI endpoint resolves to a blocked address'), '')
    }
    if (options.all) return callback(null, addresses)
    callback(null, addresses[0].address, addresses[0].family)
  })
}

const dispatcher = new Agent({ connect: { lookup: lookupAiEndpoint as never } })

export function createAiFetch(baseUrl: string): typeof globalThis.fetch {
  const normalized = normalizeAiBaseUrl(baseUrl)
  const base = new URL(normalized)
  return async (input, init) => {
    if (config.ai.outboundHardDisabled) {
      throw new Error('AI outbound is hard disabled')
    }
    const url = new URL(input instanceof Request ? input.url : String(input))
    normalizeAiBaseUrl(url.toString())
    if (url.origin !== base.origin || !url.pathname.startsWith(`${base.pathname.replace(/\/+$/, '')}/`)) {
      throw new Error('AI request target differs from configured endpoint')
    }
    const options = { ...init, dispatcher, redirect: 'error' as const }
    return globalThis.fetch(input, options)
  }
}

/**
 * Probe-only fetch wrapper around `createAiFetch` that enforces a strict streaming byte cap
 * (`MAX_UPSTREAM_ERROR_BYTES`, default 16 KiB) on non-OK responses BEFORE the OpenAI SDK
 * calls `response.text()`, canceling the upstream stream immediately at the limit.
 */
export function createBoundedErrorAiFetch(
  baseUrl: string,
  maxErrorBytes = MAX_UPSTREAM_ERROR_BYTES,
  baseFetcher?: typeof globalThis.fetch,
  onErrorBody?: (info: {
    status: number
    bodyText: string
    contentType: string | null
    truncated: boolean
    signal?: AbortSignal | null
  }) => void,
  onResponseStatus?: (status: number) => void,
): typeof globalThis.fetch {
  const guardedFetch = baseFetcher ?? createAiFetch(baseUrl)
  return async (input, init) => {
    const response = await guardedFetch(input, init)
    if (onResponseStatus) onResponseStatus(response.status)
    if (response.ok) return response

    const { text: boundedText, truncated } = await readBoundedErrorBody(
      response,
      init?.signal ?? undefined,
      maxErrorBytes,
    )
    if (init?.signal?.aborted) {
      const abortErr = new Error('The operation was aborted')
      abortErr.name = 'AbortError'
      throw abortErr
    }
    const contentType = response.headers.get('content-type')
    if (onErrorBody) {
      onErrorBody({
        status: response.status,
        bodyText: boundedText,
        contentType,
        truncated,
        signal: init?.signal ?? null,
      })
    }
    const headers = new Headers()
    if (contentType) headers.set('content-type', contentType)
    const requestId = response.headers.get('x-request-id') ?? response.headers.get('request-id')
    if (requestId) headers.set('x-request-id', requestId)
    // R14 P0-01: when a body was truncated at the 16 KiB cap, never pass truncated JSON or raw
    // oversized text into the OpenAI SDK where `err.message` could echo unparsed debug payloads.
    return new Response(truncated ? '' : boundedText, {
      status: response.status,
      statusText: response.statusText,
      headers,
    })
  }
}
