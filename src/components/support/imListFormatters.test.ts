import { describe, expect, it } from 'vitest'
import {
  formatImRelativeTime,
  formatUnreadBadge,
  getPreSalesStatusPrefix,
  getTicketStatusPrefix,
} from './imListFormatters'
import {
  findLatestReadWatermarkMessageId,
  isEligibleBuyerMessageForMerchantReceipt,
} from './readReceipt'
import { getShopAvatarInitial, getShopAvatarToneIndex } from './ConversationAvatar'
import { formatTime } from './supportLabels'

describe('imListFormatters & readReceipt helpers (Phase 1 PR 3)', () => {
  describe('formatImRelativeTime (Asia/Shanghai)', () => {
    // Reference: 2026-12-24 14:30:00 Asia/Shanghai (Thursday) = 2026-12-24T06:30:00Z
    const now = new Date('2026-12-24T06:30:00.000Z')

    it('formats same Shanghai day as HH:mm including UTC-previous-day / Shanghai-same-day midnight boundary', () => {
      // 2026-12-23T16:05:00Z === 2026-12-24 00:05 Asia/Shanghai (same Shanghai day!)
      expect(formatImRelativeTime('2026-12-23T16:05:00.000Z', now)).toBe('00:05')
      expect(formatImRelativeTime('2026-12-24T05:09:00.000Z', now)).toBe('13:09')
    })

    it('formats yesterday strictly by Asia/Shanghai calendar day', () => {
      // 2026-12-23T15:55:00Z === 2026-12-23 23:55 Asia/Shanghai (yesterday in Shanghai!)
      expect(formatImRelativeTime('2026-12-23T15:55:00.000Z', now)).toBe('昨天')
      expect(formatImRelativeTime('2026-12-22T16:00:00.000Z', now)).toBe('昨天')
    })

    it('formats 2–6 days ago as 周X in Asia/Shanghai', () => {
      // 2026-12-22 (Tue, 2 days ago), 2026-12-20 (Sun, 4 days ago), 2026-12-18 (Fri, 6 days ago)
      expect(formatImRelativeTime('2026-12-22T02:00:00.000Z', now)).toBe('周二')
      expect(formatImRelativeTime('2026-12-20T02:00:00.000Z', now)).toBe('周日')
      expect(formatImRelativeTime('2026-12-18T02:00:00.000Z', now)).toBe('周五')
    })

    it('formats >=7 days ago in same Shanghai year as M月D日 and previous Shanghai year as YYYY/M/D', () => {
      expect(formatImRelativeTime('2026-12-17T02:00:00.000Z', now)).toBe('12月17日')
      // 2025-12-31T16:30:00Z === 2026-01-01 00:30 Asia/Shanghai (still 2026!)
      expect(formatImRelativeTime('2025-12-31T16:30:00.000Z', now)).toBe('1月1日')
      // 2025-12-31T15:30:00Z === 2025-12-31 23:30 Asia/Shanghai (previous Shanghai year!)
      expect(formatImRelativeTime('2025-12-31T15:30:00.000Z', now)).toBe('2025/12/31')
    })

    it('handles empty/invalid inputs gracefully and leaves global formatTime untouched', () => {
      expect(formatImRelativeTime(null, now)).toBe('')
      expect(formatImRelativeTime(undefined, now)).toBe('')
      expect(formatImRelativeTime('not-a-date', now)).toBe('')
      // Global formatTime continues returning full date-time string, never relative text.
      expect(formatTime('2026-12-24T05:09:00.000Z')).toMatch(/2026\/12\/24.*13:09/)
    })
  })

  describe('formatUnreadBadge & single priority status prefixes', () => {
    it('clamps unread pill to 1–99 and 99+', () => {
      expect(formatUnreadBadge(0)).toBeNull()
      expect(formatUnreadBadge(-3)).toBeNull()
      expect(formatUnreadBadge(null)).toBeNull()
      expect(formatUnreadBadge(1)).toBe('1')
      expect(formatUnreadBadge(99)).toBe('99')
      expect(formatUnreadBadge(100)).toBe('99+')
      expect(formatUnreadBadge(250)).toBe('99+')
    })

    it('picks at most ONE ticket status prefix by priority (已关闭 > 已介入 > 待确认 > 等待人工)', () => {
      expect(
        getTicketStatusPrefix({
          channel: 'merchant',
          status: 'closed',
          escalatedAt: '2026-12-24T00:00:00Z',
          receptionStatus: 'waiting_human',
        }),
      ).toEqual({ label: '已关闭', tone: 'muted' })

      expect(
        getTicketStatusPrefix({
          channel: 'merchant',
          status: 'resolved',
          escalatedAt: '2026-12-24T00:00:00Z',
          receptionStatus: 'waiting_human',
        }),
      ).toEqual({ label: '已介入', tone: 'warning' })

      expect(
        getTicketStatusPrefix({
          channel: 'merchant',
          status: 'resolved',
          escalatedAt: null,
          receptionStatus: 'waiting_human',
        }),
      ).toEqual({ label: '待确认', tone: 'success' })

      expect(
        getTicketStatusPrefix({
          channel: 'merchant',
          status: 'open',
          escalatedAt: null,
          receptionStatus: 'waiting_human',
        }),
      ).toEqual({ label: '等待人工', tone: 'warning' })

      expect(
        getTicketStatusPrefix({
          channel: 'platform',
          status: 'open',
          escalatedAt: null,
          receptionStatus: 'waiting_human',
        }),
      ).toBeNull()

      expect(
        getTicketStatusPrefix({
          channel: 'merchant',
          status: 'open',
          escalatedAt: null,
          receptionStatus: 'ai_replied',
        }),
      ).toBeNull()
    })

    it('picks at most ONE pre-sales status prefix (已关闭 > 等待人工)', () => {
      expect(getPreSalesStatusPrefix({ status: 'closed', receptionStatus: 'waiting_human' })).toEqual({
        label: '已关闭',
        tone: 'muted',
      })
      expect(getPreSalesStatusPrefix({ status: 'open', receptionStatus: 'waiting_human' })).toEqual({
        label: '等待人工',
        tone: 'warning',
      })
      expect(getPreSalesStatusPrefix({ status: 'open', receptionStatus: 'ai_replied' })).toBeNull()
      expect(getPreSalesStatusPrefix({ status: 'grace', receptionStatus: 'human_active' })).toBeNull()
    })
  })

  describe('shop avatar helpers', () => {
    it('derives deterministic tone index and Unicode-safe initial', () => {
      expect(getShopAvatarToneIndex('星河小店')).toBe(getShopAvatarToneIndex('星河小店'))
      expect(getShopAvatarInitial('星河小店')).toBe('星')
      expect(getShopAvatarInitial('  alpha shop')).toBe('A')
      expect(getShopAvatarInitial('🚀火箭铺')).toBe('🚀')
      expect(getShopAvatarInitial('')).toBe('店')
    })
  })

  describe('read receipt watermark & eligibility helpers', () => {
    it('selects strictly the single latest eligible buyer human message <= lastReadMessageId', () => {
      const msgs = [
        { id: 1, kind: 'message', author: 'buyer', senderType: 'human' },
        { id: 2, kind: 'product_card', author: 'buyer', senderType: 'human' },
        { id: 3, kind: 'message', author: 'merchant', senderType: 'ai' },
        { id: 4, kind: 'message', author: 'buyer', senderType: 'human' },
        { id: 5, kind: 'event', author: 'system', senderType: 'system' },
        { id: 6, kind: 'message', author: 'buyer', senderType: 'human' },
      ]
      expect(findLatestReadWatermarkMessageId(msgs, null, 'buyer')).toBeNull()
      expect(findLatestReadWatermarkMessageId(msgs, { lastReadMessageId: 0 }, 'buyer')).toBeNull()
      expect(findLatestReadWatermarkMessageId(msgs, { lastReadMessageId: 1 }, 'buyer')).toBe(1)
      expect(findLatestReadWatermarkMessageId(msgs, { lastReadMessageId: 2 }, 'buyer')).toBe(1)
      expect(findLatestReadWatermarkMessageId(msgs, { lastReadMessageId: 5 }, 'buyer')).toBe(4)
      expect(findLatestReadWatermarkMessageId(msgs, { lastReadMessageId: 6 }, 'buyer')).toBe(6)
    })

    it('enforces exact server eligibility & cutoff rules for merchant dwell candidates', () => {
      const cutoff = Date.parse('2026-12-23T00:00:00+08:00')
      expect(
        isEligibleBuyerMessageForMerchantReceipt(
          { id: 10, kind: 'message', author: 'buyer', senderType: 'human', visibility: 'public', createdAt: '2026-12-23T00:00:00+08:00' },
          cutoff,
          true,
        ),
      ).toBe(true)
      // Pre-cutoff excluded
      expect(
        isEligibleBuyerMessageForMerchantReceipt(
          { id: 9, kind: 'message', author: 'buyer', senderType: 'human', visibility: 'public', createdAt: '2026-12-22T23:59:59+08:00' },
          cutoff,
          true,
        ),
      ).toBe(false)
      // Kill-switch off (null cutoff) excluded
      expect(
        isEligibleBuyerMessageForMerchantReceipt(
          { id: 10, kind: 'message', author: 'buyer', senderType: 'human', visibility: 'public', createdAt: '2026-12-24T00:00:00Z' },
          null,
          true,
        ),
      ).toBe(false)
      // Internal note, event, product_card, merchant, AI excluded
      expect(
        isEligibleBuyerMessageForMerchantReceipt(
          { id: 11, kind: 'message', author: 'buyer', senderType: 'human', visibility: 'merchant_internal', createdAt: '2026-12-24T00:00:00Z' },
          cutoff,
          true,
        ),
      ).toBe(false)
      expect(
        isEligibleBuyerMessageForMerchantReceipt(
          { id: 12, kind: 'product_card', author: 'buyer', senderType: 'human', createdAt: '2026-12-24T00:00:00Z' },
          cutoff,
          false,
        ),
      ).toBe(false)
      expect(
        isEligibleBuyerMessageForMerchantReceipt(
          { id: 13, kind: 'message', author: 'merchant', senderType: 'human', createdAt: '2026-12-24T00:00:00Z' },
          cutoff,
          false,
        ),
      ).toBe(false)
      expect(
        isEligibleBuyerMessageForMerchantReceipt(
          { id: 14, kind: 'message', author: 'buyer', senderType: 'ai', createdAt: '2026-12-24T00:00:00Z' },
          cutoff,
          false,
        ),
      ).toBe(false)
    })
  })
})
