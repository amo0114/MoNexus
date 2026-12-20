import { describe, expect, it } from 'vitest'
import {
  pruneFaqsToContextBudget,
  scanCsTextSafety,
  validateCsModelOutput,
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
  it('prunes FAQs strictly whole without mid-entry truncation', () => {
    const res = pruneFaqsToContextBudget({
      baseContextChars: 1000,
      baseContextTokens: 800,
      rankedFaqs: SAMPLE_FAQS,
      maxContextChars: 1300,
      faqBudgetChars: 240,
    })
    expect(res.retainedFaqs).toHaveLength(1)
    expect(res.retainedRefIds).toEqual(['faq-delivery'])
    expect(res.droppedCount).toBe(1)
    expect(res.budgetReport.truncated).toBe(true)
    expect(res.budgetReport.droppedKnowledgeItems).toBe(1)
  })

  it('enforces action-discriminated citation contract and never coerces invalid output to handoff', () => {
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

    // Reply citing dropped/unknown item fails.
    expect(
      validateCsModelOutput({
        raw: {
          action: 'reply',
          replyText: '购买后在客户端输入兑换码即可激活，有效期 30 天。',
          citedKnowledgeItemIds: ['faq-usage'],
          handoffReason: null,
        },
        retainedFaqs: [SAMPLE_FAQS[0]],
      }),
    ).toMatchObject({ ok: false })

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

    // Malformed / extra-key / broken schema returns ok:false (never fake handoff!).
    expect(validateCsModelOutput({ raw: 'not-json-object', retainedFaqs: SAMPLE_FAQS }).ok).toBe(false)
    expect(
      validateCsModelOutput({
        raw: { action: 'handoff', replyText: 'should be null', citedKnowledgeItemIds: [], handoffReason: 'refund' },
        retainedFaqs: SAMPLE_FAQS,
      }).ok,
    ).toBe(false)
  })

  it('blocks unauthorized refund promises, blanket no-refund wording, polarity inversion, and hallucinated numbers', () => {
    // Unauthorized refund promise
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
    ).toMatchObject({ ok: false, reason: 'unauthorized_action_promise' })

    // Blanket card-code no-refund red line (Prompt-L1)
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
    ).toMatchObject({ ok: false, reason: 'reply_contains_blanket_no_refund_policy' })

    // Polarity inversion: affirming unsupported subject
    expect(
      validateCsModelOutput({
        raw: {
          action: 'reply',
          replyText: '本商品完全支持海外使用，5 分钟内自动发货。',
          citedKnowledgeItemIds: ['faq-delivery'],
          handoffReason: null,
        },
        retainedFaqs: SAMPLE_FAQS,
      }),
    ).toMatchObject({ ok: false, reason: 'polarity_mismatch_unsupported_affirmed' })

    // Clause-scoped polarity: negative in ANOTHER clause must NOT falsely fail a supported subject!
    expect(
      validateCsModelOutput({
        raw: {
          action: 'reply',
          replyText: '支持自动发货（5 分钟内），但暂不支持海外使用。',
          citedKnowledgeItemIds: ['faq-delivery'],
          handoffReason: null,
        },
        retainedFaqs: SAMPLE_FAQS,
      }).ok,
    ).toBe(true)

    // Hallucinated duration not in cited evidence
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
    ).toMatchObject({ ok: false, reason: 'numeric_mismatch:90天' })
  })

  it('scans credentials, emails, scripts, links, and blanket no-refund text', () => {
    expect(scanCsTextSafety('sk-live-secret1234567890abcdef').allowed).toBe(false)
    expect(scanCsTextSafety('联系客服 test@example.com').allowed).toBe(false)
    expect(scanCsTextSafety('<script>alert(1)</script>').allowed).toBe(false)
    expect(scanCsTextSafety('https://evil.example/phish', { checkExternalLinks: true }).allowed).toBe(false)
    expect(scanCsTextSafety('卡密一经查看一律不予退款', { checkBlanketNoRefund: true }).allowed).toBe(false)
    expect(scanCsTextSafety('卡密激活失败请提交正式售后工单，由人工或平台核实处理', { checkBlanketNoRefund: true }).allowed).toBe(true)
  })
})
