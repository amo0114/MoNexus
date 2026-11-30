import { defineConfig, devices } from '@playwright/test'

const { HTTP_E2E_DATABASE_URL, HTTP_E2E_REDIS_URL, HTTP_E2E_API_PORT, HTTP_E2E_WEB_PORT } = process.env
function parseUrl(value: string | undefined) {
  try { return value ? new URL(value) : null } catch { return null }
}
const database = parseUrl(HTTP_E2E_DATABASE_URL)
const redis = parseUrl(HTTP_E2E_REDIS_URL)
if (!database || database.protocol !== 'postgresql:' || database.hostname !== '127.0.0.1' || database.pathname !== '/monexus_test'
  || !redis || redis.protocol !== 'redis:' || redis.hostname !== '127.0.0.1') {
  throw new Error('Use scripts/verify-http-fulfillment-e2e.sh to start the isolated database and Redis.')
}
function port(value: string | undefined) {
  if (!value || !/^\d{4,5}$/.test(value) || Number(value) > 65535) throw new Error('Missing isolated E2E port.')
  return Number(value)
}
const apiPort = port(HTTP_E2E_API_PORT)
const webPort = port(HTTP_E2E_WEB_PORT)
const apiOrigin = `http://127.0.0.1:${apiPort}`
const webOrigin = `http://127.0.0.1:${webPort}`
process.env.E2E_API_URL = apiOrigin

export default defineConfig({
  testDir: './e2e',
  testMatch: 'http-fulfillment.spec.ts',
  timeout: 140_000,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: { ...devices['Desktop Chrome'], baseURL: webOrigin, actionTimeout: 12_000, trace: 'off', screenshot: 'off', video: 'off' },
  webServer: [
    {
      command: 'node server/dist/main.js',
      url: `${apiOrigin}/api/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        PORT: String(apiPort), PROCESS_ROLE: 'api',
        DATABASE_URL: database.href, REDIS_URL: redis.href, FRONTEND_ORIGIN: webOrigin,
      },
    },
    {
      command: `node --input-type=module -e "import {createServer} from 'vite'; await (await createServer({envDir:false,server:{host:'127.0.0.1',port:${webPort},strictPort:true}})).listen()"`,
      url: webOrigin,
      reuseExistingServer: false,
      timeout: 60_000,
      env: { VITE_API_PROXY_TARGET: apiOrigin, NODE_ENV: 'development' },
    },
  ],
})
