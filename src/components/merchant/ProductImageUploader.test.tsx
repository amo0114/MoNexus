import { useState, type Dispatch, type SetStateAction } from 'react'
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import ProductImageUploader from './ProductImageUploader'
import { PRODUCT_IMAGE_PRESETS } from '../../data/productPresets'
import { ThemeProvider } from '../../lib/ThemeProvider'
import { useAppStore } from '../../stores/appStore'

vi.mock('../../api/uploads', () => ({
  uploadImage: vi.fn(),
  UploadError: class UploadError extends Error {
    constructor(message: string, public code: string) {
      super(message)
    }
  },
}))

vi.mock('../ui/ImageCropDialog', () => ({
  default: ({
    open,
    onConfirm,
    onCancel,
  }: {
    open: boolean
    onConfirm: (blob: Blob) => void | Promise<void>
    onCancel?: () => void
  }) =>
    open ? (
      <div data-testid="crop-dialog">
        <button
          type="button"
          data-testid="crop-confirm"
          onClick={() => { void onConfirm(new Blob(['x'], { type: 'image/jpeg' })) }}
        >
          确认并上传
        </button>
        <button
          type="button"
          data-testid="crop-cancel"
          onClick={() => onCancel?.()}
        >
          取消裁剪
        </button>
      </div>
    ) : null,
}))

import { uploadImage } from '../../api/uploads'

const mockedUpload = vi.mocked(uploadImage)

function makeFile(name = 'cover.webp'): File {
  return new File(['fake-image'], name, { type: 'image/webp' })
}

function Harness({
  initialImages = [],
  initialKeys = {},
}: {
  initialImages?: string[]
  initialKeys?: Record<string, string>
}) {
  const [images, setImages] = useState<string[]>(initialImages)
  const [imageKeys, setImageKeys] = useState<Record<string, string>>(initialKeys)
  return (
    <div>
      <ProductImageUploader
        images={images}
        imageKeys={imageKeys}
        onChange={setImages}
        onImageKeysChange={setImageKeys}
      />
      <pre data-testid="tracked-keys">{JSON.stringify(imageKeys)}</pre>
      <pre data-testid="tracked-urls">{JSON.stringify(images)}</pre>
    </div>
  )
}

describe('ProductImageUploader objectKey tracking', () => {
  beforeEach(() => {
    useAppStore.setState({ toasts: [] })
    mockedUpload.mockReset()
    if (typeof URL.createObjectURL !== 'function') {
      URL.createObjectURL = vi.fn(() => 'blob:mock')
    }
    if (typeof URL.revokeObjectURL !== 'function') {
      URL.revokeObjectURL = vi.fn()
    }
  })

  it('keeps the upload objectKey across add and remove', async () => {
    mockedUpload.mockResolvedValue({
      key: 'objects/cover.webp',
      url: 'https://files.example/cover.webp',
    })
    render(<Harness />)

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(fileInput, { target: { files: [makeFile()] } })
    fireEvent.click(await screen.findByTestId('crop-confirm'))

    await waitFor(() => {
      expect(JSON.parse(screen.getByTestId('tracked-urls').textContent ?? '[]')).toEqual([
        'https://files.example/cover.webp',
      ])
    })
    expect(JSON.parse(screen.getByTestId('tracked-keys').textContent ?? '{}')).toEqual({
      'https://files.example/cover.webp': 'objects/cover.webp',
    })

    fireEvent.click(screen.getByLabelText('删除第 1 张'))
    await waitFor(() => {
      expect(JSON.parse(screen.getByTestId('tracked-urls').textContent ?? '[]')).toEqual([])
    })
    expect(JSON.parse(screen.getByTestId('tracked-keys').textContent ?? '{}')).toEqual({})
  })

  it('requests a phone preview only for the cover in a multi-image upload', async () => {
    mockedUpload.mockResolvedValueOnce({ key: 'cover', url: '/cover.jpg' })
      .mockResolvedValueOnce({ key: 'gallery', url: '/gallery.jpg' })
    render(<Harness />)
    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [makeFile(), makeFile()] } })
    fireEvent.click(await screen.findByTestId('crop-confirm'))
    await waitFor(() => expect(screen.getByTestId('tracked-urls')).toHaveTextContent('/cover.jpg'))
    fireEvent.click(await screen.findByTestId('crop-confirm'))
    await waitFor(() => expect(screen.getByTestId('tracked-urls')).toHaveTextContent('/gallery.jpg'))
    expect(mockedUpload.mock.calls.map(([, opts]) => opts?.storeCover)).toEqual([true, false])
  })

  it('does not invent an objectKey for a direct external URL', () => {
    const onChange: Dispatch<SetStateAction<string[]>> = vi.fn()
    const onImageKeysChange: Dispatch<SetStateAction<Record<string, string>>> = vi.fn()
    render(
      <ProductImageUploader
        images={[]}
        imageKeys={{}}
        onChange={onChange}
        onImageKeysChange={onImageKeysChange}
      />,
    )

    fireEvent.change(screen.getByTestId('product-image-url-input'), {
      target: { value: 'https://cdn.example/hotlink.webp' },
    })
    fireEvent.click(screen.getByTestId('product-image-url-hotlink'))

    expect(onChange).toHaveBeenCalled()
    expect(onImageKeysChange).not.toHaveBeenCalled()
  })

  it('allows toggling and applying visual presets directly', () => {
    render(<Harness />)

    // Initially preset panel is not open
    expect(screen.queryByTestId('product-image-presets-panel')).not.toBeInTheDocument()

    // Toggle open presets panel
    const toggleBtn = screen.getByTestId('product-image-presets-toggle')
    fireEvent.click(toggleBtn)
    expect(screen.getByTestId('product-image-presets-panel')).toBeInTheDocument()

    const presets = screen.getAllByTestId(/^product-preset-/)
    expect(presets).toHaveLength(PRODUCT_IMAGE_PRESETS.length)
    expect(presets[0]).toHaveAttribute('data-testid', 'product-preset-network_node')
    expect(screen.getByTestId('product-preset-ai_token')).toBeInTheDocument()
    expect(screen.getByTestId('product-preset-cloud_license')).toBeInTheDocument()
    expect(screen.getByTestId('product-preset-membership_pass')).toBeInTheDocument()
    expect(screen.getByTestId('product-preset-dev_tools')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('product-preset-network_node'))
    fireEvent.click(screen.getByTestId('product-preset-ai_token'))

    // Filter to tech-blueprint style tab and apply one blueprint preset.
    fireEvent.click(screen.getByTestId('preset-style-filter-tech-blueprint'))
    expect(screen.getAllByTestId(/^product-preset-bp_/)).toHaveLength(14)
    expect(screen.queryByTestId('product-preset-network_node')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('product-preset-bp_ai_compute'))

    expect(JSON.parse(screen.getByTestId('tracked-urls').textContent ?? '[]')).toEqual([
      expect.stringMatching(/^\/assets\/presets\/v[\d.]+\/preset_network_node\.webp$/),
      '/assets/presets/preset_ai_token.webp',
      '/assets/presets/blueprint-v1/preset_bp_ai_compute.webp',
    ])
    expect(screen.getByTestId('tracked-keys')).toHaveTextContent('{}')
    expect(mockedUpload).not.toHaveBeenCalled()
  })
})

describe('ProductImageUploader trusted preset set-as-cover (P2-3)', () => {
  beforeEach(() => {
    useAppStore.setState({ toasts: [] })
    mockedUpload.mockReset()
  })

  afterEach(() => {
    window.localStorage.removeItem('theme')
    vi.restoreAllMocks()
  })

  it('promotes trusted presets (tech-blueprint, 3d-fresh, tech-dark) directly without confirm, crop, or upload', () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const bpUrl = '/assets/presets/blueprint-v1/preset_bp_ai_compute.webp'
    const freshUrl = '/assets/presets/v4/preset_network_node.webp'
    const darkUrl = '/assets/presets/preset_ai_token.webp'
    const uploadA = 'https://files.example/a.webp'
    const uploadB = 'https://files.example/b.webp'
    const uploadD = 'https://files.example/d.webp'

    render(
      <Harness
        initialImages={[uploadA, uploadB, bpUrl, uploadD, freshUrl, darkUrl]}
        initialKeys={{ [uploadA]: 'objects/a.webp', [uploadB]: 'objects/b.webp' }}
      />,
    )

    // 6-image limit reached: promoting index 2 (tech-blueprint) still works, preserves order & keys.
    const starBtn = screen.getByLabelText('将第 3 张设为封面')
    expect(starBtn).toHaveAttribute('title', '设为封面（保留预设原图）')
    fireEvent.click(starBtn)

    expect(JSON.parse(screen.getByTestId('tracked-urls').textContent ?? '[]')).toEqual([
      bpUrl, uploadA, uploadB, uploadD, freshUrl, darkUrl,
    ])
    expect(JSON.parse(screen.getByTestId('tracked-keys').textContent ?? '{}')).toEqual({
      [uploadA]: 'objects/a.webp',
      [uploadB]: 'objects/b.webp',
    })

    // Promote 3d-fresh preset (now index 4) and tech-dark preset (now index 5).
    fireEvent.click(screen.getByLabelText('将第 5 张设为封面'))
    expect(JSON.parse(screen.getByTestId('tracked-urls').textContent ?? '[]')[0]).toBe(freshUrl)

    fireEvent.click(screen.getByLabelText('将第 6 张设为封面'))
    expect(JSON.parse(screen.getByTestId('tracked-urls').textContent ?? '[]')[0]).toBe(darkUrl)

    expect(confirmSpy).not.toHaveBeenCalled()
    expect(mockedUpload).not.toHaveBeenCalled()
    expect(screen.queryByTestId('crop-dialog')).not.toBeInTheDocument()
  })

  it('moves only the selected index when duplicate presets exist and persists canonical light URL in dark theme', () => {
    window.localStorage.setItem('theme', 'dark')
    const presetUrl = '/assets/presets/blueprint-v1/preset_bp_network_node.webp'
    const uploadUrl = 'https://files.example/cover.webp'

    render(
      <ThemeProvider>
        <Harness initialImages={[uploadUrl, presetUrl, presetUrl]} />
      </ThemeProvider>,
    )

    // Preview shows dark twin while canonical light URL is stored.
    const imgs = screen.getAllByAltText(/^商品图 /)
    expect(imgs[1]).toHaveAttribute('src', '/assets/presets/blueprint-v1/preset_bp_network_node_dark.webp')

    fireEvent.click(screen.getByLabelText('将第 3 张设为封面'))
    expect(JSON.parse(screen.getByTestId('tracked-urls').textContent ?? '[]')).toEqual([
      presetUrl,
      uploadUrl,
      presetUrl,
    ])
  })

  it('forces confirm + 1:1 crop for forged preset paths and ordinary uploads, disables reorder while crop pending, and preserves state on cancel', () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const uploadA = 'https://files.example/a.webp'
    const forgedPreset = '/assets/presets/v999/preset_fake.webp'
    const uploadB = 'https://files.example/b.webp'

    render(
      <Harness
        initialImages={[uploadA, forgedPreset, uploadB]}
        initialKeys={{ [uploadA]: 'objects/a.webp', [uploadB]: 'objects/b.webp' }}
      />,
    )

    const forgedStar = screen.getByLabelText('将第 2 张设为封面')
    expect(forgedStar).toHaveAttribute('title', '设为封面（需 1:1 重裁）')
    fireEvent.click(forgedStar)

    expect(confirmSpy).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('crop-dialog')).toBeInTheDocument()
    // Reorder and delete buttons are disabled while crop dialog is pending.
    expect(screen.getByLabelText('将第 3 张设为封面')).toBeDisabled()
    expect(screen.getByLabelText('删除第 1 张')).toBeDisabled()

    // Cancelling crop leaves order and keys completely unchanged.
    fireEvent.click(screen.getByTestId('crop-cancel'))
    expect(screen.queryByTestId('crop-dialog')).not.toBeInTheDocument()
    expect(JSON.parse(screen.getByTestId('tracked-urls').textContent ?? '[]')).toEqual([
      uploadA, forgedPreset, uploadB,
    ])
    expect(JSON.parse(screen.getByTestId('tracked-keys').textContent ?? '{}')).toEqual({
      [uploadA]: 'objects/a.webp',
      [uploadB]: 'objects/b.webp',
    })
  })
})
