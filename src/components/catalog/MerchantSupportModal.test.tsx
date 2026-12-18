import { createRef } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { render, screen, fireEvent } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { Offer } from '../../types/merchant'
import MerchantSupportModal, { type MerchantSupportModalProps } from './MerchantSupportModal'

function setup(props: Partial<MerchantSupportModalProps> = {}) {
  const onClose = vi.fn()
  const options: MerchantSupportModalProps = {
    open: true, onClose, isLoggedIn: false,
    seller: { kind: 'merchant', id: 2, name: '元柔纸品' },
    offer: { deliveryMode: 'manual_service' } as Offer,
    triggerRef: createRef(), pageRef: createRef(), ...props,
  }
  render(<MemoryRouter><MerchantSupportModal {...options} /></MemoryRouter>)
  return onClose
}

describe('MerchantSupportModal', () => {
  it('关闭时不留对话框', () => {
    setup({ open: false })
    expect(screen.queryByTestId('merchant-support-modal')).toBeNull()
  })

  it('游客仅看到公开交付和受登录保护的原订单入口', () => {
    setup()
    const dialog = screen.getByRole('dialog', { name: '客服与售后指引' })
    expect(dialog).toHaveTextContent('元柔纸品')
    expect(dialog).toHaveTextContent('商家接单')
    expect(dialog).toHaveTextContent('联系商家')
    expect(dialog).not.toHaveTextContent(/@|认证|质保|服务时间|即时|自动发放|在线客服/)
    expect(screen.getByRole('link', { name: '登录后查看订单' })).toHaveAttribute('href', '/orders')
    expect(screen.getByRole('button', { name: '查看常见问题' })).toBeInTheDocument()
  })

  it('登录不是已购买，自营不引导到商家会话', () => {
    setup({ seller: { kind: 'platform' }, isLoggedIn: true })
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent('平台受理')
    expect(dialog).toHaveTextContent('若已兑换')
    expect(dialog).toHaveTextContent('联系平台')
    expect(dialog).not.toHaveTextContent('联系商家')
    expect(screen.getByRole('link', { name: '查看我的订单' })).toHaveAttribute('href', '/orders')
  })

  it('身份不明不推断平台，外部开通不承诺即时或人工接单', () => {
    setup({ seller: { kind: 'unknown' }, offer: { deliveryMode: 'manual_service', provisionsExternal: 'faka_bridge' } as Offer })
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent('外部服务开通')
    expect(dialog).not.toHaveTextContent(/自营|人工|商家接单|faka_bridge|即时/)
  })

  it('关闭按钮和 Esc 正常退出', () => {
    const close = setup()
    fireEvent.click(screen.getByRole('button', { name: '关闭窗口' }))
    expect(close).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(close).toHaveBeenCalledTimes(2)
  })
})
