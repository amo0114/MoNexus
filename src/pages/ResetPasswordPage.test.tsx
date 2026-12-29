import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { axe } from 'vitest-axe'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  resetPassword: vi.fn(),
}))

vi.mock('../api/auth', () => ({
  resetPassword: (...args: unknown[]) => mocks.resetPassword(...args),
}))

import ResetPasswordPage from './ResetPasswordPage'

describe('ResetPasswordPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    cleanup()
    window.history.replaceState({}, '', '/')
  })

  it('reads #token=, scrubs URL to /reset-password, retains token on weak-password 400, and redirects with reauth: true on success', async () => {
    window.history.replaceState({}, '', '/reset-password#token=frag-reset-secret')
    mocks.resetPassword
      .mockRejectedValueOnce({
        response: {
          status: 400,
          data: {
            error: {
              code: 'VALIDATION_ERROR',
              message: '参数校验失败',
              details: [{ field: 'body.password', message: '该密码过于常见，请更换' }],
            },
          },
        },
      })
      .mockResolvedValueOnce({ message: '密码重置成功' })

    function LoginStateProbe() {
      const loc = useLocation()
      return <pre data-testid="login-state">{JSON.stringify(loc.state)}</pre>
    }

    const { container } = render(
      <MemoryRouter initialEntries={['/reset-password']}>
        <Routes>
          <Route path="/reset-password" element={<ResetPasswordPage />} />
          <Route path="/login" element={<LoginStateProbe />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(screen.getByRole('main')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/reset-password')
    expect(window.location.hash).toBe('')
    expect(await axe(container)).toHaveNoViolations()

    fireEvent.change(screen.getByLabelText('新密码'), { target: { value: '12345678' } })
    fireEvent.change(screen.getByLabelText('确认新密码'), { target: { value: '12345678' } })
    fireEvent.click(screen.getByRole('button', { name: '重置密码' }))

    expect(await screen.findByText('该密码过于常见，请更换')).toBeInTheDocument()
    expect(screen.getByLabelText('新密码')).toHaveAttribute('aria-invalid', 'true')

    // Retry with a strong password reuses the in-memory token.
    fireEvent.change(screen.getByLabelText('新密码'), { target: { value: 'Strong#Reset-2026!' } })
    fireEvent.change(screen.getByLabelText('确认新密码'), { target: { value: 'Strong#Reset-2026!' } })
    fireEvent.click(screen.getByRole('button', { name: '重置密码' }))

    expect(await screen.findByTestId('reset-password-success')).toBeInTheDocument()
    expect(mocks.resetPassword).toHaveBeenNthCalledWith(2, 'frag-reset-secret', 'Strong#Reset-2026!')

    fireEvent.click(screen.getByRole('button', { name: '立即前往登录' }))
    expect(JSON.parse(screen.getByTestId('login-state').textContent!)).toEqual({ reauth: true })
  })

  it('supports transitional /reset-password/:token route param and immediately scrubs the browser URL', async () => {
    window.history.replaceState({}, '', '/reset-password/legacy-path-token')
    mocks.resetPassword.mockResolvedValueOnce({ message: '密码重置成功' })

    render(
      <MemoryRouter initialEntries={['/reset-password/legacy-path-token']}>
        <Routes>
          <Route path="/reset-password/:token" element={<ResetPasswordPage />} />
          <Route path="/reset-password" element={<ResetPasswordPage />} />
        </Routes>
      </MemoryRouter>,
    )

    await waitFor(() => expect(window.location.pathname).toBe('/reset-password'))
    fireEvent.change(screen.getByLabelText('新密码'), { target: { value: 'Strong#Reset-2026!' } })
    fireEvent.change(screen.getByLabelText('确认新密码'), { target: { value: 'Strong#Reset-2026!' } })
    fireEvent.click(screen.getByRole('button', { name: '重置密码' }))

    expect(await screen.findByTestId('reset-password-success')).toBeInTheDocument()
    expect(mocks.resetPassword).toHaveBeenCalledWith('legacy-path-token', 'Strong#Reset-2026!')
  })

  it('rejects missing token (and never accepts ?token= query param)', () => {
    window.history.replaceState({}, '', '/reset-password?token=query-not-allowed')
    render(
      <MemoryRouter initialEntries={['/reset-password']}>
        <ResetPasswordPage />
      </MemoryRouter>,
    )

    expect(screen.getByTestId('reset-password-invalid')).toBeInTheDocument()
    expect(mocks.resetPassword).not.toHaveBeenCalled()
  })
})
