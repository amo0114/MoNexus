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
import { buildPreviewCaseAiContext } from './previewAiContext.js'
import { parsePublishedFaqItemsSnapshot } from './readPublishedKnowledge.js'

describe('merchantCustomerService AI-safe projections (SPEC-AI-001 §4.2) & NFC contentHash', () => {
  it('draftAiContext satisfies sentinel, allowlist, unknown-preserved, and truncation assertions', () => {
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
          // Extra unlisted field should NEVER be serialized if caller accidentally passed wider object.
          ...({ internalSecret: 'INTERNAL_ENTITY_SENTINEL_ABC' } as object),
        },
      ],
    })

    assertNoSentinel(safe, [secretSentinel, emailSentinel, 'INTERNAL_ENTITY_SENTINEL_ABC'])
    assertUnknownPreserved(safe)
    expect(collectKeyPaths(safe)).toEqual([
      'merchantHint',
      'products',
      'products[].category',
      'products[].id',
      'products[].name',
      'products[].summary',
      'products[].templateKey',
      'shop',
      'shop.description',
      'shop.shopName',
      'templateKey',
      'truncated',
    ])
    expect(safe.shop.description).toBeNull()
    expect(safe.products[0].category).toBeNull()
    expect(safe.truncated).toBe(true)
    expect(safe.merchantHint!.length).toBeLessThanOrEqual(300)
  })

  it('previewAiContext strictly excludes keywords and questionVariants from LLM prompt while keeping itemKey citations and isolating drafts', () => {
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

    // Query matches via variant/keyword -> retrieves faq-activate, yet prompt MUST exclude keywords & questionVariants!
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
      'declared.serviceOverview',
      'facts',
      'facts.channel',
      'facts.currentProductId',
      'facts.serviceHoursText',
      'facts.shopName',
      'untrusted',
      'untrusted.buyerMessage',
      'untrusted.droppedKnowledgeItems',
      'untrusted.truncated',
    ])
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

    // Reordering identical keywords/variants preserves contentHash & draftHash.
    expect(computeFaqItemContentHash(itemA1)).toBe(computeFaqItemContentHash(itemA1Reordered))
    // Adding a variant changes BOTH contentHash and draftHash.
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
    const v2 = freezeFaqItemsForVersion(2, [itemA1VariantEdited, itemB, normalizeFaqDraftItem({
      itemKey: 'faq-3',
      question: '支持发票吗',
      approvedAnswer: '暂不支持开具纸质发票。',
    })])

    expect(v1[0].itemId).toBe('v1:faq-1')
    expect(v1[0].contentHashVersion).toBe(CS_CONTENT_HASH_VERSION)
    // Zero fake embedding metadata in V1 snapshot.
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

    // Backward compatibility with legacy snapshots missing keywords/questionVariants/assertions.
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
