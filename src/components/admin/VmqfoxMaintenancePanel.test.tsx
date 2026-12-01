import { beforeEach, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { getVmqfoxMaintenance, setVmqfoxMaintenance } from '../../api/adminIntegrations'
import VmqfoxMaintenancePanel from './VmqfoxMaintenancePanel'

vi.mock('../../api/adminIntegrations', () => ({
  getVmqfoxMaintenance: vi.fn(),
  setVmqfoxMaintenance: vi.fn(),
}))

const initial = {
  enabled: false, active: false, endsAt: null, updatedAt: null, version: 1, providerDisabled: true,
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getVmqfoxMaintenance).mockResolvedValue(initial)
})

it('shows separate stop-collection context and writes an offset-aware end time', async () => {
  const user = userEvent.setup()
  vi.mocked(setVmqfoxMaintenance).mockResolvedValue({
    ...initial, enabled: true, active: true, endsAt: '2027-01-01T04:30:00Z', version: 2,
  })
  render(<VmqfoxMaintenancePanel />)
  const input = await screen.findByLabelText(/结束时间（上海时间/)
  expect(screen.getByText('当前已停收，买家端不展示维护提示')).toBeVisible()
  fireEvent.change(input, { target: { value: '2027-01-01T12:30' } })
  await user.click(screen.getByRole('button', { name: '开启小额通道维护' }))
  expect(setVmqfoxMaintenance).toHaveBeenCalledWith({
    enabled: true, endsAt: '2027-01-01T12:30:00+08:00', expectedVersion: 1,
  })
  expect(await screen.findByText(/2027-01-01 12:30/)).toBeVisible()
})

it('refreshes after a conflicting write without toggling again', async () => {
  const user = userEvent.setup()
  vi.mocked(getVmqfoxMaintenance).mockResolvedValueOnce(initial).mockResolvedValue({
    ...initial, enabled: true, active: true, version: 2,
  })
  vi.mocked(setVmqfoxMaintenance).mockRejectedValue({
    response: { data: { error: { code: 'CONFLICT', message: '配置已被更新' } } },
  })
  render(<VmqfoxMaintenancePanel />)
  await user.click(await screen.findByRole('button', { name: '开启小额通道维护' }))
  expect(await screen.findByText('配置已被更新')).toBeVisible()
  await waitFor(() => expect(screen.getByRole('button', { name: '结束小额通道维护' })).toBeEnabled())
  expect(setVmqfoxMaintenance).toHaveBeenCalledTimes(1)
})
