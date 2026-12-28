import { fireEvent, render, screen } from '@testing-library/react'
import { axe } from 'vitest-axe'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getPortableRestoreBootstrapStatus: vi.fn(),
  createPortableRestoreBootstrapAdmin: vi.fn(),
}))

vi.mock('../api/portableBackups', () => ({
  getPortableRestoreBootstrapStatus: (...args: unknown[]) => mocks.getPortableRestoreBootstrapStatus(...args),
  createPortableRestoreBootstrapAdmin: (...args: unknown[]) => mocks.createPortableRestoreBootstrapAdmin(...args),
}))

import PortableRestoreSetupPage from './PortableRestoreSetupPage'

describe('PortableRestoreSetupPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getPortableRestoreBootstrapStatus.mockResolvedValue({ available: true })
  })

  it('renders AuthShell <main>, distinct secret toggle labels, autocomplete=off on token, and 12-char password validation', async () => {
    mocks.createPortableRestoreBootstrapAdmin.mockResolvedValueOnce({ ok: true })

    const { container } = render(
      <MemoryRouter initialEntries={['/restore-setup']}>
        <Routes>
          <Route path="/restore-setup" element={<PortableRestoreSetupPage />} />
          <Route path="/login" element={<p data-testid="login-landed">login</p>} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByLabelText('恢复引导令牌')).toBeInTheDocument()
    expect(screen.getByRole('main')).toBeInTheDocument()
    expect(await axe(container)).toHaveNoViolations()
    expect(screen.getByLabelText('恢复引导令牌')).toHaveAttribute('autocomplete', 'off')
    expect(screen.getByRole('button', { name: '显示恢复引导令牌' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '显示管理员密码' })).toBeInTheDocument()

    // Short password (<12) fails inline without calling API.
    fireEvent.change(screen.getByLabelText('恢复引导令牌'), { target: { value: 'boot-tok-123' } })
    fireEvent.change(screen.getByLabelText('引导管理员邮箱'), { target: { value: 'admin@test.local' } })
    fireEvent.change(screen.getByLabelText('管理员密码'), { target: { value: 'Short#1234' } })
    fireEvent.click(screen.getByRole('button', { name: '创建引导管理员' }))

    expect(await screen.findByText('管理员密码至少 12 个字符')).toBeInTheDocument()
    expect(mocks.createPortableRestoreBootstrapAdmin).not.toHaveBeenCalled()

    // Valid 12+ password submits and navigates to /login.
    fireEvent.change(screen.getByLabelText('管理员密码'), { target: { value: 'Strong#Bootstrap-2026!' } })
    fireEvent.click(screen.getByRole('button', { name: '创建引导管理员' }))

    expect(await screen.findByTestId('login-landed')).toBeInTheDocument()
    expect(mocks.createPortableRestoreBootstrapAdmin).toHaveBeenCalledWith({
      token: 'boot-tok-123',
      email: 'admin@test.local',
      password: 'Strong#Bootstrap-2026!',
    })
  })
})
