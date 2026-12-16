import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { signInGovernedAdmin } from '../../test/adminAccess'
import { fx } from '../../test/governanceFixtures'
import { getPortableBackup, restorePortableBackup } from '../../api/portableBackups'
import PortableBackupPanel from './PortableBackupPanel'

vi.mock('../../api/portableBackups', () => ({
  getPortableBackup: vi.fn(), createPortableBackup: vi.fn(), downloadPortableBackup: vi.fn(), restorePortableBackup: vi.fn(),
}))
afterEach(() => { cleanup(); vi.clearAllMocks() })

describe('portable backup controls', () => {
  it('keeps old fully permitted operators on the original actions', () => {
    signInGovernedAdmin({ ...fx.capabilitiesOperator(), permissions: ['backups.manage'] })
    render(<PortableBackupPanel />)
    expect(screen.getByRole('button', { name: '创建备份' })).toBeVisible()
    expect(screen.getByRole('button', { name: '导入备份' })).toBeVisible()
    expect(restorePortableBackup).not.toHaveBeenCalled()
  })

  it('lets a status-only view retrieve a known own task without displaying exports or restore actions', async () => {
    signInGovernedAdmin({ ...fx.capabilitiesOperator(), permissions: ['backups.manage'],
      managedCapabilities: { version: 1, mode: 'legacy-equivalent', assignable: false, allowed: ['backups.status.read'] },
    })
    const id = '00000000-0000-4000-8000-000000000123'
    vi.mocked(getPortableBackup).mockResolvedValue({ id, state: 'ready', createdAt: '2026-12-16T08:00:00Z', fileName: 'synthetic.monexus-backup' })
    render(<PortableBackupPanel />)
    fireEvent.change(screen.getByLabelText('查询本人已有备份任务'), { target: { value: id } })
    fireEvent.click(screen.getByRole('button', { name: '查询备份任务' }))
    expect(await screen.findByText(/备份已完成/)).toBeVisible()
    expect(getPortableBackup).toHaveBeenCalledWith(id)
    expect(screen.queryByRole('button', { name: /创建备份|下载|导入备份/ })).toBeNull()
  })
})
