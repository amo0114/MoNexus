import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import PasswordStrengthMeter from './PasswordStrengthMeter'

describe('PasswordStrengthMeter', () => {
  it('stays hidden when password is empty and updates meter score from weak to strong', () => {
    const { rerender } = render(<PasswordStrengthMeter password="" />)
    expect(screen.queryByRole('meter')).toBeNull()

    rerender(<PasswordStrengthMeter password="12345" />)
    expect(screen.getByRole('meter', { name: '密码强度' })).toHaveAttribute('aria-valuenow', '1')
    expect(screen.getByText('至少 8 位字符')).toBeInTheDocument()

    rerender(<PasswordStrengthMeter password="alice12345!" email="alice@test.local" />)
    expect(screen.getByText('不包含邮箱或昵称')).toBeInTheDocument()
    expect(screen.getByRole('meter', { name: '密码强度' })).toHaveAttribute('aria-valuenow', '1')

    rerender(<PasswordStrengthMeter password="Strong#Pass-2026!" email="alice@test.local" />)
    expect(Number(screen.getByRole('meter', { name: '密码强度' }).getAttribute('aria-valuenow'))).toBeGreaterThanOrEqual(3)
  })
})
