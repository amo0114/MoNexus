import { describe, expect, it } from 'vitest'
import type { Offer } from '../../../types/merchant'
import type { ProductDetail } from '../../../types/product'
import { deliveryLabel, productAssurances, productFlowSteps, resolveDisplayFaqs } from './productDetailContent'
import { publicSeller, ratingText } from './publicSeller'

const manual = { deliveryMode: 'manual_service' } as Offer
const merchant = { merchant: { id: 2, name: '平台自营' } }
const seller = () => publicSeller(merchant)

describe('按当前公开套餐说明交付', () => {
  it.each([
    [manual, '人工交付', '商家接单'],
    [{ ...manual, autoProvision: true }, '自动开通', '自动发起开通'],
    [{ ...manual, provisionsExternal: 'faka_bridge' }, '外部服务开通', '查看开通进度'],
    [{ ...manual, deliveryMode: 'instant_inventory' }, '自动发货', '查看交付内容'],
    [{ ...manual, deliveryMode: 'instant_fixed' }, '自动发货', '查看交付内容'],
    [{ ...manual, availability: { status: 'unknown' } }, '人工交付', '商家接单'],
  ] as const)('%o → %s', (raw, title, detail) => {
    const offer = raw as Offer
    expect(deliveryLabel(offer)).toBe(title)
    expect(productAssurances(offer, null, seller())[0]).toMatchObject({ title, note: expect.stringContaining(detail) })
    for (const content of [productFlowSteps(offer, seller()), resolveDisplayFaqs(null, offer, seller()).items]) {
      const text = JSON.stringify(content)
      expect(text).toContain(detail)
      expect(text).not.toMatch(/立即交付|即时|秒发|质保|faka_bridge/)
      if (title !== '人工交付') expect(text).not.toContain('商家接单')
    }
  })

  it.each([
    undefined, {}, { deliveryMode: 'future' }, { ...manual, autoProvision: 'false' },
    { ...manual, provisionsExternal: '' }, { ...manual, provisionsExternal: 'future' },
    { ...manual, provisionsExternal: 'faka_bridge', autoProvision: true },
    { deliveryMode: 'instant_fixed', autoProvision: true },
    { deliveryMode: 'instant_inventory', provisionsExternal: 'faka_bridge' },
  ])('未知或冲突 %o 不推断交付', raw => {
    const offer = raw as Offer | undefined
    expect(deliveryLabel(offer)).toBe('交付方式待确认')
    expect(JSON.stringify([productFlowSteps(offer), productAssurances(offer), resolveDisplayFaqs([], offer)]))
      .not.toMatch(/自动发货|自动开通|商家接单|积分先冻结/)
  })

  it('按履约方式解释退款与争议，不向外部或未知套餐承诺退款', () => {
    const answers = (offer?: Offer) => resolveDisplayFaqs([], offer).items.map(item => item.answer).join('')
    for (const deliveryMode of ['instant_fixed', 'instant_inventory'] as const) {
      const text = answers({ ...manual, deliveryMode })
      expect(text).toContain('不支持无理由退款')
      expect(text).toContain('验收期内')
      expect(text).toContain('积分按原路退回')
      expect(text).not.toContain('解冻')
    }
    for (const autoProvision of [true, false]) {
      const text = answers({ ...manual, autoProvision })
      expect(text).toContain('冻结的积分会解冻')
      expect(text).not.toContain('无理由退款')
    }
    for (const text of [answers(), answers({ ...manual, provisionsExternal: 'faka_bridge' })]) {
      expect(text).not.toMatch(/无理由退款|解冻|原路退回/)
    }
  })

  it('自营使用中性承诺；有效的商家 FAQ 不混入平台答案', () => {
    const platform = publicSeller({ merchant: null })
    expect(productAssurances(manual, '', platform)[0].note).toContain('平台受理')
    expect(JSON.stringify(productFlowSteps(manual, platform))).not.toContain('商家')
    const faq = [{ question: '如何使用？', answer: '请先确认版本。' }]
    expect(resolveDisplayFaqs(faq, manual)).toEqual({ source: 'merchant', items: faq })
    expect(resolveDisplayFaqs([{ question: ' ', answer: '无' }], manual).source).toBe('platform')
  })
})

describe('独立判断店铺和公开口碑', () => {
  it('根据显式归属而非店名，不为缺失或冲突的投影生成店铺链接', () => {
    expect(seller()).toMatchObject({ kind: 'merchant', id: 2, name: '平台自营' })
    expect(publicSeller({ merchant: null }).kind).toBe('platform')
    for (const source of [{}, { merchant: { id: 0, name: 'A' } }, { merchant: { id: 1, name: ' ' } },
      { ...merchant, merchandising: { platformOwned: true } }, { merchant: null, merchandising: { platformOwned: false } }]) {
      expect(publicSeller(source as ProductDetail).kind).toBe('unknown')
    }
  })

  it('区分明确零条和未知，不臆测评分', () => {
    expect(ratingText('店铺', { ratingAvg: 4.84, ratingCount: 56 })).toBe('店铺评分 4.8（56 条评价）')
    expect(ratingText('商品', { ratingAvg: 0, ratingCount: 0 })).toBe('暂无商品评价')
    for (const stats of [undefined, {}, { ratingCount: 1 }, { ratingAvg: 5, ratingCount: 0 },
      { ratingAvg: 5.1, ratingCount: 1 }, { ratingAvg: NaN, ratingCount: 1 }, { ratingAvg: 4, ratingCount: 1.5 }]) {
      expect(ratingText('店铺', stats)).toBeNull()
    }
  })
})
