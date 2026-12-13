import { describe, expect, it } from 'vitest'
import type { Request } from 'express'
import {
  EMPTY_GEO_RESULT,
  MAX_RAW_USER_AGENT_BYTES,
  NullGeoProvider,
  TrustedEdgeGeoProvider,
  extractRequestNetworkMetadata,
  sanitizeFullUserAgent,
} from './authNetworkMetadata.js'

function mockReq(ip: string | undefined, headers: Record<string, string | string[] | undefined> = {}): Request {
  const normalized: Record<string, string | string[] | undefined> = {}
  for (const [k, v] of Object.entries(headers)) {
    normalized[k.toLowerCase()] = v
  }
  return {
    ip,
    headers: normalized,
  } as unknown as Request
}

describe('authNetworkMetadata', () => {
  describe('sanitizeFullUserAgent', () => {
    it('strips CR/LF, NUL, control characters, and Unicode bidi overrides while preserving raw XSS strings', () => {
      const xss = '<script>alert("x")</script>\r\n\u0000\u202EMozilla/5.0\u2066 Safari/537.36'
      const result = sanitizeFullUserAgent(xss)
      expect(result.userAgentTruncated).toBe(false)
      expect(result.userAgent).toBe('<script>alert("x")</script>Mozilla/5.0 Safari/537.36')
      expect(result.userAgent).not.toMatch(/[\r\n\u0000\u202E\u2066]/)
    })

    it('truncates oversized User-Agent at 16 KiB UTF-8 on a valid Unicode boundary without unpaired surrogates', () => {
      // 4-byte emoji repeated so boundary cuts mid-codepoint if done naively.
      const emojis = '😀'.repeat(5_000) // 20,000 bytes
      const emojiResult = sanitizeFullUserAgent(emojis)
      expect(emojiResult.userAgentTruncated).toBe(true)
      expect(emojiResult.userAgent).not.toBeNull()
      expect(Buffer.byteLength(emojiResult.userAgent!, 'utf8')).toBeLessThanOrEqual(MAX_RAW_USER_AGENT_BYTES)
      expect(Buffer.byteLength(emojiResult.userAgent!, 'utf8')).toBe(MAX_RAW_USER_AGENT_BYTES)
      expect(emojiResult.userAgent).not.toContain('\uFFFD')
      expect(emojiResult.userAgent!.length % 2).toBe(0)

      // 3-byte CJK characters (16384 % 3 === 1, so exact cap is 16383 bytes = 5461 chars).
      const cjk = '汉'.repeat(6_000)
      const cjkResult = sanitizeFullUserAgent(cjk)
      expect(cjkResult.userAgentTruncated).toBe(true)
      expect(Buffer.byteLength(cjkResult.userAgent!, 'utf8')).toBe(16_383)
      expect(cjkResult.userAgent).not.toContain('\uFFFD')
    })

    it('returns null for missing or whitespace-only User-Agent headers', () => {
      expect(sanitizeFullUserAgent(undefined)).toEqual({ userAgent: null, userAgentTruncated: false })
      expect(sanitizeFullUserAgent('   \r\n\t  ')).toEqual({ userAgent: null, userAgentTruncated: false })
    })
  })

  describe('extractRequestNetworkMetadata & GeoProvider', () => {
    it('extracts canonical IPv4, IPv4-mapped IPv6, and IPv6 with /56 exclusively from req.ip', () => {
      const spoofedHeaders = {
        'x-forwarded-for': '198.51.100.99',
        'cf-connecting-ip': '198.51.100.88',
        'x-real-ip': '198.51.100.77',
        'user-agent': 'Mozilla/5.0 Chrome/131.0',
      }

      const v4 = extractRequestNetworkMetadata(mockReq('203.0.113.42', spoofedHeaders), {
        geoProvider: new NullGeoProvider(),
      })
      expect(v4).toMatchObject({
        ip: '203.0.113.42',
        ipVersion: 4,
        ipv6Prefix56: null,
        ipClass: 'public',
        userAgent: 'Mozilla/5.0 Chrome/131.0',
        userAgentTruncated: false,
        geo: EMPTY_GEO_RESULT,
      })

      const mapped = extractRequestNetworkMetadata(mockReq('::ffff:203.0.113.42', spoofedHeaders), {
        geoProvider: new NullGeoProvider(),
      })
      expect(mapped.ip).toBe('203.0.113.42')
      expect(mapped.ipVersion).toBe(4)
      expect(mapped.ipv6Prefix56).toBeNull()

      const v6 = extractRequestNetworkMetadata(mockReq('2001:0DB8:ABCD:1234::1', spoofedHeaders), {
        geoProvider: new NullGeoProvider(),
      })
      expect(v6.ip).toBe('2001:db8:abcd:1234::1')
      expect(v6.ipVersion).toBe(6)
      expect(v6.ipv6Prefix56).toBe('2001:db8:abcd:1200::/56')
    })

    it('only trusts internal edge geo headers when all 4 trust gates are satisfied', () => {
      const geoHeaders = {
        'x-monexus-geo-country': 'SG',
        'x-monexus-geo-region': 'Central Singapore',
        'x-monexus-geo-city': 'Singapore',
        'x-monexus-geo-asn': '13335',
        'x-monexus-geo-as-org': 'Cloudflare Inc',
      }

      const ok = extractRequestNetworkMetadata(mockReq('203.0.113.42', geoHeaders), {
        trustedEdgeOptions: {
          deployTopology: 'cloudflare_openresty_nginx',
          trustProxy: 2,
          trustedEdgeGeoEnabled: true,
        },
      })
      expect(ok.geo).toEqual({
        countryCode: 'SG',
        region: 'Central Singapore',
        city: 'Singapore',
        asn: 13335,
        asOrganization: 'Cloudflare Inc',
        geoSource: 'trusted_edge',
      })

      // Gate 1: wrong topology
      expect(
        extractRequestNetworkMetadata(mockReq('203.0.113.42', geoHeaders), {
          trustedEdgeOptions: { deployTopology: 'nginx', trustProxy: 2, trustedEdgeGeoEnabled: true },
        }).geo.geoSource,
      ).toBeNull()

      // Gate 2: wrong trustProxy
      expect(
        extractRequestNetworkMetadata(mockReq('203.0.113.42', geoHeaders), {
          trustedEdgeOptions: { deployTopology: 'cloudflare_openresty_nginx', trustProxy: 1, trustedEdgeGeoEnabled: true },
        }).geo.geoSource,
      ).toBeNull()

      // Gate 3: toggle off
      expect(
        extractRequestNetworkMetadata(mockReq('203.0.113.42', geoHeaders), {
          trustedEdgeOptions: { deployTopology: 'cloudflare_openresty_nginx', trustProxy: 2, trustedEdgeGeoEnabled: false },
        }).geo.geoSource,
      ).toBeNull()

      // Gate 4: private/loopback IP must never receive edge geo
      for (const nonPublicIp of ['127.0.0.1', '10.0.0.1', '192.168.1.5', '::1', 'fd00::1']) {
        const res = extractRequestNetworkMetadata(mockReq(nonPublicIp, geoHeaders), {
          trustedEdgeOptions: {
            deployTopology: 'cloudflare_openresty_nginx',
            trustProxy: 2,
            trustedEdgeGeoEnabled: true,
          },
        })
        expect(res.geo, nonPublicIp).toEqual(EMPTY_GEO_RESULT)
      }
    })

    it('rejects duplicate headers, sentinel country codes (XX/T1), and out-of-range ASNs', () => {
      const trustedOpts = {
        deployTopology: 'cloudflare_openresty_nginx' as const,
        trustProxy: 2,
        trustedEdgeGeoEnabled: true,
      }

      // Duplicate header array rejected
      const dup = extractRequestNetworkMetadata(
        mockReq('203.0.113.42', {
          'x-monexus-geo-country': ['SG', 'US'],
          'x-monexus-geo-asn': ['13335', '15169'],
        }),
        { trustedEdgeOptions: trustedOpts },
      )
      expect(dup.geo).toEqual(EMPTY_GEO_RESULT)

      // XX / T1 / lowercase / invalid country codes and boundary ASNs (0, 4294967296, non-numeric) rejected
      for (const badCountry of ['XX', 'T1', 'sg', '12', 'USA']) {
        const provider = new TrustedEdgeGeoProvider({ 'x-monexus-geo-country': badCountry }, trustedOpts)
        expect(provider.lookup('203.0.113.42'), badCountry).toBeNull()
      }
      for (const badAsn of ['0', '-1', '4294967296', '13335abc', '']) {
        const provider = new TrustedEdgeGeoProvider({ 'x-monexus-geo-asn': badAsn }, trustedOpts)
        expect(provider.lookup('203.0.113.42'), badAsn).toBeNull()
      }

      // Max valid 32-bit ASN (4294967295) accepted
      const maxAsn = extractRequestNetworkMetadata(
        mockReq('203.0.113.42', { 'x-monexus-geo-asn': '4294967295' }),
        { trustedEdgeOptions: trustedOpts },
      )
      expect(maxAsn.geo.asn).toBe(4294967295)
      expect(maxAsn.geo.geoSource).toBe('trusted_edge')
    })

    it('rejects duplicate geo headers that Node IncomingMessage merges into comma-joined strings via headersDistinct and rawHeaders', async () => {
      const { IncomingMessage } = await import('node:http')
      const { Socket } = await import('node:net')
      const trustedOpts = {
        deployTopology: 'cloudflare_openresty_nginx' as const,
        trustProxy: 2,
        trustedEdgeGeoEnabled: true,
      }

      // Simulate Node 22 IncomingMessage merging two X-Monexus-Geo-City headers into one string.
      const msg = new IncomingMessage(new Socket())
      ;(msg as unknown as { _addHeaderLines: (lines: string[], n: number) => void })._addHeaderLines(
        [
          'X-Monexus-Geo-Country', 'SG',
          'X-Monexus-Geo-City', 'Singapore',
          'X-Monexus-Geo-City', 'Tokyo',
          'User-Agent', 'Mozilla/5.0 Chrome/131.0',
        ],
        8,
      )
      // Confirm Node merged req.headers into a comma-joined string while headersDistinct preserved both.
      expect(msg.headers['x-monexus-geo-city']).toBe('Singapore, Tokyo')
      expect(msg.headersDistinct['x-monexus-geo-city']).toEqual(['Singapore', 'Tokyo'])

      const extractedFromIncoming = extractRequestNetworkMetadata(
        {
          ip: '203.0.113.42',
          headers: msg.headers,
          headersDistinct: msg.headersDistinct,
          rawHeaders: msg.rawHeaders,
        },
        { trustedEdgeOptions: trustedOpts },
      )
      expect(extractedFromIncoming.geo).toEqual(EMPTY_GEO_RESULT)

      // Also verify rawHeaders fallback when headersDistinct is absent (duplicate region / as-org).
      const extractedFromRawHeaders = extractRequestNetworkMetadata(
        {
          ip: '203.0.113.42',
          headers: {
            'x-monexus-geo-country': 'SG',
            'x-monexus-geo-as-org': 'Cloudflare, SpoofedNet',
          },
          rawHeaders: [
            'X-Monexus-Geo-Country', 'SG',
            'X-Monexus-Geo-AS-Org', 'Cloudflare',
            'X-Monexus-Geo-AS-Org', 'SpoofedNet',
          ],
        },
        { trustedEdgeOptions: trustedOpts },
      )
      expect(extractedFromRawHeaders.geo).toEqual(EMPTY_GEO_RESULT)
    })
  })
})
