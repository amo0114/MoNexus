import React, { Component, type ReactNode } from 'react'
import { AlertTriangle } from 'lucide-react'
import { captureException } from '../lib/errorReporter'
import { dismissBootLoader } from '../lib/bootLoader'
import { safeReloadPage } from '../lib/chunkRecovery'
import StatusPage from './ui/StatusPage'

interface Props {
  children: ReactNode
}

interface State {
  hasError: boolean
}

export class AppErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props)
    this.state = { hasError: false }
  }

  static getDerivedStateFromError(_: Error): State {
    return { hasError: true }
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    dismissBootLoader()
    captureException(error, { boundary: 'root', reactErrorInfo: errorInfo })
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-[var(--color-background)] p-4">
          <div className="card max-w-md w-full">
            <StatusPage
              testId="app-error-boundary"
              presentation="page"
              tone="danger"
              role="alert"
              icon={AlertTriangle}
              title="出错了"
              description="抱歉，应用遇到了一些意外问题。你可以尝试刷新页面或返回首页。"
              className="min-h-0 py-6 sm:py-8"
              primaryAction={
                <button
                  type="button"
                  onClick={() => { void safeReloadPage() }}
                  className="btn-primary inline-flex min-h-[44px] items-center justify-center px-6"
                >
                  刷新页面
                </button>
              }
              secondaryAction={
                <a
                  href="/"
                  className="btn-secondary inline-flex min-h-[44px] items-center justify-center px-6"
                >
                  返回首页
                </a>
              }
            />
          </div>
        </div>
      )
    }

    return this.props.children
  }
}
