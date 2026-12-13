import { isIP } from 'node:net'
import { config } from '../config/index.js'
import { classifyClientIp, clientIpRateLimitKey, normalizeClientIp, type ClientIpClass } from './clientIp.js'

export const MAX_RAW_USER_AGENT_BYTES = 16 * 1024
const MAX_GEO_REGION_BYTES = 128
const MAX_GEO_CITY_BYTES = 128
const MAX_GEO_AS_ORG_BYTES = 256
const MAX_ASN = 4_294_967_295

// Strips CR/LF, NUL, C0/C1 control characters, DEL, and Unicode bidi control characters.
// eslint-disable-next-line no-control-regex
const UNSAFE_TEXT_CONTROLS = /[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g
const ISO_COUNTRY_CODE_PATTERN = /^[A-Z]{2}$/
const DISALLOWED_COUNTRY_CODES = new Set(['XX', 'T1'])
const DECIMAL_ASN_PATTERN = /^[1-9][0-9]{0,9}$/

export type NetworkGeoSource = 'trusted_edge' | 'offline_mmdb'

export interface NetworkGeoResult {
  countryCode: string | null
  region: string | null
  city: string | null
  asn: number | null
  asOrganization: string | null
  geoSource: NetworkGeoSource | null
}

export interface NetworkGeoProvider {
  lookup(ip: string): NetworkGeoResult | null
}

export interface NetworkRequestMetadata {
  ip: string | null
  ipVersion: 4 | 6 | null
  ipv6Prefix56: string | null
  ipClass: ClientIpClass
  userAgent: string | null
  userAgentTruncated: boolean
  geo: NetworkGeoResult
}

export const EMPTY_GEO_RESULT: NetworkGeoResult = Object.freeze({
  countryCode: null,
  region: null,
  city: null,
  asn: null,
  asOrganization: null,
  geoSource: null,
})

function truncateUtf8OnUnicodeBoundary(
  value: string,
  maxBytes: number,
): { text: string; truncated: boolean } {
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) {
    return { text: value, truncated: false }
  }

  let sliceEnd = Math.min(value.length, maxBytes)
  if (sliceEnd > 0 && sliceEnd < value.length) {
    const lastCode = value.charCodeAt(sliceEnd - 1)
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      sliceEnd -= 1
    }
  }
  const boundedPrefix = value.slice(0, sliceEnd)
  const buf = Buffer.from(boundedPrefix, 'utf8')
  if (buf.length <= maxBytes) {
    return { text: boundedPrefix, truncated: true }
  }

  let end = maxBytes
  // Step back past any UTF-8 continuation bytes (10xxxxxx) and if `end` lands
  // in the middle of a multi-byte sequence, step back to its lead byte.
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) {
    end -= 1
  }
  return { text: buf.subarray(0, end).toString('utf8'), truncated: true }
}

function singleHeaderValue(
  headers: Record<string, string | string[] | undefined> | undefined,
  name: string,
): string | null {
  if (!headers) return null
  const value = headers[name] ?? headers[name.toLowerCase()]
  // Duplicated headers (array) are rejected rather than concatenated or guessed.
  if (typeof value !== 'string') return null
  return value
}

function sanitizeBoundedText(raw: string | null, maxBytes: number): string | null {
  if (raw === null) return null
  const cleaned = raw.replace(UNSAFE_TEXT_CONTROLS, '').trim()
  if (cleaned.length === 0) return null
  const { text } = truncateUtf8OnUnicodeBoundary(cleaned, maxBytes)
  const trimmed = text.trim()
  return trimmed.length > 0 ? trimmed : null
}

/**
 * Sanitizes and bounds a raw User-Agent header for encrypted admin snapshot storage.
 * Strips CR/LF, NUL, C0/C1 controls, and bidi overrides without HTML-decoding or
 * mangling normal browser version tokens, capping at 16 KiB UTF-8 on Unicode boundaries.
 */
export function sanitizeFullUserAgent(raw: unknown): {
  userAgent: string | null
  userAgentTruncated: boolean
} {
  if (typeof raw !== 'string') {
    return { userAgent: null, userAgentTruncated: false }
  }
  const cleaned = raw.replace(UNSAFE_TEXT_CONTROLS, '').trim()
  if (cleaned.length === 0) {
    return { userAgent: null, userAgentTruncated: false }
  }
  const { text, truncated } = truncateUtf8OnUnicodeBoundary(cleaned, MAX_RAW_USER_AGENT_BYTES)
  const finalText = text.trim()
  if (finalText.length === 0) {
    return { userAgent: null, userAgentTruncated: false }
  }
  return { userAgent: finalText, userAgentTruncated: truncated }
}

export class NullGeoProvider implements NetworkGeoProvider {
  lookup(_ip: string): NetworkGeoResult | null {
    return null
  }
}

export interface TrustedEdgeGeoOptions {
  deployTopology?: typeof config.deployTopology
  trustProxy?: number
  trustedEdgeGeoEnabled?: boolean
}

/**
 * Reads internal edge-normalized headers (`X-Monexus-Geo-*`) ONLY when all four
 * trust conditions hold: Cloudflare+OpenResty+Nginx topology, TRUST_PROXY=2,
 * explicit server-side opt-in enabled, and a public normalized client IP.
 */
export class TrustedEdgeGeoProvider implements NetworkGeoProvider {
  constructor(
    private readonly headers: Record<string, string | string[] | undefined> | undefined,
    private readonly options: TrustedEdgeGeoOptions = {},
  ) {}

  lookup(ip: string): NetworkGeoResult | null {
    const deployTopology = this.options.deployTopology ?? config.deployTopology
    const trustProxy = this.options.trustProxy ?? config.trustProxy
    const trustedEdgeGeoEnabled = this.options.trustedEdgeGeoEnabled ?? config.authNetwork.trustedEdgeGeoEnabled

    if (
      deployTopology !== 'cloudflare_openresty_nginx'
      || trustProxy !== 2
      || !trustedEdgeGeoEnabled
    ) {
      return null
    }

    if (classifyClientIp(ip) !== 'public') {
      return null
    }

    const rawCountry = singleHeaderValue(this.headers, 'x-monexus-geo-country')?.trim() ?? null
    const countryCode = rawCountry
      && ISO_COUNTRY_CODE_PATTERN.test(rawCountry)
      && !DISALLOWED_COUNTRY_CODES.has(rawCountry)
      ? rawCountry
      : null

    const region = sanitizeBoundedText(
      singleHeaderValue(this.headers, 'x-monexus-geo-region'),
      MAX_GEO_REGION_BYTES,
    )
    const city = sanitizeBoundedText(
      singleHeaderValue(this.headers, 'x-monexus-geo-city'),
      MAX_GEO_CITY_BYTES,
    )

    const rawAsn = singleHeaderValue(this.headers, 'x-monexus-geo-asn')?.trim() ?? null
    let asn: number | null = null
    if (rawAsn && DECIMAL_ASN_PATTERN.test(rawAsn)) {
      const parsed = Number(rawAsn)
      if (Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= MAX_ASN) {
        asn = parsed
      }
    }

    const asOrganization = sanitizeBoundedText(
      singleHeaderValue(this.headers, 'x-monexus-geo-as-org'),
      MAX_GEO_AS_ORG_BYTES,
    )

    if (!countryCode && !region && !city && asn === null && !asOrganization) {
      return null
    }

    return {
      countryCode,
      region,
      city,
      asn,
      asOrganization,
      geoSource: 'trusted_edge',
    }
  }
}

/**
 * Extracts normalized client IP (exclusively from Express `req.ip`), IPv6 /56
 * prefix, sanitized full User-Agent, and gated geo/ASN metadata for encrypted
 * admin risk-control snapshots. Never reads X-Forwarded-For or CF-Connecting-IP.
 */
export function extractRequestNetworkMetadata(
  req: {
    ip?: string
    headers?: Record<string, string | string[] | undefined>
  },
  options: {
    geoProvider?: NetworkGeoProvider
    trustedEdgeOptions?: TrustedEdgeGeoOptions
  } = {},
): NetworkRequestMetadata {
  const ip = normalizeClientIp(req.ip)
  const ipVersionRaw = ip ? isIP(ip) : 0
  const ipVersion: 4 | 6 | null = ipVersionRaw === 4 ? 4 : ipVersionRaw === 6 ? 6 : null
  const ipv6Prefix56 = ipVersion === 6 && ip ? clientIpRateLimitKey(ip, 56) : null
  const ipClass = classifyClientIp(ip)

  const { userAgent, userAgentTruncated } = sanitizeFullUserAgent(
    singleHeaderValue(req.headers, 'user-agent'),
  )

  let geo: NetworkGeoResult = EMPTY_GEO_RESULT
  if (ip && ipClass === 'public') {
    const provider = options.geoProvider
      ?? new TrustedEdgeGeoProvider(req.headers, options.trustedEdgeOptions)
    geo = provider.lookup(ip) ?? EMPTY_GEO_RESULT
  }

  return {
    ip,
    ipVersion,
    ipv6Prefix56,
    ipClass,
    userAgent,
    userAgentTruncated,
    geo,
  }
}
