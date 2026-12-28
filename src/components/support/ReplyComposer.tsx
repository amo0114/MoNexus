import { useRef, useState } from 'react'
import { ImagePlus, Loader2, X } from 'lucide-react'
import {
  CHAT_MUTED_TEXT_CLASS,
  CHAT_PRIMARY_ACTION_BUTTON_CLASS,
  CHAT_SECONDARY_ACTION_BUTTON_CLASS,
} from './chatStyles'

const MAX_FILES = 3
const MAX_BYTES = 5 * 1024 * 1024
const ACCEPT = ['image/png', 'image/jpeg', 'image/webp']
export const BODY_MAX = 2000

export function pickImages(current: File[], incoming: FileList | null): { files: File[]; error: string | null } {
  const next = [...current]
  for (const file of Array.from(incoming ?? [])) {
    if (!ACCEPT.includes(file.type)) return { files: current, error: '仅支持 PNG / JPEG / WebP 图片' }
    if (file.size > MAX_BYTES) return { files: current, error: '单张图片不能超过 5MB' }
    next.push(file)
  }
  if (next.length > MAX_FILES) return { files: current, error: `最多 ${MAX_FILES} 张图片` }
  return { files: next, error: null }
}

export function ImagePicker({ files, onChange, disabled }: { files: File[]; onChange: (files: File[]) => void; disabled?: boolean }) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [error, setError] = useState<string | null>(null)
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {files.map((file, i) => (
          <span key={`${file.name}-${i}`} className={`inline-flex items-center gap-1 rounded-lg border border-[var(--color-border)] px-2 py-1 text-xs ${CHAT_MUTED_TEXT_CLASS} max-w-[180px]`}>
            <span className="truncate">{file.name}</span>
            <button type="button" aria-label={`移除 ${file.name}`} disabled={disabled} onClick={() => onChange(files.filter((_, j) => j !== i))} className="cursor-pointer">
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </span>
        ))}
        {files.length < MAX_FILES && (
          <button type="button" className={`${CHAT_SECONDARY_ACTION_BUTTON_CLASS} rounded-lg px-2.5 py-1 text-xs inline-flex items-center gap-1 cursor-pointer disabled:opacity-50`} disabled={disabled} onClick={() => inputRef.current?.click()}>
            <ImagePlus className="w-4 h-4" aria-hidden="true" />添加图片
          </button>
        )}
        <input
          ref={inputRef}
          type="file"
          accept={ACCEPT.join(',')}
          multiple
          hidden
          data-testid="support-file-input"
          onChange={(e) => {
            const result = pickImages(files, e.target.files)
            setError(result.error)
            if (!result.error) onChange(result.files)
            e.target.value = ''
          }}
        />
      </div>
      {error && <p className="text-xs text-[var(--color-danger-text)]" role="alert">{error}</p>}
      <p className={`text-xs ${CHAT_MUTED_TEXT_CLASS}`}>截图中请勿包含密码等敏感信息；最多 3 张，每张不超过 5MB。</p>
    </div>
  )
}

/** Text + images reply box shared by requester and admin views. */
export default function ReplyComposer({ onSubmit, submitLabel = '发送', placeholder, extra, compact = false, clearWhileSending = false }: {
  onSubmit: (body: string, files: File[]) => Promise<boolean>
  submitLabel?: string
  placeholder?: string
  extra?: React.ReactNode
  /** Compact density for desktop multi-column workspace so short screens keep message list & submit button visible (P1-01). */
  compact?: boolean
  /** When true (paired with optimistic outgoing bubbles), clears draft immediately on submit and restores it if submission fails. */
  clearWhileSending?: boolean
}) {
  const [body, setBody] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [sending, setSending] = useState(false)
  const [fileError, setFileError] = useState<string | null>(null)
  const compactFileInputRef = useRef<HTMLInputElement>(null)
  const trimmed = body.trim()

  async function submit() {
    if (!trimmed || sending) return
    const submittedBody = body
    const submittedFiles = files
    setSending(true)
    if (clearWhileSending) {
      setBody('')
      setFiles([])
      setFileError(null)
    }
    try {
      if (await onSubmit(trimmed, submittedFiles)) {
        setBody('')
        setFiles([])
        setFileError(null)
      } else if (clearWhileSending) {
        setBody(submittedBody)
        setFiles(submittedFiles)
      }
    } catch {
      if (clearWhileSending) {
        setBody(submittedBody)
        setFiles(submittedFiles)
      }
    } finally {
      setSending(false)
    }
  }

  return (
    <div className={compact ? 'flex flex-col gap-1.5' : 'flex flex-col gap-3'}>
      <textarea
        className={`input ${compact ? 'resize-y min-h-[42px] max-h-[120px] py-1.5 text-sm' : 'resize-y min-h-[96px]'}`}
        value={body}
        maxLength={BODY_MAX}
        placeholder={placeholder ?? '描述你的问题或补充信息'}
        aria-label="回复内容"
        disabled={sending}
        onChange={(e) => setBody(e.target.value)}
      />
      {compact ? (
        <>
          {files.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {files.map((file, i) => (
                <span key={`${file.name}-${i}`} className={`inline-flex items-center gap-1 rounded-lg border border-[var(--color-border)] px-2 py-0.5 text-xs ${CHAT_MUTED_TEXT_CLASS} max-w-[160px]`}>
                  <span className="truncate">{file.name}</span>
                  <button type="button" aria-label={`移除 ${file.name}`} disabled={sending} onClick={() => setFiles(files.filter((_, j) => j !== i))} className="cursor-pointer">
                    <X className="w-3 h-3" aria-hidden="true" />
                  </button>
                </span>
              ))}
            </div>
          )}
          {fileError && <p className="text-xs text-[var(--color-danger-text)]" role="alert">{fileError}</p>}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {files.length < MAX_FILES && (
                <button
                  type="button"
                  className={`${CHAT_SECONDARY_ACTION_BUTTON_CLASS} rounded-lg inline-flex items-center gap-1 shrink-0 py-1 px-2.5 text-xs cursor-pointer disabled:opacity-50`}
                  disabled={sending}
                  onClick={() => compactFileInputRef.current?.click()}
                >
                  <ImagePlus className="w-3.5 h-3.5" aria-hidden="true" />添加图片
                </button>
              )}
              <input
                ref={compactFileInputRef}
                type="file"
                accept={ACCEPT.join(',')}
                multiple
                hidden
                data-testid="support-file-input"
                onChange={(e) => {
                  const result = pickImages(files, e.target.files)
                  setFileError(result.error)
                  if (!result.error) setFiles(result.files)
                  e.target.value = ''
                }}
              />
              <span className={`text-[11px] ${CHAT_MUTED_TEXT_CLASS} truncate`}>
                最多 3 张图片（≤5MB），请勿包含敏感信息
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {extra}
              <button
                type="button"
                className={`${CHAT_PRIMARY_ACTION_BUTTON_CLASS} rounded-lg px-3.5 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50`}
                disabled={!trimmed || sending}
                onClick={submit}
              >
                {sending && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                {submitLabel}
              </button>
            </div>
          </div>
        </>
      ) : (
        <>
          <ImagePicker files={files} onChange={setFiles} disabled={sending} />
          <div className="flex flex-wrap items-center justify-end gap-3">
            {extra}
            <button
              type="button"
              className={`${CHAT_PRIMARY_ACTION_BUTTON_CLASS} rounded-lg px-4 py-2 text-sm inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50`}
              disabled={!trimmed || sending}
              onClick={submit}
            >
              {sending && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
              {submitLabel}
            </button>
          </div>
        </>
      )}
    </div>
  )
}
