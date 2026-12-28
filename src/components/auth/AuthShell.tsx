import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import Logo from '../ui/Logo'

export interface AuthShellProps {
  children: ReactNode
  /** Optional `data-testid` on the outer shell container (e.g. `login-shell`). */
  testId?: string
  /** Optional subtle link at top-left inside the card (e.g. "返回登录"). */
  topAction?: ReactNode
}

/**
 * Shared authentication page shell (#7, #12, #15, #17).
 * - Renders clipped backdrop orbs + `.bg-grid-pattern` consistently across all auth routes.
 * - Owns the single `<main>` landmark per page.
 * - Provides a visible "返回首页" entry plus clickable brand wordmark (`<span>` so every
 *   auth page owns a single semantic `<h1>`).
 * - Compresses into a horizontal compact header (<60px) on mobile (`<sm`) so forms & primary
 *   CTAs remain above the fold on 390×844 viewports.
 */
export default function AuthShell({ children, testId, topAction }: AuthShellProps) {
  return (
    <div
      className="auth-shell fixed inset-0 z-[60] flex items-start justify-center overflow-x-hidden overflow-y-auto overscroll-y-contain bg-[var(--color-background)] px-4 py-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1.25rem,env(safe-area-inset-bottom))] fade-in sm:items-center sm:py-6"
      data-testid={testId}
    >
      <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
        <div className="absolute left-[-10%] top-[-20%] h-[min(600px,90vw)] w-[min(600px,90vw)] rounded-full bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] blur-[120px]" />
        <div className="absolute bottom-[-10%] right-[-5%] h-[min(500px,80vw)] w-[min(500px,80vw)] rounded-full bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)] blur-[100px]" />
        <div className="absolute inset-0 bg-grid-pattern opacity-40" />
      </div>

      <main className="card relative z-10 my-auto w-full max-w-md shrink-0 overflow-hidden backdrop-blur-xl">
        <div className="mb-2 flex items-center justify-between gap-2 text-left sm:mb-3">
          {topAction ? (
            <>
              <div>{topAction}</div>
              <Link
                to="/"
                className="inline-flex min-h-[36px] items-center rounded-lg px-1 text-xs font-medium text-[var(--color-text-muted)] transition-colors hover:text-[var(--color-text)] focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)]"
              >
                返回首页
              </Link>
            </>
          ) : (
            <Link
              to="/"
              className="inline-flex min-h-[36px] items-center gap-1 rounded-lg px-1 text-sm text-[var(--color-text-muted)] transition-colors hover:text-[var(--color-text)] focus-visible:outline-none focus-visible:[box-shadow:var(--shadow-focus)]"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              返回首页
            </Link>
          )}
        </div>

        <div className="mb-4 flex justify-center sm:mb-6" data-testid="auth-brand-header">
          <Link
            to="/"
            aria-label="MoNexus 首页"
            className="auth-brand-link group inline-flex items-center gap-2.5 rounded-xl px-2 py-1 transition-opacity hover:opacity-90 sm:flex-col sm:gap-2"
          >
            <Logo className="h-9 w-9 shrink-0 sm:h-14 sm:w-14" />
            <div className="text-left sm:text-center">
              <span className="block font-display text-xl font-bold tracking-[0.16em] text-[var(--color-text)] sm:text-3xl sm:tracking-[0.18em]">
                MONEXUS
              </span>
              <span className="hidden sm:mx-auto sm:mt-1.5 sm:block sm:h-0.5 sm:w-12 sm:bg-[var(--color-primary)]" aria-hidden="true" />
              <span className="block text-[10px] uppercase tracking-[0.26em] text-[var(--color-text-muted)] sm:mt-2 sm:text-xs sm:tracking-[0.35em]">
                Digital · Marketplace
              </span>
            </div>
          </Link>
        </div>

        {children}
      </main>
    </div>
  )
}
