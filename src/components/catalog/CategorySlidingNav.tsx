import React, { useRef, useState, useLayoutEffect, useCallback, useEffect } from 'react'
import CategoryIcon from './CategoryIcon'

export interface CategorySlidingNavProps {
  categories: string[]
  activeCategory: string
  onSelectCategory: (category: string) => void
  getCategoryLabel: (category: string) => string
  getCategoryIconKey?: (category: string) => string | null | undefined
  align?: 'center' | 'start'
}

export default function CategorySlidingNav({
  categories,
  activeCategory,
  onSelectCategory,
  getCategoryLabel,
  getCategoryIconKey,
  align = 'center',
}: CategorySlidingNavProps) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const tabsRef = useRef<Map<string, HTMLButtonElement>>(new Map())
  const [pillGeometry, setPillGeometry] = useState<{
    left: number
    width: number
    ready: boolean
  }>({ left: 0, width: 0, ready: false })

  const [hasRenderedOnce, setHasRenderedOnce] = useState(false)

  const updatePill = useCallback((smoothScroll = false) => {
    const activeElement = tabsRef.current.get(activeCategory)
    const container = containerRef.current
    if (!activeElement || !container) return

    const elLeft = activeElement.offsetLeft
    const elWidth = activeElement.offsetWidth

    setPillGeometry({
      left: elLeft,
      width: elWidth,
      ready: true,
    })

    // 关键：横向滚动居中仅作用于局部横向滚动容器，绝对不能调用 activeElement.scrollIntoView()，
    // 否则会向上穿透触发 window 纵向滚动，导致详情页返回商品列表时列表滚动条被瞬间拉回顶部
    const scrollContainer = scrollContainerRef.current
    if (smoothScroll && scrollContainer && typeof scrollContainer.scrollTo === 'function') {
      const containerRect = scrollContainer.getBoundingClientRect()
      const elRect = activeElement.getBoundingClientRect()
      const targetScrollLeft =
        scrollContainer.scrollLeft +
        (elRect.left - containerRect.left) -
        (containerRect.width / 2) +
        (elRect.width / 2)

      scrollContainer.scrollTo({
        left: targetScrollLeft,
        behavior: 'smooth',
      })
    }
  }, [activeCategory])

  useLayoutEffect(() => {
    updatePill(hasRenderedOnce)
    if (!hasRenderedOnce) {
      // 允许第一帧之后再开启滑动 transition，避免首次渲染时从 0px 飞入
      const timer = setTimeout(() => setHasRenderedOnce(true), 50)
      return () => clearTimeout(timer)
    }
  }, [activeCategory, updatePill, hasRenderedOnce])

  // 监听容器大小变更，重算胶囊尺寸
  useEffect(() => {
    const container = containerRef.current
    if (!container || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      updatePill(false)
    })
    observer.observe(container)
    return () => observer.disconnect()
  }, [updatePill])

  function handleKeyDown(e: React.KeyboardEvent, index: number) {
    if (e.key === 'ArrowRight') {
      e.preventDefault()
      const nextIndex = (index + 1) % categories.length
      onSelectCategory(categories[nextIndex])
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      const prevIndex = (index - 1 + categories.length) % categories.length
      onSelectCategory(categories[prevIndex])
    }
  }

  return (
    <div className={`w-full min-w-0 flex py-0.5 md:py-1 ${align === 'start' ? 'justify-center lg:justify-start' : 'justify-center'}`}>
      {/* 移动端：单行横滑金刚区（44px 3D 图标 + 下方分类名，无外胶囊硬框）；
          桌面端：沿用带平滑滑动胶囊的横排导轨，标签左侧配 22px 彩色小图标。 */}
      <div className="min-w-0 max-w-full overflow-hidden md:overflow-visible">
        <div
          ref={scrollContainerRef}
          className="min-w-0 max-w-full overflow-x-auto overscroll-x-contain hide-scrollbar scroll-fade-x md:px-1 md:py-0.5"
        >
          <div
            ref={containerRef}
            aria-label="商品分类筛选"
            className="relative flex w-max items-stretch md:items-center gap-1.5 md:gap-0 p-0.5 md:p-1 md:rounded-full md:bg-[var(--color-surface)] md:border md:border-[var(--color-border)] md:shadow-xs select-none"
          >
            {/* 桌面端平滑滑动背景胶囊；移动端改用卡片高亮避免遮挡竖向金刚区图标 */}
            {pillGeometry.ready && (
              <span
                aria-hidden="true"
                className={`hidden md:block absolute top-1 bottom-1 left-0 rounded-full bg-[var(--color-primary)] pointer-events-none z-0 shadow-sm ${
                  hasRenderedOnce
                    ? 'transition-[transform,width] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)]'
                    : 'transition-none'
                }`}
                style={{
                  transform: `translate3d(${pillGeometry.left}px, 0, 0)`,
                  width: `${pillGeometry.width}px`,
                }}
              />
            )}

            {categories.map((cat, index) => {
              const isSelected = activeCategory === cat
              const isAll = cat === '全部'
              const iconKey = getCategoryIconKey?.(cat)
              return (
                <button
                  key={cat}
                  ref={(el) => {
                    if (el) tabsRef.current.set(cat, el)
                    else tabsRef.current.delete(cat)
                  }}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => onSelectCategory(cat)}
                  onKeyDown={(e) => handleKeyDown(e, index)}
                  className={`relative z-10 shrink-0 cursor-pointer whitespace-nowrap flex flex-col md:flex-row items-center justify-center gap-1 md:gap-1.5 min-w-[66px] md:min-w-0 px-2 py-1.5 md:pl-2.5 md:pr-4 md:py-1.5 min-h-[68px] md:min-h-[36px] rounded-2xl md:rounded-full text-[11px] md:text-sm transition-[color,background-color,border-color,transform] duration-200 active:scale-95 md:active:scale-100 focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)] leading-tight md:leading-none border md:border-0 ${
                    isSelected
                      ? `border-[var(--color-primary)] bg-[var(--color-primary-tint)] text-[var(--color-primary)] md:bg-transparent md:text-[var(--color-on-primary)] font-semibold ${!pillGeometry.ready ? 'md:bg-[var(--color-primary)] md:shadow-sm' : ''}`
                      : 'border-transparent bg-transparent text-[var(--color-text-muted)] hover:text-[var(--color-text)] font-medium'
                  }`}
                >
                  <CategoryIcon
                    code={cat}
                    iconKey={iconKey}
                    isAll={isAll}
                    size="responsive"
                    className={isSelected ? 'scale-[1.04] md:scale-100 transition-transform duration-200' : 'transition-transform duration-200'}
                  />
                  <span>{getCategoryLabel(cat)}</span>
                </button>
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )
}
