import { describe, expect, it } from 'vitest'
import cookieParser from 'cookie-parser'
import type { Request, Response } from 'express'
import { readRefreshTokenCookie, refreshTokenCookieName } from './cookies.js'

function parseWithLegacyCookieParser(cookieHeader: string | undefined): string | undefined {
  const req = { headers: cookieHeader === undefined ? {} : { cookie: cookieHeader } } as unknown as Request
  cookieParser()(req, {} as Response, () => {})
  const val = req.cookies?.[refreshTokenCookieName]
  return typeof val === 'string' && val.length > 0 ? val : undefined
}

describe('readRefreshTokenCookie', () => {
  it('returns undefined when Cookie header is missing, empty, or lacks refreshToken', () => {
    expect(readRefreshTokenCookie({ headers: {} })).toBeUndefined()
    expect(readRefreshTokenCookie({ headers: { cookie: '' } })).toBeUndefined()
    expect(readRefreshTokenCookie({ headers: { cookie: 'a=1; other=xyz' } })).toBeUndefined()
    expect(readRefreshTokenCookie({ headers: { cookie: `${refreshTokenCookieName}=` } })).toBeUndefined()
    expect(readRefreshTokenCookie({ headers: { cookie: `${refreshTokenCookieName}=""` } })).toBeUndefined()
  })

  it('matches legacy cookie-parser string semantics across ordinary, quoted, encoded, duplicate, and j: JSON cookies', () => {
    const cases: Array<[string | undefined, string | undefined]> = [
      [undefined, undefined],
      ['', undefined],
      [`${refreshTokenCookieName}=abc123`, 'abc123'],
      [`foo=bar; \t ${refreshTokenCookieName} = "tok-quoted" ; baz=1`, 'tok-quoted'],
      [`${refreshTokenCookieName}="`, undefined],
      [`${refreshTokenCookieName}="a"`, 'a'],
      [`${refreshTokenCookieName}=a"`, 'a"'],
      [`${refreshTokenCookieName}="a`, '"a'],
      [`a=1; ${refreshTokenCookieName}=tok%2B1%2F2`, 'tok+1/2'],
      [`${refreshTokenCookieName}=bad%E0%A4%A`, 'bad%E0%A4%A'],
      [`${refreshTokenCookieName}=first; ${refreshTokenCookieName}=second`, 'first'],
      [`${refreshTokenCookieName}=; ${refreshTokenCookieName}=second`, undefined],
      [`novalue; flag; ${refreshTokenCookieName}=valid-after-flag`, 'valid-after-flag'],
      [`a=1; ${refreshTokenCookieName}=foo=bar`, 'foo=bar'],
      [`my${refreshTokenCookieName}=wrong; ${refreshTokenCookieName}2=wrong`, undefined],
      // R1/R2 P2 parity: exact cookie-parser JSONCookies string behavior on j: prefix
      [`${refreshTokenCookieName}=j:"unwrapped-token"`, 'unwrapped-token'],
      [`${refreshTokenCookieName}=j:%22encoded-json-token%22`, 'encoded-json-token'],
      [`${refreshTokenCookieName}=j:""`, 'j:""'],
      [`${refreshTokenCookieName}=j:0`, 'j:0'],
      [`${refreshTokenCookieName}=j:false`, 'j:false'],
      [`${refreshTokenCookieName}=j:null`, 'j:null'],
      // Non-string truthy JSON payloads intentionally resolve to undefined (rejected cleanly as missing token)
      [`${refreshTokenCookieName}=j:true`, undefined],
      [`${refreshTokenCookieName}=j:[]`, undefined],
      [`${refreshTokenCookieName}=j:{"a":1}`, undefined],
      [`${refreshTokenCookieName}=j:123`, undefined],
      [`${refreshTokenCookieName}=j:not-json`, 'j:not-json'],
    ]

    for (const [header, expected] of cases) {
      const actual = readRefreshTokenCookie({ headers: header === undefined ? {} : { cookie: header } })
      const legacy = parseWithLegacyCookieParser(header)
      expect(actual, `header=${String(header)}`).toBe(expected)
      expect(actual, `parity with cookie-parser for header=${String(header)}`).toBe(legacy)
    }

    // Explicitly document the deliberate safety improvement over raw legacy req.cookies on non-string JSON cookies:
    // legacy cookie-parser produced non-string objects/numbers (`{ a: 1 }` / `123`), whereas readRefreshTokenCookie returns undefined.
    const rawLegacyObjReq = { headers: { cookie: `${refreshTokenCookieName}=j:{"a":1}` } } as unknown as Request
    cookieParser()(rawLegacyObjReq, {} as Response, () => {})
    expect(rawLegacyObjReq.cookies?.[refreshTokenCookieName]).toEqual({ a: 1 })
    expect(readRefreshTokenCookie({ headers: { cookie: `${refreshTokenCookieName}=j:{"a":1}` } })).toBeUndefined()

    expect(
      readRefreshTokenCookie({
        headers: { cookie: ['a=1', `${refreshTokenCookieName}=from-array`] },
      }),
    ).toBe('from-array')
  })
})
