import { afterEach, describe, expect, it, vi } from 'vitest'
import { config } from '../../config/index.js'
import {
  discoverChannelModelMetadata,
  extractChannelModelMetadata,
  MAX_DISCOVERY_MODEL_ITEMS,
  MAX_DISCOVERY_RESPONSE_BYTES,
} from './modelDiscovery.js'
import {
  buildChannelModelIdentity,
  computeConservativeContextWindow,
  computeEffectiveInputTokens,
  evaluateCsFeatureCapabilities,
  evidenceNoteContainsPotentialSecret,
  resolveChannelModelCapabilities,
  type ModelRegistryRowLike,
} from './modelRegistry.js'
import {
  BUILTIN_CATALOG_VERSION,
  lookupBuiltinModelReference,
  lookupBuiltinOfficialModel,
  resolveTrustedModelContextWindowTokens,
} from './modelWindows.js'

const origHardDisabled = config.ai.outboundHardDisabled

afterEach(() => {
  config.ai.outboundHardDisabled = origHardDisabled
  vi.restoreAllMocks()
})

function makeRegistryRow(overrides: Partial<ModelRegistryRowLike> = {}): ModelRegistryRowLike {
  const protocol = (overrides.protocol ?? 'openai_responses') as 'openai_responses' | 'openai_chat' | 'anthropic_messages'
  const baseUrlNormalized = overrides.baseUrlNormalized ?? 'https://api.openai.com/v1'
  const modelId = overrides.modelId ?? 'gpt-4o-mini'
  const identity = buildChannelModelIdentity(protocol, baseUrlNormalized, modelId)!
  return {
    id: 1,
    channelKeyHash: identity.channelKeyHash,
    protocol: identity.protocol,
    baseUrlNormalized: identity.baseUrlNormalized,
    modelId: identity.modelId,
    status: 'enabled',
    contextWindowTokens: 65_536,
    maxInputTokens: null,
    maxOutputTokens: 4_096,
    sourceKind: 'channel_models',
    evidenceNote: '渠道文档核实 2026-12-22',
    verifiedAt: new Date('2026-12-22T00:00:00Z'),
    pendingRevision: 0,
    pendingCapabilities: null,
    probeStatus: 'passed',
    probeRevision: 1,
    version: 2,
    capabilityRevision: 1,
    ...overrides,
  }
}

describe('model channel registry pure infrastructure (R01–R04, R10, R16–R19, R21, R29)', () => {
  it('R01–R03: strictly isolates official built-in models by (protocol, baseUrlNormalized, exact case-sensitive modelId)', () => {
    // Official direct triples match
    expect(lookupBuiltinOfficialModel('openai_responses', 'https://api.openai.com/v1', 'gpt-4o-mini')).toMatchObject({
      vendor: 'openai',
      contextWindowTokens: 128_000,
      maxOutputTokens: 16_384,
    })
    expect(lookupBuiltinOfficialModel('openai_chat', 'https://api.deepseek.com/v1', 'deepseek-chat')).toMatchObject({
      vendor: 'deepseek',
      contextWindowTokens: 64_000,
      maxOutputTokens: 8_192,
    })
    expect(lookupBuiltinOfficialModel('anthropic_messages', 'https://api.anthropic.com/v1', 'claude-sonnet-4-20250514')).toMatchObject({
      vendor: 'anthropic',
      contextWindowTokens: 200_000,
      maxOutputTokens: 8_192,
    })
    expect(
      resolveTrustedModelContextWindowTokens(
        'openai_chat',
        'https://dashscope.aliyuncs.com/compatible-mode/v1',
        'qwen-plus',
      ),
    ).toBe(128_000)

    // Third-party relays NEVER inherit official built-in trust (R01)
    expect(lookupBuiltinOfficialModel('openai_chat', 'https://api.oai-o.com/v1', 'gpt-4o-mini')).toBeNull()
    expect(lookupBuiltinOfficialModel('openai_responses', 'https://openrouter.ai/api/v1', 'openai/gpt-4o-mini')).toBeNull()
    expect(lookupBuiltinOfficialModel('openai_chat', 'https://api.oai-o.com/v1', 'deepseek-v4.1-flash')).toBeNull()

    // Case sensitivity, path, port, and protocol isolation (R02)
    expect(lookupBuiltinOfficialModel('openai_responses', 'https://api.openai.com/v1', 'GPT-4O-MINI')).toBeNull()
    expect(lookupBuiltinOfficialModel('openai_responses', 'https://api.openai.com/v2', 'gpt-4o-mini')).toBeNull()
    expect(lookupBuiltinOfficialModel('openai_responses', 'https://api.openai.com:8443/v1', 'gpt-4o-mini')).toBeNull()
    expect(lookupBuiltinOfficialModel('anthropic_messages', 'https://api.openai.com/v1', 'gpt-4o-mini')).toBeNull()
    expect(lookupBuiltinOfficialModel('openai_responses', 'https://api.openai.com/v1', 'openai/gpt-4o-mini')).toBeNull()

    // Host case & trailing slash normalize, while path case and modelId case stay distinct
    const idA = buildChannelModelIdentity('openai_chat', 'https://API.OAI-O.COM/TenantA/v1/', 'DeepSeek-V4')!
    const idB = buildChannelModelIdentity('openai_chat', 'https://api.oai-o.com/TenantA/v1', 'DeepSeek-V4')!
    const idDiffPathCase = buildChannelModelIdentity('openai_chat', 'https://api.oai-o.com/tenanta/v1', 'DeepSeek-V4')!
    const idDiffModelCase = buildChannelModelIdentity('openai_chat', 'https://api.oai-o.com/TenantA/v1', 'deepseek-v4')!
    const idDiffPort = buildChannelModelIdentity('openai_chat', 'https://api.oai-o.com:8443/TenantA/v1', 'DeepSeek-V4')!
    expect(idA.channelKeyHash).toBe(idB.channelKeyHash)
    expect(idA.channelKeyHash).not.toBe(idDiffPathCase.channelKeyHash)
    expect(idA.channelKeyHash).not.toBe(idDiffModelCase.channelKeyHash)
    expect(idA.channelKeyHash).not.toBe(idDiffPort.channelKeyHash)

    // Display-only reference lookup works for hints, NEVER for runtime resolution (R03)
    expect(lookupBuiltinModelReference('openai/gpt-4o-mini')?.contextWindowTokens).toBe(128_000)
    const relayRes = resolveChannelModelCapabilities({
      protocol: 'openai_chat',
      baseUrl: 'https://api.oai-o.com/v1',
      model: 'openai/gpt-4o-mini',
      registryRow: null,
    })
    expect(relayRes.status).toBe('unknown')
    expect(relayRes.replyEligible).toBe(false)
    expect(relayRes.previewEligible).toBe(false)
    expect(relayRes.draftEligible).toBe(false)
  })

  it('R04: enforces 4-state 3-layer precedence and explicit disabled NEVER falls back to official built-in', () => {
    // 1. Explicit disabled blocks even official direct model
    const disabledRow = makeRegistryRow({ status: 'disabled', contextWindowTokens: null, maxOutputTokens: null })
    const blocked = resolveChannelModelCapabilities({
      protocol: 'openai_responses',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      registryRow: disabledRow,
    })
    expect(blocked.status).toBe('blocked')
    expect(blocked.source).toBe('disabled')
    expect(blocked.replyEligible).toBe(false)
    expect(blocked.previewEligible).toBe(false)
    expect(blocked.draftEligible).toBe(false)

    // 2. Enabled custom row overrides official built-in (including smaller verified window)
    const enabledRow = makeRegistryRow({ status: 'enabled', contextWindowTokens: 32_768, maxOutputTokens: 2_048, capabilityRevision: 3 })
    const overridden = resolveChannelModelCapabilities({
      protocol: 'openai_responses',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      registryRow: enabledRow,
    })
    expect(overridden.status).toBe('trusted')
    expect(overridden.source).toBe('registry')
    expect(overridden.contextWindowTokens).toBe(32_768)
    expect(overridden.capabilityRevision).toBe('registry:1:v3')

    // 3. Pending row on non-builtin channel returns pending & NOT trusted
    const pendingRelay = makeRegistryRow({
      protocol: 'openai_chat',
      baseUrlNormalized: 'https://api.oai-o.com/v1',
      modelId: 'deepseek-v4.1-flash',
      status: 'pending',
      contextWindowTokens: null,
      maxOutputTokens: null,
      pendingRevision: 1,
      pendingCapabilities: { contextWindowTokens: 65_536, maxInputTokens: null, maxOutputTokens: 4_096 },
    })
    const pendingRes = resolveChannelModelCapabilities({
      protocol: 'openai_chat',
      baseUrl: 'https://api.oai-o.com/v1',
      model: 'deepseek-v4.1-flash',
      registryRow: pendingRelay,
    })
    expect(pendingRes.status).toBe('pending')
    expect(pendingRes.source).toBe('pending_registration')
    expect(pendingRes.replyEligible).toBe(false)
    expect(pendingRes.previewEligible).toBe(false)
    expect(pendingRes.draftEligible).toBe(false)

    // 4. Official built-in remains active while an unverified override is pending (Astra R2 §4.1)
    const pendingOfficial = makeRegistryRow({
      status: 'pending',
      contextWindowTokens: null,
      maxOutputTokens: null,
      pendingRevision: 1,
      pendingCapabilities: { contextWindowTokens: 32_768, maxInputTokens: null, maxOutputTokens: 2_048 },
    })
    const builtinKept = resolveChannelModelCapabilities({
      protocol: 'openai_responses',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      registryRow: pendingOfficial,
    })
    expect(builtinKept.status).toBe('trusted')
    expect(builtinKept.source).toBe('builtin')
    expect(builtinKept.catalogVersion).toBe(BUILTIN_CATALOG_VERSION)
    expect(builtinKept.hasPendingRevision).toBe(true)

    // 5. DB read error fails closed (NEVER silently falls back to built-in!)
    const readErr = resolveChannelModelCapabilities({
      protocol: 'openai_responses',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      registryRow: null,
      registryReadError: true,
    })
    expect(readErr.status).toBe('unknown')
    expect(readErr.capabilityRevision).toBe('registry_read_error')
    expect(readErr.replyEligible).toBe(false)
  })

  it('R10: enforces per-feature contextWindow, maxInputTokens, and maxOutputTokens capability floors', () => {
    // 9,728 window + 1,024 output => reply & preview OK, draft rejected
    const minReply = evaluateCsFeatureCapabilities({
      contextWindowTokens: 9_728,
      maxInputTokens: null,
      maxOutputTokens: 1_024,
    })
    expect(minReply.replyEligible).toBe(true)
    expect(minReply.previewEligible).toBe(true)
    expect(minReply.draftEligible).toBe(false)
    expect(minReply.capabilityDeficits).toEqual(['max_output_below_draft_minimum'])

    // 9,727 window => all rejected
    const tooSmallWindow = evaluateCsFeatureCapabilities({
      contextWindowTokens: 9_727,
      maxInputTokens: null,
      maxOutputTokens: 2_048,
    })
    expect(tooSmallWindow.replyEligible).toBe(false)
    expect(tooSmallWindow.previewEligible).toBe(false)
    expect(tooSmallWindow.draftEligible).toBe(false)
    expect(tooSmallWindow.capabilityDeficits).toContain('context_window_below_cs_minimum')

    // maxInputTokens < 8,192 => all rejected even if contextWindow is 128k
    const smallInput = evaluateCsFeatureCapabilities({
      contextWindowTokens: 128_000,
      maxInputTokens: 8_191,
      maxOutputTokens: 4_096,
    })
    expect(smallInput.replyEligible).toBe(false)
    expect(smallInput.capabilityDeficits).toContain('max_input_below_cs_minimum')

    // Null maxOutputTokens => unverified output blocks reply/preview/draft
    const nullOutput = evaluateCsFeatureCapabilities({
      contextWindowTokens: 65_536,
      maxInputTokens: null,
      maxOutputTokens: null,
    })
    expect(nullOutput.replyEligible).toBe(false)
    expect(nullOutput.previewEligible).toBe(false)
    expect(nullOutput.draftEligible).toBe(false)
    expect(nullOutput.capabilityDeficits).toContain('max_output_unverified')

    // 16k window + 2048 output => all 3 eligible
    const full = evaluateCsFeatureCapabilities({
      contextWindowTokens: 16_384,
      maxInputTokens: 12_000,
      maxOutputTokens: 2_048,
    })
    expect(full.replyEligible).toBe(true)
    expect(full.previewEligible).toBe(true)
    expect(full.draftEligible).toBe(true)
    expect(full.capabilityDeficits).toEqual([])

    // Effective input formula takes min(featureMaxInput, maxInputTokens, contextWindow - reservedOutput - safetyMargin)
    expect(
      computeEffectiveInputTokens({
        featureMaxInputTokens: 12_000,
        contextWindowTokens: 9_728,
        maxInputTokens: null,
        reservedOutputTokens: 1_024,
        safetyMarginTokens: 512,
      }),
    ).toBe(8_192)
    expect(
      computeEffectiveInputTokens({
        featureMaxInputTokens: 12_000,
        contextWindowTokens: 65_536,
        maxInputTokens: 9_000,
        reservedOutputTokens: 1_024,
        safetyMarginTokens: 512,
      }),
    ).toBe(9_000)
  })

  it('R16: conservative integer tier floor maps declared context windows safely without over-estimation', () => {
    expect(computeConservativeContextWindow(4_096)).toBe(4_096)
    expect(computeConservativeContextWindow(8_192)).toBe(8_192)
    expect(computeConservativeContextWindow(10_000)).toBe(9_728)
    expect(computeConservativeContextWindow(32_768)).toBe(32_768)
    expect(computeConservativeContextWindow(65_536)).toBe(65_536)
    expect(computeConservativeContextWindow(128_000)).toBe(98_304)
    expect(computeConservativeContextWindow(131_072)).toBe(131_072)
    expect(computeConservativeContextWindow(200_000)).toBe(196_608)
    expect(computeConservativeContextWindow(262_144)).toBe(262_144)
    expect(computeConservativeContextWindow(500_000)).toBe(262_144)
    expect(computeConservativeContextWindow(1_048_576)).toBe(1_000_000)
    expect(computeConservativeContextWindow(2_500_000)).toBe(2_000_000)
    expect(computeConservativeContextWindow(3_999)).toBeNull()
  })

  it('R17–R19 & R21: bounded discovery enforces 2 MiB streaming cap, 5000-item cap, max_tokens isolation, cross-channel referenceOnly, and hard-disabled', async () => {
    // R18: ambiguous max_tokens is recorded display-only and NEVER prefills context or output
    const extracted = extractChannelModelMetadata([
      {
        id: 'deepseek-v4.1-flash',
        context_length: 131_072,
        context_window: 32_768,
        max_tokens: 99_999,
        max_output_tokens: 4_096,
        nested: { context_length: 999_999 }, // ignored: non-recursive!
      },
    ])
    expect(extracted.hasConflict).toBe(true)
    expect(extracted.declaredMinContextTokens).toBe(32_768)
    expect(extracted.suggestedContextWindowTokens).toBe(32_768)
    expect(extracted.suggestedMaxOutputTokens).toBe(4_096)
    const maxTokensEv = extracted.evidences.find((e) => e.field === 'max_tokens')
    expect(maxTokensEv).toMatchObject({ semantic: 'ambiguous_max_tokens', trustedForPrefill: false })

    // Only max_tokens present => NO prefill suggestion at all!
    const onlyAmbiguous = extractChannelModelMetadata([{ id: 'x', max_tokens: 65_536 }])
    expect(onlyAmbiguous.suggestedContextWindowTokens).toBeNull()
    expect(onlyAmbiguous.suggestedMaxOutputTokens).toBeNull()

    // R17a: response > 2 MiB uncompressed stream aborts and returns `response_too_large`
    const bigChunk = new Uint8Array(MAX_DISCOVERY_RESPONSE_BYTES / 2 + 1024)
    let chunksPulled = 0
    const oversizeStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksPulled += 1
        controller.enqueue(bigChunk)
        if (chunksPulled >= 3) controller.close()
      },
    })
    const oversizeReport = await discoverChannelModelMetadata({
      protocol: 'openai_chat',
      baseUrl: 'https://api.oai-o.com/v1',
      modelId: 'deepseek-v4.1-flash',
      apiKey: 'sk-test-1234567890123456',
      fetcher: vi.fn().mockResolvedValue(new Response(oversizeStream, { status: 200 })),
    })
    expect(oversizeReport.status).toBe('response_too_large')
    expect(oversizeReport.suggestedContextWindowTokens).toBeNull()

    // R17b: catalog > 5,000 items with target after index 5,000 returns `partial_catalog`
    const manyItems = Array.from({ length: MAX_DISCOVERY_MODEL_ITEMS + 2 }, (_, idx) => ({
      id: idx === MAX_DISCOVERY_MODEL_ITEMS + 1 ? 'deepseek-v4.1-flash' : `m-${idx}`,
      context_length: 131_072,
    }))
    const partialReport = await discoverChannelModelMetadata({
      protocol: 'openai_chat',
      baseUrl: 'https://api.oai-o.com/v1',
      modelId: 'deepseek-v4.1-flash',
      apiKey: 'sk-test-1234567890123456',
      fetcher: vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ data: manyItems }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    })
    expect(partialReport.status).toBe('partial_catalog')
    expect(partialReport.scannedCount).toBe(MAX_DISCOVERY_MODEL_ITEMS)
    expect(partialReport.suggestedContextWindowTokens).toBeNull()

    // R19: third-party relay listing official ID without metadata keeps suggestedContextWindowTokens=null
    // and marks officialReference as referenceOnly=true (NEVER auto-fills official direct values!)
    const relayRefReport = await discoverChannelModelMetadata({
      protocol: 'openai_chat',
      baseUrl: 'https://api.oai-o.com/v1',
      modelId: 'gpt-4o-mini',
      apiKey: 'sk-test-1234567890123456',
      fetcher: vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ data: [{ id: 'gpt-4o-mini' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    })
    expect(relayRefReport.status).toBe('metadata_missing')
    expect(relayRefReport.suggestedContextWindowTokens).toBeNull()
    expect(relayRefReport.officialReference).toMatchObject({
      vendor: 'openai',
      modelId: 'gpt-4o-mini',
      sameOfficialChannel: false,
      referenceOnly: true,
    })

    // R21: AI_OUTBOUND_HARD_DISABLED blocks discovery with ZERO network calls
    config.ai.outboundHardDisabled = true
    const spyFetch = vi.fn()
    const hardDisabledReport = await discoverChannelModelMetadata({
      protocol: 'openai_chat',
      baseUrl: 'https://api.oai-o.com/v1',
      modelId: 'deepseek-v4.1-flash',
      apiKey: 'sk-test-1234567890123456',
      fetcher: spyFetch,
    })
    expect(hardDisabledReport.status).toBe('hard_disabled')
    expect(spyFetch).not.toHaveBeenCalled()
    config.ai.outboundHardDisabled = false

    // P1-02: Below-minimum positive integer declarations MUST NOT be dropped or coerced into null/inflated!
    const lowDecl = extractChannelModelMetadata([
      {
        context_length: 131_072,
        context_window: 2_048,
        max_input_tokens: 512,
        max_output_tokens: 128,
        max_completion_tokens: 2_048,
      },
    ])
    expect(lowDecl.hasBelowMinimumDeclaration).toBe(true)
    expect(lowDecl.hasConflict).toBe(true)
    expect(lowDecl.declaredMinContextTokens).toBe(2_048)
    expect(lowDecl.suggestedContextWindowTokens).toBeNull()
    expect(lowDecl.suggestedMaxInputTokens).toBeNull()
    expect(lowDecl.suggestedMaxOutputTokens).toBeNull()
    expect(lowDecl.evidences.every((e) => e.trustedForPrefill === false)).toBe(true)

    // P1-03a: 10s deadline MUST cover response body streaming, NOT just headers!
    let slowStreamCancelled = false
    const slowBody = new ReadableStream<Uint8Array>({
      start(controller) {
        setTimeout(() => {
          if (!slowStreamCancelled) {
            try {
              controller.enqueue(new TextEncoder().encode(JSON.stringify({ data: [] })))
              controller.close()
            } catch {
              // already cancelled
            }
          }
        }, 120)
      },
      cancel() {
        slowStreamCancelled = true
      },
    })
    const slowBodyReport = await discoverChannelModelMetadata({
      protocol: 'openai_chat',
      baseUrl: 'https://api.oai-o.com/v1',
      modelId: 'deepseek-v4.1-flash',
      apiKey: 'sk-test-1234567890123456',
      timeoutMs: 25,
      fetcher: vi.fn().mockResolvedValue(new Response(slowBody, { status: 200 })),
    })
    expect(slowBodyReport.status).toBe('timeout')
    expect(slowStreamCancelled).toBe(true)

    // P1-03b: Mid-stream read error maps to closed `unavailable` without escaping as unhandled exception!
    const brokenBody = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error('ECONNRESET mid-stream'))
      },
    })
    const brokenBodyReport = await discoverChannelModelMetadata({
      protocol: 'openai_chat',
      baseUrl: 'https://api.oai-o.com/v1',
      modelId: 'deepseek-v4.1-flash',
      apiKey: 'sk-test-1234567890123456',
      fetcher: vi.fn().mockResolvedValue(new Response(brokenBody, { status: 200 })),
    })
    expect(brokenBodyReport.status).toBe('unavailable')

    // P1-R2-03: Official direct channel returning lower max_input/max_output without total context window
    // MUST mark `officialReference.referenceOnly = true` so official built-in specs NEVER overwrite lower limits!
    const partialOfficialReport = await discoverChannelModelMetadata({
      protocol: 'openai_responses',
      baseUrl: 'https://api.openai.com/v1',
      modelId: 'gpt-4o-mini',
      apiKey: 'sk-test-1234567890123456',
      fetcher: vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            data: [{ id: 'gpt-4o-mini', max_input_tokens: 4_096, max_output_tokens: 512 }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      ),
    })
    expect(partialOfficialReport.status).toBe('matched')
    expect(partialOfficialReport.suggestedContextWindowTokens).toBeNull()
    expect(partialOfficialReport.suggestedMaxInputTokens).toBe(4_096)
    expect(partialOfficialReport.suggestedMaxOutputTokens).toBe(512)
    expect(partialOfficialReport.officialReference?.sameOfficialChannel).toBe(true)
    expect(partialOfficialReport.officialReference?.referenceOnly).toBe(true)

    // P1-R3-02: Non-authoritative failure statuses (429 / timeout / unavailable / not_listed) on an official
    // direct channel MUST keep `officialReference.referenceOnly = true`, whereas an authoritative
    // `metadata_missing` response with zero limit declarations allows `referenceOnly = false`.
    const rateLimitedOfficial = await discoverChannelModelMetadata({
      protocol: 'openai_responses',
      baseUrl: 'https://api.openai.com/v1',
      modelId: 'gpt-4o-mini',
      apiKey: 'sk-test-1234567890123456',
      fetcher: vi.fn().mockResolvedValue(new Response('{}', { status: 429 })),
    })
    expect(rateLimitedOfficial.status).toBe('rate_limited')
    expect(rateLimitedOfficial.officialReference?.sameOfficialChannel).toBe(true)
    expect(rateLimitedOfficial.officialReference?.referenceOnly).toBe(true)

    const unavailableOfficial = await discoverChannelModelMetadata({
      protocol: 'openai_responses',
      baseUrl: 'https://api.openai.com/v1',
      modelId: 'gpt-4o-mini',
      apiKey: 'sk-test-1234567890123456',
      fetcher: vi.fn().mockRejectedValue(new Error('ECONNRESET')),
    })
    expect(unavailableOfficial.status).toBe('unavailable')
    expect(unavailableOfficial.officialReference?.referenceOnly).toBe(true)

    const cleanOfficialMetadataMissing = await discoverChannelModelMetadata({
      protocol: 'openai_responses',
      baseUrl: 'https://api.openai.com/v1',
      modelId: 'gpt-4o-mini',
      apiKey: 'sk-test-1234567890123456',
      fetcher: vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ data: [{ id: 'gpt-4o-mini', object: 'model' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    })
    expect(cleanOfficialMetadataMissing.status).toBe('metadata_missing')
    expect(cleanOfficialMetadataMissing.officialReference?.sameOfficialChannel).toBe(true)
    expect(cleanOfficialMetadataMissing.officialReference?.referenceOnly).toBe(false)
  })

  it('R29: rejects secret-like patterns in evidenceNote while allowing clean audit text', () => {
    expect(evidenceNoteContainsPotentialSecret('sk-live-secret1234567890')).toBe(true)
    expect(evidenceNoteContainsPotentialSecret('Bearer eyJhbGciOiJIUzI1NiJ9.abcdef')).toBe(true)
    expect(evidenceNoteContainsPotentialSecret('x-api-key: secret-val')).toBe(true)
    expect(evidenceNoteContainsPotentialSecret('-----BEGIN PRIVATE KEY-----')).toBe(true)
    expect(evidenceNoteContainsPotentialSecret('中转站 api.oai-o.com 文档 2026-12-22 核实 128k 窗口')).toBe(false)
  })
})
