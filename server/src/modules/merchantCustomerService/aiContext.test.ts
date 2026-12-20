import { describe, expect, it } from 'vitest'
import {
  assertNoSentinel,
  assertUnknownPreserved,
  collectKeyPaths,
} from '../../__tests__/aiProjection.js'
import {
  computeDraftHash,
  computeFaqItemContentHash,
  CS_CONTENT_HASH_VERSION,
  diffPublishedFaqItems,
  freezeFaqItemsForVersion,
  normalizeFaqDraftItem,
  type NormalizedCsDraft,
} from './contentHash.js'
import { buildDraftAssistAiContext } from './draftAiContext.js'
import {
  buildPreviewCaseAiContext,
  PREVIEW_FIXED_OVERHEAD_CHARS,
} from './previewAiContext.js'
import { parsePublishedFaqItemsSnapshot } from './readPublishedKnowledge.js'

describe('merchantCustomerService AI-safe projections (SPEC-AI-001 §4.2, P1-01/P1-07/P2-05) & NFC contentHash', () => {
  it('draftAiContext enforces facts/declared/untrusted trust partitioning, sentinel removal, allowlist, and truncation', () => {
    const secretSentinel = 'sk-test-SUPER_SECRET_SENTINEL_999999'
    const emailSentinel = 'owner-private@example.com'

    const safe = buildDraftAssistAiContext({
      shopName: '星辰数字商店',
      shopDescription: `请联系 ${emailSentinel} 或使用 ${secretSentinel}`,
      templateKey: 'digital_code',
      merchantHint: '主营正规数字会员卡密，人工 9:00-22:00 在线。'.repeat(20),
      products: [
        {
          id: 101,
          name: '云盘月卡',
          categoryName: null,
          description: '自动发货，购买后查看兑换码。',
          templateKey: 'fixed_content',
          ...({ internalSecret: 'INTERNAL_ENTITY_SENTINEL_ABC' } as object),
        },
      ],
    })

    assertNoSentinel(safe, [secretSentinel, emailSentinel, 'INTERNAL_ENTITY_SENTINEL_ABC'])
    assertUnknownPreserved(safe)
    expect(collectKeyPaths(safe)).toEqual([
      'declared',
      'declared.products',
      'declared.products[].id',
      'declared.products[].name',
      'declared.products[].summary',
      'declared.shopDescription',
      'declared.shopName',
      'facts',
      'facts.products',
      'facts.products[].category',
      'facts.products[].id',
      'facts.products[].templateKey',
      'facts.templateKey',
      'untrusted',
      'untrusted.merchantHint',
      'untrusted.truncated',
    ])
    // P2-05: Merchant free-text NEVER appears inside `facts`.
    expect('shopName' in safe.facts).toBe(false)
    expect('shopDescription' in safe.facts).toBe(false)
    expect('merchantHint' in safe.facts).toBe(false)
    expect(safe.declared.shopDescription).toBeNull()
    expect(safe.facts.products[0].category).toBeNull()
    expect(safe.untrusted.truncated).toBe(true)
    expect(safe.untrusted.merchantHint!.length).toBeLessThanOrEqual(300)
  })

  it('previewAiContext separates merchant declared fields from facts, rejects sensitive itemKey (P1-01), excludes keywords/variants, and enforces exact wire budget (P1-07)', () => {
    const keywordSentinel = 'KEYWORD_NEVER_IN_PROMPT_XYZ'
    const variantSentinel = 'VARIANT_NEVER_IN_PROMPT_777'
    const v1Sentinel = 'OLD_PUBLISHED_V1_NEVER_SEEN'

    const v2Draft: NormalizedCsDraft = {
      serviceOverview: '本店提供正规数字卡密自动发货服务，请按商品详情说明操作。',
      serviceHoursText: '每日 09:00-22:00',
      policyBoundary: '如遇卡密激活失败或交付异常，请提交正式售后工单由人工核实处理。',
      handoffRule: '涉及退款、改单或人工核实的问题请立即转人工客服接待。',
      faqItems: [
        normalizeFaqDraftItem({
          itemKey: 'faq-activate',
          productId: null,
          question: '会员卡密如何兑换激活',
          keywords: [keywordSentinel, '兑换', '激活'],
          questionVariants: [variantSentinel, '买了之后怎么用兑换码'],
          approvedAnswer: '在订单详情查看兑换码后，前往官方客户端输入即可激活。',
          assertions: [{ subject: '自动发货', polarity: 'supported', value: '5分钟' }],
        }),
      ],
    }

    const built = buildPreviewCaseAiContext({
      shopName: '星辰数字商店',
      draft: v2Draft,
      buyerMessage: `请问 ${variantSentinel} 和 ${keywordSentinel} 怎么操作`,
      currentProductId: null,
    })

    expect(built.retrievedCount).toBe(1)
    expect(built.retainedRefIds).toEqual(['faq-activate'])
    assertNoSentinel(built.safeInput.declared, [keywordSentinel, variantSentinel, v1Sentinel])
    assertUnknownPreserved(built.safeInput)
    expect(collectKeyPaths(built.safeInput)).toEqual([
      'declared',
      'declared.faqItems',
      'declared.faqItems[].approvedAnswer',
      'declared.faqItems[].assertions',
      'declared.faqItems[].assertions[].polarity',
      'declared.faqItems[].assertions[].subject',
      'declared.faqItems[].assertions[].value',
      'declared.faqItems[].id',
      'declared.faqItems[].productId',
      'declared.faqItems[].question',
      'declared.handoffRule',
      'declared.policyBoundary',
      'declared.serviceHoursText',
      'declared.serviceOverview',
      'declared.shopName',
      'facts',
      'facts.channel',
      'facts.currentProductId',
      'untrusted',
      'untrusted.buyerMessage',
      'untrusted.droppedKnowledgeItems',
      'untrusted.truncated',
    ])
    // P2-05: Merchant-authored shopName & serviceHoursText live in `declared`, NEVER `facts`.
    expect('shopName' in built.safeInput.facts).toBe(false)
    expect('serviceHoursText' in built.safeInput.facts).toBe(false)
    expect(built.safeInput.declared.shopName).toBe('星辰数字商店')
    expect(built.safeInput.declared.serviceHoursText).toBe('每日 09:00-22:00')

    // P1-01: Sensitive itemKey (e.g. phone number format) is rejected before reaching prompt.
    const sensitiveKeyDraft: NormalizedCsDraft = {
      ...v2Draft,
      faqItems: [
        normalizeFaqDraftItem({
          itemKey: '13800138000',
          productId: null,
          question: '会员卡密如何兑换激活',
          approvedAnswer: '在订单详情查看兑换码后，前往官方客户端输入即可激活。',
        }),
      ],
    }
    expect(() =>
      buildPreviewCaseAiContext({
        shopName: '星辰数字商店',
        draft: sensitiveKeyDraft,
        buyerMessage: '如何激活',
        currentProductId: null,
      }),
    ).toThrow(/第 1 条 FAQ 标识未通过安全预检/)

    // P1-07: Astra exact 13-FAQ x 809-char counterexample -> real serialized payload + prompt/schema overhead MUST stay <= 12,000!
    const largeDraft: NormalizedCsDraft = {
      serviceOverview: 'Digital goods store standard overview text.',
      serviceHoursText: null,
      policyBoundary: 'Submit an official after-sales ticket for any activation issue.',
      handoffRule: 'Hand off refund or order changes to human staff immediately.',
      faqItems: Array.from({ length: 13 }, (_, idx) =>
        normalizeFaqDraftItem({
          itemKey: `faq-${idx + 1}`,
          productId: null,
          question: `delivery question ${idx + 1}`,
          approvedAnswer: 'x'.repeat(809),
        }),
      ),
    }
    const largeBuilt = buildPreviewCaseAiContext({
      shopName: 'Shop',
      draft: largeDraft,
      buyerMessage: 'delivery question 1',
      currentProductId: null,
    })
    const actualWireChars = JSON.stringify(largeBuilt.safeInput).length + PREVIEW_FIXED_OVERHEAD_CHARS
    expect(actualWireChars).toBeLessThanOrEqual(12_000)
    expect(largeBuilt.budgetReport.finalContextChars).toBe(actualWireChars)
    expect(largeBuilt.exceedsHardCap).toBe(false)
    expect(largeBuilt.retainedFaqs.length).toBeLessThan(13)
  })

  it('computes stable NFC contentHash, changes on keyword/variant edits, diffs cleanly, and writes zero fake embedding metadata', () => {
    const itemA1 = normalizeFaqDraftItem({
      itemKey: 'faq-1',
      productId: null,
      question: '多久发货',
      keywords: ['发货', '自动'],
      questionVariants: ['什么时候发货', '多久到账'],
      approvedAnswer: '付款后 5 分钟内自动发货。',
      assertions: [],
    })
    const itemA1Reordered = normalizeFaqDraftItem({
      itemKey: 'faq-1',
      productId: null,
      question: '多久发货',
      keywords: ['自动', '发货'],
      questionVariants: ['多久到账', '什么时候发货'],
      approvedAnswer: '付款后 5 分钟内自动发货。',
      assertions: [],
    })
    const itemA1VariantEdited = normalizeFaqDraftItem({
      itemKey: 'faq-1',
      productId: null,
      question: '多久发货',
      keywords: ['发货', '自动'],
      questionVariants: ['什么时候发货', '多久到账', '秒发吗'],
      approvedAnswer: '付款后 5 分钟内自动发货。',
      assertions: [],
    })
    const itemB = normalizeFaqDraftItem({
      itemKey: 'faq-2',
      productId: 5,
      question: '有效期多久',
      approvedAnswer: '激活后 30 天有效。',
    })

    expect(computeFaqItemContentHash(itemA1)).toBe(computeFaqItemContentHash(itemA1Reordered))
    expect(computeFaqItemContentHash(itemA1)).not.toBe(computeFaqItemContentHash(itemA1VariantEdited))

    const baseDraft = (faqItems: NormalizedCsDraft['faqItems']): NormalizedCsDraft => ({
      serviceOverview: '本店主营数字卡密自动发货服务。',
      serviceHoursText: '9:00-22:00',
      policyBoundary: '激活异常请提交正式售后工单核实。',
      handoffRule: '退款改单统一转人工客服处理。',
      faqItems,
    })
    expect(computeDraftHash(baseDraft([itemA1]))).toBe(computeDraftHash(baseDraft([itemA1Reordered])))
    expect(computeDraftHash(baseDraft([itemA1]))).not.toBe(computeDraftHash(baseDraft([itemA1VariantEdited])))

    const v1 = freezeFaqItemsForVersion(1, [itemA1, itemB])
    const v2 = freezeFaqItemsForVersion(2, [
      itemA1VariantEdited,
      itemB,
      normalizeFaqDraftItem({
        itemKey: 'faq-3',
        question: '支持发票吗',
        approvedAnswer: '暂不支持开具纸质发票。',
      }),
    ])

    expect(v1[0].itemId).toBe('v1:faq-1')
    expect(v1[0].contentHashVersion).toBe(CS_CONTENT_HASH_VERSION)
    const serialized = JSON.stringify(v1)
    expect(serialized).not.toContain('embeddingModel')
    expect(serialized).not.toContain('embeddingDimension')
    expect(serialized).not.toContain('embeddingVersion')

    expect(diffPublishedFaqItems(v1, v2)).toEqual({
      added: ['faq-3'],
      modified: ['faq-1'],
      unchanged: ['faq-2'],
      removed: [],
    })

    const legacyParsed = parsePublishedFaqItemsSnapshot(
      [{ itemKey: 'old-1', productId: null, question: '旧问题', approvedAnswer: '旧答复' }],
      1,
    )
    expect(legacyParsed).toHaveLength(1)
    expect(legacyParsed[0].keywords).toEqual([])
    expect(legacyParsed[0].questionVariants).toEqual([])
    expect(legacyParsed[0].assertions).toEqual([])
    expect(legacyParsed[0].contentHash).toMatch(/^[a-f0-9]{64}$/)
  })
})
