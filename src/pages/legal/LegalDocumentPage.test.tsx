import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import LegalDocumentPage from './LegalDocumentPage'
import type { LegalDocument } from '../../api/legal'

const { getLegalDocument } = vi.hoisted(() => ({
  getLegalDocument: vi.fn(),
}))

vi.mock('../../api/legal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/legal')>()),
  getLegalDocument: (...args: unknown[]) => getLegalDocument(...args),
}))

function doc(slug: LegalDocument['slug'], title: string, body: string): LegalDocument {
  return {
    slug,
    title,
    version: 'v1.0',
    updatedAt: '2026-10-01',
    contentHash: 'abc123',
    sections: [{ heading: '第一章', paragraphs: [body] }],
  }
}

describe('LegalDocumentPage slug isolation and retry', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    cleanup()
  })

  it('immediately hides previous document content when switching slug and ignores stale responses', async () => {
    let resolvePrivacy!: (value: LegalDocument) => void
    getLegalDocument
      .mockResolvedValueOnce(doc('terms', '用户协议', '这是用户协议正文'))
      .mockReturnValueOnce(new Promise<LegalDocument>((resolve) => { resolvePrivacy = resolve }))

    const { rerender } = render(
      <MemoryRouter>
        <LegalDocumentPage slug="terms" />
      </MemoryRouter>,
    )

    expect(await screen.findByText('这是用户协议正文')).toBeInTheDocument()

    rerender(
      <MemoryRouter>
        <LegalDocumentPage slug="privacy" />
      </MemoryRouter>,
    )

    // Render-time slug isolation ensures old legal copy is never flashed for the new slug.
    expect(screen.queryByText('这是用户协议正文')).not.toBeInTheDocument()
    expect(screen.getByTestId('legal-page-loading')).toBeInTheDocument()

    await act(async () => {
      resolvePrivacy(doc('privacy', '隐私政策', '这是隐私政策正文'))
    })

    expect(await screen.findByText('这是隐私政策正文')).toBeInTheDocument()
  })

  it('retries transient fetch errors and keeps 404 non-retryable', async () => {
    getLegalDocument
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(doc('about', '关于我们', '关于正文'))

    const view = render(
      <MemoryRouter>
        <LegalDocumentPage slug="about" />
      </MemoryRouter>,
    )

    expect(await screen.findByTestId('legal-page-error')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByText('关于正文')).toBeInTheDocument()
    view.unmount()

    getLegalDocument.mockRejectedValueOnce({ response: { status: 404 } })
    render(
      <MemoryRouter>
        <LegalDocumentPage slug="about" />
      </MemoryRouter>,
    )

    expect(await screen.findByTestId('legal-page-error')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
  })
})
