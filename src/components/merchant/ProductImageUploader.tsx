import { useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { Loader2, Sparkles, Star, Trash2, Upload } from 'lucide-react'
import { uploadImage, UploadError } from '../../api/uploads'
import {
  PRESET_STYLE_FILTERS,
  PRODUCT_IMAGE_PRESETS,
  isTrustedPresetCoverUrl,
  resolveThemedPresetImageUrl,
  type PresetStyleFilter,
  type ProductImagePreset,
} from '../../data/productPresets'
import { useTheme } from '../../lib/ThemeProvider'
import { useAppStore } from '../../stores/appStore'
import { fileToObjectUrl } from '../../utils/cropImage'
import ImageCropDialog from '../ui/ImageCropDialog'
import SafeImage from '../ui/SafeImage'

const MAX_IMAGES = 6

export { PRODUCT_IMAGE_PRESETS } from '../../data/productPresets'

type PendingCrop = {
  src: string
  revokeUrl?: string
  isCover: boolean
  queue?: File[]
  /** After 1:1 re-crop, replace this index as cover (upload new, remove old). */
  replaceAsCoverFromIndex?: number
}

type ProductImageUploaderProps = {
  images: string[]
  /** Display URL → upload objectKey for successful local uploads. Never invented for http(s) hotlinks. */
  imageKeys?: Record<string, string>
  onChange: Dispatch<SetStateAction<string[]>>
  onImageKeysChange?: Dispatch<SetStateAction<Record<string, string>>>
  disabled?: boolean
}

function dropUnusedImageKey(
  keys: Record<string, string>,
  removedUrl: string | undefined,
  remaining: string[],
): Record<string, string> {
  if (!removedUrl || !(removedUrl in keys) || remaining.includes(removedUrl)) return keys
  const next = { ...keys }
  delete next[removedUrl]
  return next
}

function rememberImageKey(
  keys: Record<string, string>,
  url: string,
  objectKey: string,
  removedUrl?: string,
): Record<string, string> {
  const next = { ...keys }
  if (removedUrl && removedUrl !== url) delete next[removedUrl]
  next[url] = objectKey
  return next
}

/**
 * Merchant product images: local upload goes through crop; URL may crop or skip.
 * Cover forces 1:1; secondary allows free aspect.
 * Display state stays as URLs; objectKey is tracked separately for write-side refs.
 */
export default function ProductImageUploader({
  images,
  onChange,
  onImageKeysChange,
  disabled = false,
}: ProductImageUploaderProps) {
  const { theme } = useTheme()
  const showToast = useAppStore((s) => s.showToast)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [imageUrlInput, setImageUrlInput] = useState('')
  const [uploading, setUploading] = useState(false)
  const [pending, setPending] = useState<PendingCrop | null>(null)
  const [showPresets, setShowPresets] = useState(false)
  const [presetStyle, setPresetStyle] = useState<PresetStyleFilter>('all')
  const visiblePresets = presetStyle === 'all'
    ? PRODUCT_IMAGE_PRESETS
    : PRODUCT_IMAGE_PRESETS.filter((preset) => preset.style === presetStyle)

  function applyPreset(preset: ProductImagePreset) {
    if (disabled || uploading) return
    if (images.length >= MAX_IMAGES) {
      showToast(`最多上传 ${MAX_IMAGES} 张图片`, 'error')
      return
    }
    onChange((prev) => (prev.length >= MAX_IMAGES ? prev : [...prev, preset.url]))
    showToast(`已选用预设：${preset.label}`)
  }

  function revokePending(p: PendingCrop | null = pending) {
    if (p?.revokeUrl) URL.revokeObjectURL(p.revokeUrl)
  }

  function closeCrop() {
    revokePending()
    setPending(null)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  function openFileCrop(file: File, queue: File[], isCover: boolean) {
    const url = fileToObjectUrl(file)
    setPending({ src: url, revokeUrl: url, isCover, queue })
  }

  function normalizeUrl(url: string) {
    if (url.startsWith('/') && typeof window !== 'undefined') {
      return `${window.location.origin}${url}`
    }
    return url
  }

  function handleFilesSelected(files: FileList | null) {
    if (!files || files.length === 0 || disabled) return
    const remaining = MAX_IMAGES - images.length
    if (remaining <= 0) {
      showToast(`最多上传 ${MAX_IMAGES} 张图片`, 'error')
      return
    }
    const selected = Array.from(files).slice(0, remaining)
    if (selected.length < files.length) {
      showToast(`最多上传 ${MAX_IMAGES} 张图片，已忽略多余文件`, 'error')
    }
    const [first, ...rest] = selected
    openFileCrop(first, rest, images.length === 0)
  }

  async function uploadBlob(blob: Blob, storeCover: boolean): Promise<{ url: string; key: string } | null> {
    const file = new File([blob], `product-${Date.now()}.jpg`, { type: blob.type || 'image/jpeg' })
    setUploading(true)
    try {
      const result = await uploadImage(file, { storeCover })
      return { url: result.url, key: result.key }
    } catch (err) {
      const msg =
        err instanceof UploadError
          ? err.message
          : (err as { response?: { data?: { error?: { message?: string } } } })?.response?.data
              ?.error?.message || '图片上传失败'
      showToast(msg, 'error')
      return null
    } finally {
      setUploading(false)
    }
  }

  function trackUploadedKey(url: string, objectKey: string, removedUrl?: string) {
    onImageKeysChange?.((prev) => rememberImageKey(prev, url, objectKey, removedUrl))
  }

  async function handleCropConfirm(blob: Blob) {
    const current = pending
    const queue = current?.queue ?? []
    const replaceIdx = current?.replaceAsCoverFromIndex
    const uploaded = await uploadBlob(blob, current?.isCover === true)
    revokePending(current)
    setPending(null)
    if (fileInputRef.current) fileInputRef.current.value = ''
    if (!uploaded) {
      if (queue.length > 0) showToast('上传失败，后续文件已取消', 'error')
      return
    }
    const { url, key } = uploaded

    if (typeof replaceIdx === 'number') {
      const replacedUrl = images[replaceIdx]
      onChange((prev) => {
        const next = prev.filter((_, i) => i !== replaceIdx)
        return [url, ...next].slice(0, MAX_IMAGES)
      })
      trackUploadedKey(url, key, replacedUrl)
      showToast('封面已更新（1:1）')
      return
    }

    onChange((prev) => (prev.length >= MAX_IMAGES ? prev : [...prev, url]))
    trackUploadedKey(url, key)
    showToast('图片上传成功')

    if (queue.length > 0) {
      const [next, ...rest] = queue
      openFileCrop(next, rest, false)
    }
  }

  function addImageUrl(opts?: { skipCrop?: boolean }) {
    if (disabled || uploading) return
    const raw = imageUrlInput.trim()
    if (!raw) return
    if (!/^https?:\/\//.test(raw) && !raw.startsWith('/')) {
      showToast('图片地址必须是 http(s) 绝对 URL 或以 / 开头的路径', 'error')
      return
    }
    if (images.length >= MAX_IMAGES) {
      showToast(`最多上传 ${MAX_IMAGES} 张图片`, 'error')
      return
    }
    if (opts?.skipCrop) {
      onChange((prev) => (prev.length >= MAX_IMAGES ? prev : [...prev, raw]))
      setImageUrlInput('')
      showToast(
        images.length === 0
          ? '已添加外链封面（未裁剪；建议改用本地上传 1:1）'
          : '已添加外链图片（未裁剪）',
      )
      return
    }
    setPending({ src: normalizeUrl(raw), isCover: images.length === 0 })
    setImageUrlInput('')
  }

  function removeImage(index: number) {
    if (disabled || uploading || pending) return
    const removedUrl = images[index]
    const remaining = images.filter((_, i) => i !== index)
    onChange((prev) => prev.filter((_, i) => i !== index))
    onImageKeysChange?.((keys) => dropUnusedImageKey(keys, removedUrl, remaining))
  }

  function setAsCover(index: number) {
    if (disabled || uploading || pending) return
    if (index <= 0 || index >= images.length) return
    const url = images[index]
    if (!url) return
    if (isTrustedPresetCoverUrl(url)) {
      onChange((prev) => {
        if (index >= prev.length || prev[index] !== url) return prev
        return [url, ...prev.slice(0, index), ...prev.slice(index + 1)]
      })
      showToast('已设为封面')
      return
    }
    const ok = window.confirm(
      '设为封面需要按 1:1 重新裁剪并上传新图。确定后将打开裁剪框；取消则保持不变。',
    )
    if (!ok) return
    setPending({
      src: normalizeUrl(url),
      isCover: true,
      replaceAsCoverFromIndex: index,
    })
  }

  const busy = uploading || disabled
  const reorderDisabled = busy || Boolean(pending)

  return (
    <div data-testid="product-images-uploader">
      <label htmlFor="product-image-url-input" className="block text-sm font-semibold text-[var(--color-text)] mb-1">
        商品图片（最多 {MAX_IMAGES} 张，首张为 1:1 封面）
      </label>
      <div className="text-xs text-[var(--color-text-muted)] mb-2">
        <span>首张须裁成 1:1 封面；保存后导出为静态 JPEG（GIF 将失去动画效果）。</span>
        <details className="mt-1">
          <summary className="cursor-pointer select-none text-[var(--color-primary)] hover:underline">图片要求与说明</summary>
          <div className="mt-1 p-2 rounded bg-[var(--color-surface)] border border-[var(--color-border)] text-xs text-[var(--color-text-muted)] space-y-1">
            <p>封面主体约占 80%–85%。辅图可选 1:1 或自由比例。</p>
            <p>本地上传经裁剪后存为本站图；外链可选择裁剪后上传或直接外链引用。</p>
            <p>支持 PNG、JPEG、WebP、GIF 格式。</p>
          </div>
        </details>
      </div>
      <div className="flex flex-wrap gap-2">
        <input
          id="product-image-url-input"
          type="text"
          className="input flex-1 min-w-[12rem]"
          placeholder="粘贴图片 URL"
          value={imageUrlInput}
          onChange={(e) => setImageUrlInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              addImageUrl()
            }
          }}
          disabled={busy || images.length >= MAX_IMAGES}
          data-testid="product-image-url-input"
        />
        <button
          type="button"
          onClick={() => addImageUrl()}
          disabled={busy || images.length >= MAX_IMAGES}
          className="btn-secondary px-3 py-2 text-sm whitespace-nowrap"
          data-testid="product-image-url-add"
          title="打开裁剪后上传到本站"
        >
          裁剪添加
        </button>
        <button
          type="button"
          onClick={() => addImageUrl({ skipCrop: true })}
          disabled={busy || images.length >= MAX_IMAGES}
          className="btn-secondary px-3 py-2 text-sm whitespace-nowrap"
          data-testid="product-image-url-hotlink"
          title="不裁剪，直接引用 URL（CORS/跨域场景）"
        >
          直接外链
        </button>
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={busy || images.length >= MAX_IMAGES}
          className="btn-secondary px-4 py-2 text-sm whitespace-nowrap"
          data-testid="product-image-upload-button"
        >
          {uploading ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" /> 上传中
            </>
          ) : (
            <>
              <Upload className="w-4 h-4" /> 本地上传
            </>
          )}
        </button>
        <button
          type="button"
          onClick={() => setShowPresets((v) => !v)}
          disabled={busy || images.length >= MAX_IMAGES}
          className={`btn-secondary px-3 py-2 text-sm whitespace-nowrap flex items-center gap-1.5 cursor-pointer ${
            showPresets
              ? 'border-[var(--color-primary)] text-[var(--color-primary)] bg-[var(--color-primary-tint)] font-bold'
              : ''
          }`}
          data-testid="product-image-presets-toggle"
          aria-expanded={showPresets}
        >
          <Sparkles className="w-4 h-4 text-[var(--color-primary)]" /> 推荐预设
        </button>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/png,image/jpeg,image/webp,image/gif"
          className="hidden"
          onChange={(e) => handleFilesSelected(e.target.files)}
        />
      </div>

      {showPresets && (
        <div
          className="mt-3 p-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] space-y-2.5"
          data-testid="product-image-presets-panel"
        >
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="预设风格筛选">
            {PRESET_STYLE_FILTERS.map((tab) => {
              const active = presetStyle === tab.key
              return (
                <button
                  key={tab.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setPresetStyle(tab.key)}
                  data-testid={`preset-style-filter-${tab.key}`}
                  className={`px-2.5 py-1 rounded-full text-xs font-medium border transition cursor-pointer ${
                    active
                      ? 'border-[var(--color-primary)] bg-[var(--color-primary-tint)] text-[var(--color-primary)] font-semibold'
                      : 'border-[var(--color-border)] bg-[var(--color-background)] text-[var(--color-text-muted)] hover:border-[var(--color-primary)] hover:text-[var(--color-text)]'
                  }`}
                >
                  {tab.label}
                </button>
              )
            })}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2.5">
            {visiblePresets.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => applyPreset(preset)}
                disabled={busy || images.length >= MAX_IMAGES}
                className="group p-1.5 rounded-xl border border-[var(--color-border)] bg-[var(--color-background)] hover:border-[var(--color-primary)] transition text-left flex flex-col cursor-pointer focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
                data-testid={`product-preset-${preset.id}`}
              >
                <div className="aspect-[4/3] w-full rounded-lg overflow-hidden relative bg-[var(--color-surface)] mb-1.5 border border-[var(--color-border)]">
                  <img
                    src={resolveThemedPresetImageUrl(preset.url, theme)}
                    alt=""
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                    loading="lazy"
                  />
                </div>
                <span className="w-full truncate font-bold text-xs text-[var(--color-text)]">{preset.label}</span>
                <span className="w-full truncate text-[10px] text-[var(--color-text-muted)]">{preset.description}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {images.length > 0 && (
        <div className="mt-3 grid grid-cols-3 gap-3" data-testid="product-images-list">
          {images.map((url, index) => (
            <div
              key={`${url}-${index}`}
              className="relative group rounded-lg border border-[var(--color-border)] overflow-hidden"
            >
              <SafeImage src={url} alt={`商品图 ${index + 1}`} className="w-full h-20 object-cover" />
              {index === 0 && (
                <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded text-xs font-bold bg-[var(--color-cta)] text-[var(--color-on-cta)]">
                  封面
                </span>
              )}
              <div className="absolute inset-x-0 bottom-0 flex justify-end gap-1 p-1 bg-black/40 opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity">
                {index !== 0 && (
                  <button
                    type="button"
                    disabled={reorderDisabled}
                    title={isTrustedPresetCoverUrl(url) ? '设为封面（保留预设原图）' : '设为封面（需 1:1 重裁）'}
                    aria-label={`将第 ${index + 1} 张设为封面`}
                    onClick={() => setAsCover(index)}
                    className="icon-btn p-1 rounded bg-white/90 text-[var(--color-text)] hover:bg-white cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <Star className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  disabled={reorderDisabled}
                  title="删除"
                  aria-label={`删除第 ${index + 1} 张`}
                  onClick={() => removeImage(index)}
                  className="icon-btn p-1 rounded bg-white/90 text-red-600 hover:bg-white cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <ImageCropDialog
        key={pending ? `${pending.src}-${pending.isCover}-${pending.replaceAsCoverFromIndex ?? ''}` : 'closed'}
        open={Boolean(pending)}
        imageSrc={pending?.src ?? null}
        defaultAspect={pending?.isCover ? '1:1' : 'free'}
        allowAspectToggle={pending ? !pending.isCover : false}
        title={pending?.isCover ? '裁剪封面（1:1）' : '裁剪商品图'}
        onCancel={closeCrop}
        onConfirm={handleCropConfirm}
      />
    </div>
  )
}

export { MAX_IMAGES }
