import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  // These suites own feature-specific configuration and isolated startup
  // contracts. The default E2E server deliberately runs with legal pages
  // disabled, while legal-pages.spec.ts requires enabled + enforce; run it
  // only through playwright.legal-pages.config.ts. The real MFA and
  // notification realtime suites have the same isolation requirement; the
  // latter owns dedicated ports plus monexus_test_notification_realtime.
  testIgnore: [
    // The frontend job runs these once via playwright.mobile-island.config.ts,
    // with its own Vite server and mocked APIs.
    '**/mobile-chrome.spec.ts',
    '**/mobile-island-merchant-final.spec.ts',
    '**/mobile-island-quality.spec.ts',
    '**/mobile-island-audit-core.spec.ts',
    '**/m3-identity-security-hardening.real.spec.ts',
    '**/auth-registration.spec.ts',
    '**/legal-pages.spec.ts',
    '**/http-fulfillment.spec.ts',
    '**/notification-realtime-client.spec.ts',
    '**/notification-realtime.spec.ts',
    // Catalog-ops integration lane (PAR-CMI-001): the four specs below own a
    // dedicated stack (fixed ports 3105/5180/3106, Xboard fixture server,
    // disposable DB monexus_test_catalog_merch_integration, fresh-DB per run
    // for the merchandising smoke's placement partial-unique determinism).
    // They run only via playwright.catalog-ops.config.ts in the
    // catalog-ops-e2e CI job (mirroring scripts/verify-catalog-ops-e2e.sh).
    '**/catalog-product-lifecycle.spec.ts',
    '**/catalog-category-governance.spec.ts',
    '**/catalog-xboard-import.spec.ts',
    '**/merchandising-smoke.spec.ts',
  ],
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  // Keep files/serial journeys together when CI shards the suite. Each
  // shard owns its database; workers within that database remain serial.
  fullyParallel: false,
  workers: process.env.CI ? 1 : undefined,
  reporter: process.env.CI ? [['html'], ['list']] : 'list',
  use: {
    baseURL: process.env.E2E_BASE_URL || 'http://localhost:5173',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
  ],
  webServer: process.env.CI
    ? undefined
    : [
        {
          command: 'node e2e/support/loopback-smtp.mjs',
          url: 'http://127.0.0.1:3109/health',
          timeout: 30_000,
          reuseExistingServer: true,
          env: {
            E2E_SMTP_PORT: '3108',
            E2E_SMTP_CAPTURE_PORT: '3109',
          },
        },
        {
          command: 'npm run dev --prefix server',
          url: 'http://localhost:3000/api/health',
          timeout: 60_000,
          reuseExistingServer: true,
          // 全量 e2e 共享一个 IP，整轮 /api 请求量已超默认 300/15min，
          // 提高 e2e 栈的限流上限（10,000）避免套件尾部随机 429。认证模块也在
          // NODE_ENV=test 下跳过密码猜测限流；E2E 使用的是固定 seed 账号，
          // 不应被整套测试累计的登录次数误伤。
          env: {
            NODE_ENV: 'test',
            // Local E2E only; deployed servers require their own stable master key.
            AI_CREDENTIALS_ENC_KEY: process.env.AI_CREDENTIALS_ENC_KEY || 'ab'.repeat(32),
            API_RATE_LIMIT_MAX: '10000',
            // SPEC-NOTIFY-001：E2E 需要站内通知 API 可用
            NOTIFICATION_ENABLED: 'true',
            APP_BASE_URL: process.env.APP_BASE_URL || 'http://localhost:5173',
            SMTP_HOST: '127.0.0.1',
            SMTP_PORT: '3108',
            SMTP_SECURE: 'false',
            SMTP_FROM: 'noreply@monexus.test',
          },
        },
        {
          command: 'npm run dev',
          url: 'http://localhost:5173',
          timeout: 60_000,
          reuseExistingServer: true,
        },
      ],
})
