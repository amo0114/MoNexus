import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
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

function doc(
  slug: LegalDocument['slug'],
  title: string,
  body: string,
  version = '1.0',
  updatedAt = '2026-10-01',
): LegalDocument {
  return {
    slug,
    title,
    version,
    updatedAt,
    contentHash: `hash-${slug}-${version}`,
    sections: [{ heading: '第一章', paragraphs: [body] }],
  }
}

describe('LegalDocumentPage slug/version isolation and retry', () => {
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

  it('loads pinned ?version=1.2, switches cleanly to latest /privacy without stale flash, and rejects invalid versions (P1-02)', async () => {
    let resolvePinnedV12!: (value: LegalDocument) => void
    let resolveLatestV13!: (value: LegalDocument) => void
    getLegalDocument
      .mockReturnValueOnce(new Promise<LegalDocument>((resolve) => { resolvePinnedV12 = resolve }))
      .mockReturnValueOnce(new Promise<LegalDocument>((resolve) => { resolveLatestV13 = resolve }))

    render(
      <MemoryRouter initialEntries={['/privacy?version=1.2']}>
        <Routes>
          <Route path="/privacy" element={<LegalDocumentPage slug="privacy" />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(getLegalDocument).toHaveBeenNthCalledWith(1, 'privacy', '1.2')
    expect(screen.getByTestId('legal-page-loading')).toBeInTheDocument()

    // Navigate to unversioned `/privacy` BEFORE the pinned v1.2 response resolves -> stale v1.2 must be ignored.
    const privacyLinks = screen.getAllByRole('link', { name: '隐私政策' })
    fireEvent.click(privacyLinks[0])
    expect(getLegalDocument).toHaveBeenNthCalledWith(2, 'privacy', undefined)

    await act(async () => {
      resolvePinnedV12(doc('privacy', '隐私政策', '历史 v1.2 正文', '1.2', '2026-12-19'))
    })
    expect(screen.queryByText('历史 v1.2 正文')).not.toBeInTheDocument()
    expect(screen.getByTestId('legal-page-loading')).toBeInTheDocument()

    await act(async () => {
      resolveLatestV13(doc('privacy', '隐私政策', '最新 v1.3 正文', '1.3', '2026-12-23'))
    })
    expect(await screen.findByText('最新 v1.3 正文')).toBeInTheDocument()
    expect(screen.getByTestId('legal-document-meta')).toHaveTextContent('版本 1.3 · 更新日期 2026-12-23')
    cleanup()

    // Pinned v1.2 loads cleanly and displays v1.2 metadata.
    vi.clearAllMocks()
    getLegalDocument.mockResolvedValueOnce(doc('privacy', '隐私政策', '历史 v1.2 AI 条款正文', '1.2', '2026-12-19'))
    render(
      <MemoryRouter initialEntries={['/privacy?version=1.2']}>
        <Routes>
          <Route path="/privacy" element={<LegalDocumentPage slug="privacy" />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(getLegalDocument).toHaveBeenCalledWith('privacy', '1.2')
    expect(await screen.findByText('历史 v1.2 AI 条款正文')).toBeInTheDocument()
    expect(screen.getByTestId('legal-document-meta')).toHaveTextContent('版本 1.2 · 更新日期 2026-12-19')
    cleanup()

    // Malformed version query parameter renders non-retryable 404 without issuing an API call.
    vi.clearAllMocks()
    render(
      <MemoryRouter initialEntries={['/privacy?version=bad!version']}>
        <Routes>
          <Route path="/privacy" element={<LegalDocumentPage slug="privacy" />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(getLegalDocument).not.toHaveBeenCalled()
    expect(screen.getByTestId('legal-page-error')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
  })

  it('retries transient fetch errors preserving ?version and keeps 404 non-retryable', async () => {
    getLegalDocument
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(doc('privacy', '隐私政策', '隐私正文 v1.2', '1.2', '2026-12-19'))

    const view = render(
      <MemoryRouter initialEntries={['/privacy?version=1.2']}>
        <Routes>
          <Route path="/privacy" element={<LegalDocumentPage slug="privacy" />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByTestId('legal-page-error')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByText('隐私正文 v1.2')).toBeInTheDocument()
    expect(getLegalDocument).toHaveBeenNthCalledWith(2, 'privacy', '1.2')
    view.unmount()

    getLegalDocument.mockRejectedValueOnce({ response: { status: 404 } })
    render(
      <MemoryRouter initialEntries={['/privacy?version=9.9']}>
        <Routes>
          <Route path="/privacy" element={<LegalDocumentPage slug="privacy" />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(await screen.findByTestId('legal-page-error')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
  })
})
