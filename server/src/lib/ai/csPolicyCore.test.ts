import { describe, expect, it } from 'vitest'
import {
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
    // Valid reply citing retained item passes.
    const okReply = validateCsModelOutput({
      raw: {
        action: 'reply',
        replyText: '自动发货商品通常在 5 分钟内发至订单详情页，不支持海外使用。',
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

    // Faithful paraphrase passes.
    expect(
      validateCsModelOutput({
        raw: {
          action: 'reply',
          replyText: '一般发货 3 天内完成，售后支持 10 天，暂不支持海外使用。',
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

    // P2-R2-06: raw citedKnowledgeItemIds length > 10 MUST fail BEFORE deduplication!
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
  })
})
