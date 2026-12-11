// CategoryCoverField — category default-cover upload/preview/replace/remove
// widget (SPEC-CMI-UX-001 §5.4; D-UX-10/11/13; AC-UX-009/012/014/016/017).
//
// The admin picks a cover by choosing a local image or a built-in preset.
// The upload response `{ key, url }` is used for an
// immediate preview (SafeImage) while the objectKey becomes the write/confirm
// trust anchor (D-UX-13); the client URL is display-only.
//
// - `value` is the current form draft: an upload ref, a static ref, `null`
//   (explicitly removed) or `undefined` (untouched — keep the existing cover).
// - Upload failures keep the rest of the form intact and only surface a
//   local error; keyboard + label + busy + error wiring is accessible.

import { useRef, useState } from 'react'
import { Loader2, RefreshCw, Sparkles, Trash2, Upload } from 'lucide-react'
import { getApiErrorMessage } from '../../api/error'
import { uploadImage } from '../../api/uploads'
import {
  PRESET_STYLE_FILTERS,
  PRODUCT_IMAGE_PRESETS,
  resolveThemedPresetImageUrl,
  type PresetStyleFilter,
  type ProductImagePreset,
} from '../../data/productPresets'
import { useTheme } from '../../lib/ThemeProvider'
import type { PlatformMediaRef } from '../../types/catalog'
import SafeImage from '../ui/SafeImage'

interface CategoryCoverFieldProps {
  /** Existing canonical URL (category.defaultCoverUrl) for a legacy preview. */
  existingUrl: string | null
  /** Current form-draft cover ref (null = removed, undefined = untouched). */
  value: PlatformMediaRef | null | undefined
  /** Reports the draft ref whenever the user uploads, selects, or removes a cover. */
  onChange: (ref: PlatformMediaRef | null) => void
  disabled?: boolean
  /** True for new-category (active) form — cover is mandatory. */
  required?: boolean
  /** Form-level validation error (e.g. "请上传分类默认封面"). */
  error?: string | null
  testId?: string
}

export default function CategoryCoverField({
  existingUrl,
  value,
  onChange,
  disabled = false,
  required = false,
  error = null,
  testId = 'category-cover-field',
}: CategoryCoverFieldProps) {
  const { theme } = useTheme()
  const [uploading, setUploading] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [draftPreviewUrl, setDraftPreviewUrl] = useState<string | null>(null)
  const [showPresets, setShowPresets] = useState(false)
  const [presetStyle, setPresetStyle] = useState<PresetStyleFilter>('all')
  const visiblePresets = presetStyle === 'all'
    ? PRODUCT_IMAGE_PRESETS
    : PRODUCT_IMAGE_PRESETS.filter((preset) => preset.style === presetStyle)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const previewUrl =
    value?.kind === 'upload'
      ? draftPreviewUrl
      : value?.kind === 'static'
        ? value.path
        : value === null
          ? null
          : existingUrl

  const busy = disabled || uploading
  const helpId = `${testId}-help`
  const presetsId = `${testId}-presets`
  const actionErrorId = `${testId}-action-error`
  const formErrorId = `${testId}-form-error`
  const describedBy = [helpId, actionError ? actionErrorId : null, error ? formErrorId : null]
    .filter(Boolean)
    .join(' ')

  async function handleFile(file: File | undefined) {
    if (!file) return
    setUploading(true)
    setActionError(null)
    try {
      const result = await uploadImage(file)
      setDraftPreviewUrl(result.url)
      onChange({ kind: 'upload', objectKey: result.key })
    } catch (err) {
      setActionError(getApiErrorMessage(err, '封面上传失败'))
    } finally {
      setUploading(false)
    }
  }

  function handleRemove() {
    setDraftPreviewUrl(null)
    onChange(null)
  }

  function applyPreset(preset: ProductImagePreset) {
    setDraftPreviewUrl(null)
    setActionError(null)
    onChange({ kind: 'static', path: preset.url })
  }

  return (
    <div data-testid={testId}>
      <label htmlFor={`${testId}-file`} className="block text-sm font-semibold mb-1">
        默认封面{required ? ' *' : ''}
      </label>

      <div className={previewUrl
        ? 'flex items-start gap-3'
        : 'flex items-center justify-center rounded-lg border border-dashed border-[var(--color-border)] p-4'}>
        {previewUrl && (
          <SafeImage
            src={previewUrl}
            alt="分类默认封面预览"
            className="w-24 h-24 object-cover rounded-lg border border-[var(--color-border)] shrink-0"
            data-testid={`${testId}-preview`}
          />
        )}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="btn-secondary inline-flex items-center gap-2 text-sm"
            disabled={busy}
            aria-busy={uploading}
            aria-describedby={describedBy}
            onClick={() => fileInputRef.current?.click()}
          >
            {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : previewUrl ? <RefreshCw className="w-4 h-4" /> : <Upload className="w-4 h-4" />}
            {uploading ? '上传中…' : previewUrl ? '替换图片' : '上传图片'}
          </button>
          <button
            type="button"
            className="btn-secondary inline-flex items-center gap-2 text-sm aria-expanded:border-[var(--color-primary)] aria-expanded:bg-[var(--color-primary-tint)]"
            disabled={busy}
            aria-expanded={showPresets}
            aria-controls={presetsId}
            onClick={() => setShowPresets((open) => !open)}
          >
            <Sparkles className="w-4 h-4 text-[var(--color-primary)]" /> 推荐预设
          </button>
          {previewUrl && (
            <button
              type="button"
              className="btn-secondary inline-flex items-center gap-2 text-sm"
              disabled={busy}
              onClick={handleRemove}
            >
              <Trash2 className="w-4 h-4" /> 移除封面
            </button>
          )}
        </div>
      </div>

      <div id={presetsId} hidden={!showPresets}>
        {showPresets && (
          <div className="mt-2 space-y-2">
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="预设风格筛选">
              {PRESET_STYLE_FILTERS.map((tab) => {
                const active = presetStyle === tab.key
                return (
                  <button
                    key={tab.key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setPresetStyle(tab.key)}
                    data-testid={`${testId}-style-${tab.key}`}
                    className={`px-2 py-0.5 rounded-full text-xs font-medium border transition cursor-pointer ${
                      active
                        ? 'border-[var(--color-primary)] bg-[var(--color-primary-tint)] text-[var(--color-primary)] font-semibold'
                        : 'border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-muted)] hover:border-[var(--color-primary)] hover:text-[var(--color-text)]'
                    }`}
                  >
                    {tab.label}
                  </button>
                )
              })}
            </div>
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
              {visiblePresets.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => applyPreset(preset)}
                  disabled={busy}
                  aria-pressed={previewUrl === preset.url}
                  className="min-w-0 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-1 text-left hover:border-[var(--color-primary)] focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] aria-pressed:border-[var(--color-primary)] aria-pressed:bg-[var(--color-primary-tint)]"
                >
                  <img src={resolveThemedPresetImageUrl(preset.url, theme)} alt="" loading="lazy" className="aspect-square w-full rounded-md object-cover" />
                  <span className="mt-1 block truncate text-xs font-semibold text-[var(--color-text)]">{preset.label}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      <p id={helpId} className="text-xs text-[var(--color-text-muted)] mt-2">PNG / JPEG / WebP / GIF，最大 5MB</p>

      <input
        id={`${testId}-file`}
        ref={fileInputRef}
        type="file"
        className="hidden"
        accept="image/png,image/jpeg,image/webp,image/gif"
        disabled={busy}
        aria-busy={uploading}
        aria-invalid={Boolean(actionError || error)}
        aria-describedby={describedBy}
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          void handleFile(file)
        }}
      />

      {actionError && (
        <p id={actionErrorId} role="alert" className="text-xs text-[var(--color-danger)] mt-1" data-testid={`${testId}-action-error`}>
          {actionError}
        </p>
      )}
      {error && (
        <p id={formErrorId} role="alert" className="text-xs text-[var(--color-danger)] mt-1">
          {error}
        </p>
      )}
    </div>
  )
}
