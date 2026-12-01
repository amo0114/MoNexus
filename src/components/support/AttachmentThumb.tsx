import { useEffect, useState } from 'react'
import { ImageOff } from 'lucide-react'
import { fetchAttachment } from '../../api/support'

/** Private attachments are fetched with the session token and shown via an object URL. */
export default function AttachmentThumb({ scope, ticketNo, attachmentId, load }: {
  scope: 'requester' | 'admin'
  ticketNo: string
  attachmentId: number
  /** Overrides the session-token fetch, e.g. for the ban appeal page's scoped token. */
  load?: (attachmentId: number) => Promise<Blob>
}) {
  const [url, setUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let objectUrl: string | null = null
    let cancelled = false
    ;(load ? load(attachmentId) : fetchAttachment(scope, ticketNo, attachmentId))
      .then((blob) => {
        if (cancelled) return
        objectUrl = URL.createObjectURL(blob)
        setUrl(objectUrl)
      })
      .catch(() => { if (!cancelled) setFailed(true) })
    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [scope, ticketNo, attachmentId, load])

  if (failed) {
    return (
      <span className="w-20 h-20 rounded-lg border border-[var(--color-border)] flex items-center justify-center text-[var(--color-text-muted)]">
        <ImageOff className="w-5 h-5" aria-label="附件加载失败" />
      </span>
    )
  }
  if (!url) return <span className="w-20 h-20 rounded-lg bg-[var(--color-image-placeholder)] animate-pulse" aria-hidden="true" />
  return (
    <a href={url} target="_blank" rel="noreferrer" className="block">
      <img src={url} alt="附件图片" className="w-20 h-20 rounded-lg object-cover border border-[var(--color-border)]" />
    </a>
  )
}
