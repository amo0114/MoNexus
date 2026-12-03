import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import AdminOfferManagerModal from './AdminOfferManagerModal'
import type { AdminProductListItem } from '../../api/admin'

const mocks = vi.hoisted(() => ({
  archiveAdminOffer: vi.fn(),
  makeDefaultAdminOffer: vi.fn(),
  restoreAdminOffer: vi.fn(),
  createPlatformOffer: vi.fn(),
  patchPlatformOffer: vi.fn(),
  uploadDeliveryFile: vi.fn(),
  getAdminProductEditor: vi.fn(),
  providers: vi.fn(),
}))

vi.mock('../../stores/appStore', async (importOriginal) => {
  const stores = await importOriginal<typeof import('../../stores/appStore')>()
  const state = { ...stores.useAppStore.getInitialState(), showToast: vi.fn() }
  return { ...stores, useAppStore: (select: (value: typeof state) => unknown) => select(state) }
})

vi.mock('../../api/admin', () => ({
  archiveAdminOffer: mocks.archiveAdminOffer,
  makeDefaultAdminOffer: mocks.makeDefaultAdminOffer,
  restoreAdminOffer: mocks.restoreAdminOffer,
}))

vi.mock('../../api/adminCatalogV2', () => ({ listBindableHttpFulfillmentProviders: mocks.providers }))

vi.mock('../../api/adminOffers', () => ({
  createPlatformOffer: mocks.createPlatformOffer,
  patchPlatformOffer: mocks.patchPlatformOffer,
  uploadDeliveryFile: mocks.uploadDeliveryFile,
  getAdminProductEditor: mocks.getAdminProductEditor,
}))

const product: AdminProductListItem = {
  id: 7,
  name: '规格商品',
  status: 'inactive',
  merchantId: null,
  archivedAt: null,
  offers: [
    { id: 1, name: '在售', price: 1000, status: 'active', isDefault: true, validityDays: 30, deliveryMode: 'instant_inventory', stockMode: 'limited', sortOrder: 0 },
    { id: 2, name: '已归档', price: 2000, status: 'inactive', isDefault: false, validityDays: 90 },
    { id: 3, name: '可设默认', price: 1500, status: 'active', isDefault: false, validityDays: 60 },
  ],
} as AdminProductListItem

describe('AdminOfferManagerModal', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getAdminProductEditor.mockResolvedValue({
      offers: [
        {
          id: 1,
          name: '在售',
          price: 1000,
          originalPrice: null,
          status: 'active',
          sortOrder: 0,
          isDefault: true,
          deliveryMode: 'instant_inventory',
          stockMode: 'limited',
          stock: 0,
          validityDays: 30,
          fixedContentType: 'text',
          fixedFileId: null,
          deliveryFields: null,
          autoProvision: false,
          attributes: {},
          fixedContent: null,
        },
      ],
    })
    mocks.createPlatformOffer.mockResolvedValue({ id: 9 })
    mocks.patchPlatformOffer.mockResolvedValue({ id: 1 })
    mocks.uploadDeliveryFile.mockResolvedValue({ id: 88, fileName: 'pack.zip', size: 12 })
  })

  it('hides 设为默认 on archived offers', () => {
    render(<AdminOfferManagerModal product={product} onClose={() => undefined} onChanged={() => undefined} />)
    expect(screen.queryByTestId('admin-offer-make-default-2')).toBeNull()
    expect(screen.getByTestId('admin-offer-make-default-3')).toBeTruthy()
  })

  it('creates a file-form offer after uploading and POSTs fixedFileId', async () => {
    render(<AdminOfferManagerModal product={product} onClose={() => undefined} onChanged={() => undefined} />)
    fireEvent.click(screen.getByTestId('admin-offer-create'))
    fireEvent.change(screen.getByTestId('admin-offer-form-name'), { target: { value: '文件版' } })
    fireEvent.change(screen.getByTestId('admin-offer-form-price'), { target: { value: '120' } })
    fireEvent.change(screen.getByTestId('admin-offer-form-delivery-mode'), { target: { value: 'instant_fixed' } })
    fireEvent.change(screen.getByTestId('admin-offer-form-fixed-content-type'), { target: { value: 'file' } })
    fireEvent.change(screen.getByTestId('admin-offer-file-input'), {
      target: { files: [new File(['paid'], 'pack.zip', { type: 'application/zip' })] },
    })

    await waitFor(() => expect(mocks.uploadDeliveryFile).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByText(/pack\.zip/)).toBeTruthy())
    fireEvent.click(screen.getByTestId('admin-offer-form-save'))

    await waitFor(() => expect(mocks.createPlatformOffer).toHaveBeenCalledTimes(1))
    expect(mocks.createPlatformOffer).toHaveBeenCalledWith(7, expect.objectContaining({
      name: '文件版',
      price: 120,
      deliveryMode: 'instant_fixed',
      stockMode: 'unlimited',
      fixedContentType: 'file',
      fixedContent: null,
      fixedFileId: 88,
      autoProvision: false,
    }))
  })

  it('patches delivery fields on an existing platform offer', async () => {
    render(<AdminOfferManagerModal product={product} onClose={() => undefined} onChanged={() => undefined} />)
    fireEvent.click(screen.getByTestId('admin-offer-edit-1'))
    await waitFor(() => expect(screen.getByTestId('admin-offer-form-save')).not.toBeDisabled())

    fireEvent.change(screen.getByTestId('admin-offer-form-delivery-mode'), { target: { value: 'instant_fixed' } })
    fireEvent.change(screen.getByTestId('admin-offer-form-fixed-content-type'), { target: { value: 'text' } })
    fireEvent.change(screen.getByTestId('admin-offer-form-fixed-content'), { target: { value: 'FIXED-KEY' } })
    fireEvent.click(screen.getByTestId('admin-offer-form-save'))

    await waitFor(() => expect(mocks.patchPlatformOffer).toHaveBeenCalledTimes(1))
    expect(mocks.patchPlatformOffer).toHaveBeenCalledWith(7, 1, expect.objectContaining({
      name: '在售',
      price: 1000,
      deliveryMode: 'instant_fixed',
      stockMode: 'unlimited',
      fixedContentType: 'text',
      fixedContent: 'FIXED-KEY',
      fixedFileId: null,
    }))
  })

  it('patches merchant-owned offers with governance fields only', async () => {
    const merchantProduct = {
      ...product,
      merchantId: 9,
      offers: [{ id: 1, name: '商家规格', price: 500, status: 'active', isDefault: true, validityDays: 30, sortOrder: 0 }],
    } as AdminProductListItem
    render(<AdminOfferManagerModal product={merchantProduct} onClose={() => undefined} onChanged={() => undefined} />)
    fireEvent.click(screen.getByTestId('admin-offer-edit-1'))
    await waitFor(() => expect(screen.getByTestId('admin-offer-form-save')).not.toBeDisabled())
    fireEvent.change(screen.getByTestId('admin-offer-form-name'), { target: { value: '改名' } })
    fireEvent.click(screen.getByTestId('admin-offer-form-save'))
    await waitFor(() => expect(mocks.patchPlatformOffer).toHaveBeenCalledTimes(1))
    const payload = mocks.patchPlatformOffer.mock.calls[0][2] as Record<string, unknown>
    expect(payload.name).toBe('改名')
    expect(payload).not.toHaveProperty('deliveryMode')
    expect(payload).not.toHaveProperty('fixedContent')
    expect(payload).not.toHaveProperty('fixedFileId')
  })

  it('does not render delivery-mode controls for merchant-owned product edit', async () => {
    const merchantProduct = {
      ...product,
      merchantId: 9,
      offers: [{ id: 1, name: '商家规格', price: 500, status: 'active', isDefault: true, validityDays: 30, sortOrder: 0 }],
    } as AdminProductListItem
    render(<AdminOfferManagerModal product={merchantProduct} onClose={() => undefined} onChanged={() => undefined} />)
    fireEvent.click(screen.getByTestId('admin-offer-edit-1'))
    await waitFor(() => expect(screen.getByTestId('admin-offer-form-save')).not.toBeDisabled())
    expect(screen.queryByTestId('admin-offer-form-delivery-mode')).toBeNull()
    expect(screen.queryByTestId('admin-offer-form-stock-mode')).toBeNull()
    expect(screen.queryByTestId('admin-offer-form-fixed-content')).toBeNull()
  })
  it('creates a platform subscription with an explicit empty forwarding list', async () => {
    mocks.getAdminProductEditor.mockResolvedValue({ product: {
      merchantId: null, templateKey: 'subscription', templateVersion: 1,
      purchaseForm: [{ key: 'account', label: '游戏账号' }, { key: 'other', label: '内部字段' }],
    }, offers: [] })
    mocks.providers.mockResolvedValue([{ id: 'http_game', label: '游戏供应商', allowedInputKeys: ['account'] }])
    render(<AdminOfferManagerModal product={product} onClose={vi.fn()} onChanged={vi.fn()} />)
    fireEvent.click(screen.getByTestId('admin-offer-create'))
    fireEvent.change(screen.getByTestId('admin-offer-form-name'), { target: { value: '订阅月卡' } })
    fireEvent.change(screen.getByTestId('admin-offer-form-price'), { target: { value: '20' } })
    fireEvent.change(screen.getByTestId('admin-offer-form-delivery-mode'), { target: { value: 'manual_service' } })
    await screen.findByRole('option', { name: '游戏供应商' })
    fireEvent.change(screen.getByLabelText('HTTP 履约供应商'), { target: { value: 'http_game' } })
    expect(screen.getByLabelText('游戏账号')).not.toBeChecked()
    expect(screen.queryByLabelText('内部字段')).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('供应商 SKU'), { target: { value: 'month' } })
    fireEvent.click(screen.getByTestId('admin-offer-form-save'))
    await waitFor(() => expect(mocks.createPlatformOffer).toHaveBeenCalledWith(7, expect.objectContaining({
      externalIntegration: 'http_game', externalSku: 'month', externalInputKeys: [],
    })))
  })

  it('uses the editor version to patch HTTP fields and requires refresh on a stale version', async () => {
    const httpOffer = { id: 1, name: '月卡', price: 20, deliveryMode: 'manual_service', stockMode: 'unlimited',
      externalIntegration: 'http_game', externalSku: 'month', externalInputKeys: ['obsolete'] }
    const dto = (checkoutVersion: string) => ({ product: {
      merchantId: null, templateKey: 'subscription', templateVersion: 1, purchaseForm: [{ key: 'account', label: '游戏账号' }],
    }, offers: [{ ...httpOffer, checkoutVersion }] })
    mocks.getAdminProductEditor.mockResolvedValueOnce(dto('old-version')).mockResolvedValueOnce(dto('new-version'))
    mocks.providers.mockResolvedValue([{ id: 'http_game', label: '游戏供应商', allowedInputKeys: ['account'] }])
    mocks.patchPlatformOffer.mockRejectedValueOnce({ response: { data: { error: { code: 'CHECKOUT_CHANGED' } } } })
    render(<AdminOfferManagerModal product={{ ...product, offers: [httpOffer] }} onClose={vi.fn()} onChanged={vi.fn()} />)
    fireEvent.click(screen.getByTestId('admin-offer-edit-1'))
    fireEvent.click(await screen.findByRole('button', { name: '移除不可用字段' }))
    fireEvent.click(screen.getByLabelText('游戏账号'))
    fireEvent.click(screen.getByTestId('admin-offer-form-save'))
    fireEvent.click(await screen.findByRole('button', { name: '刷新最新规格' }))
    fireEvent.click(await screen.findByRole('button', { name: '移除不可用字段' }))
    fireEvent.click(screen.getByTestId('admin-offer-form-save'))
    await waitFor(() => expect(mocks.patchPlatformOffer).toHaveBeenCalledTimes(2))
    expect(mocks.patchPlatformOffer).toHaveBeenNthCalledWith(1, 7, 1,
      expect.objectContaining({ expectedCheckoutVersion: 'old-version', externalInputKeys: ['account'] }))
    expect(mocks.patchPlatformOffer.mock.calls[0][2]).not.toHaveProperty('deliveryMode')
    expect(mocks.patchPlatformOffer).toHaveBeenNthCalledWith(2, 7, 1,
      expect.objectContaining({ expectedCheckoutVersion: 'new-version', externalInputKeys: [] }))
  })

  it('does not show the unbindable warning while HTTP providers are loading or failed to load', async () => {
    const httpOffer = { id: 1, name: '月卡', price: 20, deliveryMode: 'manual_service', stockMode: 'unlimited',
      externalIntegration: 'http_game', externalSku: 'month', externalInputKeys: [] }
    mocks.getAdminProductEditor.mockResolvedValue({ product: {
      merchantId: null, templateKey: 'subscription', templateVersion: 1, purchaseForm: [],
    }, offers: [{ ...httpOffer, checkoutVersion: 'v1' }] })
    mocks.providers.mockRejectedValueOnce(new Error('network'))
    render(<AdminOfferManagerModal product={{ ...product, offers: [httpOffer] }} onClose={vi.fn()} onChanged={vi.fn()} />)
    fireEvent.click(screen.getByTestId('admin-offer-edit-1'))
    expect(await screen.findByText('HTTP 履约供应商加载失败，请重新打开规格编辑。')).toBeInTheDocument()
    expect(screen.queryByText('供应商当前不可绑定，外发字段暂不可修改。')).not.toBeInTheDocument()
  })

})
