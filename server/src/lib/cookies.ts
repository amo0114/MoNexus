import type { Response } from 'express'
import { config } from '../config/index.js'
import { unauthenticated } from './httpError.js'

export const refreshTokenCookieName = 'refreshToken'

function skipCookieLws(str: string, index: number, max: number): number {
  let i = index
  while (i < max) {
    const code = str.charCodeAt(i)
    if (code !== 0x20 /* space */ && code !== 0x09 /* tab */) return i
    i += 1
  }
  return max
}

function trimCookieLwsEnd(str: string, index: number, min: number): number {
  let i = index
  while (i > min) {
    const code = str.charCodeAt(i - 1)
    if (code !== 0x20 /* space */ && code !== 0x09 /* tab */) return i
    i -= 1
  }
  return min
}

function tryDecodeCookieValue(value: string): string {
  if (!value.includes('%')) return value
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/**
 * Matches `cookie-parser`'s `JSONCookies` string behavior (`j:"tok"` -> `"tok"`; falsy/invalid `j:`
 * keeps raw string), while intentionally returning `undefined` for non-string JSON payloads
 * (`j:{"a":1}`, `j:123`, `j:true`, `j:[]`) so auth controllers cleanly treat malformed non-string
 * cookies as missing (401 on refresh, no-op on logout) instead of passing objects into token hashing.
 */
function normalizeCookieParserStringValue(decoded: string): string | undefined {
  let value: unknown = decoded
  if (decoded.startsWith('j:')) {
    try {
      const parsed: unknown = JSON.parse(decoded.slice(2))
      if (parsed) {
        value = parsed
      }
    } catch {
      // keep raw decoded string, matching cookie-parser's JSONCookie/JSONCookies
    }
  }
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/**
 * Parse ONLY the unsigned `refreshToken` cookie directly from the raw `Cookie` header
 * with RFC 6265 / `cookie.parse` first-match semantics (optional double-quote unwrap,
 * safe percent-decoding fallback, zero regexes, zero object map allocation).
 *
 * Scoped strictly to auth refresh/logout/session-replacement routes so the Express app
 * does not mount global `cookie-parser` middleware over Bearer-authenticated API routes.
 */
export function readRefreshTokenCookie(req: { headers: { cookie?: string | string[] } }): string | undefined {
  const rawHeader = req.headers.cookie
  const header = Array.isArray(rawHeader) ? rawHeader.join('; ') : rawHeader
  if (typeof header !== 'string' || header.length < 2) return undefined

  const len = header.length
  let index = 0
  while (index < len) {
    const eqIdx = header.indexOf('=', index)
    if (eqIdx === -1) break

    let endIdx = header.indexOf(';', index)
    if (endIdx === -1) {
      endIdx = len
    } else if (eqIdx > endIdx) {
      index = header.lastIndexOf(';', eqIdx - 1) + 1
      continue
    }

    const keyStart = skipCookieLws(header, index, eqIdx)
    const keyEnd = trimCookieLwsEnd(header, eqIdx, keyStart)
    if (header.slice(keyStart, keyEnd) === refreshTokenCookieName) {
      let valStart = skipCookieLws(header, eqIdx + 1, endIdx)
      let valEnd = trimCookieLwsEnd(header, endIdx, valStart)
      if (
        valStart < valEnd
        && header.charCodeAt(valStart) === 0x22 /* " */
        && header.charCodeAt(valEnd - 1) === 0x22 /* " */
      ) {
        valStart += 1
        valEnd -= 1
      }
      const decoded = tryDecodeCookieValue(header.slice(valStart, valEnd))
      return normalizeCookieParserStringValue(decoded)
    }

    index = endIdx + 1
  }

  return undefined
}

const refreshTokenCookieOptions = {
  httpOnly: true,
  secure: config.cookieSecure,
  sameSite: 'lax' as const,
  path: '/api/auth',
}

export function setRefreshTokenCookie(
  res: Response,
  refreshToken: string,
  expiresAtOrMaxAgeMs: Date | number,
  now: Date = new Date(),
) {
  let maxAgeMs: number
  if (expiresAtOrMaxAgeMs instanceof Date) {
    const remainingMs = expiresAtOrMaxAgeMs.getTime() - now.getTime()
    if (remainingMs < 1_000) {
      throw unauthenticated('Refresh Token 已过期')
    }
    maxAgeMs = Math.floor(remainingMs / 1_000) * 1_000
  } else {
    maxAgeMs = expiresAtOrMaxAgeMs
  }

  res.cookie(refreshTokenCookieName, refreshToken, {
    ...refreshTokenCookieOptions,
    maxAge: maxAgeMs,
  })
}

export function clearRefreshTokenCookie(res: Response) {
  res.clearCookie(refreshTokenCookieName, {
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: 'lax',
    path: '/api/auth',
  })
}
