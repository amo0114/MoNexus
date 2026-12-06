import { Skeleton } from '../ui/Skeleton'

/**
 * Shape-only placeholder mirroring ProductDetailDesktop (>=1024px),
 * ProductDetailTablet (768–1023px) and ProductDetailMobile (<768px).
 * Shared by the route fallback and ProductDetailPage's data-loading branch so
 * both phases render the same structure. Breakpoints are Tailwind-only: this
 * ships in the main bundle and must not depend on the detail chunk's CSS or
 * on viewport hooks. Callers provide the single role="status" wrapper.
 */
export function ProductDetailSkeleton() {
  return (
    <div className="w-full md:max-w-6xl md:mx-auto md:p-4 lg:max-w-none lg:p-0" data-testid="product-detail-skeleton">
      {/* Desktop breadcrumb row */}
      <div className="hidden lg:flex items-center gap-3 mt-2 mb-2">
        <Skeleton className="h-7 w-16 rounded-lg" />
        <Skeleton className="h-4 w-12" />
        <Skeleton className="h-4 w-20" />
        <Skeleton className="h-4 w-40" />
      </div>

      {/* Tablet header: the tablet layout puts the title above the gallery */}
      <div className="hidden md:block lg:hidden space-y-4 pt-3 pb-6 mb-6 border-b border-[var(--color-border)]">
        <Skeleton className="h-4 w-20" />
        <Skeleton className="h-5 w-64" />
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-4 w-1/3" />
      </div>

      {/* Columns and gaps follow desktop-layout.css (>=1280) and desktop-bp-mid.css (1024–1279) */}
      <div className="lg:grid lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] lg:gap-[18px] xl:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)] xl:gap-7 lg:items-start">
        <div className="min-w-0">
          {/* Tablet gallery is a bordered card capped at 400px; desktop and mobile use 515/444,
              and desktop also caps the width by viewport height like the real stage.
              Single-image products have no thumbnail rail (and multi-image desktop puts it
              vertically beside the stage), so keep the gallery placeholder to the main stage. */}
          <div data-skeleton-part="gallery">
            {/* Mobile (<768px): mirrors compact 48px top tools + 16:10 stage + 56px switcher row */}
            <div className="md:hidden">
              <div className="flex h-12 items-center justify-between px-3">
                <Skeleton className="h-10 w-10 rounded-full" />
                <Skeleton className="h-10 w-10 rounded-full" />
              </div>
              <Skeleton className="w-full aspect-[16/10] rounded-none" />
              <div className="flex h-14 items-center justify-between gap-2 px-3">
                <div className="flex items-center gap-1.5">
                  <Skeleton className="h-[42px] w-[54px] rounded-md" />
                  <Skeleton className="h-[42px] w-[54px] rounded-md" />
                  <Skeleton className="h-[42px] w-[54px] rounded-md" />
                </div>
                <Skeleton className="h-9 w-24 rounded-full" />
              </div>
            </div>
            {/* Tablet (768–1023px) & Desktop (>=1024px): unchanged */}
            <Skeleton className="hidden md:block w-full md:aspect-auto md:h-[434px] md:rounded-2xl lg:h-auto lg:aspect-[515/444] lg:mx-auto lg:max-w-[calc((100dvh-260px)*515/444)]" />
          </div>
          <div className="hidden lg:block mt-8">
            <DetailSectionSkeleton />
          </div>
        </div>

        {/* Summary, price, offers and purchase actions */}
        <div data-skeleton-part="summary" className="min-w-0 px-4 pt-3 md:px-0 md:pt-6 space-y-3 md:space-y-5 lg:rounded-2xl lg:border lg:border-[var(--color-border)] lg:bg-[var(--color-surface)] lg:p-6">
          {/* Mobile (<768px): mirrors title -> compact price/stock -> merged meta row */}
          <div className="space-y-2.5 md:hidden">
            <Skeleton className="h-7 w-11/12" />
            <div className="rounded-[10px] border border-[var(--color-border)] p-3 space-y-2">
              <Skeleton className="h-7 w-36" />
              <Skeleton className="h-3.5 w-28" />
            </div>
            <div className="flex items-center gap-2">
              <Skeleton className="h-5 w-14 rounded" />
              <Skeleton className="h-4 w-36" />
            </div>
          </div>
          {/* Desktop (>=1024px): badges -> title -> rating -> price */}
          <div className="hidden lg:block space-y-3">
            <div className="flex gap-2">
              <Skeleton className="h-5 w-14 rounded-full" />
              <Skeleton className="h-5 w-16 rounded-full" />
            </div>
            <Skeleton className="h-7 w-11/12" />
            <Skeleton className="h-4 w-32" />
          </div>
          <Skeleton className="hidden md:block h-9 w-40" />
          <div className="space-y-2">
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-4/5" />
          </div>
          {/* Mirrors .pd-offers: 2 columns below 1280px, 3 columns at >=1280px (single restrained row) */}
          <div className="grid grid-cols-2 xl:grid-cols-3 gap-2.5" data-skeleton-part="offers">
            <Skeleton className="h-14 rounded-xl" />
            <Skeleton className="h-14 rounded-xl" />
            <Skeleton className="hidden xl:block h-14 rounded-xl" />
          </div>
          <div className="hidden lg:grid grid-cols-4 gap-3">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-14 rounded-lg" />
            ))}
          </div>
          <div className="flex gap-3">
            <Skeleton className="h-12 flex-1 rounded-xl" />
            <Skeleton className="hidden lg:block h-12 w-28 rounded-xl" />
          </div>
        </div>

        <div className="lg:hidden px-4 md:px-0 mt-8">
          <DetailSectionSkeleton />
        </div>
      </div>
    </div>
  )
}

function DetailSectionSkeleton() {
  return (
    <div className="space-y-4">
      <div className="flex gap-6 border-b border-[var(--color-border)] pb-3">
        <Skeleton className="h-5 w-16" />
        <Skeleton className="h-5 w-16" />
        <Skeleton className="h-5 w-16" />
        <Skeleton className="h-5 w-20" />
      </div>
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-11/12" />
      <Skeleton className="h-4 w-3/4" />
    </div>
  )
}
