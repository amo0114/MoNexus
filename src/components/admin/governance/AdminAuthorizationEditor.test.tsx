import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAdminAuthorization, updateAdminAuthorization } from '../../../api/governance'
import type { GVAuthorization } from '../../../types/governance'
import AdminAuthorizationEditor from './AdminAuthorizationEditor'

vi.mock('../../../api/governance', () => ({
  getAdminAuthorization: vi.fn(),
  updateAdminAuthorization: vi.fn(),
}))
vi.mock('../../../stores/adminCapabilities', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../stores/adminCapabilities')>()),
  notifyAdminCapabilitiesChanged: vi.fn(),
}))
vi.mock('../../../stores/appStore', () => ({
  useAppStore: (selector: (state: { showToast: () => void }) => unknown) => selector({ showToast: vi.fn() }),
}))

const current: GVAuthorization = {
  userId: 40, tier: 'operator', version: 3, permissions: ['users.read'], updatedAt: '2026-12-02T10:00:00.000Z',
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(getAdminAuthorization).mockImplementation(async (userId) => ({ ...current, userId }))
})
afterEach(cleanup)

describe('administrator authorization preview', () => {
  it('shows grant/removal, never writes on preview, and requires review again after editing', async () => {
    vi.mocked(updateAdminAuthorization).mockResolvedValue({
      ...current, version: 4, permissions: ['backups.manage', 'catalog.read'],
    })
    render(<AdminAuthorizationEditor userId={40} />)
    fireEvent.click(await screen.findByRole('checkbox', { name: '查看用户' }))
    fireEvent.click(screen.getByRole('checkbox', { name: '备份恢复' }))
    const panel = screen.getByRole('region', { name: '授权差异预演' })
    expect(within(panel).getByText('新增：备份恢复')).toBeVisible()
    expect(within(panel).getByText('移除：查看用户')).toBeVisible()
    expect(within(panel).getByText(/高影响权限/)).toBeVisible()
    expect(within(panel).getByText(/备份任务状态：可用；创建及下载备份：可用；恢复空实例：可用/)).toBeVisible()
    fireEvent.change(screen.getByLabelText(/变更理由/), { target: { value: '审批后调整工作范围' } })
    expect(screen.getByRole('button', { name: '保存权限' })).toBeDisabled()
    fireEvent.click(within(panel).getByRole('button', { name: '核对后再保存' }))
    expect(updateAdminAuthorization).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '保存权限' })).toBeEnabled()
    fireEvent.click(screen.getByRole('checkbox', { name: '查看商品' }))
    expect(screen.getByRole('button', { name: '保存权限' })).toBeDisabled()
    fireEvent.click(within(panel).getByRole('button', { name: '核对后再保存' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存权限' })) })
    expect(updateAdminAuthorization).toHaveBeenCalledExactlyOnceWith(40, {
      tier: 'operator', expectedVersion: 3, permissions: ['backups.manage', 'catalog.read'],
      reason: '审批后调整工作范围',
    }, expect.any(String))
  })

  it('drops the previous target draft and confirmation when opening another administrator', async () => {
    const screenView = render(<AdminAuthorizationEditor userId={40} />)
    fireEvent.click(await screen.findByRole('checkbox', { name: '备份恢复' }))
    fireEvent.click(screen.getByRole('button', { name: '核对后再保存' }))
    fireEvent.change(screen.getByLabelText(/变更理由/), { target: { value: '第一个目标的理由' } })
    screenView.rerender(<AdminAuthorizationEditor userId={41} />)
    expect(await screen.findByRole('checkbox', { name: '备份恢复' })).not.toBeChecked()
    expect(screen.getByLabelText(/变更理由/)).toHaveValue('')
    expect(screen.queryByRole('region', { name: '授权差异预演' })).toBeNull()
    expect(updateAdminAuthorization).not.toHaveBeenCalled()
  })
})
