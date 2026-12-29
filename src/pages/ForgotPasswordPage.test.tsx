import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { axe } from 'vitest-axe'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getForgotPasswordVerification: vi.fn(),
  forgotPassword: vi.fn(),
}))

vi.mock('../api/auth', () => ({
  getForgotPasswordVerification: (...args: unknown[]) => mocks.getForgotPasswordVerification(...args),
  forgotPassword: (...args: unknown[]) => mocks.forgotPassword(...args),
}))

import ForgotPasswordPage from './ForgotPasswordPage'

describe('ForgotPasswordPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getForgotPasswordVerification.mockResolvedValue(null)
  })

  it('renders <main> landmark, visible email label with autocomplete="email", and submits via forgot-password-verification', async () => {
    mocks.forgotPassword.mockResolvedValueOnce({ message: '如果该邮箱已注册，重置链接已发送' })

    const { container } = render(
      <MemoryRouter initialEntries={['/forgot-password']}>
        <ForgotPasswordPage />
      </MemoryRouter>,
    )

    await waitFor(() => expect(mocks.getForgotPasswordVerification).toHaveBeenCalledTimes(1))
    expect(screen.getByRole('main')).toBeInTheDocument()
    expect(await axe(container)).toHaveNoViolations()

    const emailInput = screen.getByLabelText('邮箱地址')
    expect(emailInput).toHaveAttribute('autocomplete', 'email')

    // Invalid email triggers inline error with aria-invalid + focus.
    fireEvent.change(emailInput, { target: { value: 'not-an-email' } })
    fireEvent.click(screen.getByRole('button', { name: '发送重置链接' }))
    expect(await screen.findByText('请输入有效的邮箱地址')).toBeInTheDocument()
    expect(emailInput).toHaveAttribute('aria-invalid', 'true')
    expect(document.activeElement).toBe(emailInput)
    expect(mocks.forgotPassword).not.toHaveBeenCalled()

    // Valid email submits cleanly.
    fireEvent.change(emailInput, { target: { value: 'user@test.local' } })
    fireEvent.click(screen.getByRole('button', { name: '发送重置链接' }))
    expect(await screen.findByTestId('forgot-password-submitted')).toBeInTheDocument()
    expect(mocks.forgotPassword).toHaveBeenCalledWith({ email: 'user@test.local' })
  })

  it('shows inline retry alert when verification descriptor fails to load', async () => {
    mocks.getForgotPasswordVerification
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(null)

    render(
      <MemoryRouter initialEntries={['/forgot-password']}>
        <ForgotPasswordPage />
      </MemoryRouter>,
    )

    expect(await screen.findByText('安全验证暂不可用，请稍后重试。')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => expect(mocks.getForgotPasswordVerification).toHaveBeenCalledTimes(2))
  })
})
