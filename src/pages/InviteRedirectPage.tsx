import { useEffect } from 'react'
import { useParams, useNavigate } from 'react-router-dom'

const INVITE_CODE_PATTERN = /^[A-Za-z0-9]{8}$/

export default function InviteRedirectPage() {
  const { code } = useParams<{ code: string }>()
  const navigate = useNavigate()

  useEffect(() => {
    const trimmed = code?.trim() ?? ''
    if (INVITE_CODE_PATTERN.test(trimmed)) {
      navigate(`/register?invite=${encodeURIComponent(trimmed.toUpperCase())}`, { replace: true })
    } else {
      navigate('/register', { replace: true })
    }
  }, [code, navigate])

  return (
    <div className="min-h-screen flex items-center justify-center bg-[var(--color-background)]">
      <p className="text-[var(--color-text-muted)]" role="status">正在跳转…</p>
    </div>
  )
}
