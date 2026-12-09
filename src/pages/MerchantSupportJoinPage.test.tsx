import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import MerchantSupportJoinPage from './MerchantSupportJoinPage'
import {
  clearMerchantSupportInviteToken,
  peekMerchantSupportInviteToken,
  stashMerchantSupportInviteToken,
} from '../utils/merchantSupportInviteHandoff'
import { joinShop } from '../api/merchantSupport'

vi.mock('../api/merchantSupport', () => ({ joinShop: vi.fn() }))

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
  clearMerchantSupportInviteToken()
})

describe('MerchantSupportJoinPage invite token handoff', () => {
  it('reads a stashed in-memory token after login redirect without needing it in the URL and clears it on join', async () => {
    const token = 'b'.repeat(64)
    stashMerchantSupportInviteToken(token)
    vi.mocked(joinShop).mockResolvedValue({ merchantId: 3, merchantName: '测试小店' } as never)

    render(
      <MemoryRouter initialEntries={['/merchant-support/join']}>
        <Routes>
          <Route path="/merchant-support/join" element={<MerchantSupportJoinPage />} />
          <Route path="/merchant-support" element={<p data-testid="support-workbench">workbench</p>} />
        </Routes>
      </MemoryRouter>,
    )

    // Opening the page alone does not call joinShop
    expect(joinShop).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '接受邀请' }))

    expect(await screen.findByTestId('support-workbench')).toBeInTheDocument()
    expect(joinShop).toHaveBeenCalledExactlyOnceWith(token)
    expect(peekMerchantSupportInviteToken()).toBeNull()
  })

  it('asks the user to reopen the invite link when memory handoff is lost (e.g. after full reload)', () => {
    render(
      <MemoryRouter initialEntries={['/merchant-support/join']}>
        <MerchantSupportJoinPage />
      </MemoryRouter>,
    )

    expect(screen.getByRole('alert')).toHaveTextContent('请重新打开邀请链接')
    expect(screen.queryByRole('button', { name: '接受邀请' })).not.toBeInTheDocument()
  })
})
