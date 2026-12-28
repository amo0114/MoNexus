import { fireEvent, render, screen } from '@testing-library/react'
import { axe } from 'vitest-axe'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import MfaEnrollment from './MfaEnrollment'
import MfaVerification from './MfaVerification'
import RecoveryCodeConfirmation from './RecoveryCodeConfirmation'

const mocks = vi.hoisted(() => ({
  verifyMfaLogin: vi.fn(),
  startMfaEnrollment: vi.fn(),
  confirmMfaEnrollment: vi.fn(),
}))

vi.mock('../../api/auth', () => ({
  verifyMfaLogin: (...args: unknown[]) => mocks.verifyMfaLogin(...args),
  startMfaEnrollment: (...args: unknown[]) => mocks.startMfaEnrollment(...args),
  confirmMfaEnrollment: (...args: unknown[]) => mocks.confirmMfaEnrollment(...args),
}))

describe('MFA auth forms validation, focus, headings, and accessibility (P2-02, P2-03)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('MfaVerification validates empty and short TOTP codes with inline alert, focus restoration, and h1', async () => {
    const { container } = render(
      <MfaVerification
        challengeId="chal-1"
        expectedAuthEpoch={1}
        onCompleted={vi.fn()}
        onCancel={vi.fn()}
      />,
    )

    expect(screen.getByRole('heading', { level: 1, name: '验证身份' })).toBeInTheDocument()
    const input = screen.getByTestId('mfa-factor-code')

    // Empty submit must show inline error and focus input without calling API.
    fireEvent.click(screen.getByTestId('mfa-verify'))
    expect(screen.getByRole('alert')).toHaveTextContent('请输入 6 位 MFA 验证码')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(document.activeElement).toBe(input)
    expect(mocks.verifyMfaLogin).not.toHaveBeenCalled()

    // Incomplete 3-digit code shows format error.
    fireEvent.change(input, { target: { value: '123' } })
    fireEvent.click(screen.getByTestId('mfa-verify'))
    expect(screen.getByRole('alert')).toHaveTextContent('请输入 6 位数字验证码')
    expect(mocks.verifyMfaLogin).not.toHaveBeenCalled()

    // Switching to recovery mode validates empty recovery code.
    fireEvent.click(screen.getByTestId('mfa-use-recovery-code'))
    fireEvent.click(screen.getByTestId('mfa-verify'))
    expect(screen.getByRole('alert')).toHaveTextContent('请输入恢复码')

    expect(await axe(container)).toHaveNoViolations()
  })

  it('MfaEnrollment validates empty and short TOTP codes with inline alert, focus restoration, and h1', async () => {
    mocks.startMfaEnrollment.mockResolvedValueOnce({
      provisioningUri: 'otpauth://totp/MoNexus:admin@test.local?secret=JBSWY3DPEHPK3PXP&issuer=MoNexus',
      manualKey: 'JBSWY3DPEHPK3PXP',
      expiresAt: '2030-01-01T00:00:00.000Z',
    })

    const { container } = render(
      <MfaEnrollment
        challengeId="chal-enroll-1"
        expectedAuthEpoch={1}
        onCompleted={vi.fn()}
        onCancel={vi.fn()}
      />,
    )

    expect(await screen.findByRole('heading', { level: 1, name: '绑定验证器' })).toBeInTheDocument()
    const input = screen.getByTestId('mfa-factor-code')

    fireEvent.click(screen.getByTestId('mfa-enrollment-confirm'))
    expect(screen.getByRole('alert')).toHaveTextContent('请输入 6 位 MFA 验证码')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(document.activeElement).toBe(input)
    expect(mocks.confirmMfaEnrollment).not.toHaveBeenCalled()

    fireEvent.change(input, { target: { value: '1234' } })
    fireEvent.click(screen.getByTestId('mfa-enrollment-confirm'))
    expect(screen.getByRole('alert')).toHaveTextContent('请输入 6 位数字验证码')
    expect(mocks.confirmMfaEnrollment).not.toHaveBeenCalled()

    expect(await axe(container)).toHaveNoViolations()
  })

  it('RecoveryCodeConfirmation renders h1 and displays inline errors when passed', async () => {
    const { container } = render(
      <RecoveryCodeConfirmation
        recoveryCodes={['REC-1111-2222', 'REC-3333-4444']}
        loading={false}
        error="登录状态保存失败，请重试"
        onConfirm={vi.fn()}
      />,
    )

    expect(screen.getByRole('heading', { level: 1, name: '保存恢复码' })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('登录状态保存失败，请重试')
    expect(await axe(container)).toHaveNoViolations()
  })
})
