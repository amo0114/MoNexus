import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import MerchantApplicationStatus from './MerchantApplicationStatus'
import { getMyMerchantApplication, resubmitMerchantApplication } from '../../api/governance'
import { leaveShop } from '../../api/merchantSupport'
import { conflictError, fx } from '../../test/governanceFixtures'

vi.mock('../../api/governance', () => ({
  getMyMerchantApplication: vi.fn(),
  resubmitMerchantApplication: vi.fn(),
}))
vi.mock('../../api/merchantSupport', () => ({
  leaveShop: vi.fn(),
}))

function renderStatus() {
  const onChanged = vi.fn()
  render(<MemoryRouter><MerchantApplicationStatus onChanged={onChanged} /></MemoryRouter>)
  return { onChanged }
}

beforeEach(() => vi.resetAllMocks())

describe('MerchantApplicationStatus', () => {
  it('shows the rejection reason and resubmits edited data on the same merchant with the lifecycle version', async () => {
    const rejected = fx.merchantRejected()
    vi.mocked(getMyMerchantApplication).mockResolvedValue(rejected)
    vi.mocked(resubmitMerchantApplication).mockResolvedValue({
      ...rejected,
      status: 'pending',
      lifecycleVersion: 2,
      applicationVersion: 2,
      allowedActions: [],
      merchantCapabilities: ['application.read'],
    })
    const { onChanged } = renderStatus()

    expect(await screen.findByTestId('merchant-rejection')).toHaveTextContent('请补充联系资料')
    fireEvent.click(screen.getByTestId('merchant-resubmit-start'))
    expect(screen.getByLabelText(/商家名称/)).toHaveValue('示例商家')
    fireEvent.change(screen.getByLabelText('联系电话'), { target: { value: '13800000000' } })
    fireEvent.click(screen.getByTestId('merchant-resubmit-submit'))

    await screen.findByText('已重新提交，等待平台审核')
    expect(resubmitMerchantApplication).toHaveBeenCalledWith(
      expect.objectContaining({ name: '示例商家', contactPhone: '13800000000', expectedLifecycleVersion: 1 }),
      expect.any(String),
    )
    expect(onChanged).toHaveBeenCalled()
  })

  it('reloads current facts on a version conflict instead of retrying silently', async () => {
    vi.mocked(getMyMerchantApplication).mockResolvedValue(fx.merchantRejected())
    vi.mocked(resubmitMerchantApplication).mockRejectedValue(conflictError())
    renderStatus()
    fireEvent.click(await screen.findByTestId('merchant-resubmit-start'))
    fireEvent.click(screen.getByTestId('merchant-resubmit-submit'))

    expect(await screen.findByTestId('governance-conflict')).toBeInTheDocument()
    await waitFor(() => expect(getMyMerchantApplication).toHaveBeenCalledTimes(2))
    expect(resubmitMerchantApplication).toHaveBeenCalledTimes(1)
  })

  it('gives a suspended merchant a read-only entry and no resubmit action', async () => {
    vi.mocked(getMyMerchantApplication).mockResolvedValue(fx.merchantSuspended())
    renderStatus()
    expect(await screen.findByRole('heading', { name: '商家经营已停用' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '进入商家中心（只读）' })).toBeInTheDocument()
    expect(screen.queryByTestId('merchant-resubmit-start')).not.toBeInTheDocument()
  })

  it('ignores an empty pre-submission initialApplication and fetches real application state', async () => {
    vi.mocked(getMyMerchantApplication).mockResolvedValue(fx.merchantRejected())
    render(
      <MemoryRouter>
        <MerchantApplicationStatus
          onChanged={vi.fn()}
          initialApplication={{
            merchantId: null,
            status: null,
            lifecycleVersion: 0,
            applicationVersion: 0,
            currentApplication: null,
            history: [],
            merchantCapabilities: [],
            allowedActions: ['submit'],
            blockers: [],
          }}
        />
      </MemoryRouter>,
    )
    expect(await screen.findByTestId('merchant-rejection')).toHaveTextContent('请补充联系资料')
    expect(getMyMerchantApplication).toHaveBeenCalledOnce()
  })

  it('lets a legacy rejected staff member confirm-leave and immediately unlock resubmit', async () => {
    const blocked = {
      ...fx.merchantRejected(),
      allowedActions: [] as ('submit' | 'resubmit')[],
      merchantCapabilities: ['application.read', 'history.read'] as ('application.read' | 'history.read')[],
      blockers: [{ code: 'MERCHANT_APPLICATION_STAFF_ACTIVE', message: '你仍是店铺在职客服，请先退出当前店铺的客服团队。' }],
    }
    vi.mocked(getMyMerchantApplication).mockResolvedValueOnce(blocked).mockResolvedValueOnce(fx.merchantRejected())
    vi.mocked(leaveShop).mockResolvedValueOnce(undefined)
    const { onChanged } = renderStatus()

    expect(await screen.findByRole('button', { name: '退出当前店铺客服团队' })).toBeInTheDocument()
    expect(screen.queryByTestId('merchant-resubmit-start')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '退出当前店铺客服团队' }))
    fireEvent.click(await screen.findByRole('button', { name: '确认退出' }))

    expect(await screen.findByTestId('merchant-resubmit-start')).toBeInTheDocument()
    expect(leaveShop).toHaveBeenCalledOnce()
    expect(onChanged).toHaveBeenCalledOnce()
  })
})
