import React, { Component, type ReactNode } from 'react'
import { AlertTriangle } from 'lucide-react'
import { captureException } from '../lib/errorReporter'
import { dismissBootLoader } from '../lib/bootLoader'
import {
  getSafeReloadStatus,
  SAFE_RELOAD_TIMEOUT_MESSAGE,
  safeReloadPage,
  subscribeSafeReloadStatus,
  type SafeReloadStatus,
} from '../lib/chunkRecovery'
import StatusPage from './ui/StatusPage'

interface Props {
  children: ReactNode
}

interface State {
  hasError: boolean
  reloadStatus: SafeReloadStatus
}

export class AppErrorBoundary extends Component<Props, State> {
  private unsubscribeReloadStatus: (() => void) | null = null

  constructor(props: Props) {
    super(props)
    this.state = { hasError: false, reloadStatus: getSafeReloadStatus() }
  }

  static getDerivedStateFromError(_: Error): Partial<State> {
    return { hasError: true, reloadStatus: getSafeReloadStatus() }
  }

  componentDidMount() {
    this.unsubscribeReloadStatus = subscribeSafeReloadStatus((reloadStatus) => {
      this.setState({ reloadStatus })
    })
    const currentStatus = getSafeReloadStatus()
    if (currentStatus !== this.state.reloadStatus) {
      this.setState({ reloadStatus: currentStatus })
    }
  }

  componentWillUnmount() {
    this.unsubscribeReloadStatus?.()
    this.unsubscribeReloadStatus = null
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    dismissBootLoader()
    captureException(error, { boundary: 'root', reactErrorInfo: errorInfo })
  }

  private handleSafeReload = async () => {
    this.setState({ reloadStatus: 'waiting' })
    const reloaded = await safeReloadPage(undefined, {
      onTimeout: () => this.setState({ reloadStatus: 'timed_out' }),
    })
    if (!reloaded) {
      this.setState({ reloadStatus: 'timed_out' })
    }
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
              description={
                this.state.reloadStatus === 'timed_out'
                  ? SAFE_RELOAD_TIMEOUT_MESSAGE
                  : '抱歉，应用遇到了一些意外问题。你可以尝试刷新页面或返回首页。'
              }
              className="min-h-0 py-6 sm:py-8"
              primaryAction={
                <button
                  type="button"
                  disabled={this.state.reloadStatus === 'waiting'}
                  onClick={() => { void this.handleSafeReload() }}
                  className="btn-primary inline-flex min-h-[44px] items-center justify-center px-6"
                >
                  {this.state.reloadStatus === 'waiting' ? '正在等待同步…' : '刷新页面'}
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
