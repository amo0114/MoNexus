import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { MessageCircle } from 'lucide-react'
import { getPreSalesEntry } from '../../api/preSales'
import { getAuthSessionScopeKey } from '../../auth/sessionContext'
import { useIsMobileViewport } from '../../hooks/useMediaQuery'
import { useAuthStore } from '../../stores/authStore'
import type { PreSalesEntry, PreSalesProductBrief } from '../../types/support'
import PreSalesChatDrawer from './PreSalesChatDrawer'

export interface PreSalesEntryTriggerProps {
  merchantId?: number
  product?: PreSalesProductBrief | null
  variant?: 'button' | 'card'
  className?: string
}

/**
 * Probes `GET /api/pre-sales/entry` for a shop or product and renders the
 * 「售前咨询」 entry ONLY when rollout mode, shop switch, and service period allow.
 * - Desktop (`>= md`): opens right-side `PreSalesChatDrawer`.
 * - Mobile (`< md`): navigates to full-screen `/pre-sales/:conversationNo` or `/pre-sales/new`.
 */
export default function PreSalesEntryTrigger({
  merchantId,
  product = null,
  variant = 'button',
  className = '',
}: PreSalesEntryTriggerProps) {
  const navigate = useNavigate()
  const location = useLocation()
  const isMobile = useIsMobileViewport()
  const isLoggedIn = useAuthStore((s) => s.isLoggedIn)
  const currentSessionKey = useAuthStore(getAuthSessionScopeKey)

  const [entryState, setEntryState] = useState<{
    scope: string
    entry: PreSalesEntry
  } | null>(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [activeConvNo, setActiveConvNo] = useState<string | null>(null)
  const reqSeqRef = useRef(0)

  const targetKey = `${currentSessionKey ?? 'guest'}:${merchantId ?? ''}:${product?.id ?? ''}`

  // Synchronously close drawer and clear active conversation on account switch (P0-15) or target change.
  useEffect(() => {
    setDrawerOpen(false)
    setActiveConvNo(null)
  }, [targetKey])

  useEffect(() => {
    if (!merchantId && !product?.id) return
    const seq = ++reqSeqRef.current
    const reqScope = targetKey
    getPreSalesEntry({
      ...(product?.id ? { productId: product.id } : {}),
      ...(merchantId ? { merchantId } : {}),
    })
      .then((res) => {
        if (seq !== reqSeqRef.current) return
        setEntryState({ scope: reqScope, entry: res })
      })
      .catch(() => {
        if (seq !== reqSeqRef.current) return
        setEntryState(null)
      })
    return () => {
      reqSeqRef.current += 1
    }
  }, [merchantId, product?.id, targetKey])

  const entry = entryState?.scope === targetKey ? entryState.entry : null
  if (!entry || !entry.available) return null

  const resolvedConvNo = activeConvNo ?? entry.existingConversationNo

  function handleOpen() {
    if (!entry || !entry.available) return
    if (entry.requiresLogin || !isLoggedIn) {
      navigate('/login', { state: { returnTo: `${location.pathname}${location.search}` } })
      return
    }
    if (isMobile) {
      if (resolvedConvNo) {
        const q = product ? `?productId=${product.id}` : ''
        navigate(`/pre-sales/${encodeURIComponent(resolvedConvNo)}${q}`, {
          state: product ? { candidateProduct: product } : undefined,
        })
      } else {
        const params = new URLSearchParams()
        params.set('merchantId', String(entry.merchantId))
        if (product) params.set('productId', String(product.id))
        navigate(`/pre-sales/new?${params.toString()}`, {
          state: {
            merchantName: entry.merchantName,
            candidateProduct: product,
            aiEnabled: entry.aiEnabled,
            aiDisclosureVersion: entry.aiDisclosureVersion,
            serviceHoursText: entry.serviceHoursText,
            requiresEmailVerification: entry.requiresEmailVerification,
            canStart: entry.canStart,
          },
        })
      }
      return
    }
    setDrawerOpen(true)
  }

  return (
    <>
      {variant === 'card' ? (
        <button
          type="button"
          onClick={handleOpen}
          data-testid="presales-entry-button"
          className={`w-full flex items-center justify-between gap-3 rounded-xl border border-[var(--color-primary-border-subtle)] bg-[var(--color-primary-tint)] px-3.5 py-2.5 text-left text-sm font-semibold text-[var(--color-primary)] hover:opacity-95 transition-opacity cursor-pointer ${className}`}
        >
          <span className="inline-flex items-center gap-2">
            <MessageCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{resolvedConvNo ? '继续售前咨询' : '售前咨询'}</span>
          </span>
          <span className="text-xs font-normal text-[var(--color-text-muted)]">
            {entry.aiEnabled ? 'AI + 人工客服' : '店铺人工客服'}
          </span>
        </button>
      ) : (
        <button
          type="button"
          onClick={handleOpen}
          data-testid="presales-entry-button"
          className={`btn-secondary btn-sm inline-flex items-center gap-1.5 min-h-[40px] ${className}`}
        >
          <MessageCircle className="w-4 h-4 shrink-0 text-[var(--color-primary)]" aria-hidden="true" />
          <span>{resolvedConvNo ? '继续售前咨询' : '售前咨询'}</span>
        </button>
      )}

      {!isMobile && (
        <PreSalesChatDrawer
          open={drawerOpen}
          onOpenChange={setDrawerOpen}
          conversationNo={resolvedConvNo}
          merchantId={entry.merchantId}
          merchantName={entry.merchantName}
          candidateProduct={product}
          initialAiEnabled={entry.aiEnabled}
          initialAiDisclosureVersion={entry.aiDisclosureVersion}
          initialServiceHoursText={entry.serviceHoursText}
          requiresEmailVerification={entry.requiresEmailVerification}
          canStart={entry.canStart}
          onConversationCreated={(created) => {
            setActiveConvNo(created.conversationNo)
          }}
        />
      )}
    </>
  )
}
