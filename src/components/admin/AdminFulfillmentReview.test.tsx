import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import AdminFulfillmentReview from './AdminFulfillmentReview'
import type { AdminOrderDetail } from '../../api/admin'
const { review } = vi.hoisted(() => ({ review: vi.fn() }))
vi.mock('../../api/admin', () => ({ reviewAdminOrderFulfillment: review }))

it('requires a confirmation and remote evidence before offering a refund, keeping unknown retries pending', async () => {
  review.mockResolvedValue({ outcome: 'cancel_pending' })
  const onSuccess = vi.fn()
  const order = { id: 42, status: 'pending', externalFulfillment: true, cancelRequestedAt: '2026-11-09T10:00:00Z' } as AdminOrderDetail
  render(<AdminFulfillmentReview order={order} onSuccess={onSuccess} />)
  const refund = screen.getByRole('button', { name: '记录证据并退款' })
  expect(refund).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: '重新核对取消' }))
  await waitFor(() => expect(onSuccess).toHaveBeenCalledOnce())
  expect(review).toHaveBeenCalledWith(42, { action: 'retry' })
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '供应商工单 OP-123 已确认撤销且禁止后续开通，核对日期 2026-11-09' } })
  expect(refund).toBeDisabled()
  fireEvent.click(screen.getByRole('checkbox'))
  expect(refund).toBeEnabled()
  review.mockResolvedValue({ outcome: 'refunded' })
  fireEvent.click(refund)
  await waitFor(() => expect(review).toHaveBeenLastCalledWith(42, expect.objectContaining({ action: 'confirm_cancelled' })))
})

it('only offers delivery when authorised by the detail and sends frozen values with a stable retry key', async () => {
  review.mockReset().mockRejectedValueOnce(new Error('timeout')).mockResolvedValue({ outcome: 'delivered' })
  const onSuccess = vi.fn()
  const order = {
    id: 72, status: 'pending', externalFulfillment: true, fulfillmentReviewActions: ['recheck_cancel'],
    deliveryFieldsSnapshot: [{ key: 'account', label: '冻结账号' }],
  } as AdminOrderDetail
  const rendered = render(<AdminFulfillmentReview order={order} onSuccess={onSuccess} />)
  expect(screen.queryByText('人工补录交付')).not.toBeInTheDocument()
  rendered.rerender(<AdminFulfillmentReview order={{ ...order, fulfillmentReviewActions: ['confirm_delivered'] }} onSuccess={onSuccess} />)
  const submit = screen.getByRole('button', { name: '确认交付并扣除积分' })
  expect(submit).toBeDisabled()
  fireEvent.change(screen.getByLabelText(/已完成履约的证据/), { target: { value: '  已核实供应商工单对应此订单且已完成交付，校验无误。  ' } })
  fireEvent.change(screen.getByLabelText('冻结账号'), { target: { value: '   ' } })
  fireEvent.click(screen.getByLabelText(/我已核实交付/))
  expect(submit).toBeDisabled()
  fireEvent.change(screen.getByLabelText('冻结账号'), { target: { value: 'my-account' } })
  fireEvent.click(submit)
  await waitFor(() => expect(submit).toBeEnabled())
  fireEvent.click(submit)
  await waitFor(() => expect(onSuccess).toHaveBeenCalledOnce())
  expect(review.mock.calls[0]).toEqual([72, {
    action: 'confirm_delivered', evidence: '已核实供应商工单对应此订单且已完成交付，校验无误。',
    structuredContent: { values: { account: 'my-account' } },
  }, expect.any(String)])
  expect(review.mock.calls[1]).toEqual(review.mock.calls[0])
})

it('sends only plain content when the detail has no frozen template', async () => {
  review.mockReset().mockResolvedValue({ outcome: 'delivered' })
  const order = { id: 73, status: 'pending', fulfillmentReviewActions: ['confirm_delivered'] } as AdminOrderDetail
  render(<AdminFulfillmentReview order={order} />)
  fireEvent.change(screen.getByLabelText(/已完成履约的证据/), { target: { value: '已核实供应商工单对应此订单且已完成交付，校验无误。' } })
  fireEvent.change(screen.getByLabelText('交付内容', { exact: true }), { target: { value: '已开通' } })
  fireEvent.click(screen.getByLabelText(/我已核实交付/))
  fireEvent.click(screen.getByRole('button', { name: '确认交付并扣除积分' }))
  await waitFor(() => expect(review).toHaveBeenCalledWith(73,
    { action: 'confirm_delivered', deliveryContent: '已开通', evidence: '已核实供应商工单对应此订单且已完成交付，校验无误。' }, expect.any(String)))
})

it('blocks structured delivery submission when combined canonical length exceeds 5000 chars', () => {
  const order = {
    id: 74, status: 'pending', fulfillmentReviewActions: ['confirm_delivered'],
    deliveryFieldsSnapshot: [
      { key: 'a', label: '字段甲' },
      { key: 'b', label: '字段乙' },
      { key: 'c', label: '字段丙' },
    ],
  } as AdminOrderDetail
  render(<AdminFulfillmentReview order={order} />)
  fireEvent.change(screen.getByLabelText(/已完成履约的证据/), { target: { value: '已核实供应商工单对应此订单且已完成交付，校验无误。' } })
  fireEvent.change(screen.getByLabelText('字段甲'), { target: { value: 'x'.repeat(1800) } })
  fireEvent.change(screen.getByLabelText('字段乙'), { target: { value: 'y'.repeat(1800) } })
  fireEvent.change(screen.getByLabelText('字段丙'), { target: { value: 'z'.repeat(1800) } })
  fireEvent.click(screen.getByLabelText(/我已核实交付/))
  expect(screen.getByRole('button', { name: '确认交付并扣除积分' })).toBeDisabled()
})
