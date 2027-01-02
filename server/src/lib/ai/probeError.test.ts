import { describe, expect, it } from 'vitest'
import {
  classifyProbeError,
  extractUpstreamErrorFromBody,
  extractUpstreamErrorFromSdkError,
  MAX_UPSTREAM_ERROR_BYTES,
  MAX_UPSTREAM_SUMMARY_CHARS,
  readBoundedErrorBodyText,
  sanitizeAuditUpstreamCode,
  scrubProbeErrorText,
} from './probeError.js'
import { LlmError } from './provider.js'

const TEST_KEY = 'sk-probe-SECRET_KEY_VALUE_9876543210'

describe('probeError scrubbing & upstream parsing', () => {
  it('redacts exact, URL-encoded, partial/masked key echoes, headers, JWTs, URLs, and opaque tokens', () => {
    const raw = [
      `Incorrect API key provided: ${TEST_KEY}`,
      `masked=${TEST_KEY.slice(0, 10)}****3210`,
      `mid=prefix_SECRET_KEY_VALUE_suffix`,
      `encoded=${encodeURIComponent('sk-other+secret/value=123456')}`,
      `Authorization: Bearer my-bearer-secret-999999`,
      `x-api-key: raw-anthropic-secret-8888`,
      `https://admin:superpass@relay.example/v1/chat?api_key=leak12345&model=ok`,
      `jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c`,
      `opaque=abc123def456ghi789jkl012mno345pqr678`,
    ].join(' | ')

    const scrubbed = scrubProbeErrorText(raw, TEST_KEY, 2000)!
    expect(scrubbed).not.toContain(TEST_KEY)
    expect(scrubbed).not.toContain('SECRET_KEY')
    expect(scrubbed).not.toContain('sk-probe-')
    expect(scrubbed).not.toContain('my-bearer-secret')
    expect(scrubbed).not.toContain('raw-anthropic-secret')
    expect(scrubbed).not.toContain('superpass')
    expect(scrubbed).not.toContain('leak12345')
    expect(scrubbed).not.toContain('eyJhbGci')
    expect(scrubbed).not.toContain('abc123def456')
    expect(scrubbed).toContain('[REDACTED]')

    // Non-sk custom key partially masked with short 4-char prefix/suffix, adjacent assignment/punctuation,
    // spaced single-sided masks, fullwidth/Unicode masks, and fail-closed fallback (R4/R5 P0-01)
    const customKey = 'relay_custom_998877665544'
    const p4 = customKey.slice(0, 4)
    const s4 = customKey.slice(-4)
    for (const sample of [
      `Key rejected: ${customKey.slice(0, 6)}****${s4}`,
      `Invalid auth key=${p4}****${s4}.`,
      `Invalid auth: ${p4}••••${s4}.`,
      `Rejected (${p4}...${s4}), please check`,
      `key=${p4}****`,
      `ending ****${s4}.`,
      `key=${p4} ****.`,
      `key=•••• ${s4}.`,
      `key=${p4}＊＊＊＊${s4}.`,
      `key=${p4} ★★★★ ${s4}.`,
      `Rejected ${p4} • • • •`,
      `Rejected • • • • ${s4}`,
      `Rejected ${p4} * * * * ${s4}`,
    ]) {
      const scrubbedSample = scrubProbeErrorText(sample, customKey)!
      expect(scrubbedSample, sample).not.toContain(p4)
      expect(scrubbedSample, sample).not.toContain(s4)
      expect(scrubbedSample, sample).toContain('[REDACTED]')
    }
    // Fail-closed drop when an exotic format leaves both prefix4 and suffix4 unmasked
    expect(scrubProbeErrorText(`prefix is ${p4} and suffix is ${s4}`, customKey)).toBeNull()
    expect(scrubProbeErrorText(`rejected key ${p4}`, customKey)).toBeNull()

    // R6 P0-01: byte-by-byte %HH, double %25HH, mixed invalid %ZZ + %HH, Base64, Hex, and \uXXXX encodings MUST never leak
    const pctAllBytes = Array.from(customKey)
      .map((ch) => `%${ch.charCodeAt(0).toString(16).padStart(2, '0')}`)
      .join('')
    const pctDouble = pctAllBytes.replace(/%/g, '%25')
    const pctMixedInvalid = `%ZZ${pctAllBytes.slice(0, 18)}raw${pctAllBytes.slice(18)}`
    const keyB64 = Buffer.from(customKey, 'utf8').toString('base64')
    const keyHex = Buffer.from(customKey, 'utf8').toString('hex')
    const keyUnicode = Array.from(customKey)
      .map((ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`)
      .join('')
    const offsetB64 = Buffer.from(`Bearer ${customKey}`, 'utf8').toString('base64')
    for (const encodedSample of [
      `Auth failed for ${pctAllBytes}`,
      `Auth failed for ${pctDouble}`,
      `Auth failed for ${pctMixedInvalid}`,
      `Auth failed for ${keyB64}`,
      `Auth failed for ${keyHex}`,
      `Auth failed for ${keyUnicode}`,
      `Auth failed for ${offsetB64}`,
    ]) {
      const res = scrubProbeErrorText(encodedSample, customKey)
      if (res !== null) {
        expect(res, encodedSample).not.toContain(p4)
        expect(res, encodedSample).not.toContain(s4)
        expect(res, encodedSample).not.toContain(pctAllBytes)
        expect(res, encodedSample).not.toContain(keyB64)
        expect(res, encodedSample).not.toContain(keyHex)
      }
    }

    // R6 P0-02 & R14 P0-01: unrecognized valid JSON AND truncated (>16 KiB) / malformed JSON MUST NOT
    // fall back to plain text (prevents leaking nested header arrays like `debug.headers["X-Api-Key"]`),
    // and array-valued credential fields in plain text MUST also be redacted as defense-in-depth.
    expect(
      extractUpstreamErrorFromBody(
        JSON.stringify({ debug: { 'x-api-key': 'synth-gateway-secret-999', traceId: 't-1' } }),
        customKey,
      ),
    ).toBeUndefined()
    const oversizedJson = JSON.stringify({
      debug: { headers: { 'X-Api-Key': ['synth-array-gateway-token-888'] } },
      padding: 'x'.repeat(17_000),
    })
    const truncatedJson = oversizedJson.slice(0, MAX_UPSTREAM_ERROR_BYTES)
    expect(
      extractUpstreamErrorFromBody(truncatedJson, customKey, {
        contentType: 'application/json',
        truncated: true,
      }),
    ).toBeUndefined()
    expect(extractUpstreamErrorFromBody(truncatedJson, customKey)).toBeUndefined()
    const scrubbedArrayHeader = scrubProbeErrorText(
      'header echo "X-Api-Key": ["synth-array-gateway-token-888"] failed',
      customKey,
    )
    expect(scrubbedArrayHeader).not.toContain('synth-array-gateway-token-888')

    // R15 P0-01: serialized structured headers embedded inside `error.message` (header tuples,
    // name/value objects, escaped nested JSON, both raw and prose-prefixed) MUST NOT leak credentials.
    const structuredLeakMessages = [
      { msg: '{"headers":[["X-Api-Key","synth-tuple-val-111"]]}', secret: 'synth-tuple-val-111' },
      { msg: '{"headers":[{"name":"X-Api-Key","value":"synth-nv-val-222"}]}', secret: 'synth-nv-val-222' },
      { msg: '{"diagnostic":"{\\"X-Api-Key\\":\\"synth-nested-val-333\\"}"}', secret: 'synth-nested-val-333' },
      { msg: 'Request failed: {"headers":[["X-Api-Key","synth-prefixed-tuple-444"]]}', secret: 'synth-prefixed-tuple-444' },
      { msg: 'Request failed: {"headers":[{"hdr":"X-Api-Key","v":"synth-custom-field-555"}]}', secret: 'synth-custom-field-555' },
      { msg: 'Request failed: {"diagnostic":"{\\"X-Api-Key\\":\\"synth-prefixed-nested-666\\"}"}', secret: 'synth-prefixed-nested-666' },
    ]
    for (const tc of structuredLeakMessages) {
      const parsed = extractUpstreamErrorFromBody(
        JSON.stringify({ error: { message: tc.msg } }),
        customKey,
      )
      const classified = classifyProbeError(new LlmError('bad_request', 400, undefined, parsed), { apiKey: customKey })
      expect(classified.upstreamSummary, tc.msg).toBeNull()
      expect(JSON.stringify(classified), tc.msg).not.toContain(tc.secret)
    }

    // R16/R17 P0-01: non-standard Authorization schemes, multi-item/inline Cookie & Set-Cookie headers
    // (including `]` / `|` delimiters), `X-Auth`, unquoted `token=`, bracketed header maps, custom
    // space-separated Authorization schemes, quoted-key unquoted values, and percent-encoded headers
    // MUST NEVER leak credentials (either cleanly redacted or discarded fail-closed).
    const r16r17HeaderLeaks = [
      { msg: 'Authorization: ApiKey synth-r16-apikey-val-111', secret: 'synth-r16-apikey-val-111' },
      { msg: 'Authorization: AWS4-HMAC-SHA256 Credential=synth-aws-222/2026, Signature=synth-sig-333', secret: 'synth-sig-333' },
      { msg: 'Cookie: locale=zh; session=synth-r16-cookie-val-444; theme=dark', secret: 'synth-r16-cookie-val-444' },
      { msg: 'Set-Cookie: sid=synth-r16-setcookie-555; Path=/; HttpOnly', secret: 'synth-r16-setcookie-555' },
      { msg: 'gateway rejected Cookie: prefs=[en]; session=synth-r17-bracket-666', secret: 'synth-r17-bracket-666' },
      { msg: 'gateway rejected Cookie: locale=zh|CN; session=synth-r17-pipe-777', secret: 'synth-r17-pipe-777' },
      { msg: 'X-Auth: synth-r17-xauth-888', secret: 'synth-r17-xauth-888' },
      { msg: 'invalid request: token=synth-r17-token-999', secret: 'synth-r17-token-999' },
      { msg: 'gateway rejected "Cookie": prefs=[en]; foo=synth-r17-qcookie-101', secret: 'synth-r17-qcookie-101' },
      { msg: 'headers[Cookie]=prefs=[en]; foo=synth-r17-map-102', secret: 'synth-r17-map-102' },
      { msg: 'Authorization GatewayScheme synth-r17-scheme-103', secret: 'synth-r17-scheme-103' },
      { msg: 'rejected token "synth-r17-qtok-104"', secret: 'synth-r17-qtok-104' },
      { msg: 'gateway rejected X-Gateway-Token: synth-r17-xgw-105', secret: 'synth-r17-xgw-105' },
      { msg: 'gateway rejected my_token=synth-r17-mytok-106', secret: 'synth-r17-mytok-106' },
      { msg: 'gateway rejected Cookie: [REDACTED]; foo=synth-r17-fake-107', secret: 'synth-r17-fake-107' },
      { msg: 'Cookie%3A%20prefs%3D%5Ben%5D%3B%20session%3Dsynth-r17-pct-108', secret: 'synth-r17-pct-108' },
    ]
    for (const tc of r16r17HeaderLeaks) {
      const scrubbed = scrubProbeErrorText(tc.msg, customKey)
      if (scrubbed !== null) {
        expect(scrubbed, tc.msg).not.toContain(tc.secret)
        expect(scrubbed, tc.msg).toContain('[REDACTED]')
      }
    }
    // Prose mentioning Authorization / Cookie without header assignment AND LLM token-count params stay intact
    expect(scrubProbeErrorText('Authorization failed for account', customKey)).toBe('Authorization failed for account')
    expect(scrubProbeErrorText('Missing Cookie header', customKey)).toBe('Missing Cookie header')
    expect(scrubProbeErrorText('body.max_tokens: Input should be <= 4096', customKey)).toBe(
      'body.max_tokens: Input should be <= 4096',
    )
    expect(scrubProbeErrorText('invalid param max_tokens=8192', customKey)).toBe('invalid param max_tokens=8192')
    expect(
      extractUpstreamErrorFromSdkError(
        {
          status: 400,
          error: { debug: { 'x-api-key': 'synth-gateway-secret-999' } },
          message: '400 {"debug":{"x-api-key":"synth-gateway-secret-999"}}',
        },
        customKey,
      ),
    ).toBeUndefined()
    const quotedRedacted = scrubProbeErrorText(
      'upstream debug {"x-api-key": "synth-gateway-secret-999", "secret": "inner-sec-777"}',
      customKey,
    )!
    expect(quotedRedacted).not.toContain('synth-gateway-secret-999')
    expect(quotedRedacted).not.toContain('inner-sec-777')
    expect(quotedRedacted).toContain('[REDACTED]')

    // R1/R2 P0 regression: 6-, 7-, and 8-char middle fragments at both odd & even offsets in error.code & error.message
    const synthKey = 'alphaBetaGammaDeltaEpsilon99'
    const fragments = [
      synthKey.slice(5, 11), // 6 chars, odd offset: 'BetaGa'
      synthKey.slice(6, 12), // 6 chars, even offset: 'etaGam'
      synthKey.slice(5, 12), // 7 chars, odd offset: 'BetaGam'
      synthKey.slice(6, 13), // 7 chars, even offset: 'etaGamm'
      synthKey.slice(7, 15), // 8 chars, odd offset: 'taGammaD'
      synthKey.slice(6, 14), // 8 chars, even offset: 'etaGamma'
    ]
    for (const frag of fragments) {
      const parsed = extractUpstreamErrorFromBody(
        JSON.stringify({
          error: {
            code: `err_${frag}`,
            message: `upstream rejected fragment ${frag} at gateway`,
          },
        }),
        synthKey,
      )
      expect(parsed?.code, `frag=${frag}`).toBeNull()
      expect(parsed?.summary, `frag=${frag}`).toBe('upstream rejected fragment [REDACTED] at gateway')
      expect(JSON.stringify(parsed), `frag=${frag}`).not.toContain(frag)

      const classified = classifyProbeError(
        new LlmError('bad_request', 400, undefined, {
          code: `err_${frag}`,
          type: null,
          param: null,
          summary: `echo ${frag}`,
        }),
        { apiKey: synthKey },
      )
      expect(classified.upstreamCode, `frag=${frag}`).toBeNull()
      expect(classified.upstreamSummary, `frag=${frag}`).toBe('echo [REDACTED]')
      expect(JSON.stringify(classified), `frag=${frag}`).not.toContain(frag)
    }

    // Closed allowlist for StructuredProbeError.upstreamCode rejects even short custom codes
    const customCodeClassified = classifyProbeError(
      new LlmError('bad_request', 400, undefined, {
        code: 'err_a9f3',
        type: null,
        param: null,
        summary: 'custom error',
      }),
      { apiKey: synthKey },
    )
    expect(customCodeClassified.upstreamCode).toBeNull()

    // AdminLog upstreamCode closed allowlist rejects arbitrary custom codes
    expect(sanitizeAuditUpstreamCode('insufficient_quota')).toBe('insufficient_quota')
    expect(sanitizeAuditUpstreamCode('INVALID_API_KEY')).toBe('invalid_api_key')
    expect(sanitizeAuditUpstreamCode('custom_tenant_code_123')).toBeNull()
    expect(sanitizeAuditUpstreamCode(fragments[0])).toBeNull()
  })

  it('redacts compound credential names before case folding or masking known key fragments', () => {
    const marker = 'synth-r18-value'
    for (const name of [
      'accessToken', 'refreshToken', 'authToken', 'clientSecret', 'apiSecret', 'secretKey',
      'apiKey', 'idToken', 'sessionToken', 'sessionId', 'csrfToken', 'xsrfToken', 'privateKey',
      'signingKey', 'masterKey', 'subscriptionKey', 'bearerToken', 'securityToken', 'webhookSecret',
      'encryptionKey', 'appSecret', 'serviceKey', 'authCookie', 'sessionCookie', 'xAuthToken',
      'xApiKey', 'proxyAuthorization', 'setCookie', 'accessKey', 'apiToken', 'privateToken', 'xAuth',
      'tenantPassword', 'dbPasswd', 'clientPassphrase', 'customCredentials', 'gatewaySession',
      'customCredential', 'clientAuth', 'serviceAuthorization', 'APIKey', 'maxTokensSecret',
    ]) {
      for (const field of new Set([name, name.toLowerCase()])) {
        for (const msg of [
          field + '=' + marker, 'https://example.test/path?' + field + '=' + marker,
          'gateway#' + field + '=' + marker, 'body.' + field + ': "' + marker + '"',
          'echo "' + field + '": ["' + marker + '"]', 'request[' + field + ']=' + marker,
        ]) {
          expect(scrubProbeErrorText(msg) ?? '', msg).not.toContain(marker)
          expect(scrubProbeErrorText(msg, TEST_KEY) ?? '', msg).not.toContain(marker)
        }
      }
    }
    expect(scrubProbeErrorText('accessToken=' + marker)).toBe('accessToken=[REDACTED]')
    expect(scrubProbeErrorText('?maxTokens=4096&accessToken=' + marker)).toBe('?maxTokens=4096&accessToken=[REDACTED]')
  })

  it('keeps token counts and ordinary words intact across naming conventions', () => {
    for (const name of [
      'max_tokens', 'max_completion_tokens', 'max_output_tokens', 'max_input_tokens', 'prompt_tokens',
      'completion_tokens', 'input_tokens', 'output_tokens', 'total_tokens', 'context_tokens', 'cached_tokens',
      'reasoning_tokens', 'num_tokens', 'token_limit', 'token_count', 'token_budget', 'token_usage', 'token_size',
      'monkey', 'turkey', 'donkey', 'keyboard', 'keyword', 'author', 'authority', 'tokenizer', 'tokens',
    ]) {
      for (const field of [name, name.replaceAll('_', '-'), name.replaceAll('_', ''),
        name.replace(/_(.)/g, (_, c: string) => c.toUpperCase())]) {
        const msg = 'invalid param body.' + field + '=8192'
        expect(scrubProbeErrorText(msg), msg).toBe(msg)
      }
    }
  })

  it('fails closed on encoded, escaped, multiline and structured compound credentials', () => {
    for (const msg of [
      '?accessToken[]=sentinel', '?accessToken%5B0%5D=sentinel', 'oauth[clientSecret]=sentinel',
      'body.accessToken.value=sentinel', '?accessToken=Bearer sentinel', '?accessToken=abc\nsentinel',
      'authorization%20sentinel', 'cookie%20foo%3Dsentinel',
      'redirect ?access%2554oken%253Dsentinel', 'auth%5Cu0054oken%3Dsentinel',
      'client\\u0053ecret\\x3dsentinel', 'refresh%\u200b54oken%3Dsentinel',
      'rejected "accessToken=sentinel"', 'accessToken=first\n sentinel',
      'accessToken=\nsentinel', 'clientSecret: "first\nsentinel"',
      'request failed {"field":"customCredential","data":"sentinel"}',
      'echo [[\\"clientSecret\\",\\"sentinel\\"]]', 'echo %5B%22accessToken%22%2C%22sentinel%22%5D',
      'Cookie: prefs=1;\r\n custom=sentinel', 'SetCookie foo=sentinel; Path=/',
      'proxyAuthorization Digest sentinel', 'Authorization sentinel', 'Authorization: Bearer\nsentinel',
      'Authorization AWS4-HMAC-SHA256 Credential=sentinel', 'Cookie%3A%20foo%3Dsentinel',
    ]) {
      for (const body of [msg, JSON.stringify(msg), JSON.stringify({ error: { message: msg } })]) {
        const parsed = extractUpstreamErrorFromBody(body, TEST_KEY)
        expect(JSON.stringify(parsed ?? {}), msg).not.toContain('sentinel')
        const result = classifyProbeError(new LlmError('bad_request', 400, undefined, parsed), { apiKey: TEST_KEY })
        expect(JSON.stringify(result), msg).not.toContain('sentinel')
      }
    }
  })

  it('scrubs colonless credentials and encoded scheme separators and rejects residual canonical values', () => {
    const marker = 'synth-r23-independent'
    for (const name of [
      'x-api-key', 'X-Auth', 'X-Auth-Token', 'XAuthCustom', 'api-key', 'api_key', 'apikey', 'API key',
      'access_token', 'refresh_token', 'auth_token', 'session_token', 'id_token', 'secret_key',
      'client_secret', 'api_secret', 'subscription_key', 'accessToken', 'clientSecret',
      'Bearer', 'Basic', 'Digest', 'ApiKey', 'OAuth', 'AWS4-HMAC-SHA256',
    ]) {
      for (const sep of [' ', '%20', '+', '\\u0020', '\\x20', '%09', '\n']) {
        const raw = 'Invalid ' + name + sep + marker
        const expected = 'Invalid ' + name + ' [REDACTED]'
        expect(scrubProbeErrorText(raw), raw).toBe(expected)
        expect(scrubProbeErrorText(expected), raw).toBe(expected)
      }
    }
    for (const raw of [
      'Invalid x-api-key: ' + marker, 'Invalid request: Bearer ' + marker,
      'Invalid x-api-key provided: ' + marker, 'Invalid x-api-key header: ' + marker,
      'Invalid x-api-key value: ' + marker, 'Invalid Bearer token ' + marker,
      'Invalid request: Bearer%20' + marker, 'Authorization Basic ' + marker,
      'Authorization%20GatewayScheme%20' + marker, 'Digest realm="public", response="' + marker + '"',
      'x-auth-token "' + marker + ' with spaces"', 'Bearer [REDACTED] ' + marker,
    ]) {
      expect(scrubProbeErrorText(raw), raw).toContain('[REDACTED]')
      expect(scrubProbeErrorText(raw), raw).not.toContain(marker)
    }
    for (const encodedName of ['%42earer', 'x%2Dapi%2Dkey', 'Auth\\u006frization', 'B%2565arer']) {
      expect(scrubProbeErrorText(encodedName + '%2520' + marker), encodedName).toBeNull()
    }
    for (const prose of [
      'invalid x-api-key', 'API key is valid. Unsupported parameter: max_tokens',
      'API key revoked', 'API key does not have access to model gpt-x', 'Missing Cookie header',
      'Authorization failed for account', 'Bearer header is invalid', 'Invalid x-api-key provided',
    ]) expect(scrubProbeErrorText(prose)).toBe(prose)
  })

  it('follows credential labels through the value and fails closed on decoded residuals', () => {
    const marker = 'synth-r24-independent'
    for (const prefix of [
      'Invalid x-api-key value', 'Invalid x-api-key header', 'Invalid x-api-key header value:',
      'Invalid API key provided is', 'Invalid request: Bearer token is',
      'Authorization header value was given', 'Cookie header string supplied as',
      'Set-Cookie header values =', 'client_secret field received =>', 'X-Auth-Token parameter sent is',
    ]) {
      const expected = prefix + ' [REDACTED]'
      expect(scrubProbeErrorText(prefix + ' ' + marker), prefix).toBe(expected)
      expect(scrubProbeErrorText(expected), prefix).toBe(expected)
    }
    for (const name of [
      'x-api-key', 'X-Auth', 'api key', 'api_key', 'apikey', 'Bearer', 'Authorization', 'Cookie',
      'Set-Cookie', 'access_token', 'refresh_token', 'auth_token', 'session_token', 'id_token',
      'secret_key', 'client_secret', 'api_secret',
    ]) {
      for (const labels of ['header value:', 'string provided is', 'field supplied as', 'param was sent as',
        'values received were', 'key of', 'header value provided was given as', 'header value from', 'is user']) {
        for (const sep of [' ', '%20', '\\u0020', '+', '\n']) {
          const raw = [name, labels, marker].join(sep)
          expect(scrubProbeErrorText(raw) ?? '', raw).not.toContain(marker)
        }
      }
    }
    for (const name of ['x%2Dapi%2Dkey', '%2542earer', 'Authoriz\\u0061tion']) {
      for (const chain of ['%20header%20value%3A%20', '\\u0020token\\u0020is\\u0020', '%2520provided%2520is%2520']) {
        expect(scrubProbeErrorText(name + chain + marker), name + chain).toBeNull()
      }
    }
    for (const message of [
      'Invalid token value in Authorization header', 'Invalid token format in Authorization header',
      'Invalid token supplied in Authorization header', 'X-API-Key header unexpectedly empty',
      'Authorization header present. Invalid max_tokens', 'Bearer token is invalid',
    ]) expect(scrubProbeErrorText(message), message).toBe(message)
  })

  it('checks URL userinfo through nested query, percent and slash escape layers', () => {
    const marker = 'synth-r28-url'
    const url = 'https://demo:' + marker + '@proxy.example.test/v1'
    const encoded = encodeURIComponent(url)
    const escaped = url.replaceAll('/', '\\/')
    const unicode = url.replaceAll('/', '\\u002f')
    for (const value of [
      url, encoded, 'https://service.example.test/api?redirect=' + encoded,
      escaped, unicode, encodeURIComponent(unicode), encodeURIComponent(escaped),
      encodeURIComponent(encoded), encodeURIComponent(encodeURIComponent(encoded)),
      encoded.replaceAll('%40', '%2540'), url.replaceAll('@', '\\u0040'),
      url.replace('https:', ''), url.replace('https://', ''), url.replace('demo:', 'demo:part@'),
      url.replace('demo:', 'demo:%2F%20').replaceAll('@', '%40'),
      url.replaceAll('/', '&sol;').replaceAll('@', '&commat;'),
      'https://demo:' + marker + 'x'.repeat(4096) + '@proxy.example.test',
    ]) {
      const message = 'Invalid request to ' + value
      const upstream = extractUpstreamErrorFromBody(JSON.stringify({ error: { message } }))
      const sdk = extractUpstreamErrorFromSdkError({ error: { message } })
      for (const result of [scrubProbeErrorText(message), upstream, sdk]) {
        expect(JSON.stringify(result ?? null), value).not.toContain(marker)
      }
    }
    expect(scrubProbeErrorText(url)).toBe('https://[REDACTED]@proxy.example.test/v1')
    expect(scrubProbeErrorText(encoded)).toBeNull()
    for (const clean of ['https://proxy.example.test/v1', encodeURIComponent('https://proxy.example.test/v1'),
      'model seed@latest not found']) expect(scrubProbeErrorText(clean)).toBe(clean)
  })

  it('redacts short bare and multi-word credentials while preserving closed token diagnostics', () => {
    const marker = 'synth-r28-token'
    for (const name of ['token', 'access token', 'auth token', 'session token', 'refresh token', 'id token',
      'api token', 'oauth token', 'client secret', 'secret key', 'private key', 'signing key']) {
      for (const sep of [' ', '+', '%20', '%2520', '\\u0020', '\n']) {
        const message = 'Invalid ' + name.replaceAll(' ', sep) + sep + marker
        const upstream = extractUpstreamErrorFromBody(JSON.stringify({ error: { message } }))
        expect(JSON.stringify(upstream ?? null), message).not.toContain(marker)
        expect(scrubProbeErrorText(message) ?? '', message).not.toContain(marker)
      }
    }
    for (const message of [
      ...['Invalid', 'Expired', 'Revoked', 'Unknown', 'Missing'].map((status) => status + ' token ' + marker),
      ...['has expired', 'is invalid', 'is revoked'].map((status) => 'Token ' + marker + ' ' + status),
    ]) {
      const upstream = extractUpstreamErrorFromBody(JSON.stringify({ error: { type: 'invalid_request_error', message } }))
      expect(JSON.stringify(upstream), message).not.toContain(marker)
      expect(classifyProbeError(new LlmError('bad_request', 400, undefined, upstream)).code, message).toBe('unauthorized')
    }
    for (const prose of [
      'token count', 'token limit', 'token range', 'token value', 'Token limit exceeded',
      'Invalid token value for max_tokens: expected a positive integer',
      'Invalid token value in Authorization header', 'maximum context length is 4096 tokens',
    ]) expect(scrubProbeErrorText(prose), prose).toBe(prose)
  })

  it('keeps complete credential diagnostics and recovers only closed signals when the display is unsafe', () => {
    const marker = 'synth-r25-independent'
    const classify = (message: string, expected: string, summary?: string | null) => {
      for (const raw of [
        message, JSON.stringify(message), JSON.stringify({ error: { type: 'invalid_request_error', message } }),
        JSON.stringify({ detail: message }),
      ]) {
        const parsed = extractUpstreamErrorFromBody(raw)
        expect(JSON.stringify(parsed ?? {}), raw).not.toContain(marker)
        const result = classifyProbeError(new LlmError('bad_request', 400, undefined, parsed))
        expect(result.code, raw).toBe(expected)
        expect(JSON.stringify(result), raw).not.toContain(marker)
        if (summary !== undefined) expect(result.upstreamSummary, raw).toBe(summary)
      }
    }
    for (const [message, code] of [
      ['API key is invalid or expired', 'unauthorized'],
      ['API key is not valid for this project', 'unauthorized'],
      ['Your API key has insufficient quota', 'insufficient_balance'],
      ['Your API key has exceeded its quota', 'insufficient_balance'],
      ['Your API key has exhausted its quota', 'insufficient_balance'],
      ['API key has no available credits', 'insufficient_balance'],
      ['Your API key has insufficient credits.', 'insufficient_balance'],
      ['API key is expired or revoked for your account', 'unauthorized'],
    ]) {
      classify(message, code, message)
      classify(message.replace(/[.]$/, '') + ' ' + marker, code)
    }
    for (const [diagnosis, code] of [
      ['Authentication failed', 'unauthorized'], ['Insufficient quota', 'insufficient_balance'],
      ['Model not found', 'model_unavailable'], ['Unsupported parameter: max_tokens', 'invalid_parameters'],
      ['Rate limit exceeded', 'rate_limited'],
    ]) {
      classify('API key: ' + marker + '. ' + diagnosis, code, 'API key: [REDACTED]')
      classify('access%54oken%3D' + marker + '. ' + diagnosis, code, null)
    }
    for (const token of ['opaqueenglishword', 'opaque-123', 'opaque_4.5', 'invalid-99', 'quota123']) {
      for (const prefix of ['API key is ', 'API key is invalid or ', 'API key is not valid for this ', 'Your API key has insufficient ']) {
        expect(scrubProbeErrorText(prefix + token) ?? '').not.toContain(token)
      }
    }
  })

  it('classifies complete quota diagnostics while protecting tails and explicit protocol codes', () => {
    const classify = (message: string, code?: string) => {
      const upstream = extractUpstreamErrorFromBody(JSON.stringify({
        error: { type: 'invalid_request_error', message, code },
      }))
      return classifyProbeError(new LlmError('bad_request', 400, undefined, upstream))
    }
    for (const phrase of [
      'depleted their funds', 'reached this monthly quota', 'used up that balance',
      'consumed your credits', 'exceeded the billing limit', 'exhausted its credit',
      'no remaining funds', 'no more credits', 'no free quota', 'no credits', 'no active balance',
      'no sufficient funds', 'no left credit', 'not enough available quota', 'insufficient remaining balance',
    ]) {
      const message = 'Your API key has ' + phrase + '.'
      expect(classify(message), message).toMatchObject({
        code: 'insufficient_balance', category: 'balance', upstreamSummary: message,
      })
      const unsafe = classify(message + ' synth-r26-tail')
      expect(unsafe.code).toBe('insufficient_balance')
      expect(JSON.stringify(unsafe)).not.toContain('synth-r26-tail')
      expect(classify(message, 'invalid_parameters').code).toBe('invalid_parameters')
      expect(classify(message, 'invalid_api_key').code).toBe('unauthorized')
    }
  })

  it('scopes balance negation to each diagnosis before and after credential redaction', () => {
    const classify = (message: string, code?: string) => {
      const upstream = extractUpstreamErrorFromBody(JSON.stringify({
        error: { type: 'invalid_request_error', message, code },
      }))
      return classifyProbeError(new LlmError('bad_request', 400, undefined, upstream))
    }
    for (const message of [
      'The error is not due to insufficient balance. Unsupported parameter: max_tokens',
      'Invalid parameter: temperature. This is not caused by insufficient credits.',
      'Invalid parameter: temperature，并非余额不足。',
      'Invalid parameter: temperature，与余额不足无关。',
      'Invalid parameter: temperature，不是因为额度不足。',
      'Invalid parameter: temperature，并非因为账户余额不足。',
      'Invalid parameter: temperature，配额未超出，额度并未耗尽。',
      'Invalid parameter: temperature. Not because of insufficient quota.',
      'Invalid parameter: temperature. Unrelated to insufficient credits.',
      'Invalid parameter: temperature. This is not related to the insufficient balance.',
      'Invalid parameter: temperature. Insufficient balance is not the cause.',
      'Invalid parameter: temperature. Insufficient credits are not the cause.',
      'Invalid parameter: temperature. Insufficient balance is not the issue.',
      'Invalid parameter: temperature. Insufficient funds were not the reason.',
      'Invalid parameter: temperature. Insufficient quota was not the root cause.',
      "Invalid parameter: temperature. Insufficient credits aren't the problem.",
      'Invalid parameter: temperature. Not enough credits are unrelated.',
      'Invalid parameter: temperature. Insufficient creditscore.',
      'Invalid parameter: temperature. Insufficient balancesheet.',
      'API key: synth-r29-hidden. Insufficient credits are not the cause. Invalid parameter: temperature.',
      'Your API key has not exceeded its quota. Unsupported parameter: max_tokens',
      'You have not exhausted your credits. Invalid parameter: temperature',
      "Your API key hasn't reached its quota, but max_tokens is invalid",
      "You haven't used up your funds. Invalid parameter: temperature",
      "You didn't exceed your quota. Unsupported parameter: max_tokens",
      'You’ve never depleted your balance; Unsupported parameter: max_tokens',
      'You haven’t yet consumed your credits. Invalid parameter: temperature',
      'Not insufficient quota. Unsupported parameter: max_tokens',
      'You are not out of credit. Unsupported parameter: max_tokens',
      'Balance is not low. Invalid parameter: temperature',
      'Quota has not been exhausted; invalid parameter: temperature',
      'This is not a billing issue. Invalid parameter: temperature',
      'No payment required. Invalid parameter: temperature',
    ]) {
      expect(classify(message), message).toMatchObject({ code: 'invalid_parameters', category: 'parameters' })
      expect(classify(message, 'insufficient_quota').code, message).toBe('insufficient_balance')
    }
    for (const message of [
      'Not due to insufficient funds, but your balance is too low.',
      'Insufficient credits are not the issue, but your balance is too low.',
      'Insufficient balance is not the problem, however you have no credits.',
      "Insufficient credits are not the issuer's responsibility.",
      '并非参数错误，但余额不足。',
      '并非余额不足，但额度已用尽。',
      'You have not exhausted your credits, but your balance is too low',
      'Your API key has not exceeded its quota. Insufficient funds',
      'Your API key has not exceeded its quota and has no available credits',
      'Not enough credits. Unsupported parameter: max_tokens',
      'Your balance is not enough. Unsupported parameter: max_tokens',
      'Not authorized to use model; payment required',
      'You do not have enough credits. Unsupported parameter: max_tokens',
    ]) {
      expect(classify(message), message).toMatchObject({ code: 'insufficient_balance', category: 'balance' })
      expect(classify(message, 'invalid_parameters').code, message).toBe('invalid_parameters')
    }
  })

  it.each([
    'Invalid token count: must be between 1 and 4096',
    'Invalid token range for max_tokens: must be between 1 and 4096',
    'Invalid token count for max_tokens. Please reduce your request length.',
    'Invalid token count for max_output_tokens: should be between 0 and 8192.',
    'Invalid token range: expected between 1 and 256. Please reduce your request length.',
  ])('preserves closed token quantity diagnostics: %s', (message) => {
    for (const param of [undefined, 'max_tokens']) {
      const error = { type: 'invalid_request_error', message, param }
      for (const upstream of [
        extractUpstreamErrorFromBody(JSON.stringify({ error })),
        extractUpstreamErrorFromSdkError({ error }),
      ]) {
        expect(classifyProbeError(new LlmError('bad_request', 400, undefined, upstream))).toMatchObject({
          code: 'invalid_parameters', category: 'parameters', upstreamSummary: message,
        })
      }
    }
    const marker = 'synth-r29-tail'
    for (const unsafe of [message + ' ' + marker, message + ' [' + marker + ']', message + ' token ' + marker]) {
      expect(scrubProbeErrorText(unsafe) ?? '').not.toContain(marker)
    }
  })

  it('separates token quantities from authentication failures in HTTP 400 diagnostics', () => {
    const classify = (message: string, param?: string, code?: string, status = 400) => {
      const upstream = extractUpstreamErrorFromBody(JSON.stringify({
        error: { type: 'invalid_request_error', message, param, code },
      }))
      return classifyProbeError(new LlmError('bad_request', status, undefined, upstream))
    }
    for (const message of [
      'Invalid token count for max_tokens', 'Invalid token length', 'Token limit exceeded',
      'Invalid tokens', 'Missing token budget', 'Invalid token parameters', 'Invalid token size',
      'Invalid token range for max_tokens: expected 1 to 4096',
      'Invalid token value for max_tokens: expected a positive integer',
      'Invalid token setting: expected 1 to 4096', 'Invalid token setting for maxTokens',
      'Invalid token threshold', 'Invalid token allocation', 'Invalid token bounds',
    ]) {
      for (const param of [undefined, 'max_tokens', 'body.max_tokens', 'maxTokens', 'max_completion_tokens',
        'max_output_tokens', 'max_input_tokens', 'tokenBudget']) {
        expect(classify(message, param), message).toMatchObject({ code: 'invalid_parameters', category: 'parameters' })
      }
    }
    for (const param of ['body.max_tokens', 'maxTokens', 'prompt_tokens', 'completion_tokens',
      'total_tokens', 'context_tokens', 'num_tokens', 'max_input_tokens']) {
      expect(classify('Invalid token setting supplied by caller', param).code).toBe('invalid_parameters')
    }
    for (const message of ['Invalid token', 'Invalid access token', 'Token expired', 'Invalid API key',
      'Invalid refresh token', 'Invalid session token', 'Invalid auth token', 'Invalid ID token',
      'Invalid API key for max_tokens: expected a positive integer']) {
      expect(classify(message, 'max_tokens'), message).toMatchObject({ code: 'unauthorized', category: 'auth' })
    }
    for (const message of [
      'Invalid token value in Authorization header', 'Missing token value in Authorization header',
      'Invalid token signature', 'Token signature verification failed', 'Malformed X-Api-Key header',
      'Invalid token format in Authorization header', 'Invalid token supplied in Authorization header',
      'Invalid token in HTTP Authorization header', 'Bad token passed via Proxy-Authorization',
      'Wrong encoding provided in the WWW-Authenticate challenge', 'X-API-Key header unexpectedly empty',
      'Access token presented by the upstream request was denied', 'Unsupported format for Bearer token',
      'Error while checking the client credentials', 'Invalid token count for max_tokens with this API key',
      'Expired token value in Authorization header', 'Revoked token value in Authorization header',
      'Malformed token value in Authorization header', 'Rejected Bearer token', 'Cookie header is invalid',
      'Authentication failed', 'Authorization header missing', 'Missing credentials',
      'Authentication error', 'Bearer header is invalid', 'Failed to verify token signature',
      '无效的密钥', '身份验证失败',
    ]) {
      for (const param of [undefined, 'max_tokens']) {
        expect(classify(message, param), message).toMatchObject({ code: 'unauthorized', category: 'auth' })
      }
      expect(classify(message, 'max_tokens', 'invalid_parameters').code).toBe('invalid_parameters')
    }
    for (const message of [
      'Authentication succeeded. Invalid max_tokens: must be a positive integer',
      'API key is valid. Unsupported parameter: max_tokens',
      'Auth passed; invalid max_tokens', 'Valid API key, unsupported parameter: max_tokens',
      'Credentials are valid! Invalid token count', 'Authentication succeeded\nInvalid max_tokens',
      'Token is valid. Invalid max_tokens', 'Authorization header present. Invalid max_tokens',
    ]) {
      expect(classify(message, 'max_tokens'), message).toMatchObject({ code: 'invalid_parameters', category: 'parameters' })
    }
    for (const success of ['Authentication succeeded', 'API key is valid', 'Credentials are valid']) {
      for (const conjunction of [', but', ', however,', ' yet', ' though', ' although', ' while', ' whereas', ' except', ', and']) {
        const message = success + conjunction + ' max_tokens is not valid'
        expect(classify(message, 'max_tokens'), message).toMatchObject({ code: 'invalid_parameters', category: 'parameters' })
      }
    }
    for (const message of [
      'Invalid x-api-key: synth-r23-independent', 'Invalid x-api-key synth-r23-independent',
      'Missing x-api-key: synth-r23-independent', 'Expired api_key: synth-r23-independent',
      'Incorrect API key provided: synth-r23-independent', 'API key is not valid',
      'Authentication succeeded. Invalid x-api-key: synth-r23-independent',
      'API key is not valid, and max_tokens is invalid', 'Authentication did not succeed',
      'Authentication never succeeded', 'API key is not authorized', 'Token is not authenticated', 'API key was never valid',
      'Authentication succeeded, but API key is not valid',
    ]) {
      const result = classify(message, 'max_tokens')
      expect(result, message).toMatchObject({ code: 'unauthorized', category: 'auth' })
      expect(result.upstreamSummary).not.toContain('synth-r23-independent')
    }
    for (const message of ['Authorization: [REDACTED]', 'Cookie: [REDACTED]', 'X-Auth: [REDACTED]', 'gateway rejected Cookie: [REDACTED]']) {
      const result = classifyProbeError(new LlmError('bad_request', 400, undefined, {
        code: null, type: null, param: null, summary: message,
      }))
      expect(result.code, message).toBe('bad_request')
    }
    expect(classify('Token count for max_tokens with this API key', 'max_tokens').code).toBe('invalid_parameters')
    expect(classify('Invalid token count for max_tokens', 'max_tokens').code).toBe('invalid_parameters')
    for (const code of ['invalid_api_key', 'authentication_error', 'unauthorized']) {
      expect(classify('Invalid token count', 'max_tokens', code).code).toBe('unauthorized')
    }
    expect(classify('Invalid token count', 'max_tokens', undefined, 401).code).toBe('unauthorized')
  })

  it('keeps human-readable error phrasing without false-scrubbing header names without values', () => {
    expect(scrubProbeErrorText('invalid x-api-key', TEST_KEY)).toBe('invalid x-api-key')
    expect(scrubProbeErrorText("Unsupported parameter: 'reasoning_effort' is not supported", TEST_KEY)).toBe(
      "Unsupported parameter: 'reasoning_effort' is not supported",
    )
  })

  it('caps summary length, strips control chars, and extracts only clean title from HTML error pages', () => {
    const longText = `Parameter invalid:\n\t${'x'.repeat(500)} ${TEST_KEY}`
    const scrubbed = scrubProbeErrorText(longText, TEST_KEY)!
    expect(scrubbed.length).toBeLessThanOrEqual(MAX_UPSTREAM_SUMMARY_CHARS)
    expect(scrubbed).not.toMatch(/[\r\n\t]/)
    expect(scrubbed).not.toContain('SECRET_KEY')

    const html = '<!DOCTYPE html><html><head><title>502 Bad Gateway</title></head><body><h1>502</h1></body></html>'
    expect(extractUpstreamErrorFromBody(html, TEST_KEY)).toEqual({
      code: null,
      type: null,
      param: null,
      summary: '502 Bad Gateway',
    })
  })

  it('parses OpenAI, Anthropic, and FastAPI 422 JSON error bodies cleanly', () => {
    expect(
      extractUpstreamErrorFromBody(
        JSON.stringify({
          error: {
            message: `Incorrect API key provided: ${TEST_KEY}.`,
            type: 'invalid_request_error',
            param: null,
            code: 'invalid_api_key',
          },
        }),
        TEST_KEY,
      ),
    ).toEqual({
      code: 'invalid_api_key',
      type: 'invalid_request_error',
      param: null,
      summary: 'Incorrect API key provided: [REDACTED].',
    })

    expect(
      extractUpstreamErrorFromBody(
        JSON.stringify({
          detail: [
            {
              loc: ['body', 'response_format'],
              msg: 'Extra inputs are not permitted',
              type: 'extra_forbidden',
            },
          ],
        }),
        TEST_KEY,
      ),
    ).toEqual({
      code: 'extra_forbidden',
      type: 'extra_forbidden',
      param: 'body.response_format',
      summary: 'body.response_format: Extra inputs are not permitted',
    })

    expect(
      extractUpstreamErrorFromSdkError(
        {
          status: 400,
          code: 'unsupported_parameter',
          type: 'invalid_request_error',
          param: 'reasoning',
          message: '400 Unsupported parameter: reasoning',
        },
        TEST_KEY,
      ),
    ).toEqual({
      code: 'unsupported_parameter',
      type: 'invalid_request_error',
      param: 'reasoning',
      summary: 'Unsupported parameter: reasoning',
    })
  })

  it('bounds fetch error body reads to 16 KiB and cancels the stream immediately', async () => {
    let canceled = false
    let pulls = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1
        controller.enqueue(new Uint8Array(8192).fill(65))
      },
      cancel() {
        canceled = true
      },
    })
    const text = await readBoundedErrorBodyText(new Response(stream, { status: 400 }))
    expect(Buffer.byteLength(text, 'utf8')).toBe(MAX_UPSTREAM_ERROR_BYTES)
    expect(canceled).toBe(true)
    expect(pulls).toBeLessThanOrEqual(3)
  })

  it('exits immediately and cancels a hanging error stream when AbortSignal fires mid-read (R1 P2)', async () => {
    let canceled = false
    const hangingStream = new ReadableStream<Uint8Array>({
      pull() {
        return new Promise<void>(() => {})
      },
      cancel() {
        canceled = true
      },
    })
    const controller = new AbortController()
    const started = Date.now()
    const reading = readBoundedErrorBodyText(new Response(hangingStream, { status: 502 }), controller.signal)
    setTimeout(() => controller.abort(), 15)
    const text = await reading
    const elapsedMs = Date.now() - started
    expect(text).toBe('')
    expect(canceled).toBe(true)
    expect(elapsedMs).toBeLessThan(250)
  })

  it('does not hang when stream cancel() never settles on 16 KiB limit or pre-aborted signal (R2 P2-01)', async () => {
    // 1. Reaches 16 KiB cap on a stream whose cancel() returns a never-settling promise
    let capCanceled = false
    const capStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(8192).fill(66))
      },
      cancel() {
        capCanceled = true
        return new Promise<void>(() => {})
      },
    })
    const capStarted = Date.now()
    const capText = await readBoundedErrorBodyText(new Response(capStream, { status: 400 }))
    expect(Buffer.byteLength(capText, 'utf8')).toBe(MAX_UPSTREAM_ERROR_BYTES)
    expect(capCanceled).toBe(true)
    expect(Date.now() - capStarted).toBeLessThan(150)

    // 2. Pre-aborted AbortSignal on a stream whose cancel() never settles
    let preAbortCanceled = false
    const preAbortStream = new ReadableStream<Uint8Array>({
      pull() {
        return new Promise<void>(() => {})
      },
      cancel() {
        preAbortCanceled = true
        return new Promise<void>(() => {})
      },
    })
    const preAborted = new AbortController()
    preAborted.abort()
    const preStarted = Date.now()
    const preText = await readBoundedErrorBodyText(new Response(preAbortStream, { status: 502 }), preAborted.signal)
    expect(preText).toBe('')
    expect(preAbortCanceled).toBe(true)
    expect(Date.now() - preStarted).toBeLessThan(150)
  })
})

describe('classifyProbeError', () => {
  it('distinguishes 401 auth, 402 balance, 422/400 parameters, 403/404 model, 429 quota vs rate limit, and 5xx', () => {
    // 401 -> auth
    expect(
      classifyProbeError(
        new LlmError('bad_request', 401, undefined, {
          code: 'invalid_api_key',
          type: 'authentication_error',
          param: null,
          summary: `Invalid key ${TEST_KEY}`,
        }),
        { apiKey: TEST_KEY },
      ),
    ).toEqual({
      code: 'unauthorized',
      category: 'auth',
      httpStatus: 401,
      upstreamCode: 'invalid_api_key',
      upstreamSummary: 'Invalid key [REDACTED]',
    })

    // 402 -> balance (no longer folded into bad_request!)
    expect(
      classifyProbeError(
        new LlmError('bad_request', 402, undefined, {
          code: 'insufficient_balance',
          type: null,
          param: null,
          summary: 'Insufficient account balance',
        }),
      ),
    ).toEqual({
      code: 'insufficient_balance',
      category: 'balance',
      httpStatus: 402,
      upstreamCode: 'insufficient_balance',
      upstreamSummary: 'Insufficient account balance',
    })

    // 400 Anthropic credit low -> balance (beats invalid_request_error!)
    expect(
      classifyProbeError(
        new LlmError('bad_request', 400, undefined, {
          code: null,
          type: 'invalid_request_error',
          param: null,
          summary: 'Your credit balance is too low to access the Anthropic API.',
        }),
      ),
    ).toEqual({
      code: 'insufficient_balance',
      category: 'balance',
      httpStatus: 400,
      upstreamCode: 'invalid_request_error',
      upstreamSummary: 'Your credit balance is too low to access the Anthropic API.',
    })

    // 429 OpenAI insufficient_quota -> balance (not generic rate_limited!)
    expect(
      classifyProbeError(
        new LlmError('rate_limited', 429, undefined, {
          code: 'insufficient_quota',
          type: 'insufficient_quota',
          param: null,
          summary: 'You exceeded your current quota, please check your plan and billing details.',
        }),
      ),
    ).toEqual({
      code: 'insufficient_balance',
      category: 'balance',
      httpStatus: 429,
      upstreamCode: 'insufficient_quota',
      upstreamSummary: 'You exceeded your current quota, please check your plan and billing details.',
    })

    // 429 ordinary rate limit -> rate_limited
    expect(
      classifyProbeError(
        new LlmError('rate_limited', 429, undefined, {
          code: 'rate_limit_exceeded',
          type: 'requests',
          param: null,
          summary: 'Rate limit reached for requests',
        }),
      ),
    ).toEqual({
      code: 'rate_limited',
      category: 'rate_limit',
      httpStatus: 429,
      upstreamCode: 'rate_limit_exceeded',
      upstreamSummary: 'Rate limit reached for requests',
    })

    // 422 FastAPI validation -> invalid_parameters (no longer folded into generic bad_request!)
    expect(
      classifyProbeError(
        new LlmError('bad_request', 422, undefined, {
          code: 'extra_forbidden',
          type: 'extra_forbidden',
          param: 'body.response_format',
          summary: 'body.response_format: Extra inputs are not permitted',
        }),
      ),
    ).toEqual({
      code: 'invalid_parameters',
      category: 'parameters',
      httpStatus: 422,
      upstreamCode: 'extra_forbidden',
      upstreamSummary: 'body.response_format: Extra inputs are not permitted',
    })

    // 400 unsupported param -> invalid_parameters
    expect(
      classifyProbeError(
        new LlmError('bad_request', 400, undefined, {
          code: 'unsupported_parameter',
          type: 'invalid_request_error',
          param: 'reasoning_effort',
          summary: 'Unsupported parameter: reasoning_effort',
        }),
      ),
    ).toEqual({
      code: 'invalid_parameters',
      category: 'parameters',
      httpStatus: 400,
      upstreamCode: 'unsupported_parameter',
      upstreamSummary: 'Unsupported parameter: reasoning_effort',
    })

    // 400 generic -> bad_request (parameters category, preserving status 400)
    expect(
      classifyProbeError(
        new LlmError('bad_request', 400, undefined, {
          code: null,
          type: null,
          param: null,
          summary: 'Malformed payload',
        }),
      ),
    ).toEqual({
      code: 'bad_request',
      category: 'parameters',
      httpStatus: 400,
      upstreamCode: null,
      upstreamSummary: 'Malformed payload',
    })

    // 403 invalid_api_key -> auth; 403 generic -> model_unavailable
    expect(
      classifyProbeError(
        new LlmError('bad_request', 403, undefined, {
          code: 'invalid_api_key',
          type: null,
          param: null,
          summary: 'API key revoked',
        }),
      ),
    ).toMatchObject({ code: 'unauthorized', category: 'auth', httpStatus: 403 })

    expect(
      classifyProbeError(
        new LlmError('bad_request', 403, undefined, {
          code: 'permission_denied',
          type: null,
          param: null,
          summary: 'API key does not have access to model gpt-x',
        }),
      ),
    ).toMatchObject({ code: 'model_unavailable', category: 'model', httpStatus: 403 })

    // 502 -> unavailable preserving HTTP 502 and sanitized summary
    expect(
      classifyProbeError(
        new LlmError('unavailable', 502, undefined, {
          code: null,
          type: null,
          param: null,
          summary: '502 Bad Gateway',
        }),
      ),
    ).toEqual({
      code: 'unavailable',
      category: 'network',
      httpStatus: 502,
      upstreamCode: null,
      upstreamSummary: '502 Bad Gateway',
    })
  })

  it('classifies unambiguous allowlisted protocol error codes even when upstream omits message text (R3 P2-01)', () => {
    const matrix: Array<[string, number, string, string]> = [
      ['quota_not_enough', 400, 'insufficient_balance', 'balance'],
      ['quota_not_enough', 422, 'insufficient_balance', 'balance'],
      ['quota_not_enough', 429, 'insufficient_balance', 'balance'],
      ['billing_not_active', 400, 'insufficient_balance', 'balance'],
      ['billing_not_active', 422, 'insufficient_balance', 'balance'],
      ['billing_not_active', 429, 'insufficient_balance', 'balance'],
      ['insufficient_quota', 400, 'insufficient_balance', 'balance'],
      ['insufficient_quota', 429, 'insufficient_balance', 'balance'],
      ['invalid_api_key', 400, 'unauthorized', 'auth'],
      ['invalid_api_key', 429, 'unauthorized', 'auth'],
      ['invalid_model', 400, 'model_unavailable', 'model'],
      ['invalid_model', 422, 'model_unavailable', 'model'],
      ['model_not_available', 400, 'model_unavailable', 'model'],
      ['model_not_available', 422, 'model_unavailable', 'model'],
      ['invalid_parameters', 400, 'invalid_parameters', 'parameters'],
      ['invalid_parameters', 403, 'invalid_parameters', 'parameters'],
      ['invalid_parameters', 422, 'invalid_parameters', 'parameters'],
      ['unsupported_parameter', 403, 'invalid_parameters', 'parameters'],
      ['rate_limit_exceeded', 400, 'rate_limited', 'rate_limit'],
    ]

    for (const [upstreamCode, status, expectedCode, expectedCategory] of matrix) {
      const upstreamError = extractUpstreamErrorFromBody(JSON.stringify({ error: { code: upstreamCode } }))
      const classified = classifyProbeError(
        new LlmError('bad_request', status, undefined, upstreamError),
      )
      expect(classified, `${upstreamCode}@${status}`).toEqual({
        code: expectedCode,
        category: expectedCategory,
        httpStatus: status,
        upstreamCode,
        upstreamSummary: null,
      })
    }

    // R5 P1-01: flat JSON containing BOTH `detail` and top-level `code` MUST preserve top-level `code`
    const flatWithDetail = extractUpstreamErrorFromBody(
      JSON.stringify({
        error: 'request failed',
        code: 'quota_not_enough',
        message: 'rejected',
        detail: 'rejected by gateway',
      }),
    )
    expect(
      classifyProbeError(new LlmError('bad_request', 400, undefined, flatWithDetail)),
    ).toEqual({
      code: 'insufficient_balance',
      category: 'balance',
      httpStatus: 400,
      upstreamCode: 'quota_not_enough',
      upstreamSummary: 'rejected',
    })

    // R6 P1-02: generic `invalid_request_error` + boilerplate `detail` OR nested `error.type` MUST NOT hide
    // a balance/auth/model diagnostic in sibling allowlisted fields (`message` / `detail`).
    const r6Payloads: Array<[string, Record<string, unknown>]> = [
      [
        'flat generic type + balance message + boilerplate detail',
        {
          type: 'invalid_request_error',
          message: 'Your credit balance is too low to access the API.',
          detail: 'rejected by gateway',
        },
      ],
      [
        'nested error.type + top-level balance message',
        {
          error: { type: 'invalid_request_error' },
          message: 'Your credit balance is too low to access the API.',
        },
      ],
      [
        'nested error.type + generic message + balance detail',
        {
          error: { type: 'invalid_request_error', message: 'rejected by gateway' },
          detail: 'Your credit balance is too low to access the API.',
        },
      ],
    ]
    for (const [label, payload] of r6Payloads) {
      const parsed = extractUpstreamErrorFromBody(JSON.stringify(payload))
      expect(
        classifyProbeError(new LlmError('bad_request', 400, undefined, parsed)),
        label,
      ).toMatchObject({
        code: 'insufficient_balance',
        category: 'balance',
        httpStatus: 400,
        upstreamCode: 'invalid_request_error',
        upstreamSummary: 'Your credit balance is too low to access the API.',
      })
    }

    // R7 P1-02: `"Insufficient account balance"` with generic `invalid_request_error` + `detail` on HTTP 400 / 402 / 422
    for (const status of [400, 402, 422] as const) {
      const parsed = extractUpstreamErrorFromBody(
        JSON.stringify({
          type: 'invalid_request_error',
          message: 'Insufficient account balance',
          detail: 'rejected by gateway',
        }),
      )
      expect(
        classifyProbeError(new LlmError('bad_request', status, undefined, parsed)),
        `Insufficient account balance @ ${status}`,
      ).toEqual({
        code: 'insufficient_balance',
        category: 'balance',
        httpStatus: status,
        upstreamCode: 'invalid_request_error',
        upstreamSummary: 'Insufficient account balance',
      })
    }

    // R8 P1-02: `"For this model, <param> is not supported"` MUST classify as `invalid_parameters` (NOT `model_unavailable`)
    for (const status of [400, 422] as const) {
      for (const paramName of ['max_tokens', 'temperature', 'response_format'] as const) {
        const withParam = extractUpstreamErrorFromBody(
          JSON.stringify({
            error: {
              type: 'invalid_request_error',
              param: paramName,
              message: `For this model, ${paramName} is not supported; use an alternative instead.`,
            },
            detail: 'rejected by gateway',
          }),
        )
        expect(
          classifyProbeError(new LlmError('bad_request', status, undefined, withParam)),
          `${paramName}@${status} with param`,
        ).toMatchObject({
          code: 'invalid_parameters',
          category: 'parameters',
          httpStatus: status,
          upstreamCode: 'invalid_request_error',
        })

        // Also when upstream omits `param` field
        const withoutParam = extractUpstreamErrorFromBody(
          JSON.stringify({
            error: {
              type: 'invalid_request_error',
              message: `For this model, ${paramName} is not supported.`,
            },
          }),
        )
        expect(
          classifyProbeError(new LlmError('bad_request', status, undefined, withoutParam)),
          `${paramName}@${status} without param`,
        ).toMatchObject({
          code: 'invalid_parameters',
          category: 'parameters',
          httpStatus: status,
          upstreamCode: 'invalid_request_error',
        })
      }
    }

    // Genuine model unavailability phrasing MUST still classify as `model_unavailable` (R8/R9 P1-02),
    // both with and without `param: 'model'` across HTTP 400 and 422.
    for (const status of [400, 422] as const) {
      for (const param of ['model', null] as const) {
        for (const message of [
          'The model `gpt-missing` does not exist',
          'The model is not supported.',
          'Model gpt-4o not found',
        ]) {
          const parsed = extractUpstreamErrorFromBody(
            JSON.stringify({
              error: {
                type: 'invalid_request_error',
                ...(param ? { param } : {}),
                message,
              },
            }),
          )
          expect(
            classifyProbeError(new LlmError('bad_request', status, undefined, parsed)),
            `${message}@${status} param=${String(param)}`,
          ).toMatchObject({
            code: 'model_unavailable',
            category: 'model',
            httpStatus: status,
          })
        }
      }
    }

    // R10 P1-02: quoted parameter names (double/single/backtick) across 400 & 422 without `param`
    // MUST stay `invalid_parameters` (18-case matrix) while quoted model IDs stay `model_unavailable`.
    for (const status of [400, 422] as const) {
      for (const paramName of ['max_tokens', 'temperature', 'response_format'] as const) {
        for (const quote of ['"', "'", '`'] as const) {
          const parsed = extractUpstreamErrorFromBody(
            JSON.stringify({
              error: {
                type: 'invalid_request_error',
                message: `For this model ${quote}${paramName}${quote} is not supported.`,
              },
            }),
          )
          expect(
            classifyProbeError(new LlmError('bad_request', status, undefined, parsed)),
            `quoted ${quote}${paramName}${quote}@${status}`,
          ).toMatchObject({
            code: 'invalid_parameters',
            category: 'parameters',
            httpStatus: status,
          })
        }
      }
      // Quoted genuine model IDs (matching MODEL_ID_REGEX including `@`, `+`, >64 chars, and
      // prefix-overlapping names like `seed-1.6-flash`, `seed@latest`, `user/gpt-4o+vision`) remain `model_unavailable` (R10/R11/R12 P1-02).
      for (const modelId of [
        'gpt-4o-unavailable',
        'seed-1.6-flash',
        'seed@latest',
        'user/gpt-4o',
        'user/gpt-4o+vision',
        'audio-preview',
        'reasoning-v1',
        'claude-3-5-sonnet@20241022',
        'provider/org/very-long-model-name-with-version-2026-12-28-alpha-v1.2.3',
        'org.namespace/vendor.models/claude-3.5-sonnet.2026.12.28/preview:v1.2',
      ] as const) {
        for (const param of ['model', null] as const) {
          const quotedModel = extractUpstreamErrorFromBody(
            JSON.stringify({
              error: {
                type: 'invalid_request_error',
                ...(param ? { param } : {}),
                message: `Model "${modelId}" does not exist.`,
              },
            }),
          )
          expect(
            classifyProbeError(new LlmError('bad_request', status, undefined, quotedModel)),
            `quoted model ${modelId}@${status} param=${String(param)}`,
          ).toMatchObject({
            code: 'model_unavailable',
            category: 'model',
            httpStatus: status,
          })
        }
      }
    }

    // Even without a comma or `param`, `"For this model max_tokens is not supported"` stays `invalid_parameters`
    const noCommaParam = extractUpstreamErrorFromBody(
      JSON.stringify({
        error: {
          type: 'invalid_request_error',
          message: 'For this model max_tokens is not supported.',
        },
      }),
    )
    expect(classifyProbeError(new LlmError('bad_request', 400, undefined, noCommaParam))).toMatchObject({
      code: 'invalid_parameters',
      category: 'parameters',
      httpStatus: 400,
    })

    // R13 P2-01: valid 200-char model ID whose full upstream message exceeds the 240-char display cap
    // (e.g. 251 chars) MUST classify using bounded pre-truncation scrubbed signal while keeping
    // `upstreamSummary` strictly <= 240 chars.
    const maxLenModelId = 'org/relay-name-v2.3:'.repeat(10)
    expect(maxLenModelId).toHaveLength(200)
    for (const status of [400, 422] as const) {
      for (const message of [
        `Model "${maxLenModelId}" is not available.`,
        `The requested deployment model "${maxLenModelId}" is not available.`,
      ]) {
        const fromBody = extractUpstreamErrorFromBody(
          JSON.stringify({
            error: {
              type: 'invalid_request_error',
              param: 'model',
              message,
            },
          }),
        )
        const bodyRes = classifyProbeError(new LlmError('bad_request', status, undefined, fromBody))
        expect(bodyRes, `body len=${message.length}@${status}`).toMatchObject({
          code: 'model_unavailable',
          category: 'model',
          httpStatus: status,
          upstreamCode: 'invalid_request_error',
        })
        expect(bodyRes.upstreamSummary).toBeTruthy()
        expect(bodyRes.upstreamSummary!.length).toBeLessThanOrEqual(MAX_UPSTREAM_SUMMARY_CHARS)

        const fromSdk = extractUpstreamErrorFromSdkError({
          status,
          type: 'invalid_request_error',
          param: 'model',
          error: {
            type: 'invalid_request_error',
            param: 'model',
            message,
          },
          message: `${status} ${message}`,
        })
        const sdkRes = classifyProbeError(new LlmError('bad_request', status, undefined, fromSdk))
        expect(sdkRes, `sdk len=${message.length}@${status}`).toMatchObject({
          code: 'model_unavailable',
          category: 'model',
          httpStatus: status,
          upstreamCode: 'invalid_request_error',
        })
        expect(sdkRes.upstreamSummary).toBeTruthy()
        expect(sdkRes.upstreamSummary!.length).toBeLessThanOrEqual(MAX_UPSTREAM_SUMMARY_CHARS)
      }
    }

    // R14 & R15 P2-01: FastAPI `loc: ["body", "model"]` normalizes to model param AND generic `value_error`
    // wrapper does NOT override explicit model-unavailability text, while `["body", "max_tokens"]` and
    // genuine validation/type errors on `body.model` remain `invalid_parameters`.
    for (const loc of [['body', 'model'], ['model']] as const) {
      for (const errType of ['value_error.model_unavailable', 'value_error'] as const) {
        const parsed = extractUpstreamErrorFromBody(
          JSON.stringify({
            detail: [{ loc, msg: 'Value error, Model is not available', type: errType }],
          }),
        )
        expect(
          classifyProbeError(new LlmError('bad_request', 422, undefined, parsed)),
          `${loc.join('.')}@${errType}`,
        ).toMatchObject({
          code: 'model_unavailable',
          category: 'model',
          httpStatus: 422,
          upstreamCode: errType === 'value_error' ? 'value_error' : null,
        })
      }
    }
    const fastApiGenericValueError = extractUpstreamErrorFromBody(
      JSON.stringify({
        detail: [{ loc: ['body', 'model'], msg: 'Value error, invalid format', type: 'value_error' }],
      }),
    )
    expect(classifyProbeError(new LlmError('bad_request', 422, undefined, fastApiGenericValueError))).toMatchObject({
      code: 'invalid_parameters',
      category: 'parameters',
      httpStatus: 422,
      upstreamCode: 'value_error',
    })
    const fastApiNonModelParam = extractUpstreamErrorFromBody(
      JSON.stringify({
        detail: [{ loc: ['body', 'max_tokens'], msg: 'For this model max_tokens is not supported', type: 'value_error' }],
      }),
    )
    expect(classifyProbeError(new LlmError('bad_request', 422, undefined, fastApiNonModelParam))).toMatchObject({
      code: 'invalid_parameters',
      category: 'parameters',
      httpStatus: 422,
    })
    const fastApiModelTypeError = extractUpstreamErrorFromBody(
      JSON.stringify({
        detail: [{ loc: ['body', 'model'], msg: 'Input should be a valid string', type: 'string_type' }],
      }),
    )
    expect(classifyProbeError(new LlmError('bad_request', 422, undefined, fastApiModelTypeError))).toMatchObject({
      code: 'invalid_parameters',
      category: 'parameters',
      httpStatus: 422,
    })

    // R16/R17 P2-01: ordinary bracketed gateway prefixes like `[gateway] Insufficient balance` MUST retain
    // classification signal & summary consistently across ALL 3 entry points (JSON error.message,
    // `text/plain` body, and top-level JSON string body), while malformed/truncated/sensitive JSON arrays
    // and `[gateway] {"headers":[["X-Api-Key","..."]]}` still fail closed.
    const bracketedVariants: Array<[string, string, { contentType?: string }?]> = [
      ['JSON error.message', JSON.stringify({ error: { message: '[gateway] Insufficient balance' } }), { contentType: 'application/json' }],
      ['text/plain body', '[gateway] Insufficient balance', { contentType: 'text/plain' }],
      ['top-level JSON string', JSON.stringify('[gateway] Insufficient balance'), { contentType: 'application/json' }],
    ]
    for (const [label, rawBody, opts] of bracketedVariants) {
      const parsed = extractUpstreamErrorFromBody(rawBody, undefined, opts)
      expect(classifyProbeError(new LlmError('bad_request', 400, undefined, parsed)), label).toMatchObject({
        code: 'insufficient_balance',
        category: 'balance',
        httpStatus: 400,
        upstreamSummary: '[gateway] Insufficient balance',
      })
    }
    for (const [label, rawBody, opts] of [
      ['JSON error.message structured leak', JSON.stringify({ error: { message: '[gateway] {"headers":[["X-Api-Key","synth-bracket-999"]]}' } }), { contentType: 'application/json' }],
      ['text/plain structured leak', '[gateway] {"headers":[["X-Api-Key","synth-bracket-999"]]}', { contentType: 'text/plain' }],
      ['top-level JSON string structured leak', JSON.stringify('[gateway] {"headers":[["X-Api-Key","synth-bracket-999"]]}'), { contentType: 'application/json' }],
      ['truncated JSON array plain text', '[["X-Api-Key","synth-bracket-999"', { contentType: 'text/plain' }],
      ['malformed JSON string array plain text', '["X-Api-Key","synth-bracket-999"', { contentType: 'text/plain' }],
    ] as const) {
      const parsed = extractUpstreamErrorFromBody(rawBody, undefined, opts)
      const classified = classifyProbeError(new LlmError('bad_request', 400, undefined, parsed))
      expect(classified.upstreamSummary, label).toBeNull()
      expect(JSON.stringify(classified), label).not.toContain('synth-bracket-999')
    }

    // R5 P2-01: explicit `invalid_parameters` code MUST beat fuzzy `Invalid model parameters` text on HTTP 403
    const explicitParamWithModelText = extractUpstreamErrorFromBody(
      JSON.stringify({
        error: {
          code: 'invalid_parameters',
          message: 'Invalid model parameters',
        },
      }),
    )
    expect(
      classifyProbeError(new LlmError('bad_request', 403, undefined, explicitParamWithModelText)),
    ).toEqual({
      code: 'invalid_parameters',
      category: 'parameters',
      httpStatus: 403,
      upstreamCode: 'invalid_parameters',
      upstreamSummary: 'Invalid model parameters',
    })
  })
})
