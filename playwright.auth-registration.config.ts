import { defineConfig, devices } from '@playwright/test'

/**
 * Isolated real-mail E2E stack for MoNexus auth pages upgrade & security fixes:
 * - Starts a loopback-only SMTP capture server (127.0.0.1:3112 / HTTP 127.0.0.1:3113)
 * - Starts the backend against a disposable monexus_test database wired to that SMTP
 * - Starts Vite on 127.0.0.1:5181 proxying /api to 127.0.0.1:3107
 * - Disables trace/screenshot/video so real test passwords & email tokens never land in artifacts
 */

const DEFAULT_DATABASE_URL =
  'postgresql://monexus:monexus_dev_2026@localhost:5432/monexus_test?schema=public'

function databaseUrl() {
  const url = process.env.AUTH_E2E_DATABASE_URL || process.env.TEST_DATABASE_URL || DEFAULT_DATABASE_URL
  try {
    const name = new URL(url).pathname
    if (!name.includes('monexus_test')) {
      throw new Error('wrong database')
    }
    return url
  } catch {
    throw new Error('auth-registration e2e requires a disposable monexus_test* database URL')
  }
}

const SMTP_PORT = Number(process.env.E2E_AUTH_SMTP_PORT || 3112)
const CAPTURE_PORT = Number(process.env.E2E_AUTH_SMTP_CAPTURE_PORT || 3113)
const API_PORT = Number(process.env.E2E_AUTH_API_PORT || 3107)
const WEB_PORT = Number(process.env.E2E_AUTH_WEB_PORT || 5181)

const CAPTURE_ORIGIN = `http://127.0.0.1:${CAPTURE_PORT}`
const API_ORIGIN = `http://127.0.0.1:${API_PORT}`
const WEB_ORIGIN = `http://127.0.0.1:${WEB_PORT}`

process.env.E2E_API_URL = API_ORIGIN
process.env.E2E_SMTP_CAPTURE_URL = CAPTURE_ORIGIN

export default defineConfig({
  testDir: './e2e',
  testMatch: ['auth-registration.spec.ts'],
  timeout: 45_000,
  retries: 0,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: WEB_ORIGIN,
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
  ],
  webServer: [
    {
      command: 'node e2e/support/loopback-smtp.mjs',
      url: `${CAPTURE_ORIGIN}/health`,
      timeout: 30_000,
      reuseExistingServer: false,
      env: {
        ...process.env,
        E2E_SMTP_PORT: String(SMTP_PORT),
        E2E_SMTP_CAPTURE_PORT: String(CAPTURE_PORT),
      },
    },
    {
      command: 'npm run dev --prefix server',
      url: `${API_ORIGIN}/api/health`,
      timeout: 60_000,
      reuseExistingServer: false,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        PORT: String(API_PORT),
        DATABASE_URL: databaseUrl(),
        FRONTEND_ORIGIN: WEB_ORIGIN,
        APP_BASE_URL: WEB_ORIGIN,
        SMTP_HOST: '127.0.0.1',
        SMTP_PORT: String(SMTP_PORT),
        SMTP_SECURE: 'false',
        SMTP_FROM: 'noreply@monexus.test',
        COOKIE_SECURE: 'false',
        API_RATE_LIMIT_MAX: '3000',
        JWT_SECRET: 'auth-e2e-jwt-secret-at-least-32-characters',
        MFA_ENCRYPTION_KEY: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=',
      },
    },
    {
      command: `npm run dev -- --host 127.0.0.1 --port ${WEB_PORT} --strictPort`,
      url: WEB_ORIGIN,
      timeout: 60_000,
      reuseExistingServer: false,
      env: {
        ...process.env,
        VITE_API_PROXY_TARGET: API_ORIGIN,
      },
    },
  ],
})
