import React, { Component, useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, WifiOff } from 'lucide-react'
import { captureException } from '../lib/errorReporter'
import {
  getSafeReloadStatus,
  isChunkLoadError,
  isLazyImportError,
  SAFE_RELOAD_TIMEOUT_MESSAGE,
  safeReloadPage,
  subscribeSafeReloadStatus,
  type SafeReloadStatus,
} from '../lib/chunkRecovery'
import { useOnlineStatus } from '../hooks/useOnlineStatus'
import StatusPage from './ui/StatusPage'

interface Props {
  resetKey: string
  children: ReactNode
}

interface State {
  hasError: boolean
  error: Error | null
  retryKey: number
}

function RouteErrorFallback({
  error,
  onRetry,
}: {
  error: Error | null
  onRetry: () => void
}) {
  const isOnline = useOnlineStatus()
  const chunkError = isChunkLoadError(error)
  const importError = isLazyImportError(error)
  const [reloadStatus, setReloadStatus] = useState<SafeReloadStatus>(() => getSafeReloadStatus())

  useEffect(() => {
    setReloadStatus(getSafeReloadStatus())
    return subscribeSafeReloadStatus(setReloadStatus)
  }, [])

  const handleSafeReload = async () => {
    setReloadStatus('waiting')
    const reloaded = await safeReloadPage(undefined, {
      onTimeout: () => setReloadStatus('timed_out'),
    })
    if (!reloaded) {
      setReloadStatus('timed_out')
    }
  }

  if (chunkError && !isOnline) {
    return (
      <StatusPage
        testId="route-error-boundary"
        presentation="page"
        tone="warning"
        role="alert"
        icon={WifiOff}
        title="网络已断开，无法加载此页面"
        description={
          reloadStatus === 'timed_out'
            ? SAFE_RELOAD_TIMEOUT_MESSAGE
            : '请检查网络连接后刷新页面重试，顶部导航仍可浏览已加载的内容。'
        }
        primaryAction={
          <button
            type="button"
            disabled={reloadStatus === 'waiting'}
            onClick={() => { void handleSafeReload() }}
            className="btn-primary inline-flex min-h-[44px] items-center justify-center px-6"
          >
            {reloadStatus === 'waiting' ? '正在等待同步…' : '刷新页面'}
          </button>
        }
        secondaryAction={
          <Link
            to="/"
            className="btn-secondary inline-flex min-h-[44px] items-center justify-center px-6"
          >
            返回商城
          </Link>
        }
      />
    )
  }

  if (chunkError || importError) {
    return (
      <StatusPage
        testId="route-error-boundary"
        presentation="page"
        tone="warning"
        role="alert"
        icon={AlertTriangle}
        title={chunkError ? '页面资源加载失败' : '页面模块初始化失败'}
        description={
          reloadStatus === 'timed_out'
            ? SAFE_RELOAD_TIMEOUT_MESSAGE
            : chunkError
              ? '站点可能刚完成更新，或网络波动导致资源未能加载。刷新页面即可获取最新版本。'
              : '该页面模块未能正常初始化，刷新页面即可重新加载。'
        }
        primaryAction={
          <button
            type="button"
            disabled={reloadStatus === 'waiting'}
            onClick={() => { void handleSafeReload() }}
            className="btn-primary inline-flex min-h-[44px] items-center justify-center px-6"
          >
            {reloadStatus === 'waiting' ? '正在等待同步…' : '刷新页面'}
          </button>
        }
        secondaryAction={
          <Link
            to="/"
            className="btn-secondary inline-flex min-h-[44px] items-center justify-center px-6"
          >
            返回商城
          </Link>
        }
      />
    )
  }

  return (
    <StatusPage
      testId="route-error-boundary"
      presentation="page"
      tone="danger"
      role="alert"
      icon={AlertTriangle}
      title="当前页面遇到问题"
      description="该页面渲染时发生意外错误，你可以重试当前页面或返回商城继续浏览。"
      primaryAction={
        <button
          type="button"
          onClick={onRetry}
          className="btn-primary inline-flex min-h-[44px] items-center justify-center px-6"
        >
          重试此页面
        </button>
      }
      secondaryAction={
        <Link
          to="/"
          className="btn-secondary inline-flex min-h-[44px] items-center justify-center px-6"
        >
          返回商城
        </Link>
      }
    />
  )
}

/**
 * In-shell route error boundary placed inside Layout so the navbar and dock
 * remain usable when a page crashes. Automatically resets when route or auth
 * identity changes.
 */
export class RouteErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props)
    this.state = { hasError: false, error: null, retryKey: 0 }
  }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { hasError: true, error }
  }

  componentDidUpdate(prevProps: Props) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, error: null })
    }
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    captureException(error, {
      boundary: 'route',
      resetKey: this.props.resetKey,
      isChunkError: isChunkLoadError(error),
      isLazyImportError: isLazyImportError(error),
      reactErrorInfo: errorInfo,
    })
  }

  private handleRetry = () => {
    this.setState((prev) => ({
      hasError: false,
      error: null,
      retryKey: prev.retryKey + 1,
    }))
  }

  render() {
    if (this.state.hasError) {
      return <RouteErrorFallback error={this.state.error} onRetry={this.handleRetry} />
    }

    return <React.Fragment key={this.state.retryKey}>{this.props.children}</React.Fragment>
  }
}
