import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AlertTriangle } from 'lucide-react'
import StatusPage from './StatusPage'
import NotFoundPage from './NotFoundPage'
import ForbiddenPage from './ForbiddenPage'
import {
  getMobileBottomTabBarMode,
  isAdminConsoleRoute,
  isAdminRoute,
  isConversationRoute,
  isMerchantCenterRoute,
  isMerchantDashboardRoute,
  isMerchantPanelRoute,
  isProductDetailRoute,
  isProfileRoute,
  isRechargeRoute,
} from '../../utils/routeMatch'

afterEach(() => {
  cleanup()
  document.title = 'MoNexus'
  window.history.replaceState(null, '', '/')
})

describe('StatusPage / NotFoundPage / ForbiddenPage', () => {
  it('renders StatusPage with theme tokens, badge, actions and focuses h1 in page mode', () => {
    render(
      <StatusPage
        testId="custom-status"
        icon={AlertTriangle}
        codeLabel="500"
        tone="danger"
        title="服务暂不可用"
        description="请稍后重试。"
        primaryAction={<button type="button" className="btn-primary min-h-[44px]">刷新</button>}
        secondaryAction={<a href="/" className="btn-secondary min-h-[44px]">返回首页</a>}
      />,
    )

    const root = screen.getByTestId('custom-status')
    expect(root).toHaveAttribute('data-status-tone', 'danger')
    expect(root).toHaveAttribute('data-status-presentation', 'page')
    expect(screen.getByText('500')).toBeInTheDocument()

    const heading = screen.getByRole('heading', { level: 1, name: '服务暂不可用' })
    expect(heading).toHaveAttribute('tabindex', '-1')
    expect(heading).toHaveFocus()
    expect(screen.getByRole('button', { name: '刷新' }).className).toContain('min-h-[44px]')
    expect(screen.getByRole('link', { name: '返回首页' }).className).toContain('min-h-[44px]')
  })

  it('uses h2 and does not steal focus in section mode by default', () => {
    render(
      <StatusPage
        presentation="section"
        title="区块状态"
        description="局部提示"
      />,
    )

    const heading = screen.getByRole('heading', { level: 2, name: '区块状态' })
    expect(heading).not.toHaveAttribute('tabindex')
    expect(heading).not.toHaveFocus()
  })

  it('NotFoundPage sets document title, focuses heading, and shows back action only with in-app history', () => {
    document.title = 'MoNexus - 商城'
    window.history.replaceState({ idx: 0 }, '', '/unknown')

    const { unmount } = render(
      <MemoryRouter initialEntries={['/unknown']}>
        <NotFoundPage />
      </MemoryRouter>,
    )

    expect(document.title).toBe('页面不存在 · MoNexus')
    expect(screen.getByText('404')).toBeInTheDocument()
    const icon = screen.getByTestId('ui-spot-icon-empty-search')
    expect(icon).toHaveAttribute('width', '72')
    fireEvent.error(icon)
    expect(screen.getByTestId('ui-spot-icon-fallback-empty-search')).toBeInTheDocument()
    const heading = screen.getByRole('heading', { level: 1, name: '页面不存在' })
    expect(heading).toHaveFocus()
    expect(screen.getByRole('link', { name: '返回商城' })).toHaveAttribute('href', '/')
    expect(screen.queryByRole('button', { name: '返回上一页' })).not.toBeInTheDocument()

    unmount()
    expect(document.title).toBe('MoNexus - 商城')
  })

  it('NotFoundPage does not show back button in a new tab even with same-origin referrer', () => {
    window.history.replaceState({ idx: 0 }, '', '/unknown')
    const referrerSpy = vi.spyOn(document, 'referrer', 'get').mockReturnValue(`${window.location.origin}/`)

    render(
      <MemoryRouter initialEntries={['/unknown']}>
        <NotFoundPage />
      </MemoryRouter>,
    )

    expect(screen.queryByRole('button', { name: '返回上一页' })).not.toBeInTheDocument()
    referrerSpy.mockRestore()
  })

  it('NotFoundPage offers back button when history state indicates prior in-app route', () => {
    window.history.replaceState({ idx: 2 }, '', '/unknown')
    const goSpy = vi.spyOn(window.history, 'go').mockImplementation(() => {})

    render(
      <MemoryRouter initialEntries={['/', '/unknown']} initialIndex={1}>
        <NotFoundPage />
      </MemoryRouter>,
    )

    const backBtn = screen.getByRole('button', { name: '返回上一页' })
    expect(backBtn.className).toContain('min-h-[44px]')
    fireEvent.click(backBtn)
    goSpy.mockRestore()
  })

  it('ForbiddenPage renders 403 badge, 72 px 3D lock-shield icon with fallback, and default storefront CTA', () => {
    render(
      <MemoryRouter>
        <ForbiddenPage />
      </MemoryRouter>,
    )

    expect(screen.getByText('403')).toBeInTheDocument()
    const icon = screen.getByTestId('ui-spot-icon-status-forbidden')
    expect(icon).toHaveAttribute('width', '72')
    fireEvent.error(icon)
    expect(screen.getByTestId('ui-spot-icon-fallback-status-forbidden')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: '访问被拒绝' })).toHaveFocus()
    expect(screen.getByRole('link', { name: '返回商城' })).toHaveAttribute('href', '/')
  })
})

describe('routeMatch helpers', () => {
  it('matches exact route patterns without prefix false positives', () => {
    expect(isProductDetailRoute('/product/42')).toBe(true)
    expect(isProductDetailRoute('/product/42/')).toBe(true)
    expect(isProductDetailRoute('/pr%6Fduct/42')).toBe(true)
    expect(isProductDetailRoute('/product/42/extra')).toBe(false)
    expect(isProductDetailRoute('/products/42')).toBe(false)

    expect(isRechargeRoute('/recharge/')).toBe(true)
    expect(isRechargeRoute('/rechar%67e')).toBe(true)
    expect(isRechargeRoute('/recharge/unknown')).toBe(false)
    expect(isProfileRoute('/profile/')).toBe(true)
    expect(isProfileRoute('/orders')).toBe(false)

    expect(isAdminRoute('/admin')).toBe(true)
    expect(isAdminRoute('/admin/products/new')).toBe(true)
    expect(isAdminRoute('/admin/products/9/edit')).toBe(true)
    expect(isAdminRoute('/administrator')).toBe(false)
    expect(isAdminRoute('/admin/unknown')).toBe(false)
    expect(isAdminConsoleRoute('/admin')).toBe(true)
    expect(isAdminConsoleRoute('/admin/products/new')).toBe(false)

    expect(isMerchantDashboardRoute('/merchant/dashboard')).toBe(true)
    expect(isMerchantDashboardRoute('/merchant/dashboard/extra')).toBe(false)
    expect(isMerchantCenterRoute('/merchant')).toBe(true)
    expect(isMerchantCenterRoute('/merchant/orders')).toBe(true)
    expect(isMerchantCenterRoute('/merchant/orders/123')).toBe(true)
    expect(isMerchantCenterRoute('/merchant/category-applications')).toBe(true)
    expect(isMerchantCenterRoute('/merchant/customer-service')).toBe(true)
    expect(isMerchantPanelRoute('/merchant/customer-service')).toBe(true)
    expect(isMerchantCenterRoute('/merchant/does-not-exist')).toBe(false)
    expect(isMerchantCenterRoute('/merchant-support')).toBe(false)
    expect(isMerchantCenterRoute('/merchant/apply')).toBe(false)
    expect(isMerchantCenterRoute('/merchant/dashboard')).toBe(false)

    expect(isConversationRoute('/pre-sales/new')).toBe(true)
    expect(isConversationRoute('/pre-sales/MNPS-1')).toBe(true)
    expect(isConversationRoute('/pre-sales/MNPS-1/')).toBe(true)
    expect(isConversationRoute('/pre-sales/MNPS-1/extra')).toBe(false)
    expect(isConversationRoute('/support/new')).toBe(true)
    expect(isConversationRoute('/support/T-100')).toBe(true)
    expect(isConversationRoute('/support/T-100/extra')).toBe(false)
    expect(isConversationRoute('/support')).toBe(false)
    expect(isConversationRoute('/merchant-support')).toBe(false)

    expect(getMobileBottomTabBarMode('/product/42')).toBe('hidden')
    expect(getMobileBottomTabBarMode('/pre-sales/MNPS-1')).toBe('hidden')
    expect(getMobileBottomTabBarMode('/pre-sales/new')).toBe('hidden')
    expect(getMobileBottomTabBarMode('/support/T-100')).toBe('hidden')
    expect(getMobileBottomTabBarMode('/support/new')).toBe('hidden')
    expect(getMobileBottomTabBarMode('/recharge')).toBe('inline')
    expect(getMobileBottomTabBarMode('/support')).toBe('floating')
    expect(getMobileBottomTabBarMode('/merchant/customer-service')).toBe('floating')
    expect(getMobileBottomTabBarMode('/')).toBe('floating')
  })
})
