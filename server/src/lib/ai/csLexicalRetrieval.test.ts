import { describe, expect, it } from 'vitest'
import {
  CS_RETRIEVAL_POLICY_VERSION,
  extractLexicalTokens,
  isLowSignalLexicalQuery,
  rankFaqCandidatesLexically,
  type LexicalFaqCandidate,
} from './csLexicalRetrieval.js'
import { CS_PREVIEW_SUITE_VERSION } from '../../modules/merchantCustomerService/previewAiContext.js'

describe('csLexicalRetrieval (Test-L1 pure lexical core)', () => {
  it('embeds retrievalPolicyVersion into previewSuiteVersion', () => {
    expect(CS_PREVIEW_SUITE_VERSION).toContain(CS_RETRIEVAL_POLICY_VERSION)
  })

  it('rejects empty, punctuation-only, single-CJK, and generic greeting queries', () => {
    for (const q of ['', '   ', '？？？', '在', '在吗', '在吗？', '你好！', 'hello', '谢谢', '嗯嗯']) {
      expect(isLowSignalLexicalQuery(q), `expected low-signal for "${q}"`).toBe(true)
      expect(
        rankFaqCandidatesLexically(q, [
          { refId: 'a', itemKey: 'a', productId: null, question: '在吗你好请问发货时间' },
        ]),
      ).toEqual([])
    }
  })

  it('prevents cross-field fake bigrams across question, variants, and keywords', () => {
    const candidates: LexicalFaqCandidate[] = [
      {
        refId: 'cross',
        itemKey: 'cross',
        productId: null,
        question: '苹果手机',
        keywords: ['账号'],
        questionVariants: ['登录'],
      },
    ]
    // Fake bigram "机账" (tail of question + head of keyword) must NOT score as a bigram hit.
    const hits = rankFaqCandidatesLexically('机账', candidates, { minCoverageBps: 5000 })
    expect(hits).toEqual([])

    // Verify per-field extraction preserves ASCII model/version boundaries like GPT-4 & iOS18.
    const tokens = extractLexicalTokens('GPT-4 在 iOS18 上不支持海外')
    expect(tokens.has('a:gpt-4')).toBe(true)
    expect(tokens.has('a:ios18')).toBe(true)
    expect(tokens.has('b:不支')).toBe(true)
    expect(tokens.has('b:支持')).toBe(true)
  })

  it('applies exact integer basis-point field weights without duplicate or keyword-stuffing inflation', () => {
    const query = '发货时间 发货时间 发货时间'
    const qMatch: LexicalFaqCandidate = {
      refId: 'q',
      itemKey: 'item-q',
      productId: null,
      question: '发货时间',
      keywords: [],
      questionVariants: [],
    }
    const vMatch: LexicalFaqCandidate = {
      refId: 'v',
      itemKey: 'item-v',
      productId: null,
      question: '其他问题',
      questionVariants: ['发货时间', '发货时间多久', '发货时间说明'],
      keywords: ['发货时间', '发货时间'],
    }
    const kwMatch: LexicalFaqCandidate = {
      refId: 'k',
      itemKey: 'item-k',
      productId: null,
      question: '其他问题',
      keywords: ['发货时间', '发货时间', '发货时间'],
    }

    const ranked = rankFaqCandidatesLexically(query, [kwMatch, vMatch, qMatch], { minCoverageBps: 1000 })
    expect(ranked.map((r) => [r.item.refId, r.coverageBps])).toEqual([
      ['q', 10000],
      ['v', 9000],
      ['k', 7000],
    ])
  })

  it('hard-filters other products, drops below-threshold product-specific items, and tie-breaks deterministically by product-specific then itemKey ASC', () => {
    const candidates: LexicalFaqCandidate[] = [
      { refId: 'id-z', itemKey: 'z-global', productId: null, question: '卡密如何激活' },
      { refId: 'id-a', itemKey: 'a-global', productId: null, question: '卡密如何激活' },
      { refId: 'id-p2', itemKey: 'b-prod', productId: 42, question: '卡密如何激活' },
      { refId: 'id-p1', itemKey: 'a-prod', productId: 42, question: '卡密如何激活' },
      { refId: 'id-other', itemKey: '0-other-prod', productId: 99, question: '卡密如何激活' },
      { refId: 'id-irrelevant', itemKey: '0-prod-irrel', productId: 42, question: '发票开具流程说明' },
    ]

    const ranked = rankFaqCandidatesLexically('卡密如何激活', candidates, { currentProductId: 42 })
    expect(ranked.map((r) => r.item.itemKey)).toEqual([
      'a-prod',
      'b-prod',
      'a-global',
      'z-global',
    ])
    expect(ranked.every((r) => r.item.productId === null || r.item.productId === 42)).toBe(true)
  })
})
