import { readFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { config } from '../../config/index.js'
import { logger } from '../../lib/logger.js'
import { prepareSignedJsonV2 } from '../../lib/signedProtocolV2.js'

const MAX_RESPONSE_BYTES = 128 * 1024

export class MediaCoreTransportError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly httpStatus?: number,
  ) {
    super(message)
  }
}

let cachedCaCert: Buffer | undefined | null = null

function loadCaCert(): Buffer | undefined {
  if (cachedCaCert !== null) return cachedCaCert
  const b64 = config.mediaPass.caCertB64
  if (b64) {
    const decoded = Buffer.from(b64.trim(), 'base64')
    if (!decoded.toString('utf8').includes('-----BEGIN CERTIFICATE-----')) {
      throw new MediaCoreTransportError('INVALID_CA_CERT', 'MEDIA_CORE_CA_CERT_B64 不是有效的 PEM 证书')
    }
    cachedCaCert = decoded
    return cachedCaCert
  }
  const path = config.mediaPass.caCertPath
  if (!path) {
    cachedCaCert = undefined
    return undefined
  }
  cachedCaCert = readFileSync(path)
  return cachedCaCert
}

/**
 * Signed internal RPC to `media-core`.
 *
 * Security boundaries:
 * - Target origin is fixed from `config.mediaPass.coreUrl` (never caller-supplied).
 * - Never follows HTTP redirects.
 * - Signs exact raw UTF-8 bytes with `signedProtocolV2` (`audience: 'media_core'`).
 * - Never logs request bodies or raw error payloads (so Emby passwords can never leak).
 */
export async function callMediaCore<TResponse = Record<string, unknown>>(
  internalPath: string,
  body: Record<string, unknown>,
  options?: { timeoutMs?: number },
): Promise<TResponse> {
  if (!config.mediaPass.enabled || !config.mediaPass.coreUrl || !config.mediaPass.coreSecret) {
    throw new MediaCoreTransportError('MEDIA_CORE_UNCONFIGURED', '媒体履约服务未配置')
  }
  if (!internalPath.startsWith('/internal/') || !/^(?:\/[a-z0-9-]+)+$/.test(internalPath)) {
    throw new MediaCoreTransportError('INVALID_PATH', '非法的内部服务路径')
  }

  const base = new URL(config.mediaPass.coreUrl)
  if (
    base.protocol !== 'https:' &&
    !(config.nodeEnv !== 'production' && config.mediaPass.allowHttp && base.protocol === 'http:')
  ) {
    throw new MediaCoreTransportError('INSECURE_TARGET', '媒体履约服务必须使用 HTTPS')
  }

  const signed = prepareSignedJsonV2({
    audience: 'media_core',
    path: internalPath,
    body,
    secret: config.mediaPass.coreSecret,
  })
  const rawBody = Buffer.from(signed.body, 'utf8')
  const headers: Record<string, string> = {
    ...signed.headers,
    'content-length': String(rawBody.length),
    'x-monexus-key-id': config.mediaPass.coreKeyId,
  }
  const timeoutMs = options?.timeoutMs ?? config.mediaPass.timeoutMs
  const targetUrl = new URL(`${base.pathname.replace(/\/+$/, '')}${internalPath}`, base.origin)

  const { status, raw } = await new Promise<{ status: number; raw: Buffer }>((resolve, reject) => {
    const isHttps = targetUrl.protocol === 'https:'
    const req = isHttps
      ? httpsRequest(
          targetUrl,
          {
            method: 'POST',
            headers,
            timeout: timeoutMs,
            ca: loadCaCert(),
            rejectUnauthorized: true,
          },
          handleResponse,
        )
      : httpRequest(
          targetUrl,
          {
            method: 'POST',
            headers,
            timeout: timeoutMs,
          },
          handleResponse,
        )

    function handleResponse(res: import('node:http').IncomingMessage) {
      const chunks: Buffer[] = []
      let total = 0
      res.on('data', (chunk: Buffer) => {
        total += chunk.length
        if (total > MAX_RESPONSE_BYTES) {
          req.destroy(new MediaCoreTransportError('RESPONSE_TOO_LARGE', '媒体服务响应过大'))
          return
        }
        chunks.push(chunk)
      })
      res.on('end', () => {
        resolve({ status: res.statusCode ?? 0, raw: Buffer.concat(chunks) })
      })
      res.on('error', err => {
        reject(new MediaCoreTransportError('REMOTE_IO_FAILED', err.message))
      })
    }

    req.on('timeout', () => {
      req.destroy(new MediaCoreTransportError('REMOTE_TIMEOUT', '媒体服务请求超时'))
    })
    req.on('error', err => {
      if (err instanceof MediaCoreTransportError) {
        reject(err)
        return
      }
      logger.warn({ path: internalPath, errCode: (err as NodeJS.ErrnoException).code }, 'media-core transport error')
      reject(new MediaCoreTransportError('CONNECTION_FAILED', '媒体服务连接失败'))
    })

    req.write(rawBody)
    req.end()
  })

  if (status >= 300 && status < 400) {
    throw new MediaCoreTransportError('REDIRECT_BLOCKED', '媒体服务禁止重定向', status)
  }

  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(raw.toString('utf8')) as Record<string, unknown>
  } catch {
    throw new MediaCoreTransportError('INVALID_RESPONSE', '媒体服务返回非 JSON', status)
  }

  if (status < 200 || status >= 300) {
    const code = typeof parsed.code === 'string' && /^[A-Z][A-Z0-9_]{0,39}$/.test(parsed.code)
      ? parsed.code
      : status === 401 || status === 403 ? 'REMOTE_AUTH'
      : status === 404 ? 'REMOTE_404'
      : status === 409 ? 'REMOTE_CONFLICT'
      : status >= 500 ? 'REMOTE_5XX' : 'REMOTE_4XX'
    throw new MediaCoreTransportError(code, '媒体服务拒绝请求', status)
  }

  return parsed as TResponse
}
