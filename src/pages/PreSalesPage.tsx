import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { getPreSalesEntry } from '../api/preSales'
import { getPublicProductDetail } from '../api/catalog'
import PreSalesChatPanel from '../components/preSales/PreSalesChatPanel'
import type { PreSalesEntry, PreSalesProductBrief } from '../types/support'

interface PreSalesLocationState {
  merchantName?: string
  candidateProduct?: PreSalesProductBrief | null
  aiEnabled?: boolean
  aiDisclosureVersion?: string | null
  serviceHoursText?: string | null
  requiresEmailVerification?: boolean
  canStart?: boolean
}

/**
 * Full-screen buyer pre-sales conversation page (`/pre-sales/:conversationNo` and `/pre-sales/new`).
 * Used directly on mobile viewports and when navigating from `/support` pre-sales list.
 */
export default function PreSalesPage() {
  const { conversationNo } = useParams<{ conversationNo?: string }>()
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const location = useLocation()
  const locState = (location.state as PreSalesLocationState | null) ?? null

  const merchantIdParam = Number(searchParams.get('merchantId') ?? '')
  const productIdParam = Number(searchParams.get('productId') ?? '')
  const merchantId = Number.isInteger(merchantIdParam) && merchantIdParam > 0 ? merchantIdParam : undefined
  const productId = Number.isInteger(productIdParam) && productIdParam > 0 ? productIdParam : undefined

  const [entry, setEntry] = useState<PreSalesEntry | null>(null)
  const [fetchedProduct, setFetchedProduct] = useState<PreSalesProductBrief | null>(locState?.candidateProduct ?? null)

  // Hydrate candidateProduct when landing via URL (`?productId=...`) without router state.
  useEffect(() => {
    if (locState?.candidateProduct) {
      setFetchedProduct(locState.candidateProduct)
      return
    }
    if (!productId) {
      setFetchedProduct(null)
      return
    }
    let cancelled = false
    getPublicProductDetail(productId)
      .then((p) => {
        if (cancelled) return
        setFetchedProduct({ id: p.id, name: p.name, imageUrl: p.imageUrl ?? null, price: p.price })
      })
      .catch(() => {
        if (!cancelled) setFetchedProduct(null)
      })
    return () => { cancelled = true }
  }, [productId, locState?.candidateProduct])

  // Hydrate entry metadata on `/pre-sales/new` if router state wasn't passed (e.g. page reload).
  useEffect(() => {
    if (conversationNo || (!merchantId && !productId)) return
    let cancelled = false
    getPreSalesEntry({
      ...(productId ? { productId } : {}),
      ...(merchantId ? { merchantId } : {}),
    })
      .then((res) => {
        if (cancelled) return
        setEntry(res)
        if (res.available && res.existingConversationNo) {
          const q = productId ? `?productId=${productId}` : ''
          navigate(`/pre-sales/${encodeURIComponent(res.existingConversationNo)}${q}`, {
            replace: true,
            state: fetchedProduct ? { candidateProduct: fetchedProduct } : undefined,
          })
        }
      })
      .catch(() => {
        if (!cancelled) setEntry(null)
      })
    return () => { cancelled = true }
  }, [conversationNo, merchantId, productId, navigate, fetchedProduct])

  const entryOk = entry && entry.available ? entry : null

  return (
    <div
      className="fade-in max-w-3xl mx-auto flex flex-col gap-3 max-md:h-[calc(100dvh-var(--navbar-current-h,4rem)-var(--safe-bottom)-1.75rem)] max-md:min-h-[26rem]"
      data-testid="presales-page"
    >
      <Link to="/support?tab=pre-sales" className="inline-flex items-center gap-1 text-sm text-[var(--color-text-muted)] hover:text-[var(--color-text)] shrink-0">
        <ArrowLeft className="w-4 h-4" aria-hidden="true" />返回客服消息
      </Link>
      <div className="card p-4 sm:p-5 flex-1 min-h-0 flex flex-col">
        <PreSalesChatPanel
          conversationNo={conversationNo ?? null}
          merchantId={entryOk?.merchantId ?? merchantId}
          merchantName={entryOk?.merchantName ?? locState?.merchantName}
          candidateProduct={fetchedProduct}
          initialAiEnabled={entryOk?.aiEnabled ?? locState?.aiEnabled ?? false}
          initialAiDisclosureVersion={entryOk?.aiDisclosureVersion ?? locState?.aiDisclosureVersion ?? null}
          initialServiceHoursText={entryOk?.serviceHoursText ?? locState?.serviceHoursText ?? null}
          requiresEmailVerification={entryOk?.requiresEmailVerification ?? locState?.requiresEmailVerification ?? false}
          canStart={entryOk?.canStart ?? locState?.canStart ?? true}
          onConversationCreated={(created) => {
            navigate(`/pre-sales/${encodeURIComponent(created.conversationNo)}`, { replace: true })
          }}
        />
      </div>
    </div>
  )
}
