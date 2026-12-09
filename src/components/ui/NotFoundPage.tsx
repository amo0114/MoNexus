import { useEffect } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { SearchX } from 'lucide-react'
import StatusPage from './StatusPage'

function hasTrustedInAppHistory(): boolean {
  if (typeof window === 'undefined') return false
  const idx = (window.history.state as { idx?: unknown } | null)?.idx
  if (typeof idx === 'number' && idx > 0) return true
  if (document.referrer) {
    try {
      return new URL(document.referrer).origin === window.location.origin
    } catch {
      return false
    }
  }
  return false
}

export default function NotFoundPage() {
  const navigate = useNavigate()
  const showBack = hasTrustedInAppHistory()

  useEffect(() => {
    const previousTitle = document.title
    document.title = '页面不存在 · MoNexus'
    return () => {
      document.title = previousTitle
    }
  }, [])

  return (
    <StatusPage
      testId="not-found-page"
      presentation="page"
      tone="neutral"
      icon={SearchX}
      codeLabel="404"
      title="页面不存在"
      description="链接可能有误，或页面已被移除。"
      primaryAction={
        <Link
          to="/"
          className="btn-primary inline-flex min-h-[44px] items-center justify-center px-6"
        >
          返回商城
        </Link>
      }
      secondaryAction={
        showBack ? (
          <button
            type="button"
            onClick={() => navigate(-1)}
            className="btn-secondary inline-flex min-h-[44px] items-center justify-center px-6"
          >
            返回上一页
          </button>
        ) : undefined
      }
    />
  )
}
