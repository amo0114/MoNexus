import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import CategoryFormDialog from './CategoryFormDialog'
import { fixtureAdminCategories } from '../../../api/catalogGovernance.fixtures'

describe('CategoryFormDialog icon picker', () => {
  it('allows selecting and clearing 3D category icons while preserving legacy keys', () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined)
    render(
      <CategoryFormDialog
        open
        onOpenChange={vi.fn()}
        mode="edit"
        category={fixtureAdminCategories[0]}
        busy={false}
        onSubmit={onSubmit}
      />
    )

    // Existing category has legacy iconKey='network'; switching to a 3D icon updates form state cleanly.
    const aiIconBtn = screen.getByTestId('category-icon-ai-compute')
    expect(aiIconBtn).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(aiIconBtn)
    expect(aiIconBtn).toHaveAttribute('aria-pressed', 'true')

    // Legacy preset remains available too.
    expect(screen.getByTestId('category-icon-book')).toBeInTheDocument()

    // Submit submits the chosen 3D icon key.
    fireEvent.click(screen.getByTestId('category-form-submit'))
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit.mock.calls[0][0].iconKey).toBe('ai-compute')

    // Clearing resets iconKey back to empty string.
    fireEvent.click(screen.getByTestId('category-icon-clear'))
    expect(aiIconBtn).toHaveAttribute('aria-pressed', 'false')
  })

  it('preserves and displays an unknown custom iconKey verbatim', () => {
    render(
      <CategoryFormDialog
        open
        onOpenChange={vi.fn()}
        mode="edit"
        category={{ ...fixtureAdminCategories[0], iconKey: 'legacy-custom-key' }}
        busy={false}
        onSubmit={vi.fn()}
      />
    )

    expect(screen.getByText('图标键：legacy-custom-key')).toBeInTheDocument()
  })
})

it('submits a built-in cover as a static media ref when creating a category', () => {
  const onSubmit = vi.fn().mockResolvedValue(undefined)
  render(
    <CategoryFormDialog
      open
      onOpenChange={vi.fn()}
      mode="create"
      category={null}
      busy={false}
      onSubmit={onSubmit}
    />,
  )

  fireEvent.change(screen.getByTestId('category-form-label'), { target: { value: 'Network' } })
  const coverField = within(screen.getByTestId('category-form-cover'))
  fireEvent.click(coverField.getByRole('button', { name: '推荐预设' }))
  fireEvent.click(coverField.getByRole('button', { name: '网络节点' }))
  fireEvent.click(screen.getByTestId('category-form-submit'))

  expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
    defaultCover: {
      kind: 'static',
      path: expect.stringMatching(/^\/assets\/presets\/v[\d.]+\/preset_network_node\.webp$/),
    },
  }), false)
})
