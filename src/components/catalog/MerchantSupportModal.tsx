import { useRef, type RefObject } from 'react'
import { Link } from 'react-router-dom'
import { ChevronRight, HelpCircle, X } from 'lucide-react'
import { isMobileViewport } from '../../hooks/mobileViewport'
import type { Offer } from '../../types/merchant'
import type { PreSalesProductBrief } from '../../types/support'
import type { SharedPreSalesEntryController } from '../../hooks/usePreSalesEntry'
import PreSalesEntryTrigger from '../preSales/PreSalesEntryTrigger'
import { Dialog, DialogFeedbackContent, DialogOverlay, DialogPortal, DialogTitle } from '../ui/Dialog'
import { POLICY_NOTE, deliveryGuidance } from './productDetail/productDetailContent'
import type { PublicSeller } from './productDetail/publicSeller'

export interface MerchantSupportModalProps {
  open: boolean
  onClose: () => void
  seller: PublicSeller
  offer?: Offer
  product?: PreSalesProductBrief | null
  preSalesEntry?: SharedPreSalesEntryController
  isLoggedIn: boolean
  triggerRef: RefObject<HTMLButtonElement | null>
  pageRef: RefObject<HTMLDivElement | null>
}

// A scrollbar disappearing under Radix can change WebKit's media query at
// 768/1024. Wait for the real layout after unlock; otherwise we focus a heading
// (or opener) React immediately removes. Never steal a new focus or a new route.
function afterLayoutUnlock(page: HTMLElement, restore: () => void) {
  let retries = 8
  function check() {
    if (!page.isConnected || document.activeElement !== document.body) return
    const layout = isMobileViewport() ? 'mobile' : window.matchMedia('(min-width: 1024px)').matches ? 'desktop' : 'tablet'
    if (retries-- > 0 && (document.body.hasAttribute('data-scroll-locked') || page.dataset.pdpLayout !== layout)) {
      requestAnimationFrame(check)
      return
    }
    restore()
  }
  requestAnimationFrame(() => requestAnimationFrame(check))
}

/** Activate the current layout's actual tab, not the one that opened help before a rotation. */
function goToFaq(page: HTMLElement) {
  page.querySelector<HTMLButtonElement>('#pm-tab-faq, #pd-tab-faq')?.click()
  requestAnimationFrame(() => {
    if (!page.isConnected || document.activeElement !== document.body) return
    const heading = page.querySelector<HTMLElement>('[data-pdp-faq-title], #product-section-faq h3')
    if (!heading) return
    heading.tabIndex = -1
    heading.focus({ preventScroll: true })
    heading.scrollIntoView?.({
      block: 'center',
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    })
  })
}

export default function MerchantSupportModal({
  open, onClose, seller, offer, product = null, preSalesEntry, isLoggedIn, triggerRef, pageRef,
}: MerchantSupportModalProps) {
  const faqRequested = useRef(false)
  const delivery = deliveryGuidance(offer, seller)
  const contact = seller.kind === 'merchant'
    ? '在订单详情中选择「联系商家」或「联系平台」。'
    : seller.kind === 'platform' ? '在订单详情中选择「联系平台」。' : '可用的售后入口以订单详情为准。'

  return (
    <Dialog open={open} onOpenChange={next => { if (!next) onClose() }}>
      <DialogPortal>
        <DialogOverlay />
        <DialogFeedbackContent
          data-testid="merchant-support-modal"
          aria-describedby={undefined}
          className="modal fixed left-1/2 top-1/2 z-50 max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl p-0 text-sm [overflow-wrap:anywhere] focus-visible:outline-none"
          onCloseAutoFocus={event => {
            event.preventDefault()
            // Do not transfer focus into another product/session while navigating away.
            const page = pageRef.current
            if (!page?.isConnected) return
            const showFaq = faqRequested.current
            faqRequested.current = false
            afterLayoutUnlock(page, () => {
              if (showFaq) return goToFaq(page)
              const opener = triggerRef.current
              const target = opener?.isConnected ? opener : page.querySelector<HTMLButtonElement>('[data-pdp-support]')
              target?.focus()
            })
          }}
        >
          <div className="flex items-center justify-between border-b border-[var(--color-border)] py-2 pl-5 pr-2">
            <DialogTitle className="text-base font-bold">客服与售后指引</DialogTitle>
            <button type="button" aria-label="关闭窗口" onClick={onClose}
              className="flex size-11 shrink-0 items-center justify-center rounded-full hover:bg-[var(--color-background)]">
              <X size={18} aria-hidden="true" />
            </button>
          </div>
          <div className="space-y-4 p-5">
            <div className="space-y-1 rounded-xl bg-[var(--color-background)] p-3.5">
              {seller.kind !== 'unknown' && (
                <p className="text-xs text-[var(--color-text-muted)]">{seller.kind === 'merchant' ? seller.name : '平台自营'}</p>
              )}
              <h3 className="font-semibold">{delivery.title}</h3>
              <p className="leading-relaxed text-[var(--color-text-muted)]">{delivery.note}</p>
              <button type="button" className="inline-flex min-h-[44px] items-center gap-1 font-medium text-[var(--color-primary)] hover:underline"
                onClick={() => { faqRequested.current = true; onClose() }}>
                <HelpCircle size={16} aria-hidden="true" />
                查看常见问题
              </button>
            </div>
            {seller.kind === 'merchant' && product && (!preSalesEntry || preSalesEntry.loading || preSalesEntry.available) && (
              <section className="space-y-2">
                <h3 className="font-semibold">售前咨询</h3>
                <PreSalesEntryTrigger product={product} variant="card" controller={preSalesEntry} />
              </section>
            )}
            <section className="space-y-2">
              <h3 className="font-semibold">订单售后</h3>
              <p className="leading-relaxed text-[var(--color-text-muted)]">
                {isLoggedIn ? '若已兑换，请在订单里打开原订单。' : '已兑换？请登录后打开原订单。'}{contact}
              </p>
              <Link to="/orders" className="btn-cta flex min-h-[44px] items-center justify-center rounded-xl px-3 py-2 font-semibold">
                {isLoggedIn ? '查看我的订单' : '登录后查看订单'}<ChevronRight size={16} aria-hidden="true" />
              </Link>
            </section>
            <p className="text-xs leading-relaxed text-[var(--color-text-muted)]">{POLICY_NOTE}</p>
          </div>
        </DialogFeedbackContent>
      </DialogPortal>
    </Dialog>
  )
}
