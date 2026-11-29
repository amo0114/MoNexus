import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import AdminHttpFulfillmentPanel from './AdminHttpFulfillmentPanel'

const api = vi.hoisted(() => ({
  list: vi.fn(), get: vi.fn(), create: vi.fn(), draft: vi.fn(), rotate: vi.fn(), probe: vi.fn(),
  activate: vi.fn(), intake: vi.fn(), rewrap: vi.fn(), revisions: vi.fn(), revision: vi.fn(),
}))
vi.mock('../../api/adminHttpFulfillment', () => ({ httpFulfillmentAdminApi: api }))

const instance = {
  id: 'http_sample', version: 1, enabled: false, tested: false, activeRevisionId: null,
  credentialsConfigured: true, encryptionReady: true, updatedAt: '2026-11-29T00:00:00Z',
  draft: { protocolVersion: 1, label: '测试供应商', baseUrl: 'https://sample.test/a', keyId: 'key-1', supportsCancel: false, allowedInputKeys: ['account'] },
}

beforeEach(() => {
  vi.resetAllMocks()
  api.list.mockResolvedValue({ items: [instance], nextCursor: null })
  api.get.mockResolvedValue(instance)
})

it('reuses a failed command key, changes it for a different body and clears the entered secret', async () => {
  api.create.mockRejectedValueOnce(new Error('timeout')).mockRejectedValueOnce(new Error('timeout')).mockResolvedValue(instance)
  render(<AdminHttpFulfillmentPanel />)
  fireEvent.click(screen.getByRole('button', { name: '新建供应商' }))
  for (const [label, value] of [
    ['实例标识', 'sample'], ['供应商名称', '测试供应商'], ['履约服务地址', 'https://sample.test/a'], ['密钥标识', 'key-1'],
    ['履约密钥', 'a'.repeat(64)], ['允许外发的字段键（每行一个）', 'account'],
  ]) fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value } })
  const submit = screen.getByRole('button', { name: '创建实例' })
  fireEvent.click(submit)
  await waitFor(() => expect(submit).toBeEnabled())
  fireEvent.click(submit)
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(2))
  expect(api.create.mock.calls[1][1]).toBe(api.create.mock.calls[0][1])
  await waitFor(() => expect(submit).toBeEnabled())
  fireEvent.change(screen.getByLabelText('供应商名称'), { target: { value: '测试供应商改名' } })
  fireEvent.click(submit)
  expect(await screen.findByLabelText('履约密钥（留空则沿用）')).toHaveValue('')
  expect(api.create.mock.calls[2][1]).not.toBe(api.create.mock.calls[0][1])
})

it('handles probe decisions and shows affected offers and a read-only revision', async () => {
  api.probe.mockRejectedValueOnce({ response: { status: 403, data: { error: { message: '需要完成 MFA 验证' } } } })
    .mockRejectedValueOnce({ response: { status: 429, headers: { 'retry-after': '45' } } })
    .mockRejectedValueOnce({ response: { status: 409 } })
    .mockRejectedValueOnce({ response: { status: 502, data: { error: { code: 'INTERNAL_SERVER_ERROR' } } } })
    .mockResolvedValue({ ...instance, tested: true })
  api.activate.mockResolvedValue({ ...instance, version: 2, activeRevisionId: 'r1', invalidOfferCount: 2, invalidOfferIds: [8, 12] })
  const revision = { id: 'r1', createdAt: instance.updatedAt, settings: instance.draft }
  api.revisions.mockResolvedValue({ items: [revision], nextCursor: null })
  api.revision.mockResolvedValue(revision)
  render(<AdminHttpFulfillmentPanel />)
  fireEvent.click(await screen.findByRole('button', { name: '测试供应商 · http_sample' }))
  const probe = await screen.findByRole('button', { name: '探测已保存草稿' })
  for (const message of [/需要完成 MFA 验证/, /45 秒/, /刷新配置/, /INTERNAL_SERVER_ERROR/]) {
    fireEvent.click(probe)
    expect(await screen.findByText(message)).toBeInTheDocument()
  }
  fireEvent.click(probe)
  await screen.findByText('探测通过。')
  expect(api.probe).toHaveBeenLastCalledWith(instance.id, { expectedVersion: 1 })
  fireEvent.click(screen.getByRole('button', { name: '发布已探测草稿' }))
  expect(await screen.findByText(/2 个规格需要检查外发字段。规格 ID 8、12/)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '修订历史' }))
  fireEvent.click(await screen.findByRole('button', { name: /r1（活动）/ }))
  expect(await screen.findByRole('heading', { name: '修订详情' })).toBeInTheDocument()
  expect(api.revision).toHaveBeenCalledWith(instance.id, 'r1')
})
