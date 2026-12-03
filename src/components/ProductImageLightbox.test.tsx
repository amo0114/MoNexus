import { useState } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import ProductImageLightbox from './ProductImageLightbox'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/Dialog'
import { useAppStore } from '../stores/appStore'

const images = ['/first.png', '/second.png', '/third.png']

function Gallery({ onIndexChange = () => {} }: { onIndexChange?: (index: number) => void }) {
  const [open, setOpen] = useState(false)
  const [index, setIndex] = useState(0)

  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>查看商品图片</button>
      <ProductImageLightbox
        open={open}
        images={images}
        index={index}
        alt="商品"
        onClose={() => setOpen(false)}
        onIndexChange={(next) => {
          onIndexChange(next)
          setIndex(next)
        }}
      />
    </>
  )
}

beforeEach(() => useAppStore.setState({ modalDepth: 0 }))
afterEach(() => { document.body.style.overflow = '' })

it('traps focus, participates in modal depth and scroll lock, and restores focus on Escape', async () => {
  document.body.style.overflow = 'scroll'
  const user = userEvent.setup()
  const view = (parentOpen: boolean) => (
    <Dialog open={parentOpen}>
      <DialogContent>
        <DialogTitle>外层弹窗</DialogTitle>
        <DialogDescription>商品详情</DialogDescription>
        <Gallery />
      </DialogContent>
    </Dialog>
  )
  const { rerender } = render(view(true))
  const opener = screen.getByRole('button', { name: '查看商品图片' })
  expect(useAppStore.getState().modalDepth).toBe(1)

  await user.click(opener)
  expect(screen.getByRole('dialog', { name: '商品 全图预览' })).toHaveAttribute('aria-modal', 'true')
  expect(useAppStore.getState().modalDepth).toBe(2)
  expect(document.body).toHaveAttribute('data-scroll-locked')
  expect(document.body.style.overflow).toBe('scroll')

  const close = screen.getByTestId('product-image-lightbox-close')
  const next = screen.getByTestId('product-image-lightbox-next')
  expect(close).toHaveFocus()
  await user.tab({ shift: true })
  expect(next).toHaveFocus()
  act(() => opener.focus())
  expect(next).toHaveFocus()
  await user.tab()
  expect(close).toHaveFocus()

  await user.keyboard('{Escape}')
  expect(screen.queryByTestId('product-image-lightbox')).not.toBeInTheDocument()
  expect(useAppStore.getState().modalDepth).toBe(1)
  expect(document.body).toHaveAttribute('data-scroll-locked')
  await waitFor(() => expect(opener).toHaveFocus())

  rerender(view(false))
  expect(useAppStore.getState().modalDepth).toBe(0)
  expect(document.body).not.toHaveAttribute('data-scroll-locked')
  expect(document.body.style.overflow).toBe('scroll')
})

it('uses only the shared backdrop animation', async () => {
  const user = userEvent.setup()
  render(<Gallery />)
  await user.click(screen.getByRole('button', { name: '查看商品图片' }))
  const backdrop = document.querySelector('.modal-overlay')
  expect(backdrop).toBeInTheDocument()
  expect(backdrop).not.toHaveClass('fade-in')
})

it('moves exactly once per arrow key even when a gallery arrow has focus', async () => {
  const onIndexChange = vi.fn()
  const user = userEvent.setup()
  render(<Gallery onIndexChange={onIndexChange} />)
  await user.click(screen.getByRole('button', { name: '查看商品图片' }))
  const next = screen.getByTestId('product-image-lightbox-next')
  act(() => next.focus())

  await user.keyboard('{ArrowRight}')
  expect(onIndexChange.mock.calls).toEqual([[1]])
  expect(screen.getByTestId('product-image-lightbox-image')).toHaveAttribute('src', images[1])

  await user.keyboard('{ArrowLeft}')
  expect(onIndexChange.mock.calls).toEqual([[1], [0]])
  expect(screen.getByTestId('product-image-lightbox-image')).toHaveAttribute('src', images[0])

  fireEvent.click(screen.getByTestId('product-image-lightbox-close'))
  expect(screen.queryByTestId('product-image-lightbox')).not.toBeInTheDocument()
})
