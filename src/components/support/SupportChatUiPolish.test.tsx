import { createRef } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import AiDisclosureBanner from './AiDisclosureBanner'
import ConversationAvatar, { getShopAvatarInitial, getShopAvatarToneIndex } from './ConversationAvatar'
import ProductContextCard, { ProductSwitchTimelineEvent } from './ProductContextCard'
import QuickPromptChipsBar from './QuickPromptChipsBar'
import TicketThread, { adminThread, memberThread, requesterThread } from './TicketThread'
import {
  CHAT_BUBBLE_AI_MERCHANT_CLASS,
  CHAT_BUBBLE_MERCHANT_NOTE_CLASS,
  CHAT_BUBBLE_MINE_CLASS,
  CHAT_BUBBLE_PLATFORM_NOTE_CLASS,
  CHAT_BUBBLE_THEIRS_AI_CLASS,
  CHAT_BUBBLE_THEIRS_CLASS,
  CHAT_EVENT_ROW_CLASS,
  CHAT_TIME_DIVIDER_CLASS,
} from './chatStyles'
import PreSalesChatPanel from '../preSales/PreSalesChatPanel'
import MerchantPreSalesSheet from '../merchant/MerchantPreSalesSheet'
import SupportTicketPage from '../../pages/SupportTicketPage'
import type { PreSalesBuyerDetail, PreSalesMerchantDetail, PreSalesProductBrief, RequesterTicket } from '../../types/support'

const preSalesApi = vi.hoisted(() => ({
  getBuyerPreSales: vi.fn(),
  createPreSalesConversation: vi.fn(),
  sendBuyerPreSalesMessage: vi.fn(),
  switchPreSalesContextProduct: vi.fn(),
  handoffBuyerPreSales: vi.fn(),
  closeBuyerPreSales: vi.fn(),
  markBuyerPreSalesRead: vi.fn().mockResolvedValue({ conversationNo: 'MNPS-1', lastReadMessageId: 1, lastReadAt: '' }),
  getMerchantPreSales: vi.fn(),
  replyMerchantPreSales: vi.fn(),
  claimMerchantPreSales: vi.fn(),
  releaseMerchantPreSales: vi.fn(),
  closeMerchantPreSales: vi.fn(),
  markMerchantPreSalesRead: vi.fn().mockResolvedValue({ conversationNo: 'MNPS-1', lastReadMessageId: 1, lastReadAt: '' }),
}))
vi.mock('../../api/preSales', () => preSalesApi)

const supportApi = vi.hoisted(() => ({
  getMyTicket: vi.fn(),
  replyToTicket: vi.fn(),
  confirmTicket: vi.fn(),
  withdrawTicket: vi.fn(),
  escalateTicket: vi.fn(),
  fetchAttachment: vi.fn(),
  handoffTicket: vi.fn(),
  markTicketRead: vi.fn().mockResolvedValue({ ticketNo: 'MNTK-1', lastReadMessageId: 1, lastReadAt: '' }),
}))
vi.mock('../../api/support', () => supportApi)

const PRODUCT_A: PreSalesProductBrief = {
  id: 101,
  name: '企业专线节点包（30天）',
  price: 580,
  imageUrl: null,
  status: 'active',
}

const PRODUCT_B: PreSalesProductBrief = {
  id: 202,
  name: '季度企业专线节点包（90天）',
  price: 1500,
  imageUrl: 'https://example.invalid/p202.png',
  status: 'active',
}

function makeBuyerDetail(overrides: Partial<PreSalesBuyerDetail> = {}): PreSalesBuyerDetail {
  return {
    conversationNo: 'MNPS20261226-ORDERB0001',
    merchantId: 7,
    merchantName: '星河数字商店',
    status: 'open',
    receptionStatus: 'ai_replied',
    aiEnabled: true,
    aiDisclosureVersion: '1.2',
    serviceHoursText: '每日 09:00-23:00',
    sourceProductId: PRODUCT_A.id,
    sourceProduct: PRODUCT_A,
    lastActivityAt: '2026-12-26T02:10:00.000Z',
    graceCloseAt: null,
    closedAt: null,
    closeReason: null,
    peerReadReceipt: {
      lastReadMessageId: 10,
      lastReadAt: '2026-12-26T02:02:00.000Z',
    },
    messages: [
      {
        id: 9,
        kind: 'product_card',
        author: 'buyer',
        senderType: 'human',
        authorDisplayName: null,
        body: '商品上下文：企业专线节点包（30天）',
        eventCode: null,
        contextProductIdSnapshot: PRODUCT_A.id,
        contextProduct: PRODUCT_A,
        aiDisclosureVersion: null,
        knowledgeVersionId: null,
        createdAt: '2026-12-26T02:00:00.000Z',
      },
      {
        id: 10,
        kind: 'message',
        author: 'buyer',
        senderType: 'human',
        authorDisplayName: null,
        body: '请问支持 macOS 吗？',
        eventCode: null,
        contextProductIdSnapshot: PRODUCT_A.id,
        contextProduct: null,
        aiDisclosureVersion: '1.2',
        knowledgeVersionId: null,
        createdAt: '2026-12-26T02:01:00.000Z',
      },
      {
        id: 11,
        kind: 'message',
        author: 'merchant',
        senderType: 'ai',
        authorDisplayName: '星河数字商店 · AI 客服',
        body: '支持 macOS 与 Windows，下单后自动发货。',
        eventCode: null,
        contextProductIdSnapshot: PRODUCT_A.id,
        contextProduct: null,
        aiDisclosureVersion: null,
        knowledgeVersionId: 3,
        createdAt: '2026-12-26T02:02:00.000Z',
      },
      {
        id: 12,
        kind: 'event',
        author: 'system',
        senderType: 'system',
        authorDisplayName: null,
        body: '已为您转接人工客服',
        eventCode: 'handoff_requested',
        contextProductIdSnapshot: PRODUCT_A.id,
        contextProduct: null,
        aiDisclosureVersion: null,
        knowledgeVersionId: null,
        createdAt: '2026-12-26T02:03:00.000Z',
      },
      {
        id: 13,
        kind: 'product_card',
        author: 'buyer',
        senderType: 'human',
        authorDisplayName: null,
        body: '已切换至已下架历史商品',
        eventCode: null,
        contextProductIdSnapshot: 999,
        contextProduct: null,
        aiDisclosureVersion: null,
        knowledgeVersionId: null,
        createdAt: '2026-12-26T02:04:00.000Z',
      },
      {
        id: 14,
        kind: 'message',
        author: 'merchant',
        senderType: 'human',
        authorDisplayName: '星河数字商店 · 客服',
        body: '人工客服为您确认：全平台可用。',
        eventCode: null,
        contextProductIdSnapshot: PRODUCT_A.id,
        contextProduct: null,
        aiDisclosureVersion: null,
        knowledgeVersionId: null,
        createdAt: '2026-12-26T02:10:00.000Z',
      },
    ],
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('Order B: AiDisclosureBanner compliance red lines', () => {
  it('always renders mandatory v1.2 items (AI notice, nowrap privacy v1.2, sensitive warning) with no close button and keeps bannerRef bound strictly to mandatory node', async () => {
    const user = userEvent.setup()
    const bannerRef = createRef<HTMLDivElement>()

    const { rerender } = render(
      <MemoryRouter>
        <AiDisclosureBanner
          aiEnabled
          aiDisclosureVersion="1.2"
          hideServiceHours
          compact
          expandable
          bannerRef={bannerRef}
        />
      </MemoryRouter>,
    )

    const mandatoryNode = screen.getByTestId('cs-ai-disclosure-banner')
    expect(bannerRef.current).toBe(mandatoryNode)
    expect(mandatoryNode.textContent).toContain('第三方 AI 模型可辅助回复')
    expect(screen.getByRole('link', { name: '《隐私政策》v1.2' }).className).toContain('whitespace-nowrap')
    expect(screen.getByTestId('cs-ai-disclosure-sensitive')).toHaveTextContent('请勿发送密码、卡密、令牌或敏感信息。')
    // Never closable
    expect(screen.queryByRole('button', { name: /关闭|隐藏/ })).not.toBeInTheDocument()
    // Supplementary details start collapsed
    expect(screen.queryByTestId('cs-ai-disclosure-extra')).not.toBeInTheDocument()

    // Expand supplementary details — bannerRef must stay bound strictly to mandatoryNode (not extra)
    await user.click(screen.getByTestId('cs-ai-disclosure-toggle'))
    const extra = screen.getByTestId('cs-ai-disclosure-extra')
    expect(extra).toHaveTextContent('AI 回复仅供咨询参考')
    expect(bannerRef.current).toBe(mandatoryNode)
    expect(mandatoryNode.contains(extra)).toBe(false)

    // Entering keyboard / ultraCompact mode auto-collapses extra & hides toggle while keeping all mandatory items visible
    rerender(
      <MemoryRouter>
        <AiDisclosureBanner
          aiEnabled
          aiDisclosureVersion="1.2"
          hideServiceHours
          compact
          ultraCompact
          expandable={false}
          bannerRef={bannerRef}
        />
      </MemoryRouter>,
    )

    await waitFor(() => {
      expect(screen.queryByTestId('cs-ai-disclosure-extra')).not.toBeInTheDocument()
    })
    expect(screen.queryByTestId('cs-ai-disclosure-toggle')).not.toBeInTheDocument()
    expect(screen.getByTestId('cs-ai-disclosure-banner')).toBeInTheDocument()
    expect(screen.getByTestId('cs-ai-disclosure-sensitive')).toBeVisible()
    expect(screen.getByRole('link', { name: '《隐私政策》v1.2' })).toBeVisible()
  })

  it('preserves verbatim full v1.2 copy in compact strip when copyVariant="full" is specified', () => {
    render(
      <MemoryRouter>
        <AiDisclosureBanner
          aiEnabled
          aiDisclosureVersion="1.2"
          hideServiceHours
          compact
          copyVariant="full"
          expandable
        />
      </MemoryRouter>,
    )

    expect(screen.getByTestId('cs-ai-disclosure-notice')).toHaveTextContent(
      '第三方 AI 模型可辅助生成客服回复，详见 《隐私政策》v1.2',
    )
    expect(screen.getByTestId('cs-ai-disclosure-sensitive')).toHaveTextContent(
      '请勿发送密码、卡密、授权令牌或个人敏感信息。',
    )
  })
})

describe('Order B: ConversationAvatar, ProductContextCard, QuickPromptChipsBar', () => {
  it('renders deterministic Unicode initials (CJK & emoji), platform avatar, and image error fallback', () => {
    expect(getShopAvatarInitial('星河小店')).toBe('星')
    expect(getShopAvatarInitial('🚀 Rocket Shop')).toBe('🚀')
    expect(getShopAvatarInitial('')).toBe('店')
    expect(getShopAvatarToneIndex('星河小店')).toBe(getShopAvatarToneIndex('星河小店'))

    const { rerender } = render(<ConversationAvatar kind="platform" size="xs" />)
    expect(screen.getByTestId('conversation-avatar-platform').className).toContain('w-7 h-7')

    rerender(<ConversationAvatar kind="merchant" name="星河小店" merchantAvatarUrl="https://example.invalid/bad.png" size="sm" />)
    const img = screen.getByTestId('conversation-avatar-merchant-img').querySelector('img')!
    fireEvent.error(img)
    expect(screen.getByTestId('conversation-avatar-merchant')).toHaveTextContent('星')
  })

  it('renders slim inline & rail ProductContextCard and lightweight ProductSwitchTimelineEvent (including null product fallback)', async () => {
    const user = userEvent.setup()
    const onSwitch = vi.fn()
    const onCollapse = vi.fn()

    const { rerender } = render(
      <MemoryRouter>
        <ProductContextCard
          product={PRODUCT_B}
          mode="switch"
          variant="inline"
          mobileCompact
          onSwitch={onSwitch}
          onCollapse={onCollapse}
          testId="presales-switch-product-card"
        />
      </MemoryRouter>,
    )

    expect(screen.getByTestId('presales-switch-product-card')).toHaveTextContent('1,500 积分')
    await user.click(screen.getByTestId('presales-switch-product-confirm'))
    expect(onSwitch).toHaveBeenCalledTimes(1)
    await user.click(screen.getByTestId('presales-product-bar-collapse'))
    expect(onCollapse).toHaveBeenCalledTimes(1)

    rerender(
      <MemoryRouter>
        <ol>
          <ProductSwitchTimelineEvent
            product={PRODUCT_A}
            fallbackBody="fallback"
            formattedTime="2026-12-26 10:00"
            showProductLink
            testId="event-with-product"
          />
          <ProductSwitchTimelineEvent
            product={null}
            fallbackBody="历史已删除商品"
            formattedTime="2026-12-26 10:05"
            showProductLink={false}
            testId="event-without-product"
          />
        </ol>
      </MemoryRouter>,
    )

    expect(screen.getByTestId('event-with-product')).toHaveTextContent('企业专线节点包（30天）')
    expect(screen.getByTestId('event-with-product').querySelector('a')).toHaveAttribute('href', '/product/101')
    expect(screen.getByTestId('event-without-product')).toHaveTextContent('历史已删除商品')
    expect(screen.getByTestId('event-without-product').querySelector('a')).toBeNull()
  })

  it('renders horizontal quick-prompt chips that notify selection without auto-submitting', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    render(
      <QuickPromptChipsBar
        prompts={['请问这款商品支持自动发货吗？', '有哪些使用限制或地区要求？']}
        compact
        onSelect={onSelect}
      />,
    )

    const region = screen.getByTestId('presales-quick-prompts')
    expect(region.className).toContain('overflow-x-auto')
    const chips = screen.getAllByTestId('presales-quick-prompt-chip')
    expect(chips).toHaveLength(2)
    await user.click(chips[0])
    expect(onSelect).toHaveBeenCalledWith('请问这款商品支持自动发货吗？')
  })
})

describe('Order B: PreSalesChatPanel, TicketThread, MerchantPreSalesSheet, SupportTicketPage', () => {
  it('renders shop avatar, real-only status badges (no fake online dot), single product context, visual hierarchy, quick-prompt fill-only chips, and untouched read watermark', async () => {
    const user = userEvent.setup()
    preSalesApi.getBuyerPreSales.mockResolvedValue(makeBuyerDetail())

    render(
      <MemoryRouter initialEntries={['/pre-sales/MNPS20261226-ORDERB0001']}>
        <PreSalesChatPanel
          conversationNo="MNPS20261226-ORDERB0001"
          mobileImmersive={false}
          returnTo="/support"
          returnLabel="返回客服消息"
        />
      </MemoryRouter>,
    )

    await waitFor(() => {
      expect(screen.getByText('人工客服为您确认：全平台可用。')).toBeInTheDocument()
    })

    // 1. Header: shop initial avatar + direct enter-shop + real session settings menu + real-only status badges (zero fake online status)
    expect(screen.getByTestId('conversation-avatar-merchant')).toHaveTextContent('星')
    expect(screen.getByTestId('presales-enter-shop-link')).toHaveAttribute('href', '/shops/7')
    expect(screen.getByTestId('presales-settings-trigger')).toBeInTheDocument()
    expect(screen.getByTestId('presales-reception-badge')).toHaveTextContent('AI 已辅助回复')
    expect(screen.queryByText(/在线|离线/)).not.toBeInTheDocument()

    // Desktop settings trigger opens real session-actions menu (service info, enter shop, all support messages, close conversation)
    await user.click(screen.getByTestId('presales-settings-trigger'))
    const menu = screen.getByTestId('presales-more-menu')
    expect(menu).toBeVisible()
    expect(screen.getByTestId('presales-menu-enter-shop')).toHaveAttribute('href', '/shops/7')
    expect(screen.getByTestId('presales-menu-service-info')).toHaveTextContent('店铺服务说明')
    expect(screen.getByTestId('presales-menu-close-button')).toHaveTextContent('结束咨询')
    await user.click(screen.getByTestId('presales-menu-close-button'))
    expect(await screen.findByText('结束售前咨询？')).toBeInTheDocument()
    await user.keyboard('{Escape}')

    // 2. Single pinned product card + lightweight historical product_card events (including null contextProduct fallback)
    expect(screen.getByTestId('presales-inline-product-bar')).toHaveTextContent('企业专线节点包（30天）')
    const productEvents = screen.getAllByTestId('presales-product-card-message')
    expect(productEvents).toHaveLength(2)
    expect(productEvents[0]).toHaveTextContent('已切换商品')
    expect(productEvents[0]).toHaveTextContent('企业专线节点包（30天）')
    expect(productEvents[1]).toHaveTextContent('已切换至已下架历史商品')

    // 3. Visual hierarchy: bare time divider vs pill event vs distinct mine / theirs-AI / theirs-human bubbles
    const dividers = screen.getAllByTestId('chat-time-divider')
    expect(dividers[0].className).toBe(CHAT_TIME_DIVIDER_CLASS)
    const systemEvent = screen.getByTestId('presales-event')
    expect(systemEvent.className).toBe(CHAT_EVENT_ROW_CLASS)

    const mineBubble = screen.getByText('请问支持 macOS 吗？')
    expect(mineBubble.className).toContain(CHAT_BUBBLE_MINE_CLASS)
    const aiBubble = screen.getByText('支持 macOS 与 Windows，下单后自动发货。')
    expect(aiBubble.className).toContain(CHAT_BUBBLE_THEIRS_AI_CLASS)
    const humanBubble = screen.getByText('人工客服为您确认：全平台可用。')
    expect(humanBubble.className).toContain(CHAT_BUBBLE_THEIRS_CLASS)

    // 4. Single `商家已读` watermark untouched on buyer message #10
    expect(screen.getAllByTestId('cs-read-receipt-watermark')).toHaveLength(1)
    expect(screen.getByTestId('cs-read-receipt-watermark')).toHaveTextContent('商家已读')

    // 5. Quick-prompt chips fill composer WITHOUT auto-sending; zero fake unimplemented upload/emoji/search controls
    const chips = screen.getAllByTestId('presales-quick-prompt-chip')
    expect(chips.length).toBeGreaterThanOrEqual(4)
    await user.click(chips[0])
    expect(screen.getByTestId('presales-composer-input')).toHaveValue(chips[0].textContent)
    expect(preSalesApi.sendBuyerPreSalesMessage).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: /图片|表情|搜索|附件/ })).not.toBeInTheDocument()
  })

  it('distinguishes incoming AI vs human bubbles in TicketThread while preserving merchant AI & internal notes', () => {
    const buyerItems = requesterThread(
      [
        {
          id: 1,
          kind: 'message',
          author: 'requester',
          senderType: 'human',
          body: '买家提问',
          eventCode: null,
          createdAt: '2026-12-26T02:00:00.000Z',
          attachments: [],
        },
        {
          id: 2,
          kind: 'message',
          author: 'merchant',
          senderType: 'ai',
          body: 'AI 回复',
          eventCode: null,
          createdAt: '2026-12-26T02:01:00.000Z',
          attachments: [],
        },
        {
          id: 3,
          kind: 'message',
          author: 'merchant',
          senderType: 'human',
          body: '人工回复',
          eventCode: null,
          createdAt: '2026-12-26T02:02:00.000Z',
          attachments: [],
        },
      ],
      '星河数字商店',
    )
    const { rerender } = render(
      <TicketThread items={buyerItems} scope="requester" ticketNo="MNTK-1" readWatermarkMessageId={1} />,
    )

    expect(screen.getByText('AI 回复').className).toContain(CHAT_BUBBLE_THEIRS_AI_CLASS)
    expect(screen.getByText('人工回复').className).toContain(CHAT_BUBBLE_THEIRS_CLASS)
    expect(screen.getByTestId('cs-read-receipt-watermark')).toHaveTextContent('商家已读')

    const staffItems = memberThread([
      {
        id: 11,
        kind: 'message',
        author: 'merchant',
        senderType: 'ai',
        visibility: 'public',
        authorName: null,
        body: '商家端 AI 发言',
        eventCode: null,
        createdAt: '2026-12-26T02:03:00.000Z',
        attachments: [],
      },
      {
        id: 12,
        kind: 'message',
        author: 'merchant',
        senderType: 'human',
        visibility: 'merchant_internal',
        authorName: '店员A',
        body: '店内内部备注',
        eventCode: null,
        createdAt: '2026-12-26T02:04:00.000Z',
        attachments: [],
      },
    ])
    rerender(<TicketThread items={staffItems} scope="requester" ticketNo="MNTK-1" />)
    expect(screen.getByText('商家端 AI 发言').className).toContain(CHAT_BUBBLE_AI_MERCHANT_CLASS)
    expect(screen.getByText('店内内部备注').className).toContain(CHAT_BUBBLE_MERCHANT_NOTE_CLASS)

    const platformItems = adminThread([
      {
        id: 21,
        kind: 'message',
        authorRole: 'admin',
        senderType: 'human',
        visibility: 'internal',
        author: { id: 1, nickname: '管理员', email: 'admin@example.com' },
        body: '平台内部备注',
        eventCode: null,
        createdAt: '2026-12-26T02:05:00.000Z',
        attachments: [],
      },
    ])
    rerender(<TicketThread items={platformItems} scope="admin" ticketNo="MNTK-1" />)
    expect(screen.getByText('平台内部备注').className).toContain(CHAT_BUBBLE_PLATFORM_NOTE_CLASS)
  })

  it('renders null-contextProduct historical product_card in MerchantPreSalesSheet using shared timeline event without buyer link', async () => {
    const merchantDetail: PreSalesMerchantDetail = {
      conversationNo: 'MNPS20261226-MERCHANT01',
      merchantId: 7,
      buyer: { id: 2, nickname: '买家小明', email: 'buyer@example.com' },
      status: 'open',
      receptionStatus: 'human_active',
      claimedByUserId: 9,
      claimedByName: '客服小李',
      sourceProductId: PRODUCT_A.id,
      sourceProduct: PRODUCT_A,
      lastActivityAt: '2026-12-26T02:10:00.000Z',
      graceCloseAt: null,
      closedAt: null,
      closeReason: null,
      receiptEffectiveAt: null,
      messages: [
        {
          id: 1,
          kind: 'product_card',
          author: 'buyer',
          senderType: 'human',
          authorName: '买家小明',
          body: '已下架旧商品快照文案',
          eventCode: null,
          contextProductIdSnapshot: 999,
          contextProduct: null,
          knowledgeVersionId: null,
          citedKnowledgeItemIds: null,
          createdAt: '2026-12-26T02:05:00.000Z',
        },
      ],
    }
    preSalesApi.getMerchantPreSales.mockResolvedValue(merchantDetail)

    const accessGenRef = { current: 1 }
    render(
      <MemoryRouter>
        <MerchantPreSalesSheet
          self={{
            merchantId: 7,
            shopName: '星河数字商店',
            role: 'owner',
            canManage: true,
            canRead: true,
            canReply: true,
          }}
          conversationNo="MNPS20261226-MERCHANT01"
          accessGenRef={accessGenRef}
          onClose={vi.fn()}
          onChanged={vi.fn()}
          onAccessDenied={vi.fn()}
        />
      </MemoryRouter>,
    )

    const fallbackNode = await screen.findByText('已下架旧商品快照文案')
    const productEvent = fallbackNode.closest('li')!
    expect(productEvent).toHaveTextContent('已切换商品')
    expect(productEvent).toHaveTextContent('已下架旧商品快照文案')
    expect(productEvent.querySelector('a')).toBeNull()
  })

  it('renders ConversationAvatar and compact persistent AI disclosure (with visible sensitive warning) on SupportTicketPage', async () => {
    const merchantTicket: RequesterTicket = {
      ticketNo: 'MNTK20261226-ORDERB01',
      channel: 'merchant',
      requesterRole: 'user',
      category: 'usage',
      subject: '售后咨询示例',
      status: 'open',
      receptionStatus: 'ai_replied',
      aiEnabled: true,
      aiDisclosureVersion: '1.2',
      serviceHoursText: '每日 09:00-23:00',
      order: null,
      createdAt: '2026-12-26T01:00:00.000Z',
      lastActivityAt: '2026-12-26T02:00:00.000Z',
      resolvedAt: null,
      autoCloseAt: null,
      closedAt: null,
      closeReason: null,
      appealOutcome: null,
      escalatedAt: null,
      firstResponseDueAt: '2026-12-27T01:00:00.000Z',
      firstRespondedAt: '2026-12-26T01:10:00.000Z',
      merchantName: '星河数字商店',
      messages: [
        {
          id: 1,
          kind: 'message',
          author: 'requester',
          senderType: 'human',
          body: '无法激活',
          eventCode: null,
          createdAt: '2026-12-26T01:00:00.000Z',
          attachments: [],
        },
      ],
    }
    supportApi.getMyTicket.mockResolvedValue(merchantTicket)

    render(
      <MemoryRouter initialEntries={['/support/MNTK20261226-ORDERB01']}>
        <Routes>
          <Route path="/support/:ticketNo" element={<SupportTicketPage />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByText('无法激活')).toBeInTheDocument()
    expect(screen.getByTestId('conversation-avatar-merchant')).toHaveTextContent('星')
    expect(screen.getByTestId('cs-ai-disclosure-banner')).toBeVisible()
    // Standalone <1024px after-sales preserves exact full baseline v1.2 copy verbatim
    expect(screen.getByTestId('cs-ai-disclosure-notice')).toHaveTextContent(
      '第三方 AI 模型可辅助生成客服回复，详见 《隐私政策》v1.2',
    )
    expect(screen.getByTestId('cs-ai-disclosure-sensitive')).toHaveTextContent(
      '请勿发送密码、卡密、授权令牌或个人敏感信息。',
    )
    expect(screen.getByTestId('cs-ai-disclosure-toggle')).toBeInTheDocument()
  })
})
