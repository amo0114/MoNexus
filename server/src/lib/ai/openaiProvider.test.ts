import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import OpenAI from 'openai'
import { describe, expect, it, vi } from 'vitest'
import { computeAiInputHash } from './generation.js'
import { createOpenAiProvider, probeOpenAiConnection } from './openaiProvider.js'
import { LlmError, type LlmStructuredRequest } from './provider.js'
import { markAiSafe } from './safe.js'

function request(signal = new AbortController().signal): LlmStructuredRequest {
  return {
    model: 'gpt-6-luna',
    reasoningEffort: 'none',
    schemaName: 'product_content_suggestion',
    system: 'system prompt',
    input: markAiSafe({ facts: { a: 1 } }),
    outputSchema: { type: 'object', additionalProperties: false, required: [], properties: {} },
    maxOutputTokens: 8000,
    signal,
  }
}

function completed(text: string, extra: Record<string, unknown> = {}) {
  return {
    status: 'completed',
    model: 'gpt-6-luna-2026-09-01',
    output: [{ type: 'message', content: [{ type: 'output_text', text }] }],
    output_text: text,
    usage: { input_tokens: 11, output_tokens: 22 },
    ...extra,
  }
}

function clientReturning(impl: (body: unknown, options: unknown) => Promise<unknown>) {
  const create = vi.fn(impl)
  return { client: { responses: { create } } as unknown as Pick<OpenAI, 'responses'>, create }
}

describe('OpenAI adapter (SPEC-AI-001 §6.3 / §17-7)', () => {
  it('supports JSON mode and omitted reasoning for a custom Responses model', async () => {
    const { client, create } = clientReturning(async () => completed('{"ok":true}'))
    const req = request()
    await createOpenAiProvider(client, 'test', 'https://gateway.example/v1', { outputMode: 'json_object', reasoningMode: 'default' }).generateStructured(req)
    const body = create.mock.calls[0][0] as Record<string, unknown>
    expect(body.text).toEqual({ format: { type: 'json_object' } })
    expect(body).not.toHaveProperty('reasoning')
    expect(body.instructions).toContain(JSON.stringify(req.outputSchema))
    expect(body.instructions).not.toContain(JSON.stringify(req.input))
    expect(body.store).toBe(false)
  })
  it('sends the frozen Responses request shape', async () => {
    const { client, create } = clientReturning(async () => completed('{"ok":true}'))
    const req = request()
    const result = await createOpenAiProvider(client).generateStructured(req)

    expect(result).toEqual({ output: { ok: true }, usage: { inputTokens: 11, outputTokens: 22 }, model: 'gpt-6-luna-2026-09-01' })
    const [body, options] = create.mock.calls[0] as [Record<string, unknown>, Record<string, unknown>]
    expect(body).toEqual({
      model: 'gpt-6-luna',
      instructions: 'system prompt',
      input: '{"facts":{"a":1}}',
      text: { format: { type: 'json_schema', name: 'product_content_suggestion', schema: req.outputSchema, strict: true } },
      reasoning: { effort: 'none' },
      store: false,
      max_output_tokens: 8000,
    })
    expect(body).not.toHaveProperty('tools')
    expect(body).not.toHaveProperty('background')
    expect(options).toEqual({ signal: req.signal })
  })

  it('disables SDK retries on the default client', () => {
    const client = new OpenAI({ apiKey: 'test', maxRetries: 0 })
    expect(client.maxRetries).toBe(0)
    const source = readFileSync(fileURLToPath(new URL('./openaiProvider.ts', import.meta.url)), 'utf8')
    expect(source).toMatch(/maxRetries:\s*0/)
  })

  it.each([
    ['refusal', completed('', { output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'no' }] }] }), 'refused', undefined],
    ['incomplete', completed('{"a":', { status: 'incomplete' }), 'output_unparseable', 'incomplete'],
    ['bad json', completed('not json'), 'output_unparseable', 'text_not_json'],
    // Some gateways repeat the message; output_text then joins two JSON objects.
    ['differing repeated messages', completed('{"a":1}{"a":2}', { output: [completed('{"a":1}').output[0], completed('{"a":2}').output[0]] }), 'output_unparseable', 'multiple_messages'],
  ])('maps %s responses', async (_name, response, code, detail) => {
    const { client } = clientReturning(async () => response)
    await expect(createOpenAiProvider(client).generateStructured(request())).rejects.toMatchObject({ code, detail })
  })

  it('accepts a message repeated verbatim through the bounded compatibility', async () => {
    const message = completed('{"a":1}').output[0]
    const { client } = clientReturning(async () => completed('{"a":1}{"a":1}', { output: [message, message] }))
    await expect(createOpenAiProvider(client).generateStructured(request())).resolves.toMatchObject({ output: { a: 1 }, outputCompat: 'repeated_json' })
  })

  it.each([
    [new OpenAI.APIUserAbortError(), 'timeout'],
    [new OpenAI.APIConnectionTimeoutError(), 'timeout'],
    [new OpenAI.APIConnectionError({ message: 'down' }), 'unavailable'],
    [OpenAI.APIError.generate(429, { error: { message: 'slow down' } }, 'rate', new Headers()), 'rate_limited'],
    [OpenAI.APIError.generate(503, { error: { message: 'busy' } }, 'busy', new Headers()), 'unavailable'],
    [OpenAI.APIError.generate(400, { error: { message: 'echo of the prompt' } }, 'bad', new Headers()), 'bad_request'],
  ])('maps SDK error %# without leaking its body', async (error, code) => {
    const { client } = clientReturning(async () => { throw error })
    const failure = await createOpenAiProvider(client).generateStructured(request()).catch(err => err)
    expect(failure).toBeInstanceOf(LlmError)
    expect(failure.code).toBe(code)
    expect(failure.message).toBe(code)
    expect(failure.upstreamError).toBeUndefined()
  })

  it('captures sanitized upstream error details ONLY when captureUpstreamError is enabled for probes', async () => {
    const secretKey = 'sk-probe-OPENAI_SECRET_999888777'
    const apiErr = OpenAI.APIError.generate(
      402,
      { error: { code: 'insufficient_balance', type: 'billing_error', message: `Balance empty for ${secretKey}` } },
      `Balance empty for ${secretKey}`,
      new Headers(),
    )
    const { client } = clientReturning(async () => { throw apiErr })
    const failure = await createOpenAiProvider(
      client,
      secretKey,
      'https://gateway.example/v1',
      { outputMode: 'json_schema', reasoningMode: 'default' },
      { captureUpstreamError: true },
    ).generateStructured(request()).catch(err => err)

    expect(failure).toBeInstanceOf(LlmError)
    expect(failure.code).toBe('bad_request')
    expect(failure.message).toBe('bad_request')
    expect(failure.providerStatus).toBe(402)
    expect(failure.upstreamError).toEqual({
      code: 'insufficient_balance',
      type: 'billing_error',
      param: null,
      summary: 'Balance empty for [REDACTED]',
    })
    expect(JSON.stringify(failure)).not.toContain('OPENAI_SECRET')
  })

  it('enforces 16 KiB streaming error cap through the real OpenAI SDK probe fetch path (R1 P1)', async () => {
    let bytesEnqueued = 0
    let canceled = false
    const largeStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (bytesEnqueued >= 64 * 1024) {
          controller.close()
          return
        }
        const chunk = new Uint8Array(8 * 1024).fill(65)
        bytesEnqueued += chunk.byteLength
        controller.enqueue(chunk)
      },
      cancel() {
        canceled = true
      },
    })
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(largeStream, { status: 400, headers: { 'content-type': 'text/plain' } }),
    )
    const failure = await createOpenAiProvider(
      undefined,
      'sk-test-SDK_BOUND_1234567890',
      'https://gateway.example/v1',
      { outputMode: 'json_schema', reasoningMode: 'default' },
      { captureUpstreamError: true, fetcher },
    ).generateStructured(request()).catch(err => err)

    expect(failure).toBeInstanceOf(LlmError)
    expect(failure.providerStatus).toBe(400)
    expect(canceled).toBe(true)
    // At most 2 × 8 KiB chunks (16 KiB) read before stream cancellation (never all 64 KiB).
    expect(bytesEnqueued).toBeLessThanOrEqual(24 * 1024)
    expect(bytesEnqueued).toBeLessThan(64 * 1024)
  })
})

describe('AI input hash (SPEC-AI-001 AI-R21)', () => {
  it('is stable across key order and domain-separated from a bare HMAC', async () => {
    const { createHmac } = await import('node:crypto')
    const { config } = await import('../../config/index.js')
    const a = computeAiInputHash({ b: 1, a: [1, { d: 2, c: 3 }] })
    const b = computeAiInputHash({ a: [1, { c: 3, d: 2 }], b: 1 })
    expect(a).toBe(b)
    const bare = createHmac('sha256', config.jwtSecret).update('{"a":[1,{"c":3,"d":2}],"b":1}').digest('hex')
    expect(a).not.toBe(bare)
  })
})

describe('SDK import boundary (SPEC-AI-001 §17-8)', () => {
  it('only the adapter imports the OpenAI SDK', () => {
    const srcRoot = fileURLToPath(new URL('../../', import.meta.url))
    const offenders: string[] = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name)
        if (statSync(path).isDirectory()) {
          walk(path)
        } else if (/\.ts$/.test(name) && !/\.test\.ts$/.test(name)) {
          if (/from ['"]openai(\/[^'"]*)?['"]/.test(readFileSync(path, 'utf8'))) offenders.push(relative(srcRoot, path))
        }
      }
    }
    walk(srcRoot)
    expect(offenders).toEqual(['lib/ai/openaiProvider.ts'])
  })
})

describe('OpenAI connection probe', () => {
  it('uses the model list endpoint with an abort signal, never Responses', async () => {
    const list = vi.fn().mockResolvedValue({ data: [{ id: 'gpt-6-luna' }] })
    await probeOpenAiConnection('test-key', 'gpt-6-luna', undefined, { models: { list } } as unknown as Pick<OpenAI, 'models'>)
    expect(list).toHaveBeenCalledOnce()
    expect(list).toHaveBeenCalledWith({ signal: expect.any(AbortSignal) })
  })

  it('aborts a hung probe at 10 seconds', async () => {
    vi.useFakeTimers()
    try {
      const list = vi.fn((opts) => new Promise((_resolve, reject) => {
        opts.signal.addEventListener('abort', () => reject(new OpenAI.APIUserAbortError()))
      }))
      const pending = probeOpenAiConnection('test-key', 'gpt-6-luna', undefined, { models: { list } } as unknown as Pick<OpenAI, 'models'>)
      const assertion = expect(pending).rejects.toMatchObject({ code: 'timeout' })
      await vi.advanceTimersByTimeAsync(10_000)
      await assertion
    } finally { vi.useRealTimers() }
  })

  it('strips upstream error bodies including echoed API keys', async () => {
    const list = vi.fn().mockRejectedValue(OpenAI.APIError.generate(401, { message: 'SECRET-SENTINEL' }, 'SECRET-SENTINEL', new Headers()))
    const err = await probeOpenAiConnection('test-key', 'gpt-6-luna', undefined, { models: { list } } as unknown as Pick<OpenAI, 'models'>).catch(e => e)
    expect(err).toBeInstanceOf(LlmError)
    expect(err.providerStatus).toBe(401)
    expect(JSON.stringify(err)).not.toContain('SECRET-SENTINEL')
  })

  it('classifies OpenAI 429 insufficient_quota as insufficient_balance without leaking upstream body text (R1 P1)', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            code: 'insufficient_quota',
            type: 'insufficient_quota',
            message: 'You exceeded your current quota SECRET-SENTINEL',
          },
        }),
        { status: 429, headers: { 'content-type': 'application/json' } },
      ),
    )
    const err = await probeOpenAiConnection(
      'sk-test-CONN_PROBE_1234567890',
      'gpt-6-luna',
      'https://gateway.example/v1',
      undefined,
      fetcher,
    ).catch(e => e)

    expect(err).toBeInstanceOf(LlmError)
    expect(err.providerStatus).toBe(429)
    expect(err.probeCode).toBe('insufficient_balance')
    expect(err.upstreamError).toBeUndefined()
    expect(JSON.stringify(err)).not.toContain('SECRET-SENTINEL')
  })

  it('classifies HTTP 200 model list missing target model as model_unavailable with NO synthetic HTTP 404 (R2 P2-02)', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ object: 'list', data: [{ id: 'other-model' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    )
    const err = await probeOpenAiConnection(
      'sk-test-CONN_PROBE_1234567890',
      'gpt-6-luna',
      'https://gateway.example/v1',
      undefined,
      fetcher,
    ).catch(e => e)

    expect(err).toBeInstanceOf(LlmError)
    expect(err.probeCode).toBe('model_unavailable')
    expect(err.providerStatus).toBeUndefined()
  })

  it('preserves flat string-error + top-level code classification through the real OpenAI SDK for both generation and connection probes (R4 P1-01 / P2-02)', async () => {
    const { classifyProbeError } = await import('./probeError.js')
    const cases: Array<[number, string, string, string]> = [
      [400, 'quota_not_enough', 'insufficient_balance', 'balance'],
      [400, 'invalid_api_key', 'unauthorized', 'auth'],
      [400, 'billing_not_active', 'insufficient_balance', 'balance'],
      [422, 'invalid_model', 'model_unavailable', 'model'],
      [403, 'invalid_parameters', 'invalid_parameters', 'parameters'],
    ]

    for (const [status, upstreamCode, expectedCode, expectedCategory] of cases) {
      const flatBody = JSON.stringify({
        error: 'upstream rejected',
        code: upstreamCode,
        message: 'flat gateway error',
      })
      const genFetcher = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(flatBody, { status, headers: { 'content-type': 'application/json' } }),
      )
      const genErr = await createOpenAiProvider(
        undefined,
        'sk-test-FLAT_SDK_1234567890',
        'https://gateway.example/v1',
        { outputMode: 'json_schema', reasoningMode: 'default' },
        { captureUpstreamError: true, fetcher: genFetcher },
      ).generateStructured(request()).catch(e => e)
      const genClassified = classifyProbeError(genErr, { apiKey: 'sk-test-FLAT_SDK_1234567890' })
      expect(genClassified, `gen ${upstreamCode}@${status}`).toMatchObject({
        code: expectedCode,
        category: expectedCategory,
        httpStatus: status,
        upstreamCode,
      })

      const connFetcher = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(flatBody, { status, headers: { 'content-type': 'application/json' } }),
      )
      const connErr = await probeOpenAiConnection(
        'sk-test-FLAT_SDK_1234567890',
        'gpt-6-luna',
        'https://gateway.example/v1',
        undefined,
        connFetcher,
      ).catch(e => e)
      expect(connErr, `conn ${upstreamCode}@${status}`).toBeInstanceOf(LlmError)
      expect(connErr.providerStatus).toBe(status)
      expect(connErr.probeCode).toBe(expectedCode)
      expect(connErr.upstreamError).toBeUndefined()
    }

    // R5 P1-01 & P2-01 + R6 P1-02: flat body with extra `detail`, nested `error.type` + top-level balance `message`,
    // and 403 explicit `invalid_parameters` with "Invalid model parameters" text
    const r5Cases: Array<[number, Record<string, unknown>, string, string, string]> = [
      [
        400,
        { error: 'request failed', code: 'quota_not_enough', message: 'rejected', detail: 'rejected by gateway' },
        'insufficient_balance',
        'balance',
        'quota_not_enough',
      ],
      [
        400,
        { type: 'invalid_request_error', message: 'Your credit balance is too low', detail: 'rejected by gateway' },
        'insufficient_balance',
        'balance',
        'invalid_request_error',
      ],
      [
        400,
        { error: { type: 'invalid_request_error' }, message: 'Your credit balance is too low' },
        'insufficient_balance',
        'balance',
        'invalid_request_error',
      ],
      [
        400,
        { type: 'invalid_request_error', message: 'Insufficient account balance', detail: 'rejected by gateway' },
        'insufficient_balance',
        'balance',
        'invalid_request_error',
      ],
      [
        422,
        { type: 'invalid_request_error', message: 'Insufficient account balance', detail: 'rejected by gateway' },
        'insufficient_balance',
        'balance',
        'invalid_request_error',
      ],
      [
        403,
        { error: { code: 'invalid_parameters', message: 'Invalid model parameters' } },
        'invalid_parameters',
        'parameters',
        'invalid_parameters',
      ],
    ]
    for (const [status, payload, expectedCode, expectedCategory, expectedUpstreamCode] of r5Cases) {
      const bodyStr = JSON.stringify(payload)
      const genErr = await createOpenAiProvider(
        undefined,
        'sk-test-R5_SDK_1234567890',
        'https://gateway.example/v1',
        { outputMode: 'json_schema', reasoningMode: 'default' },
        {
          captureUpstreamError: true,
          fetcher: vi.fn<typeof fetch>().mockResolvedValue(
            new Response(bodyStr, { status, headers: { 'content-type': 'application/json' } }),
          ),
        },
      ).generateStructured(request()).catch(e => e)
      expect(classifyProbeError(genErr, { apiKey: 'sk-test-R5_SDK_1234567890' })).toMatchObject({
        code: expectedCode,
        category: expectedCategory,
        httpStatus: status,
        upstreamCode: expectedUpstreamCode,
      })

      const connErr = await probeOpenAiConnection(
        'sk-test-R5_SDK_1234567890',
        'gpt-6-luna',
        'https://gateway.example/v1',
        undefined,
        vi.fn<typeof fetch>().mockResolvedValue(
          new Response(bodyStr, { status, headers: { 'content-type': 'application/json' } }),
        ),
      ).catch(e => e)
      expect(connErr).toBeInstanceOf(LlmError)
      expect(connErr.providerStatus).toBe(status)
      expect(connErr.probeCode).toBe(expectedCode)
      expect(connErr.upstreamError).toBeUndefined()
    }

    // R6 P0-02: unrecognized JSON object MUST NOT leak nested credentials through SDK fallback
    const unrecogJson = JSON.stringify({ debug: { 'x-api-key': 'synth-sdk-secret-999' } })
    const unrecogErr = await createOpenAiProvider(
      undefined,
      'sk-test-R6_SDK_1234567890',
      'https://gateway.example/v1',
      { outputMode: 'json_schema', reasoningMode: 'default' },
      {
        captureUpstreamError: true,
        fetcher: vi.fn<typeof fetch>().mockResolvedValue(
          new Response(unrecogJson, { status: 400, headers: { 'content-type': 'application/json' } }),
        ),
      },
    ).generateStructured(request()).catch(e => e)
    const unrecogClassified = classifyProbeError(unrecogErr, { apiKey: 'sk-test-R6_SDK_1234567890' })
    expect(unrecogClassified.upstreamSummary).toBeNull()
    expect(JSON.stringify(unrecogClassified)).not.toContain('synth-sdk-secret-999')

    // R14 P0-01: oversized (>16 KiB) JSON truncated at the streaming cap MUST NOT fall back to plain-text
    // or leak nested header arrays (`debug.headers["X-Api-Key"]`) via either generation or connection probes.
    const oversizedDebugJson = JSON.stringify({
      debug: { headers: { 'X-Api-Key': ['synth-sdk-trunc-secret-777'] } },
      padding: 'p'.repeat(17_000),
    })
    const truncGenErr = await createOpenAiProvider(
      undefined,
      'sk-test-R14_SDK_1234567890',
      'https://gateway.example/v1',
      { outputMode: 'json_schema', reasoningMode: 'default' },
      {
        captureUpstreamError: true,
        fetcher: vi.fn<typeof fetch>().mockResolvedValue(
          new Response(oversizedDebugJson, { status: 400, headers: { 'content-type': 'application/json' } }),
        ),
      },
    ).generateStructured(request()).catch(e => e)
    const truncGenClassified = classifyProbeError(truncGenErr, { apiKey: 'sk-test-R14_SDK_1234567890' })
    expect(truncGenClassified.upstreamSummary).toBeNull()
    expect(JSON.stringify(truncGenClassified)).not.toContain('synth-sdk-trunc-secret-777')
    expect(JSON.stringify(truncGenClassified)).not.toContain('debug')

    const truncConnErr = await probeOpenAiConnection(
      'sk-test-R14_SDK_1234567890',
      'gpt-6-luna',
      'https://gateway.example/v1',
      undefined,
      vi.fn<typeof fetch>().mockResolvedValue(
        new Response(oversizedDebugJson, { status: 400, headers: { 'content-type': 'application/json' } }),
      ),
    ).catch(e => e)
    expect(truncConnErr).toBeInstanceOf(LlmError)
    expect(JSON.stringify(truncConnErr)).not.toContain('synth-sdk-trunc-secret-777')
  })

  it('isolates pre-SDK captured errors across concurrent probe calls on the same OpenAI provider instance (R5 P2-02)', async () => {
    const { classifyProbeError } = await import('./probeError.js')
    let resolveA!: (res: Response) => void
    let resolveB!: (res: Response) => void
    let markAStarted!: () => void
    let markBStarted!: () => void
    const startedA = new Promise<void>((r) => { markAStarted = r })
    const startedB = new Promise<void>((r) => { markBStarted = r })
    let callIdx = 0
    const fetcher = vi.fn<typeof fetch>().mockImplementation(() => {
      callIdx += 1
      if (callIdx === 1) {
        markAStarted()
        return new Promise<Response>((r) => { resolveA = r })
      }
      markBStarted()
      return new Promise<Response>((r) => { resolveB = r })
    })

    const sharedProbeProvider = createOpenAiProvider(
      undefined,
      'sk-test-CONCURRENT_1234567890',
      'https://gateway.example/v1',
      { outputMode: 'json_schema', reasoningMode: 'default' },
      { captureUpstreamError: true, fetcher },
    )

    const pA = sharedProbeProvider.generateStructured(request(new AbortController().signal)).catch(e => e)
    const pB = sharedProbeProvider.generateStructured(request(new AbortController().signal)).catch(e => e)
    await Promise.all([startedA, startedB])

    // B finishes BEFORE A with a different flat error code
    resolveB(
      new Response(JSON.stringify({ error: 'quota', code: 'quota_not_enough', message: 'out of quota' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      }),
    )
    resolveA(
      new Response(JSON.stringify({ error: 'auth', code: 'invalid_api_key', message: 'bad key' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      }),
    )

    const [errA, errB] = await Promise.all([pA, pB])
    expect(classifyProbeError(errA, { apiKey: 'sk-test-CONCURRENT_1234567890' })).toMatchObject({
      code: 'unauthorized',
      upstreamCode: 'invalid_api_key',
    })
    expect(classifyProbeError(errB, { apiKey: 'sk-test-CONCURRENT_1234567890' })).toMatchObject({
      code: 'insufficient_balance',
      upstreamCode: 'quota_not_enough',
    })
  })

  it('maps HTTP 200 malformed Responses payloads (`{"choices":[]}`, `{}`, invalid JSON) to output_unparseable with httpStatus 200 and preserves 201 probeHttpStatus (R16 P2-02 / P2-03)', async () => {
    const { classifyProbeError } = await import('./probeError.js')
    for (const [label, body, contentType] of [
      ['chat-shaped choices', JSON.stringify({ choices: [] }), 'application/json'],
      ['empty object', JSON.stringify({}), 'application/json'],
      ['invalid JSON', 'not-valid-json', 'application/json'],
    ] as const) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(body, { status: 200, headers: { 'content-type': contentType } }),
      )
      const err = await createOpenAiProvider(
        undefined,
        'sk-test-R16_RESP_1234567890',
        'https://gateway.example/v1',
        { outputMode: 'json_schema', reasoningMode: 'default' },
        { captureUpstreamError: true, fetcher },
      ).generateStructured(request()).catch(e => e)
      expect(err, label).toBeInstanceOf(LlmError)
      expect(classifyProbeError(err), label).toEqual({
        code: 'output_unparseable',
        category: 'output',
        httpStatus: 200,
        upstreamCode: null,
        upstreamSummary: null,
      })
    }

    // Valid HTTP 201 Responses payload exposes actual probeHttpStatus=201 ONLY when captureUpstreamError=true
    const valid201Body = JSON.stringify({
      id: 'resp_201',
      status: 'completed',
      model: 'gpt-6-luna',
      output_text: '{"ok":false}',
      output: [{ type: 'message', content: [{ type: 'output_text', text: '{"ok":false}' }] }],
      usage: { input_tokens: 1, output_tokens: 1 },
    })
    const probeRes = await createOpenAiProvider(
      undefined,
      'sk-test-R16_RESP_1234567890',
      'https://gateway.example/v1',
      { outputMode: 'json_schema', reasoningMode: 'default' },
      {
        captureUpstreamError: true,
        fetcher: vi.fn<typeof fetch>().mockResolvedValue(
          new Response(valid201Body, { status: 201, headers: { 'content-type': 'application/json' } }),
        ),
      },
    ).generateStructured(request())
    expect(probeRes.probeHttpStatus).toBe(201)
  })
})
