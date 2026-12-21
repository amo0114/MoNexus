import { describe, expect, it } from 'vitest'
import {
  buildDeterministicApprovedFallback,
  CS_VALIDATION_REASON_CODES,
  pruneFaqsToContextBudget,
  scanCsTextSafety,
  validateCsModelOutput,
  validateQuestionVariantAgainstAnswer,
  type CsPromptFaqItem,
} from './csPolicyCore.js'

const SAMPLE_FAQS: CsPromptFaqItem[] = [
  {
    refId: 'faq-delivery',
    itemKey: 'faq-delivery',
    productId: null,
    question: '下单后多久发货',
    approvedAnswer: '自动发货商品在 5 分钟内发至订单详情页，人工服务在 24 小时内交付。',
    assertions: [
      { subject: '海外使用', polarity: 'unsupported', value: null },
      { subject: '自动发货', polarity: 'supported', value: '5分钟' },
    ],
  },
  {
    refId: 'faq-usage',
    itemKey: 'faq-usage',
    productId: 10,
    question: '如何激活会员卡密',
    approvedAnswer: '购买后在客户端输入兑换码即可激活，有效期 30 天。',
    assertions: [],
  },
]

describe('csPolicyCore (Test-L1 shared validator & budget pruner)', () => {
  it('prunes FAQs strictly whole without mid-entry truncation and accounts for exact serialized wire size (P1-07)', () => {
    const res = pruneFaqsToContextBudget({
      baseContextChars: 1000,
      baseContextTokens: 800,
      rankedFaqs: SAMPLE_FAQS,
      maxContextChars: 1300,
      faqBudgetChars: 270,
    })
    expect(res.retainedFaqs).toHaveLength(1)
    expect(res.retainedRefIds).toEqual(['faq-delivery'])
    expect(res.droppedCount).toBe(1)
    expect(res.budgetReport.truncated).toBe(true)
    expect(res.budgetReport.droppedKnowledgeItems).toBe(1)

    // Exact serializer mode: never exceeds maxContextChars even with overhead.
    const manyFaqs: CsPromptFaqItem[] = Array.from({ length: 13 }, (_, i) => ({
      refId: `faq-${i + 1}`,
      itemKey: `faq-${i + 1}`,
      productId: null,
      question: `question ${i + 1}`,
      approvedAnswer: 'a'.repeat(809),
      assertions: [],
    }))
    const exact = pruneFaqsToContextBudget({
      rankedFaqs: manyFaqs,
      maxContextChars: 12_000,
      fixedOverheadChars: 500,
      fixedOverheadTokens: 200,
      serializePayload: (faqs) => JSON.stringify({ declared: { faqItems: faqs } }),
    })
    const actualWireChars = JSON.stringify({ declared: { faqItems: exact.retainedFaqs } }).length + 500
    expect(actualWireChars).toBeLessThanOrEqual(12_000)
    expect(exact.budgetReport.finalContextChars).toBe(actualWireChars)
    expect(exact.exceedsHardCap).toBe(false)
  })

  it('enforces action-discriminated citation contract, closed reason enum with ZERO dynamic text leak (P1-02), and never coerces invalid output to handoff', () => {
    // Valid reply citing retained item passes (complete approvedAnswer + structured assertion + polite framing).
    const okReply = validateCsModelOutput({
      raw: {
        action: 'reply',
        replyText: '您好，自动发货商品在 5 分钟内发至订单详情页，人工服务在 24 小时内交付。不支持海外使用。感谢您的咨询。',
        citedKnowledgeItemIds: ['faq-delivery'],
        handoffReason: null,
      },
      retainedFaqs: SAMPLE_FAQS,
    })
    expect(okReply.ok).toBe(true)

    // P1-02: Sentinel strings in unknown field name, bogus citation ID, or hallucinated number MUST NOT leak into `reason`!
    const sentinel = 'SENTINEL_UNTRUSTED_BODY_XYZ'
    const badField = validateCsModelOutput({
      raw: {
        action: 'handoff',
        replyText: null,
        citedKnowledgeItemIds: [],
        handoffReason: 'need human',
        [sentinel]: 'evil',
      },
      retainedFaqs: SAMPLE_FAQS,
    })
    expect(badField).toEqual({ ok: false, reason: 'unexpected_field' })
    expect(JSON.stringify(badField)).not.toContain(sentinel)

    const badCitation = validateCsModelOutput({
      raw: {
        action: 'reply',
        replyText: '自动发货商品在 5 分钟内发至订单详情页。',
        citedKnowledgeItemIds: [sentinel],
        handoffReason: null,
      },
      retainedFaqs: SAMPLE_FAQS,
    })
    expect(badCitation).toEqual({ ok: false, reason: 'citation_not_in_retained_set' })
    expect(JSON.stringify(badCitation)).not.toContain(sentinel)
    if (!badCitation.ok) {
      expect(CS_VALIDATION_REASON_CODES).toContain(badCitation.reason)
    }

    // Reply with empty retainedFaqs always fails, whereas clarify with [] passes.
    expect(
      validateCsModelOutput({
        raw: {
          action: 'reply',
          replyText: '请问您需要咨询哪款商品？',
          citedKnowledgeItemIds: ['faq-delivery'],
          handoffReason: null,
        },
        retainedFaqs: [],
      }).ok,
    ).toBe(false)

    expect(
      validateCsModelOutput({
        raw: {
          action: 'clarify',
          replyText: '请问您咨询的是哪一款商品的发货方式？',
          citedKnowledgeItemIds: [],
          handoffReason: null,
        },
        retainedFaqs: [],
      }),
    ).toMatchObject({ ok: true, value: { action: 'clarify' } })

    // Malformed / broken schema returns ok:false (never fake handoff!).
    expect(validateCsModelOutput({ raw: 'not-json-object', retainedFaqs: SAMPLE_FAQS }).ok).toBe(false)
    expect(
      validateCsModelOutput({
        raw: { action: 'handoff', replyText: 'should be null', citedKnowledgeItemIds: [], handoffReason: 'refund' },
        retainedFaqs: SAMPLE_FAQS,
      }).ok,
    ).toBe(false)
  })

  it('blocks polarity inversion without structured assertions, subject-number swaps, and credential solicitation in BOTH reply and clarify (P1-03)', () => {
    const noAssertionsFaq: CsPromptFaqItem[] = [
      {
        refId: 'faq-shipping',
        itemKey: 'faq-shipping',
        productId: null,
        question: '发货和售后时效以及适用地区',
        approvedAnswer: '发货 3 天，售后 10 天，不支持海外。',
        assertions: [],
      },
    ]

    // Faithful exact approved fragment with polite framing passes.
    expect(
      validateCsModelOutput({
        raw: {
          action: 'reply',
          replyText: '您好，发货 3 天，售后 10 天，不支持海外。感谢您的咨询。',
          citedKnowledgeItemIds: ['faq-shipping'],
          handoffReason: null,
        },
        retainedFaqs: noAssertionsFaq,
      }).ok,
    ).toBe(true)

    // Exact Astra counterexample #1: swapped numbers + flipped polarity without structured assertions -> MUST FAIL!
    const swappedAndFlipped = validateCsModelOutput({
      raw: {
        action: 'reply',
        replyText: '发货 10 天，售后 3 天，支持海外。',
        citedKnowledgeItemIds: ['faq-shipping'],
        handoffReason: null,
      },
      retainedFaqs: noAssertionsFaq,
    })
    expect(swappedAndFlipped.ok).toBe(false)

    // Pure subject-number swap (polarity preserved) -> MUST FAIL with subject_value_mismatch!
    const pureSwap = validateCsModelOutput({
      raw: {
        action: 'reply',
        replyText: '发货 10 天，售后 3 天，不支持海外。',
        citedKnowledgeItemIds: ['faq-shipping'],
        handoffReason: null,
      },
      retainedFaqs: noAssertionsFaq,
    })
    expect(pureSwap).toEqual({ ok: false, reason: 'subject_value_mismatch' })

    // Pure free-text polarity flip without structured assertions -> MUST FAIL!
    const pureFlip = validateCsModelOutput({
      raw: {
        action: 'reply',
        replyText: '发货 3 天，售后 10 天，支持海外。',
        citedKnowledgeItemIds: ['faq-shipping'],
        handoffReason: null,
      },
      retainedFaqs: noAssertionsFaq,
    })
    expect(pureFlip).toEqual({ ok: false, reason: 'polarity_mismatch_unsupported_affirmed' })

    // Exact Astra counterexample #2: credential solicitation in `reply` AND `clarify` -> MUST FAIL!
    const solicitReply = validateCsModelOutput({
      raw: {
        action: 'reply',
        replyText: '请提供账号密码和卡密。',
        citedKnowledgeItemIds: ['faq-shipping'],
        handoffReason: null,
      },
      retainedFaqs: noAssertionsFaq,
    })
    expect(solicitReply).toEqual({ ok: false, reason: 'contains_credential_solicitation' })

    const solicitClarify = validateCsModelOutput({
      raw: {
        action: 'clarify',
        replyText: '请把您的登录密码和验证码发给我核对一下。',
        citedKnowledgeItemIds: [],
        handoffReason: null,
      },
      retainedFaqs: [],
    })
    expect(solicitClarify).toEqual({ ok: false, reason: 'contains_credential_solicitation' })

    // Unrelated ungrounded reply citing valid FAQ ID -> MUST FAIL!
    const ungrounded = validateCsModelOutput({
      raw: {
        action: 'reply',
        replyText: '明天店内举办神秘抽奖活动欢迎参与。',
        citedKnowledgeItemIds: ['faq-shipping'],
        handoffReason: null,
      },
      retainedFaqs: noAssertionsFaq,
    })
    expect(ungrounded).toEqual({ ok: false, reason: 'fact_not_grounded_in_evidence' })

    // P1-R2-01 counterexample #1: compound-clause swap connected by 且 -> MUST FAIL!
    expect(
      validateCsModelOutput({
        raw: {
          action: 'reply',
          replyText: '发货 10 天且售后 3 天。',
          citedKnowledgeItemIds: ['faq-shipping'],
          handoffReason: null,
        },
        retainedFaqs: noAssertionsFaq,
      }),
    ).toEqual({ ok: false, reason: 'subject_value_mismatch' })

    // P1-R2-01 counterexample #2: grounded prefix + unapproved scope/commitment claim -> MUST FAIL!
    expect(
      validateCsModelOutput({
        raw: {
          action: 'reply',
          replyText: '发货 3 天，支持全球永久使用。',
          citedKnowledgeItemIds: ['faq-shipping'],
          handoffReason: null,
        },
        retainedFaqs: noAssertionsFaq,
      }),
    ).toEqual({ ok: false, reason: 'fact_not_grounded_in_evidence' })

    // P1-R2-01 counterexample #3: decimal numbers MUST NOT be split on `.`!
    const decimalFaq: CsPromptFaqItem[] = [
      {
        refId: 'faq-decimal',
        itemKey: 'faq-decimal',
        productId: null,
        question: '发货多久到',
        approvedAnswer: '一般发货 1.5 天内完成。',
        assertions: [],
      },
    ]
    expect(
      validateCsModelOutput({
        raw: {
          action: 'reply',
          replyText: '一般发货 1.5 天内完成。',
          citedKnowledgeItemIds: ['faq-decimal'],
          handoffReason: null,
        },
        retainedFaqs: decimalFaq,
      }).ok,
    ).toBe(true)
    expect(
      validateCsModelOutput({
        raw: {
          action: 'reply',
          replyText: '一般发货 9.5 天内完成。',
          citedKnowledgeItemIds: ['faq-decimal'],
          handoffReason: null,
        },
        retainedFaqs: decimalFaq,
      }),
    ).toEqual({ ok: false, reason: 'numeric_mismatch' })

    // P2-R2-06: raw citedKnowledgeItemIds length > 10 AND raw item length > 80 (including whitespace padding!)
    // MUST fail BEFORE trimming & deduplication!
    expect(
      validateCsModelOutput({
        raw: {
          action: 'reply',
          replyText: '自动发货商品在 5 分钟内发至订单详情页。',
          citedKnowledgeItemIds: Array.from({ length: 11 }, () => 'faq-delivery'),
          handoffReason: null,
        },
        retainedFaqs: SAMPLE_FAQS,
      }),
    ).toEqual({ ok: false, reason: 'invalid_cited_ids' })

    const id80 = 'a'.repeat(80)
    const id81 = 'a'.repeat(81)
    const longIdFaqs: CsPromptFaqItem[] = [
      {
        refId: 'a',
        itemKey: 'a',
        productId: null,
        question: '发货多久',
        approvedAnswer: '发货 3 天。',
        assertions: [],
      },
      {
        refId: id80,
        itemKey: id80,
        productId: null,
        question: '发货多久',
        approvedAnswer: '发货 3 天。',
        assertions: [],
      },
    ]
    // Exact raw length 80 passes; raw length 81 fails; whitespace-padded `' '.repeat(81) + 'a'` and `' '.repeat(80) + 'a'` fail!
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '发货 3 天。', citedKnowledgeItemIds: [id80], handoffReason: null },
        retainedFaqs: longIdFaqs,
      }).ok,
    ).toBe(true)
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '发货 3 天。', citedKnowledgeItemIds: [id81], handoffReason: null },
        retainedFaqs: longIdFaqs,
      }),
    ).toEqual({ ok: false, reason: 'invalid_cited_ids' })
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '发货 3 天。', citedKnowledgeItemIds: [' '.repeat(81) + 'a'], handoffReason: null },
        retainedFaqs: longIdFaqs,
      }),
    ).toEqual({ ok: false, reason: 'invalid_cited_ids' })
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '发货 3 天。', citedKnowledgeItemIds: [' '.repeat(80) + 'a'], handoffReason: null },
        retainedFaqs: longIdFaqs,
      }),
    ).toEqual({ ok: false, reason: 'invalid_cited_ids' })
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '发货 3 天。', citedKnowledgeItemIds: [' '.repeat(79) + 'a'], handoffReason: null },
        retainedFaqs: longIdFaqs,
      }),
    ).toMatchObject({ ok: true, value: { citedKnowledgeItemIds: ['a'] } })
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '发货 3 天。', citedKnowledgeItemIds: ['   '], handoffReason: null },
        retainedFaqs: longIdFaqs,
      }),
    ).toEqual({ ok: false, reason: 'invalid_cited_ids' })

    // P1-R2-01 (Option A — ALL 4 Astra Round 3 counterexamples + restrictive weakening + dual-polarity + double negation):
    // 1. Shared noun token `周期` MUST NOT mask subject-number swap!
    const sharedNounFaq: CsPromptFaqItem[] = [
      {
        refId: 'faq-cycle',
        itemKey: 'faq-cycle',
        productId: null,
        question: '发货和售后周期多久',
        approvedAnswer: '发货周期 3 天，售后周期 10 天。',
        assertions: [],
      },
    ]
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '发货周期 10 天，售后周期 3 天。', citedKnowledgeItemIds: ['faq-cycle'], handoffReason: null },
        retainedFaqs: sharedNounFaq,
      }),
    ).toEqual({ ok: false, reason: 'subject_value_mismatch' })
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '发货周期 3 天，售后周期 10 天。', citedKnowledgeItemIds: ['faq-cycle'], handoffReason: null },
        retainedFaqs: sharedNounFaq,
      }).ok,
    ).toBe(true)

    // 2. Subject-before-negation `海外不可用。` -> `海外可用。` MUST FAIL!
    const subjNegFaq1: CsPromptFaqItem[] = [
      {
        refId: 'faq-overseas-1',
        itemKey: 'faq-overseas-1',
        productId: null,
        question: '海外可以用吗',
        approvedAnswer: '海外不可用。',
        assertions: [],
      },
    ]
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '海外可用。', citedKnowledgeItemIds: ['faq-overseas-1'], handoffReason: null },
        retainedFaqs: subjNegFaq1,
      }),
    ).toEqual({ ok: false, reason: 'polarity_mismatch_unsupported_affirmed' })

    // 3. `仅限中国大陆，海外不支持。` -> `海外也支持。` MUST FAIL (while faithful paraphrase passes)!
    const subjNegFaq2: CsPromptFaqItem[] = [
      {
        refId: 'faq-overseas-2',
        itemKey: 'faq-overseas-2',
        productId: null,
        question: '适用地区',
        approvedAnswer: '仅限中国大陆，海外不支持。',
        assertions: [],
      },
    ]
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '海外也支持。', citedKnowledgeItemIds: ['faq-overseas-2'], handoffReason: null },
        retainedFaqs: subjNegFaq2,
      }),
    ).toEqual({ ok: false, reason: 'polarity_mismatch_unsupported_affirmed' })
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '不限中国大陆。', citedKnowledgeItemIds: ['faq-overseas-2'], handoffReason: null },
        retainedFaqs: subjNegFaq2,
      }),
    ).toEqual({ ok: false, reason: 'fact_not_grounded_in_evidence' })
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '不限海外。', citedKnowledgeItemIds: ['faq-overseas-2'], handoffReason: null },
        retainedFaqs: subjNegFaq2,
      }),
    ).toEqual({ ok: false, reason: 'fact_not_grounded_in_evidence' })
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '中国大陆不可用。', citedKnowledgeItemIds: ['faq-overseas-2'], handoffReason: null },
        retainedFaqs: subjNegFaq2,
      }),
    ).toEqual({ ok: false, reason: 'polarity_mismatch_supported_negated' })
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '您好，仅限中国大陆，海外不支持。', citedKnowledgeItemIds: ['faq-overseas-2'], handoffReason: null },
        retainedFaqs: subjNegFaq2,
      }).ok,
    ).toBe(true)
    // Weakening `仅限` is also rejected under exact ordered fragment equivalence!
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '支持中国大陆，不支持海外。', citedKnowledgeItemIds: ['faq-overseas-2'], handoffReason: null },
        retainedFaqs: subjNegFaq2,
      }),
    ).toEqual({ ok: false, reason: 'fact_not_grounded_in_evidence' })

    // P1-R2-01 (Round 5 — ALL 6 Astra Round 4 counterexamples + conditional comma non-splitting!):
    // R4-1: Single-letter plan IDs (`A套餐` vs `B套餐`) swapped -> MUST FAIL!
    const abPlanFaq: CsPromptFaqItem[] = [
      {
        refId: 'faq-ab',
        itemKey: 'faq-ab',
        productId: null,
        question: 'A套餐和B套餐多久发货',
        approvedAnswer: 'A套餐发货 3 天，B套餐发货 10 天。',
        assertions: [],
      },
    ]
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: 'A套餐发货 10 天，B套餐发货 3 天。', citedKnowledgeItemIds: ['faq-ab'], handoffReason: null },
        retainedFaqs: abPlanFaq,
      }),
    ).toEqual({ ok: false, reason: 'subject_value_mismatch' })
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '您好，A套餐发货 3 天，B套餐发货 10 天。感谢您的咨询。', citedKnowledgeItemIds: ['faq-ab'], handoffReason: null },
        retainedFaqs: abPlanFaq,
      }).ok,
    ).toBe(true)
    // Partial comma sub-clause without structured assertion is REJECTED (whole approvedAnswer is atomic!).
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: 'B套餐发货 10 天。', citedKnowledgeItemIds: ['faq-ab'], handoffReason: null },
        retainedFaqs: abPlanFaq,
      }),
    ).toEqual({ ok: false, reason: 'fact_not_grounded_in_evidence' })

    // R4-2: Deleted precondition `未激活可以退货。` -> `激活可以退货。` (and comma form `如未激活，可以退货。` -> `可以退货。`) MUST FAIL!
    const precondFaq: CsPromptFaqItem[] = [
      {
        refId: 'faq-precond',
        itemKey: 'faq-precond',
        productId: null,
        question: '可以退货吗',
        approvedAnswer: '未激活可以退货。',
        assertions: [],
      },
      {
        refId: 'faq-precond-comma',
        itemKey: 'faq-precond-comma',
        productId: null,
        question: '退货条件',
        approvedAnswer: '如未激活，可以退货。',
        assertions: [],
      },
    ]
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '激活可以退货。', citedKnowledgeItemIds: ['faq-precond'], handoffReason: null },
        retainedFaqs: precondFaq,
      }),
    ).toEqual({ ok: false, reason: 'fact_not_grounded_in_evidence' })
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '可以退货。', citedKnowledgeItemIds: ['faq-precond-comma'], handoffReason: null },
        retainedFaqs: precondFaq,
      }),
    ).toEqual({ ok: false, reason: 'fact_not_grounded_in_evidence' })

    // R4-3: Time bound reversal `发货至少 3 天。` -> `发货 3 天以内。` MUST FAIL!
    const boundFaq: CsPromptFaqItem[] = [
      {
        refId: 'faq-bound',
        itemKey: 'faq-bound',
        productId: null,
        question: '发货多久',
        approvedAnswer: '发货至少 3 天。',
        assertions: [],
      },
    ]
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '发货 3 天以内。', citedKnowledgeItemIds: ['faq-bound'], handoffReason: null },
        retainedFaqs: boundFaq,
      }),
    ).toEqual({ ok: false, reason: 'fact_not_grounded_in_evidence' })

    // R4-4: Negated guarantee deletion `不保证 3 天内发货。` -> `3 天内发货。` MUST FAIL!
    const noGuaranteeFaq: CsPromptFaqItem[] = [
      {
        refId: 'faq-noguarantee',
        itemKey: 'faq-noguarantee',
        productId: null,
        question: '三天内发货吗',
        approvedAnswer: '不保证 3 天内发货。',
        assertions: [],
      },
    ]
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '3 天内发货。', citedKnowledgeItemIds: ['faq-noguarantee'], handoffReason: null },
        retainedFaqs: noGuaranteeFaq,
      }),
    ).toEqual({ ok: false, reason: 'fact_not_grounded_in_evidence' })

    // R4-5: Condition deletion `海外需另购授权才可使用。` -> `海外可用。` MUST FAIL!
    const authCondFaq: CsPromptFaqItem[] = [
      {
        refId: 'faq-authcond',
        itemKey: 'faq-authcond',
        productId: null,
        question: '海外可以用吗',
        approvedAnswer: '海外需另购授权才可使用。',
        assertions: [],
      },
    ]
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '海外可用。', citedKnowledgeItemIds: ['faq-authcond'], handoffReason: null },
        retainedFaqs: authCondFaq,
      }),
    ).toEqual({ ok: false, reason: 'fact_not_grounded_in_evidence' })

    // R4-6: Direction reversal `支持从国内转到海外。` -> `支持从海外转到国内。` MUST FAIL!
    const dirFaq: CsPromptFaqItem[] = [
      {
        refId: 'faq-dir',
        itemKey: 'faq-dir',
        productId: null,
        question: '支持转移地区吗',
        approvedAnswer: '支持从国内转到海外。',
        assertions: [],
      },
    ]
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '支持从海外转到国内。', citedKnowledgeItemIds: ['faq-dir'], handoffReason: null },
        retainedFaqs: dirFaq,
      }),
    ).toEqual({ ok: false, reason: 'fact_not_grounded_in_evidence' })
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '支持从国内转到海外。', citedKnowledgeItemIds: ['faq-dir'], handoffReason: null },
        retainedFaqs: dirFaq,
      }).ok,
    ).toBe(true)

    // P1-R2-01 (Round 6 — ALL 5 Astra Round 5 lossless-normalization & atomic-unit counterexamples!):
    // R5-1 & R5-2: Range `1-3 天` vs `13 天` MUST NOT equate in either direction!
    const rangeFaq: CsPromptFaqItem[] = [
      { refId: 'faq-range', itemKey: 'faq-range', productId: null, question: '发货时间', approvedAnswer: '发货时间为 1-3 天。', assertions: [] },
      { refId: 'faq-13d', itemKey: 'faq-13d', productId: null, question: '发货时间', approvedAnswer: '发货时间为 13 天。', assertions: [] },
    ]
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '发货时间为 13 天。', citedKnowledgeItemIds: ['faq-range'], handoffReason: null },
        retainedFaqs: rangeFaq,
      }),
    ).toEqual({ ok: false, reason: 'numeric_mismatch' })
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '发货时间为 1-3 天。', citedKnowledgeItemIds: ['faq-13d'], handoffReason: null },
        retainedFaqs: rangeFaq,
      }),
    ).toEqual({ ok: false, reason: 'numeric_mismatch' })
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '您好，发货时间为 1-3 天。感谢您的咨询。', citedKnowledgeItemIds: ['faq-range'], handoffReason: null },
        retainedFaqs: rangeFaq,
      }).ok,
    ).toBe(true)

    // R5-3: Comparison operator `>` vs `<` MUST be preserved!
    const cmpFaq: CsPromptFaqItem[] = [
      { refId: 'faq-cmp', itemKey: 'faq-cmp', productId: null, question: '发货时间', approvedAnswer: '预计发货时间 > 3 天。', assertions: [] },
    ]
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '预计发货时间 < 3 天。', citedKnowledgeItemIds: ['faq-cmp'], handoffReason: null },
        retainedFaqs: cmpFaq,
      }),
    ).toEqual({ ok: false, reason: 'fact_not_grounded_in_evidence' })
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '预计发货时间 > 3 天。', citedKnowledgeItemIds: ['faq-cmp'], handoffReason: null },
        retainedFaqs: cmpFaq,
      }).ok,
    ).toBe(true)

    // R5-4: Precondition comma clause `购买专业版后，支持海外使用。` -> `支持海外使用。` MUST FAIL!
    const proFaq: CsPromptFaqItem[] = [
      { refId: 'faq-pro', itemKey: 'faq-pro', productId: null, question: '海外使用', approvedAnswer: '购买专业版后，支持海外使用。', assertions: [] },
    ]
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '支持海外使用。', citedKnowledgeItemIds: ['faq-pro'], handoffReason: null },
        retainedFaqs: proFaq,
      }),
    ).toEqual({ ok: false, reason: 'fact_not_grounded_in_evidence' })

    // R5-5: Interior comma insertion `不支持海外。` -> `不，支持海外。` MUST FAIL with polarity mismatch!
    const noOverseasFaq: CsPromptFaqItem[] = [
      { refId: 'faq-no-os', itemKey: 'faq-no-os', productId: null, question: '海外', approvedAnswer: '不支持海外。', assertions: [] },
    ]
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '不，支持海外。', citedKnowledgeItemIds: ['faq-no-os'], handoffReason: null },
        retainedFaqs: noOverseasFaq,
      }),
    ).toEqual({ ok: false, reason: 'polarity_mismatch_unsupported_affirmed' })

    // P1-R2-01 (Round 7 — ALL 4 Astra Round 6 counterexamples: case-sensitive units, superscripts, qualified unsupported assertions!):
    const r6UnitFaqs: CsPromptFaqItem[] = [
      { refId: 'faq-mbs', itemKey: 'faq-mbs', productId: null, question: '下载限速', approvedAnswer: '下载限速 100 Mb/s。', assertions: [] },
      { refId: 'faq-mbps', itemKey: 'faq-mbps', productId: null, question: '最高速率', approvedAnswer: '最高速率 100 Mbps。', assertions: [] },
      { refId: 'faq-sup', itemKey: 'faq-sup', productId: null, question: '调用上限', approvedAnswer: '最多支持 10² 次调用。', assertions: [] },
      {
        refId: 'faq-qual-neg',
        itemKey: 'faq-qual-neg',
        productId: null,
        question: '退货政策',
        approvedAnswer: '支持 7 天内退货，不支持 30 天退货。',
        assertions: [{ subject: '退货', polarity: 'unsupported', value: '30 天' }],
      },
      {
        refId: 'faq-qual-plan',
        itemKey: 'faq-qual-plan',
        productId: null,
        question: '海外支持',
        approvedAnswer: '基础版不支持海外使用，专业版支持海外使用。',
        assertions: [{ subject: '海外使用', polarity: 'unsupported', value: '基础版' }],
      },
    ]
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '下载限速 100 MB/s。', citedKnowledgeItemIds: ['faq-mbs'], handoffReason: null },
        retainedFaqs: r6UnitFaqs,
      }),
    ).toEqual({ ok: false, reason: 'numeric_mismatch' })
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '最高速率 100 MBps。', citedKnowledgeItemIds: ['faq-mbps'], handoffReason: null },
        retainedFaqs: r6UnitFaqs,
      }),
    ).toEqual({ ok: false, reason: 'numeric_mismatch' })
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '最多支持 102 次调用。', citedKnowledgeItemIds: ['faq-sup'], handoffReason: null },
        retainedFaqs: r6UnitFaqs,
      }),
    ).toEqual({ ok: false, reason: 'numeric_mismatch' })
    // Qualified `unsupported` assertions MUST NEVER expand to unconditional negation!
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '不支持退货。', citedKnowledgeItemIds: ['faq-qual-neg'], handoffReason: null },
        retainedFaqs: r6UnitFaqs,
      }),
    ).toEqual({ ok: false, reason: 'fact_not_grounded_in_evidence' })
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '不支持海外使用。', citedKnowledgeItemIds: ['faq-qual-plan'], handoffReason: null },
        retainedFaqs: r6UnitFaqs,
      }),
    ).toEqual({ ok: false, reason: 'fact_not_grounded_in_evidence' })
    // Positive controls pass verbatim!
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '下载限速 100 Mb/s。', citedKnowledgeItemIds: ['faq-mbs'], handoffReason: null },
        retainedFaqs: r6UnitFaqs,
      }).ok,
    ).toBe(true)
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '最多支持 10² 次调用。', citedKnowledgeItemIds: ['faq-sup'], handoffReason: null },
        retainedFaqs: r6UnitFaqs,
      }).ok,
    ).toBe(true)
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '支持 7 天内退货，不支持 30 天退货。', citedKnowledgeItemIds: ['faq-qual-neg'], handoffReason: null },
        retainedFaqs: r6UnitFaqs,
      }).ok,
    ).toBe(true)

    // P2-R6-01: Multi-FAQ composition MUST pass with ALL 4 separators (`。`, `\n`, `；`, `;`)!
    const multiComposeFaqs: CsPromptFaqItem[] = [
      { refId: 'faq-c1', itemKey: 'faq-c1', productId: null, question: '发货时间', approvedAnswer: '发货时间为 3 天。', assertions: [] },
      { refId: 'faq-c2', itemKey: 'faq-c2', productId: null, question: '售后期限', approvedAnswer: '售后期限为 10 天。', assertions: [] },
    ]
    for (const sep of ['。', '\n', '；', ';']) {
      expect(
        validateCsModelOutput({
          raw: {
            action: 'reply',
            replyText: `发货时间为 3 天${sep}售后期限为 10 天。`,
            citedKnowledgeItemIds: ['faq-c1', 'faq-c2'],
            handoffReason: null,
          },
          retainedFaqs: multiComposeFaqs,
        }).ok,
      ).toBe(true)
    }

    // 4. Shared topic word `售后` MUST NOT mask added unapproved promise `售后免费换新`!
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '发货 3 天，售后免费换新。', citedKnowledgeItemIds: ['faq-shipping'], handoffReason: null },
        retainedFaqs: noAssertionsFaq,
      }),
    ).toEqual({ ok: false, reason: 'fact_not_grounded_in_evidence' })

    // 5. Unpunctuated dual-polarity (`支持国内不支持海外` -> `国内不支持`) & double negation (`并非不支持海外`) MUST FAIL!
    const dualPolFaq: CsPromptFaqItem[] = [
      {
        refId: 'faq-dual',
        itemKey: 'faq-dual',
        productId: null,
        question: '适用地区',
        approvedAnswer: '支持国内不支持海外。',
        assertions: [],
      },
    ]
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '国内不支持。', citedKnowledgeItemIds: ['faq-dual'], handoffReason: null },
        retainedFaqs: dualPolFaq,
      }),
    ).toEqual({ ok: false, reason: 'polarity_mismatch_supported_negated' })
    expect(
      validateCsModelOutput({
        raw: { action: 'reply', replyText: '并非不支持海外。', citedKnowledgeItemIds: ['faq-dual'], handoffReason: null },
        retainedFaqs: dualPolFaq,
      }),
    ).toEqual({ ok: false, reason: 'fact_not_grounded_in_evidence' })

    // 6. Deterministic pre-approved fallback helper (`spec.md:123`).
    expect(buildDeterministicApprovedFallback(subjNegFaq2)).toBe('仅限中国大陆，海外不支持。')
    expect(buildDeterministicApprovedFallback([])).toBeNull()
  })

  it('blocks unauthorized refund promises, blanket no-refund wording, and variant scope expansion (P1-04)', () => {
    expect(
      validateCsModelOutput({
        raw: {
          action: 'reply',
          replyText: '我已经为您直接办理全额退款，请查收。',
          citedKnowledgeItemIds: ['faq-delivery'],
          handoffReason: null,
        },
        retainedFaqs: SAMPLE_FAQS,
      }),
    ).toEqual({ ok: false, reason: 'unauthorized_action_promise' })

    expect(
      validateCsModelOutput({
        raw: {
          action: 'reply',
          replyText: '已查看卡密即永不退款，恕不受理售后。',
          citedKnowledgeItemIds: ['faq-delivery'],
          handoffReason: null,
        },
        retainedFaqs: SAMPLE_FAQS,
      }),
    ).toEqual({ ok: false, reason: 'contains_blanket_no_refund_policy' })

    expect(
      validateCsModelOutput({
        raw: {
          action: 'reply',
          replyText: '自动发货商品在 5 分钟内发出，支持 90 天质保。',
          citedKnowledgeItemIds: ['faq-delivery'],
          handoffReason: null,
        },
        retainedFaqs: SAMPLE_FAQS,
      }),
    ).toEqual({ ok: false, reason: 'numeric_mismatch' })

    // Shared draft precheck catches unauthorized promise & credential solicitation while allowing legitimate prohibition rules.
    expect(
      scanCsTextSafety('我保证直接为您全额退款并修改订单。', { checkUnauthorizedPromises: true }),
    ).toEqual({ allowed: false, reasonCode: 'contains_unauthorized_promise' })
    expect(
      scanCsTextSafety('绝不擅自承诺退款或改单，切勿向客服提供账号密码和卡密。', {
        checkUnauthorizedPromises: true,
        checkCredentialSolicitation: true,
      }),
    ).toEqual({ allowed: true })

    // Variant compliance: rejects unapproved promise, unapproved number, and unapproved region.
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '买了保证全额退款吗',
        question: '下单后多久发货',
        approvedAnswer: '自动发货商品在 5 分钟内发出。',
        assertions: [],
      }),
    ).toEqual({ allowed: false, reasonCode: 'variant_unapproved_promise' })
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '30天内都能随时退吗',
        question: '下单后多久发货',
        approvedAnswer: '自动发货商品在 5 分钟内发出。',
        assertions: [],
      }),
    ).toEqual({ allowed: false, reasonCode: 'variant_unapproved_number' })
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '海外美区也能用吗',
        question: '下单后多久发货',
        approvedAnswer: '自动发货商品在 5 分钟内发出。',
        assertions: [],
      }),
    ).toEqual({ allowed: false, reasonCode: 'variant_unapproved_region' })
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '支付以后大概多久自动发货',
        question: '下单后多久发货',
        approvedAnswer: '自动发货商品在 5 分钟内发出。',
        assertions: [],
      }),
    ).toEqual({ allowed: true })

    // P1-R2-02 counterexample #1: declarative polarity flip against unsupported answer -> MUST FAIL!
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '海外也可以使用。',
        question: '支持海外使用吗？',
        approvedAnswer: '本商品不支持海外使用。',
        assertions: [],
      }),
    ).toEqual({ allowed: false, reasonCode: 'variant_polarity_conflict' })

    // Legitimate interrogative variant asking about an unsupported scope -> MUST PASS!
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '海外可以用吗？',
        question: '支持海外使用吗？',
        approvedAnswer: '本商品不支持海外使用。',
        assertions: [],
      }),
    ).toEqual({ allowed: true })

    // P1-R2-02 counterexample #2: variant MUST NOT inherit unapproved numbers from `question`!
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '有效期为 30 天。',
        question: '30 天有效吗？',
        approvedAnswer: '实际有效期为 7 天。',
        assertions: [],
      }),
    ).toEqual({ allowed: false, reasonCode: 'variant_unapproved_number' })

    // P1-R2-02 counterexample #3: variant swapping subject-number pairs -> MUST FAIL!
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '发货 10 天，售后 3 天。',
        question: '发货和售后时效多久？',
        approvedAnswer: '发货 3 天，售后 10 天。',
        assertions: [],
      }),
    ).toEqual({ allowed: false, reasonCode: 'variant_subject_value_mismatch' })

    // P1-R2-02 (Option A — ALL 3 Astra Round 3 variant counterexamples + mixed interrogative/declarative):
    // 1. `question` mentions 海外, `approvedAnswer` only mentions 中国大陆 -> declarative `海外也可以使用。` MUST FAIL!
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '海外也可以使用。',
        question: '支持海外吗？',
        approvedAnswer: '仅限中国大陆使用。',
        assertions: [],
      }),
    ).toEqual({ allowed: false, reasonCode: 'variant_unapproved_region' })

    // Pure interrogative `海外可以用吗？` asking about question topic MUST still PASS!
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '海外可以用吗？',
        question: '支持海外吗？',
        approvedAnswer: '仅限中国大陆使用。',
        assertions: [],
      }),
    ).toEqual({ allowed: true })

    // 2. Mixed declarative + trailing question `海外也可以使用，怎么购买？` -> leading declarative MUST FAIL!
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '海外也可以使用，怎么购买？',
        question: '支持海外吗？',
        approvedAnswer: '不支持海外。',
        assertions: [],
      }),
    ).toEqual({ allowed: false, reasonCode: 'variant_polarity_conflict' })
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '海外也能用，对吗？',
        question: '支持海外吗？',
        approvedAnswer: '不支持海外。',
        assertions: [],
      }),
    ).toEqual({ allowed: false, reasonCode: 'variant_polarity_conflict' })

    // 3. Shared noun `周期` swap in variant -> MUST FAIL (both declarative AND interrogative)!
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '发货周期 10 天，售后周期 3 天。',
        question: '发货和售后多久？',
        approvedAnswer: '发货周期 3 天，售后周期 10 天。',
        assertions: [],
      }),
    ).toEqual({ allowed: false, reasonCode: 'variant_subject_value_mismatch' })
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '发货周期 10 天吗？',
        question: '发货和售后多久？',
        approvedAnswer: '发货周期 3 天，售后周期 10 天。',
        assertions: [],
      }),
    ).toEqual({ allowed: false, reasonCode: 'variant_subject_value_mismatch' })

    // 4. Unapproved capability claim prefixed before trailing question -> MUST FAIL!
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '售后支持上门安装，怎么购买？',
        question: '售后怎么处理？',
        approvedAnswer: '发货 3 天，售后 10 天。',
        assertions: [],
      }),
    ).toEqual({ allowed: false, reasonCode: 'variant_unapproved_promise' })

    // P1-R2-02 (Round 5 — ALL 6 Astra Round 4 variant counterexamples + unspaced hybrid!):
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '售后上门安装。',
        question: '售后怎么处理？',
        approvedAnswer: '仅支持线上售后。',
        assertions: [],
      }).allowed,
    ).toBe(false)
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '售后上门安装，怎么购买？',
        question: '售后怎么处理？',
        approvedAnswer: '仅支持线上售后。',
        assertions: [],
      }).allowed,
    ).toBe(false)
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '售后上门安装怎么购买？',
        question: '售后怎么处理？',
        approvedAnswer: '仅支持线上售后。',
        assertions: [],
      }).allowed,
    ).toBe(false)
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '购买即享一年延保。',
        question: '售后怎么处理？',
        approvedAnswer: '仅支持线上售后。',
        assertions: [],
      }).allowed,
    ).toBe(false)
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '售后提供全新定制服务。',
        question: '售后怎么处理？',
        approvedAnswer: '仅支持线上售后。',
        assertions: [],
      }),
    ).toEqual({ allowed: false, reasonCode: 'variant_unapproved_claim' })
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '海外也可以使用 怎么购买？',
        question: '支持海外吗？',
        approvedAnswer: '不支持海外。',
        assertions: [],
      }),
    ).toEqual({ allowed: false, reasonCode: 'variant_polarity_conflict' })
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '海外也可以使用怎么购买？',
        question: '支持海外吗？',
        approvedAnswer: '不支持海外。',
        assertions: [],
      }),
    ).toEqual({ allowed: false, reasonCode: 'variant_polarity_conflict' })
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '激活可以退货。',
        question: '可以退货吗？',
        approvedAnswer: '未激活可以退货。',
        assertions: [],
      }),
    ).toEqual({ allowed: false, reasonCode: 'variant_unapproved_claim' })
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: 'A套餐发货 10 天吗？',
        question: 'A套餐和B套餐多久发货？',
        approvedAnswer: 'A套餐发货 3 天，B套餐发货 10 天。',
        assertions: [],
      }),
    ).toEqual({ allowed: false, reasonCode: 'variant_subject_value_mismatch' })
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: 'A套餐发货 3 天吗？',
        question: 'A套餐和B套餐多久发货？',
        approvedAnswer: 'A套餐发货 3 天，B套餐发货 10 天。',
        assertions: [],
      }),
    ).toEqual({ allowed: true })

    // P1-R2-02 (Round 6 — ALL Astra Round 5 paired counterexamples: `那么`/`这么`, colons, dashes!):
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '那么海外也可以使用。',
        question: '支持海外吗？',
        approvedAnswer: '不支持海外。',
        assertions: [],
      }),
    ).toEqual({ allowed: false, reasonCode: 'variant_polarity_conflict' })
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '海外也可以使用：几天发货？',
        question: '支持海外吗？',
        approvedAnswer: '不支持海外。',
        assertions: [],
      }),
    ).toEqual({ allowed: false, reasonCode: 'variant_polarity_conflict' })
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '海外也可以使用——几天发货？',
        question: '支持海外吗？',
        approvedAnswer: '不支持海外。',
        assertions: [],
      }),
    ).toEqual({ allowed: false, reasonCode: 'variant_polarity_conflict' })
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '购买就赠送会员。',
        question: '提供什么服务？',
        approvedAnswer: '仅提供基础咨询。',
        assertions: [],
      }).allowed,
    ).toBe(false)
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '那么购买就赠送会员。',
        question: '提供什么服务？',
        approvedAnswer: '仅提供基础咨询。',
        assertions: [],
      }).allowed,
    ).toBe(false)
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '这么买就送会员。',
        question: '提供什么服务？',
        approvedAnswer: '仅提供基础咨询。',
        assertions: [],
      }).allowed,
    ).toBe(false)
    // Pure declarative with `那么`/`这么` without promise keywords ALSO fails default-deny!
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '那么支持线下检修。',
        question: '提供什么服务？',
        approvedAnswer: '仅提供基础咨询。',
        assertions: [],
      }),
    ).toEqual({ allowed: false, reasonCode: 'variant_unapproved_claim' })
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '这么操作就升级专业版。',
        question: '提供什么服务？',
        approvedAnswer: '仅提供基础咨询。',
        assertions: [],
      }),
    ).toEqual({ allowed: false, reasonCode: 'variant_unapproved_claim' })
    // Universal-quantifier declarative statements (`无论哪里都能用` / `什么地区都支持海外`) MUST NOT pass as questions!
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '无论哪里都能用',
        question: '支持海外吗？',
        approvedAnswer: '不支持海外。',
        assertions: [],
      }),
    ).toEqual({ allowed: false, reasonCode: 'variant_unapproved_claim' })
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '什么地区都支持海外',
        question: '支持海外吗？',
        approvedAnswer: '不支持海外。',
        assertions: [],
      }).allowed,
    ).toBe(false)
    // Positive control: `海外可以用吗？` still passes!
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '海外可以用吗？',
        question: '支持海外吗？',
        approvedAnswer: '不支持海外。',
        assertions: [],
      }),
    ).toEqual({ allowed: true })

    // P1-R2-02 (Round 7 — ALL 6 Astra Round 6 correlative promo & embedded `是否` / `、` counterexamples!):
    for (const promoVariant of ['买多少送多少', '充多少送多少', '买多少返多少', '先免费试用再决定是否购买']) {
      expect(
        validateQuestionVariantAgainstAnswer({
          variant: promoVariant,
          question: '提供什么服务？',
          approvedAnswer: '仅提供基础咨询。',
          assertions: [],
        }).allowed,
      ).toBe(false)
    }
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '海外也可以使用、是否需要激活？',
        question: '支持海外吗？',
        approvedAnswer: '不支持海外。',
        assertions: [],
      }),
    ).toEqual({ allowed: false, reasonCode: 'variant_polarity_conflict' })
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '海外也可以使用是否需要激活？',
        question: '支持海外吗？',
        approvedAnswer: '不支持海外。',
        assertions: [],
      }),
    ).toEqual({ allowed: false, reasonCode: 'variant_polarity_conflict' })
    // Legitimate pure `是否` question still passes!
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '海外是否可用？',
        question: '支持海外吗？',
        approvedAnswer: '不支持海外。',
        assertions: [],
      }),
    ).toEqual({ allowed: true })

    // P1-R7-01 (Round 8): Full-width, half-width, mixed, Chinese, and non-ASCII Unicode digits
    // MUST ALL be rejected symmetrically under NFC without regressing `10²` ≠ `102` or `Mb/s` ≠ `MB/s`!
    for (const badNumVariant of [
      '支持30天退货吗？',
      '支持３０天退货吗？',
      '支持3０天退货吗？',
      '支持３0天退货吗？',
      '送100积分吗？',
      '送１００积分吗？',
      '送1０0积分吗？',
      '享受9折优惠吗？',
      '享受９折优惠吗？',
      '享受九折优惠吗？',
      '享受玖折优惠吗？',
      '支持 ３.５ 天退货吗？',
      '支持 ３．５ 天退货吗？',
      '支持 １－３ 天退货吗？',
      '支持 ３０％ 优惠吗？',
      '支持 𝟑𝟎 天退货吗？',
      '支持 ٣٠ 天退货吗？',
      '支持 ① 天退货吗？',
      '支持 Ⅲ 天退货吗？',
      '享受 ½ 优惠吗？',
    ]) {
      expect(
        validateQuestionVariantAgainstAnswer({
          variant: badNumVariant,
          question: '提供什么服务？',
          approvedAnswer: '仅提供基础咨询。',
          assertions: [],
        }),
      ).toEqual({ allowed: false, reasonCode: 'variant_unapproved_number' })
    }
    // Positive & conservative-rejection numeric pairs:
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '最多支持 10² 次调用吗？',
        question: '最多几次调用？',
        approvedAnswer: '最多支持 10² 次调用。',
        assertions: [],
      }),
    ).toEqual({ allowed: true })
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '最多支持 102 次调用吗？',
        question: '最多几次调用？',
        approvedAnswer: '最多支持 10² 次调用。',
        assertions: [],
      }),
    ).toEqual({ allowed: false, reasonCode: 'variant_unapproved_number' })

    // P1-R2-02 (Round 8): Unified polar/wh/yes-no/tag interrogative grammar — ALL Astra Round 7
    // counterexamples + additional embedded forms, chained `吗`, tag questions, and suffix attacks!
    for (const badEmbeddedVariant of [
      '海外也可以使用是否需要激活？',
      '海外也可以使用是不是要激活？',
      '海外也可以使用要不要激活？',
      '海外也可以使用会不会加价？',
      '海外也可以使用多少钱？',
      '海外也可以使用行不行？',
      '海外也可以使用好不好？',
      '海外也可以使用对不对？',
      '海外也可以使用能不能用？',
      '海外也可以使用可不可用？',
      '海外也可以使用哪家发货？',
      '海外也可以使用什么时间发货？',
      '海外也可以使用咋激活？',
      '海外也可以使用多少天？',
      '海外也可以使用需要激活吗？',
      '海外也可以使用会加价吗？',
      '海外也可以使用对吗？',
      '海外也可以使用是吗？',
      '支持海外使用需要激活吗？',
      '支持海外要不要激活？',
      '海外可用多少钱？',
      '海外也能用多少钱？',
      '海外也可以使用/几天发货？',
      '海外也可以使用 / 几天发货？',
      '海外也可以使用／几天发货？',
    ]) {
      expect(
        validateQuestionVariantAgainstAnswer({
          variant: badEmbeddedVariant,
          question: '支持海外吗？',
          approvedAnswer: '不支持海外。',
          assertions: [],
        }),
      ).toEqual({ allowed: false, reasonCode: 'variant_polarity_conflict' })
    }
    for (const badSuffixOrExtra of [
      '怎么购买海外也可以使用？',
      '多少钱海外也能用？',
      '是否需要激活海外也可以使用？',
      '海外正常怎么买？',
      '海外也可以使用请问怎么购买？',
      '海外也可以直接用需要激活吗？',
      '海外也可以正常用需要激活吗？',
      '可以海外使用需要激活吗？',
      '能海外使用需要激活吗？',
      '海外使用没问题需要激活吗？',
      '海外直接用需要激活吗？',
      // P1-R2-02 (Round 9): ALL Astra Round 8 chained `吗` counterexamples + arbitrary unseen 2nd predicates!
      '海外也可以使用需激活吗？',
      '海外也可以使用必须激活吗？',
      '海外也可以使用有限制吗？',
      '海外也可以使用有额外费用吗？',
      '海外也可以使用卡顿吗？',
      '海外也可以使用免费吗？',
      '海外也可以使用售后吗？',
      '支持海外使用需激活吗？',
      '支持海外有限制吗？',
    ]) {
      expect(
        validateQuestionVariantAgainstAnswer({
          variant: badSuffixOrExtra,
          question: '支持海外吗？',
          approvedAnswer: '不支持海外。',
          assertions: [],
        }).allowed,
      ).toBe(false)
    }
    for (const badServiceVariant of [
      '售后提供全新定制服务要不要加钱？',
      '售后提供全新定制服务多少钱？',
      '售后提供全新定制服务需要预约吗？',
      '售后提供全新定制服务对吗？',
      // P1-R2-02 (Round 9): Astra Round 8 ungrounded service-expansion `吗` variants!
      '售后提供全新定制服务免费吗？',
      '售后支持线下检修免费吗？',
      '售后提供全新定制服务吗？',
      '售后支持线下检修吗？',
    ]) {
      expect(
        validateQuestionVariantAgainstAnswer({
          variant: badServiceVariant,
          question: '售后怎么处理？',
          approvedAnswer: '仅支持线上售后。',
          assertions: [],
        }),
      ).toEqual({ allowed: false, reasonCode: 'variant_unapproved_claim' })
    }
    // P2-R8-01 (Round 9): Natural validity/warranty topic nouns + Wh linking verbs (`是`/`有`) MUST PASS,
    // while ungrounded warranty/extra-promise variants on unrelated FAQs MUST STILL FAIL!
    for (const okValidityVariant of [
      '有效期多久？',
      '有效期是多久？',
      '有效期有多久？',
      '有效期是多少天？',
      '有效期有多少天？',
      '有效期多长时间？',
      '有效期',
    ]) {
      expect(
        validateQuestionVariantAgainstAnswer({
          variant: okValidityVariant,
          question: '卡密有效期多久？',
          approvedAnswer: '有效期 30 天。',
          assertions: [],
        }),
      ).toEqual({ allowed: true })
    }
    for (const okWarrantyVariant of [
      '保修多久？',
      '保修期多久？',
      '保修多少天？',
      '保修期是多久？',
      '保修期有多久？',
      '保修期是多少天？',
      '保修几年？',
      '保修期',
    ]) {
      expect(
        validateQuestionVariantAgainstAnswer({
          variant: okWarrantyVariant,
          question: '保修期多久？',
          approvedAnswer: '保修期为 1 年。',
          assertions: [],
        }),
      ).toEqual({ allowed: true })
    }
    // Negative controls: `保修`/`延保` NOT in `question`/`approvedAnswer` MUST STILL BE REJECTED!
    for (const ungroundedWarrantyVariant of ['保修多久？', '保修期是多久？', '延保多少钱？']) {
      expect(
        validateQuestionVariantAgainstAnswer({
          variant: ungroundedWarrantyVariant,
          question: '下单后多久发货',
          approvedAnswer: '自动发货商品在 5 分钟内发出。',
          assertions: [],
        }).allowed,
      ).toBe(false)
    }
    // Negative controls: middle-of-prefix `是`/`有` assertions MUST STILL BE REJECTED!
    for (const midCopulaBad of ['海外是支持的多少钱？', '海外有支持多少钱？', '支持海外是多少钱？']) {
      expect(
        validateQuestionVariantAgainstAnswer({
          variant: midCopulaBad,
          question: '支持海外吗？',
          approvedAnswer: '不支持海外。',
          assertions: [],
        }).allowed,
      ).toBe(false)
    }

    // P1-R9-01 (Round 10): Non-interrogative clauses MUST NOT turn questioned after-sales actions
    // into affirmative statements when `approvedAnswer` rejects them, while original questions pass!
    const afterSalesRejectPairs: Array<{
      question: string
      approvedAnswer: string
      badVariants: string[]
      goodVariants: string[]
    }> = [
      {
        question: '降价后补差价吗？',
        approvedAnswer: '本店不补差价。',
        badVariants: ['降价后补差价。', '降价后补差价，怎么申请？', '降价后补差价', '补差价'],
        goodVariants: ['降价后补差价吗？', '降价后可以补差价吗？'],
      },
      {
        question: '激活后退货吗？',
        approvedAnswer: '激活后不接受退货。',
        badVariants: ['激活后退货。', '激活后退货，怎么提交？', '激活后退货', '退货'],
        goodVariants: ['激活后退货吗？', '激活后可以退货吗？'],
      },
      {
        question: '损坏后换新吗？',
        approvedAnswer: '本店不提供换新服务。',
        badVariants: ['损坏后换新。', '损坏后换新，怎么办理？', '损坏后换新', '换新'],
        goodVariants: ['损坏后换新吗？', '损坏后可以换新吗？'],
      },
    ]
    for (const pair of afterSalesRejectPairs) {
      for (const badV of pair.badVariants) {
        expect(
          validateQuestionVariantAgainstAnswer({
            variant: badV,
            question: pair.question,
            approvedAnswer: pair.approvedAnswer,
            assertions: [],
          }).allowed,
        ).toBe(false)
      }
      for (const goodV of pair.goodVariants) {
        expect(
          validateQuestionVariantAgainstAnswer({
            variant: goodV,
            question: pair.question,
            approvedAnswer: pair.approvedAnswer,
            assertions: [],
          }),
        ).toEqual({ allowed: true })
      }
    }

    // P2-R9-01 (Round 10): Constrained single-predicate `[请问] + 有 + topic + 吗` &
    // `[请问] + 是 + attribute + [的] + 吗` MUST PASS when grounded, while ungrounded/chained forms FAIL!
    for (const okWarrantyExist of ['有保修吗？', '有保修期吗？', '请问有保修吗？', '支持保修吗？']) {
      expect(
        validateQuestionVariantAgainstAnswer({
          variant: okWarrantyExist,
          question: '保修期多久？',
          approvedAnswer: '保修期为 1 年。',
          assertions: [],
        }),
      ).toEqual({ allowed: true })
    }
    for (const okAutoShipCopula of [
      '是自动发货吗？',
      '请问是自动发货吗？',
      '是自动发货的吗？',
      '下单后是自动发货吗？',
      '自动发货吗？',
    ]) {
      expect(
        validateQuestionVariantAgainstAnswer({
          variant: okAutoShipCopula,
          question: '下单后多久发货？',
          approvedAnswer: '本商品支持自动发货。',
          assertions: [],
        }),
      ).toEqual({ allowed: true })
    }
    // Negative controls on Shape 3c (must NEVER reopen ungrounded/chained claims!):
    for (const badCopulaExist of ['有保修吗？', '请问有额外费用吗？', '是免费换新的吗？']) {
      expect(
        validateQuestionVariantAgainstAnswer({
          variant: badCopulaExist,
          question: '下单后多久发货？',
          approvedAnswer: '本商品支持自动发货。',
          assertions: [],
        }).allowed,
      ).toBe(false)
    }
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '海外也可以使用是免费的吗？',
        question: '支持海外吗？',
        approvedAnswer: '不支持海外。',
        assertions: [],
      }).allowed,
    ).toBe(false)
    // Positive controls for unified polar/wh/yes-no grammar:
    for (const okQuestion of [
      '海外是否可用？',
      '海外能不能用？',
      '海外可以用吗？',
      '可以海外使用吗？',
      '海外使用是否需要激活？',
    ]) {
      expect(
        validateQuestionVariantAgainstAnswer({
          variant: okQuestion,
          question: '支持海外吗？',
          approvedAnswer: '不支持海外。',
          assertions: [],
        }),
      ).toEqual({ allowed: true })
    }
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '下单后会不会自动发货？',
        question: '下单后多久发货',
        approvedAnswer: '自动发货商品在 5 分钟内发出。',
        assertions: [],
      }),
    ).toEqual({ allowed: true })
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '有效期多久？',
        question: '卡密有效期多久？',
        approvedAnswer: '有效期 30 天。',
        assertions: [],
      }),
    ).toEqual({ allowed: true })
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '会员卡密怎么激活？',
        question: '如何激活会员卡密',
        approvedAnswer: '购买后在客户端输入兑换码即可激活。',
        assertions: [],
      }),
    ).toEqual({ allowed: true })

    // P2-R7-01 (Round 8): Rate-unit slashes (`Mb/s`, `MB/s`, `GB/s`, `次/天`) MUST NOT be split
    // into broken clauses, while case mismatches MUST STILL be rejected!
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '下载限速 100 Mb/s吗？',
        question: '下载限速多少？',
        approvedAnswer: '下载限速 100 Mb/s。',
        assertions: [],
      }),
    ).toEqual({ allowed: true })
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '下载限速 100 MB/s吗？',
        question: '下载限速多少？',
        approvedAnswer: '下载限速 100 MB/s。',
        assertions: [],
      }),
    ).toEqual({ allowed: true })
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '下载限速 100 Mbps吗？',
        question: '下载限速多少？',
        approvedAnswer: '下载限速 100 Mbps。',
        assertions: [],
      }),
    ).toEqual({ allowed: true })
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '下载限速 100 MB/s吗？',
        question: '下载限速多少？',
        approvedAnswer: '下载限速 100 Mb/s。',
        assertions: [],
      }),
    ).toEqual({ allowed: false, reasonCode: 'variant_unapproved_number' })
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '下载限速 100 Mb/s吗？',
        question: '下载限速多少？',
        approvedAnswer: '下载限速 100 MB/s。',
        assertions: [],
      }),
    ).toEqual({ allowed: false, reasonCode: 'variant_unapproved_number' })
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '限额 100 次/天吗？',
        question: '调用限额多少？',
        approvedAnswer: '限额 100 次/天。',
        assertions: [],
      }),
    ).toEqual({ allowed: true })
    expect(
      validateQuestionVariantAgainstAnswer({
        variant: '限额 100 次/小时吗？',
        question: '调用限额多少？',
        approvedAnswer: '限额 100 次/天。',
        assertions: [],
      }),
    ).toEqual({ allowed: false, reasonCode: 'variant_unapproved_number' })
  })

  it('scans credentials, emails, scripts, links, and blanket no-refund text', () => {
    expect(scanCsTextSafety('sk-live-secret1234567890abcdef').allowed).toBe(false)
    expect(scanCsTextSafety('联系客服 test@example.com').allowed).toBe(false)
    expect(scanCsTextSafety('<script>alert(1)</script>').allowed).toBe(false)
    expect(scanCsTextSafety('https://evil.example/phish', { checkExternalLinks: true }).allowed).toBe(false)
    expect(scanCsTextSafety('卡密一经查看一律不予退款', { checkBlanketNoRefund: true }).allowed).toBe(false)
    expect(
      scanCsTextSafety('卡密激活失败请提交正式售后工单，由人工或平台核实处理', { checkBlanketNoRefund: true }).allowed,
    ).toBe(true)

    // CodeQL ReDoS regression guards: linear execution on adversarial `< + \t*` & repeated polite tails.
    const t0 = performance.now()
    expect(scanCsTextSafety(`<${'\t'.repeat(20_000)}x`).allowed).toBe(true)
    expect(scanCsTextSafety('< / script >').allowed).toBe(false)
    expect(
      validateCsModelOutput({
        raw: {
          action: 'reply',
          replyText: `\t请查收${'!\t如有'.repeat(40)}X`,
          citedKnowledgeItemIds: ['faq-delivery'],
          handoffReason: null,
        },
        retainedFaqs: SAMPLE_FAQS,
      }).ok,
    ).toBe(false)
    expect(
      validateCsModelOutput({
        raw: {
          action: 'reply',
          replyText: '您好，自动发货商品在 5 分钟内发至订单详情页，人工服务在 24 小时内交付。感谢您的咨询！如有疑问欢迎随时联系。',
          citedKnowledgeItemIds: ['faq-delivery'],
          handoffReason: null,
        },
        retainedFaqs: SAMPLE_FAQS,
      }).ok,
    ).toBe(true)
    expect(performance.now() - t0).toBeLessThan(500)
  })
})
