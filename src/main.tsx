import React, { useEffect } from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './index.css'
import * as Sentry from '@sentry/react'
import { AppErrorBoundary } from './components/AppErrorBoundary'
import { ThemeProvider } from './lib/ThemeProvider'
import { listenForAndroidInstall } from './lib/homeScreenInstall'
import { initWebVitals } from './lib/webVitals'
import { installChunkRecovery } from './lib/chunkRecovery'
import { createSentryInitOptions } from './lib/errorReporter'
import { dismissBootLoader, whenAppCssReady } from './lib/bootLoader'

if ('scrollRestoration' in window.history) {
  window.history.scrollRestoration = 'manual'
}

if (import.meta.env.VITE_SENTRY_DSN) {
  Sentry.init(createSentryInitOptions(import.meta.env.VITE_SENTRY_DSN))
}

const stopInstallListener = listenForAndroidInstall()
if (import.meta.hot && stopInstallListener) import.meta.hot.dispose(stopInstallListener)

initWebVitals()
installChunkRecovery()

if (import.meta.env.MODE !== 'test') {
  console.info(
    '%cMONEXUS%c  Co-built by MoYuan with Claude · Gemini · ChatGPT · DeepSeek → /credits',
    'background:#4f46e5;color:#fff;padding:2px 6px;border-radius:4px;font-weight:700;letter-spacing:0.12em',
    'color:#64748b;font-weight:500',
  )
}

if (import.meta.env.DEV) {
  import('./stores/appStore').then(({ useAppStore }) => {
    ;(window as any).__appStore = useAppStore
  })
}

function BootHandoff({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    dismissBootLoader()
  }, [])
  return <>{children}</>
}

void whenAppCssReady().then(() => {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <AppErrorBoundary>
        <ThemeProvider>
          <BootHandoff>
            <App />
          </BootHandoff>
        </ThemeProvider>
      </AppErrorBoundary>
    </React.StrictMode>,
  )
})
