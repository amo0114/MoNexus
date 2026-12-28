import { describe, expect, it } from 'vitest'
import { readRefreshTokenCookie, refreshTokenCookieName } from './cookies.js'

describe('readRefreshTokenCookie', () => {
  it('returns undefined when Cookie header is missing, empty, or lacks refreshToken', () => {
    expect(readRefreshTokenCookie({ headers: {} })).toBeUndefined()
    expect(readRefreshTokenCookie({ headers: { cookie: '' } })).toBeUndefined()
    expect(readRefreshTokenCookie({ headers: { cookie: 'a=1; other=xyz' } })).toBeUndefined()
    expect(readRefreshTokenCookie({ headers: { cookie: `${refreshTokenCookieName}=` } })).toBeUndefined()
    expect(readRefreshTokenCookie({ headers: { cookie: `${refreshTokenCookieName}=""` } })).toBeUndefined()
  })

  it('extracts refreshToken matching RFC 6265 / cookie.parse semantics (trimming, quotes, percent decoding, first-match)', () => {
    expect(
      readRefreshTokenCookie({ headers: { cookie: `${refreshTokenCookieName}=abc123` } }),
    ).toBe('abc123')

    expect(
      readRefreshTokenCookie({ headers: { cookie: `foo=bar; \t ${refreshTokenCookieName} = "tok-quoted" ; baz=1` } }),
    ).toBe('tok-quoted')

    expect(
      readRefreshTokenCookie({ headers: { cookie: `a=1; ${refreshTokenCookieName}=tok%2B1%2F2` } }),
    ).toBe('tok+1/2')

    // Malformed percent encoding falls back to raw value without throwing
    expect(
      readRefreshTokenCookie({ headers: { cookie: `${refreshTokenCookieName}=bad%E0%A4%A` } }),
    ).toBe('bad%E0%A4%A')

    // First occurrence wins even if a second duplicate exists
    expect(
      readRefreshTokenCookie({
        headers: { cookie: `${refreshTokenCookieName}=first; ${refreshTokenCookieName}=second` },
      }),
    ).toBe('first')

    // Empty first occurrence returns undefined (does NOT fall through to second duplicate)
    expect(
      readRefreshTokenCookie({
        headers: { cookie: `${refreshTokenCookieName}=; ${refreshTokenCookieName}=second` },
      }),
    ).toBeUndefined()

    // Handles malformed semicolon segments without '=' and array Cookie headers
    expect(
      readRefreshTokenCookie({
        headers: { cookie: `novalue; flag; ${refreshTokenCookieName}=valid-after-flag` },
      }),
    ).toBe('valid-after-flag')

    expect(
      readRefreshTokenCookie({
        headers: { cookie: ['a=1', `${refreshTokenCookieName}=from-array`] },
      }),
    ).toBe('from-array')
  })

  it('does not confuse prefix/suffix cookie names or interpret JSON cookies as objects', () => {
    expect(
      readRefreshTokenCookie({
        headers: { cookie: `my${refreshTokenCookieName}=wrong; ${refreshTokenCookieName}2=wrong` },
      }),
    ).toBeUndefined()

    expect(
      readRefreshTokenCookie({
        headers: { cookie: `${refreshTokenCookieName}=j:{"a":1}` },
      }),
    ).toBe('j:{"a":1}')
  })
})
