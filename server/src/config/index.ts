import 'dotenv/config'
import fs from 'node:fs'
import { z } from 'zod'
import { urlSchema } from '../lib/schemaFormats.js'
import {
  evaluateRechargeConfigGates,
  isParseFailure,
  isProductionDeploy,
  parseEnabledCurrencies,
  parseProviderList,
  parseRechargeMode,
  type ProviderMode,
} from '../modules/recharge/config.js'
import type { PaymentProviderName, RechargeCurrency, RechargeMode } from '../modules/recharge/types.js'

const booleanEnvSchema = z.preprocess(value => {
  if (value === undefined || value === '') return undefined
  if (value === 'true') return true
  if (value === 'false') return false
  return value
}, z.boolean())

/**
 * SPEC-NOTIFY-RT-001 strict integer env: unset/empty -> default; otherwise only a
 * canonical decimal integer string in [min,max] is accepted. Anything else is
 * left as-is so zod rejects it (config boot must exit non-zero, never clamp).
 */
function integerEnvSchema(min: number, max: number, defaultValue: number) {
  return z.preprocess(value => {
    if (value === undefined || value === '') return undefined
    if (typeof value === 'number' && Number.isInteger(value)) return value
    if (typeof value === 'string' && /^[0-9]+$/.test(value)) return Number(value)
    return value
  }, z.number().int().min(min).max(max).default(defaultValue))
}

/**
 * SPEC-NOTIFY-RT-001 strict boolean env: unset/empty -> false (spec default).
 * Only exact lowercase 'true'/'false' are accepted; anything else is left as-is
 * so zod rejects it. The default is applied inside the preprocess so empty
 * strings never surface to z.boolean() as an unparsable undefined.
 */
function realtimeBooleanEnvSchema() {
  return z.preprocess(value => {
    if (value === undefined || value === '') return false
    if (value === 'true') return true
    if (value === 'false') return false
    return value
  }, z.boolean())
}

const optionalUrlEnvSchema = z.preprocess(value => {
  if (value === undefined || value === '') return undefined
  return value
}, urlSchema.optional())

const optionalStringEnvSchema = z.preprocess(value => {
  if (value === undefined || value === '') return undefined
  return value
}, z.string().min(1).optional())

const redisUrlEnvSchema = z.preprocess(value => {
  if (value === undefined || value === '') return undefined
  return value
}, urlSchema.default('redis://localhost:6379'))

const optionalEmailEnvSchema = z.preprocess(value => {
  if (value === undefined || value === '') return undefined
  return value
}, z.string().email().optional())

const logLevelEnvSchema = z.preprocess(value => {
  if (value === undefined || value === '') return undefined
  return value
}, z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'))

const abuseProtectionModeEnvSchema = z.enum(['off', 'enforce']).default('off')
const pointValuePolicyModeEnvSchema = z.enum(['off', 'shadow', 'enforce']).default('off')
const monexusDeployEnvSchema = z.preprocess(value => {
  if (value === undefined || value === '') return undefined
  return value
}, z.enum(['production', 'staging']).default('production'))

const CANONICAL_BASE64_32_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/

/**
 * Turnstile only returns a hostname, never a URL or wildcard. Keeping the
 * production allow-list in the same canonical form makes the verifier's
 * equality check unambiguous and prevents accidental scheme/path/port input.
 */
export function normalizeHostname(value: string): string | undefined {
  if (value !== value.trim()) return undefined
  const candidate = value.toLowerCase()
  if (!candidate || /[/:?#@]/.test(candidate)) return undefined

  try {
    const parsed = new URL(`https://${candidate}`)
    if (
      parsed.hostname !== candidate
      || parsed.port
      || parsed.username
      || parsed.password
      || parsed.pathname !== '/'
      || parsed.search
      || parsed.hash
    ) {
      return undefined
    }
    return parsed.hostname
  } catch {
    return undefined
  }
}

function parseTurnstileAllowedHostnames(value: string | undefined): string[] | undefined {
  if (!value) return undefined

  const entries = value.split(',').map(entry => entry.trim())
  if (entries.length === 0 || entries.some(entry => entry.length === 0)) return undefined

  const hostnames: string[] = []
  for (const entry of entries) {
    const hostname = normalizeHostname(entry)
    if (!hostname) return undefined
    hostnames.push(hostname)
  }

  return [...new Set(hostnames)]
}

function parseCanonicalBase64Key(value: string | undefined): Buffer | undefined {
  if (!value || !CANONICAL_BASE64_32_PATTERN.test(value)) return undefined

  const key = Buffer.from(value, 'base64')
  if (key.length !== 32 || key.toString('base64') !== value) return undefined
  return key
}

/**
 * MFA seeds are encrypted with AES-256-GCM. We deliberately accept only
 * canonical RFC 4648 base64 so malformed environment values cannot silently
 * decode to a shorter key via Node's permissive Buffer decoder.
 */
function parseMfaEncryptionKey(value: string | undefined): Buffer | undefined {
  return parseCanonicalBase64Key(value)
}

/**
 * Kept separate from MFA parsing so future callers cannot accidentally reuse
 * the MFA seed-encryption material as an abuse-correlation secret.
 */
function parseAbuseHashKey(value: string | undefined): Buffer | undefined {
  return parseCanonicalBase64Key(value)
}

function parseAltchaHmacKey(value: string | undefined): Buffer | undefined {
  return parseCanonicalBase64Key(value)
}

export const DEFAULT_AUTH_NETWORK_KEY_FILE = '/run/secrets/monexus_auth_network_key_v1'
export const DEFAULT_AUTH_NETWORK_TRUSTED_EDGE_GEO_FILE = '/run/secrets/monexus_auth_network_trusted_edge_geo'
export const AUTH_NETWORK_SNAPSHOT_RETENTION_DAYS = 30

export interface AuthNetworkRuntimeConfig {
  enabled: boolean
  activeKeyVersion: number
  keysByVersion: ReadonlyMap<number, Buffer>
  trustedEdgeGeoEnabled: boolean
  retentionDays: number
}

function isErrnoNotFound(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { code?: unknown }).code === 'ENOENT')
}

const MAX_PG_INTEGER = 2_147_483_647

function parse32ByteKey(value: string): Buffer | undefined {
  const trimmed = value.trim()
  if (/^[a-fA-F0-9]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex')
  }
  return parseCanonicalBase64Key(trimmed)
}

function parseAuthNetworkKeyMaterial(
  rawText: string,
  otherSecrets: {
    jwtSecret?: string
    mfaEncryptionKey?: Buffer
    abuseHashKey?: Buffer
  },
): { activeKeyVersion: number; keysByVersion: Map<number, Buffer> } {
  const trimmed = rawText.trim()
  if (!trimmed) {
    throw new Error('Auth network encryption key file is empty')
  }

  const keysByVersion = new Map<number, Buffer>()
  let activeKeyVersion = 1

  if (trimmed.startsWith('{')) {
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      throw new Error('Auth network encryption key ring file must be valid JSON or canonical base64')
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Auth network encryption key ring file has an invalid root object')
    }
    const record = parsed as { activeKeyVersion?: unknown; keys?: unknown }
    if (
      typeof record.activeKeyVersion !== 'number'
      || !Number.isSafeInteger(record.activeKeyVersion)
      || record.activeKeyVersion < 1
      || record.activeKeyVersion > MAX_PG_INTEGER
    ) {
      throw new Error('Auth network encryption key ring activeKeyVersion must be a positive 32-bit integer')
    }
    if (!record.keys || typeof record.keys !== 'object' || Array.isArray(record.keys)) {
      throw new Error('Auth network encryption key ring keys must be a version map')
    }
    activeKeyVersion = record.activeKeyVersion
    for (const [versionKey, rawKey] of Object.entries(record.keys as Record<string, unknown>)) {
      if (!/^[1-9][0-9]*$/.test(versionKey) || typeof rawKey !== 'string') {
        throw new Error('Auth network encryption key ring contains an invalid version or key format')
      }
      const keyVersion = Number(versionKey)
      if (!Number.isSafeInteger(keyVersion) || keyVersion < 1 || keyVersion > MAX_PG_INTEGER || String(keyVersion) !== versionKey) {
        throw new Error('Auth network encryption key ring version must be a positive 32-bit integer')
      }
      const decoded = parse32ByteKey(rawKey)
      if (!decoded) {
        throw new Error('Auth network encryption key must be 64 hex chars or canonical base64 for exactly 32 bytes')
      }
      keysByVersion.set(keyVersion, decoded)
    }
    if (!keysByVersion.has(activeKeyVersion)) {
      throw new Error('Auth network encryption key ring is missing activeKeyVersion')
    }
  } else {
    const decoded = parse32ByteKey(trimmed)
    if (!decoded) {
      throw new Error('Auth network encryption key must be 64 hex chars or canonical base64 for exactly 32 bytes')
    }
    keysByVersion.set(1, decoded)
  }

  for (const key of keysByVersion.values()) {
    if (
      hmacKeyReusesOtherSecret(
        key,
        otherSecrets.jwtSecret,
        otherSecrets.mfaEncryptionKey,
        otherSecrets.abuseHashKey,
      )
    ) {
      throw new Error('Auth network encryption key must be independent of JWT_SECRET, MFA_ENCRYPTION_KEY, and ABUSE_HASH_KEY')
    }
  }

  return { activeKeyVersion, keysByVersion }
}

/**
 * Loads the optional read-only runtime encryption key and trusted-edge geo
 * opt-in flag from fixed secret files. Missing files keep raw network capture
 * disabled by default without blocking authentication or requiring Compose
 * environment changes. Invalid or reused keys fail fast without printing key material.
 */
export function loadAuthNetworkRuntimeConfig(options: {
  keyFilePath?: string
  trustedEdgeGeoFlagPath?: string
  jwtSecret?: string
  mfaEncryptionKey?: Buffer
  abuseHashKey?: Buffer
} = {}): AuthNetworkRuntimeConfig {
  const keyFilePath = options.keyFilePath ?? DEFAULT_AUTH_NETWORK_KEY_FILE
  const geoFlagPath = options.trustedEdgeGeoFlagPath ?? DEFAULT_AUTH_NETWORK_TRUSTED_EDGE_GEO_FILE

  let trustedEdgeGeoEnabled = false
  try {
    const flagText = fs.readFileSync(geoFlagPath, 'utf8').trim().toLowerCase()
    if (flagText === 'true' || flagText === '1') {
      trustedEdgeGeoEnabled = true
    } else if (flagText !== '' && flagText !== 'false' && flagText !== '0') {
      throw new Error('Auth network trusted-edge geo flag file must be true/false/1/0')
    }
  } catch (error) {
    if (!isErrnoNotFound(error)) {
      if (error instanceof Error && error.message.startsWith('Auth network ')) throw error
      throw new Error('Failed to read auth network trusted-edge geo flag file')
    }
  }

  let rawKeyFile: string | null = null
  try {
    rawKeyFile = fs.readFileSync(keyFilePath, 'utf8')
  } catch (error) {
    if (isErrnoNotFound(error)) {
      return {
        enabled: false,
        activeKeyVersion: 1,
        keysByVersion: new Map(),
        trustedEdgeGeoEnabled,
        retentionDays: AUTH_NETWORK_SNAPSHOT_RETENTION_DAYS,
      }
    }
    throw new Error('Failed to read auth network encryption key file')
  }

  const parsed = parseAuthNetworkKeyMaterial(rawKeyFile, {
    jwtSecret: options.jwtSecret,
    mfaEncryptionKey: options.mfaEncryptionKey,
    abuseHashKey: options.abuseHashKey,
  })
  return {
    enabled: true,
    activeKeyVersion: parsed.activeKeyVersion,
    keysByVersion: parsed.keysByVersion,
    trustedEdgeGeoEnabled,
    retentionDays: AUTH_NETWORK_SNAPSHOT_RETENTION_DAYS,
  }
}

function hmacKeyReusesOtherSecret(
  key: Buffer,
  jwtSecret: string | undefined,
  mfaKey: Buffer | undefined,
  abuseKey: Buffer | undefined,
): boolean {
  if (mfaKey && key.equals(mfaKey)) return true
  if (abuseKey && key.equals(abuseKey)) return true
  if (!jwtSecret) return false
  const trimmedJwt = jwtSecret.trim()
  if (
    Buffer.from(jwtSecret, 'utf8').equals(key)
    || Buffer.from(trimmedJwt, 'utf8').equals(key)
    || key.toString('base64') === trimmedJwt
    || key.toString('base64url') === trimmedJwt
    || key.toString('hex') === trimmedJwt.toLowerCase()
  ) {
    return true
  }
  const jwtAsKey = parse32ByteKey(trimmedJwt)
  return Boolean(jwtAsKey && key.equals(jwtAsKey))
}

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: urlSchema.refine(value => value.startsWith('postgresql://') || value.startsWith('postgres://'), {
    message: 'DATABASE_URL must be a PostgreSQL connection string',
  }),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  FRONTEND_ORIGIN: urlSchema,
  COOKIE_SECURE: booleanEnvSchema.default(false),
  MFA_ENCRYPTION_KEY: optionalStringEnvSchema,
  RECOMMENDATION_EVENT_HMAC_KEY: optionalStringEnvSchema,
  USER_STATUS_CACHE_TTL_SEC: z.coerce.number().int().min(0).default(60),

  // --- Global /api rate limit (requests per 15 min window per IP).
  // Default stays at 300; e2e runs override it so a full Playwright
  // suite (which shares one IP) doesn't trip the limiter mid-run.
  API_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(300),

  // --- Trust proxy hop count. Canonical decimal 0/1/2 only. Empty defaults
  // to 0 (direct connections). Boolean true/false, decimals, whitespace,
  // leading zeros, and scientific notation are rejected so they cannot coerce
  // to the wrong hop count (production `true` previously became 1).
  TRUST_PROXY: z.preprocess(value => {
    if (value === undefined || value === '') return 0
    if (typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value)) return Number(value)
    return value
  }, z.number().int().min(0).max(2)),

  // Deploy topology for hop matching and startup logs. check-prod-env.sh
  // enforces the hop table; the server records the enum and numeric hop count.
  DEPLOY_TOPOLOGY: z.preprocess(value => {
    if (value === undefined || value === '') return undefined
    return value
  }, z.enum(['nginx', 'caddy', 'cloudflare_openresty_nginx']).default('nginx')),
  // all = HTTP + every cron/worker (single process); api = HTTP + realtime only;
  // worker = cron/workers (HTTP stays up for health/metrics, not user traffic).
  PROCESS_ROLE: z.preprocess(value => value === '' ? undefined : value,
    z.enum(['all', 'api', 'worker']).default('all')),

  // --- Object storage (P0-C). All optional: when any are missing the
  // server falls back to an in-memory adapter that's only safe for dev
  // and tests. Production validation below enforces all-or-nothing.
  STORAGE_ENDPOINT: urlSchema.optional(),
  STORAGE_REGION: z.string().optional(),
  STORAGE_BUCKET: z.string().min(1).optional(),
  STORAGE_ACCESS_KEY: z.string().min(1).optional(),
  STORAGE_SECRET_KEY: z.string().min(1).optional(),
  STORAGE_PUBLIC_URL_BASE: urlSchema.optional(),
  STORAGE_FORCE_PATH_STYLE: booleanEnvSchema.default(true),

  // --- P5 受控文件交付的私有桶。与公开图片桶（STORAGE_BUCKET，anonymous
  // download）物理隔离；上传/删除走内网 STORAGE_ENDPOINT，签发下载 URL 用
  // DELIVERY_STORAGE_PUBLIC_ENDPOINT（浏览器可达域名，SigV4 把 Host 算进
  // 签名，两者必须一致）。未配置时回落 memory 适配器（仅 dev/test 安全）。
  DELIVERY_STORAGE_BUCKET: z.string().min(1).optional(),
  DELIVERY_STORAGE_PUBLIC_ENDPOINT: urlSchema.optional(),

  // --- SPEC-STORAGE-001：对象存储控制台（覆盖层）。底座仍由 STORAGE_* 提供。
  STORAGE_UI_CONFIG_ENABLED: booleanEnvSchema.default(true),
  STORAGE_CONFIG_SOURCE: z.enum(['env', 'database']).default('database'),
  STORAGE_CREDENTIALS_ENC_KEY: optionalStringEnvSchema,
  STORAGE_CREDENTIALS_ENC_KEY_VERSION: z.coerce.number().int().positive().default(1),
  /** Optional previous key for decrypt during rotation (pair with PREVIOUS_VERSION). */
  STORAGE_CREDENTIALS_ENC_KEY_PREVIOUS: optionalStringEnvSchema,
  STORAGE_CREDENTIALS_ENC_KEY_PREVIOUS_VERSION: z.coerce.number().int().positive().optional(),
  STORAGE_ENDPOINT_ALLOWLIST: optionalStringEnvSchema,

  // --- SMTP for transactional email (P0-D). Optional at boot: when
  // unset, the server falls back to a console-logging mailer. Production
  // deployments should configure SMTP so password resets actually arrive.
  SMTP_HOST: optionalStringEnvSchema,
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_SECURE: booleanEnvSchema.default(false),
  SMTP_USER: optionalStringEnvSchema,
  SMTP_PASS: optionalStringEnvSchema,
  SMTP_FROM: optionalEmailEnvSchema,
  /**
   * Display name for the From: header (inbox shows e.g. "MoNexus").
   * Address stays in SMTP_FROM / SMTP_USER. Empty string = no display name.
   * Default applied below when SMTP is configured.
   */
  SMTP_FROM_NAME: optionalStringEnvSchema,
  // Business SMTP only. Alertmanager continues to use the host SMTP_* settings.
  MAIL_CREDENTIALS_ENC_KEY: optionalStringEnvSchema.refine(
    value => !value || /^[a-fA-F0-9]{64}$/.test(value),
    'MAIL_CREDENTIALS_ENC_KEY must be 64 hex characters',
  ),
  MAIL_CREDENTIALS_ENC_KEY_PREVIOUS: optionalStringEnvSchema.refine(
    value => !value || /^[a-fA-F0-9]{64}$/.test(value),
    'MAIL_CREDENTIALS_ENC_KEY_PREVIOUS must be 64 hex characters',
  ),

  // --- Registration abuse protection. These are deliberately independent
  // from JWT/MFA keys. `off` is only a local-development/test escape hatch;
  // production always requires enforce plus the dependent infrastructure.
  ABUSE_PROTECTION_MODE: abuseProtectionModeEnvSchema,
  ABUSE_HASH_KEY: optionalStringEnvSchema,
  HUMAN_VERIFICATION_PROVIDER: z.preprocess(value => {
    if (value === undefined || value === '') return undefined
    return value
  }, z.enum(['off', 'altcha', 'turnstile']).default('altcha')),
  ALTCHA_HMAC_KEY: optionalStringEnvSchema,
  ALTCHA_MAX_NUMBER: integerEnvSchema(1, 10_000_000, 100_000),
  ALTCHA_CHALLENGE_TTL_SEC: integerEnvSchema(30, 600, 120),
  ALTCHA_SOLVE_TIMEOUT_MS: integerEnvSchema(1_000, 120_000, 20_000),
  TURNSTILE_SITE_KEY: optionalStringEnvSchema,
  TURNSTILE_SECRET_KEY: optionalStringEnvSchema,
  TURNSTILE_ALLOWED_HOSTNAMES: optionalStringEnvSchema,

  // --- Public app URL used to build links inside transactional emails.
  // Defaults to FRONTEND_ORIGIN if not set explicitly.
  APP_BASE_URL: optionalUrlEnvSchema,

  // --- Product share short links (SPEC-PRODUCT-COMMERCE-002 §6.6).
  // All optional: missing SHORTLINK_API_BASE_URL means sharing is disabled.
  SHORTLINK_API_BASE_URL: optionalUrlEnvSchema,
  SHORTLINK_PUBLIC_ORIGIN: optionalUrlEnvSchema,
  SHORTLINK_USERNAME: optionalStringEnvSchema,
  SHORTLINK_PASSWORD: optionalStringEnvSchema,
  SHORTLINK_GROUP_ID: optionalStringEnvSchema,
  INTEGRATION_CREDENTIALS_ENC_KEY: optionalStringEnvSchema.refine(
    value => !value || /^[a-fA-F0-9]{64}$/.test(value), 'INTEGRATION_CREDENTIALS_ENC_KEY must be 64 hex characters',
  ),
  INTEGRATION_CREDENTIALS_ENC_KEY_PREVIOUS: optionalStringEnvSchema.refine(
    value => !value || /^[a-fA-F0-9]{64}$/.test(value), 'INTEGRATION_CREDENTIALS_ENC_KEY_PREVIOUS must be 64 hex characters',
  ),

  // --- Observability. SENTRY_DSN is optional so local/dev/test runs stay quiet.
  SENTRY_DSN: optionalUrlEnvSchema,
  LOG_LEVEL: logLevelEnvSchema,
  METRICS_TOKEN: optionalStringEnvSchema,

  // --- Redis public read cache. Disabled by default so local/test runs do
  // not need Redis unless explicitly enabled.
  REDIS_ENABLED: booleanEnvSchema.default(false),
  REDIS_URL: redisUrlEnvSchema,
  REDIS_PASSWORD: optionalStringEnvSchema,
  REDIS_TLS: booleanEnvSchema.default(false),
  REDIS_REQUIRED: booleanEnvSchema.default(false),
  REDIS_CONNECT_TIMEOUT_MS: z.coerce.number().int().positive().default(100),
  REDIS_COMMAND_TIMEOUT_MS: z.coerce.number().int().positive().default(80),
  REDIS_CIRCUIT_ERROR_THRESHOLD: z.coerce.number().int().positive().default(5),
  REDIS_CIRCUIT_OPEN_MS: z.coerce.number().int().positive().default(30_000),
  CACHE_KEY_PREFIX: z.string().min(1).default('monexus:local'),
  CACHE_PRODUCT_LIST: booleanEnvSchema.default(true),
  CACHE_PRODUCT_DETAIL: booleanEnvSchema.default(true),
  CACHE_PRODUCT_REVIEWS: booleanEnvSchema.default(true),
  CACHE_CATEGORY_REGISTRY: booleanEnvSchema.default(true),
  CACHE_PRODUCT_LIST_VERSION_COALESCE_MS: z.coerce.number().int().min(0).default(10_000),
  CACHE_MAX_VALUE_BYTES: z.coerce.number().int().positive().default(524_288),

  // --- Private account browsing history, with a separate durable Redis Stream.
  HISTORY_MODE: z.preprocess(v => v === '' ? undefined : v, z.enum(['off', 'read-only', 'queued']).default('off')),
  HISTORY_TOKEN_KEY: optionalStringEnvSchema.refine(v => !v || /^[0-9a-fA-F]{64}$/.test(v), 'must be 32 bytes in hex'),
  HISTORY_QUEUE_URL: optionalUrlEnvSchema.refine(v => !v || /^rediss?:\/\//.test(v), 'must use redis:// or rediss://'),
  HISTORY_QUEUE_PREFIX: z.string().regex(/^[a-zA-Z0-9:_-]{4,72}$/).default('monexus:history'),
  HISTORY_QUEUE_MAX_ENTRIES: integerEnvSchema(100, 20000, 5000),

  // --- Portable, application-level backup/import. Files live only while an
  // administrator explicitly exports or imports a bundle.
  PORTABLE_BACKUP_WORK_DIR: z.string().min(1).default('/tmp/monexus-portable-backups'),
  PORTABLE_BACKUP_MAX_BYTES: z.coerce.number().int().positive().default(2 * 1024 * 1024 * 1024),
  PORTABLE_RESTORE_BOOTSTRAP_TOKEN: optionalStringEnvSchema,

  // --- P7b 自动开通 webhook 外呼。
  // 商家 webhook 签名密钥的静态加密密钥（AES-256-GCM，64 位 hex = 32 字节）。
  // 生产必配；dev/test 缺省时由 JWT_SECRET 派生（webhookSecret.ts）。
  WEBHOOK_SECRET_ENC_KEY: optionalStringEnvSchema,
  // 测试逃生：放开 http 与私网目标（e2e stub 接收端跑在 127.0.0.1）。
  // 生产环境为 true 时拒绝启动——这是 SSRF 防线的总开关。
  AUTO_PROVISION_ALLOW_INSECURE_TARGETS: booleanEnvSchema.default(false),

  // --- SPEC-VALUE-POLICY-P1-001：积分参考价值政策。生产默认 off；
  // D-02 批准前不得把 shadow/enforce 作为生产默认值，也不得 seed 生产
  // active policy。非法值在启动时拒绝，禁止回退猜测。
  POINT_VALUE_POLICY_MODE: pointValuePolicyModeEnvSchema,
  // Node 运行模式（NODE_ENV）与部署环境分开：staging Compose 仍用
  // NODE_ENV=production 以保留 Cookie/MFA/Abuse 等生产级检查，但用
  // MONEXUS_DEPLOY_ENV=staging 允许 shadow/enforce 回测。
  MONEXUS_DEPLOY_ENV: monexusDeployEnvSchema,

  // --- SPEC-LEGAL-001：法律页面与协议同意。ENABLED 是总开关（公开页面 +
  // 注册/下单同意采集）；ENFORCEMENT=enforce 时注册/下单必须携带当前版本
  // 的协议确认（缺 = 400 LEGAL_AGREEMENT_REQUIRED，版本旧 = 409
  // LEGAL_AGREEMENT_STALE）；off = 只记录不强求。FIXTURE_PATH 是测试逃生：
  // 指向覆盖内置五份草案的文档目录，生产拒启。
  LEGAL_PAGES_ENABLED: booleanEnvSchema.default(false),
  LEGAL_PAGES_ENFORCEMENT: z.enum(['off', 'enforce']).default('off'),
  LEGAL_PAGES_FIXTURE_PATH: optionalStringEnvSchema,

  // SPEC-MERCHANT-WORKBENCH-001: read-only, disabled by default (including empty env).
  MERCHANT_WORKBENCH_ENABLED: realtimeBooleanEnvSchema(),

  // --- SPEC-NOTIFY-001：站内订单消息通知。总开关关闭时接口 404、写入跳过。
  // Legacy compatibility flag; no notification-email channel currently consumes it.
  NOTIFICATION_ENABLED: booleanEnvSchema.default(false),
  NOTIFICATION_EMAIL_ENABLED: booleanEnvSchema.default(false),
  NOTIFICATION_EXPIRY_DAYS: z.coerce.number().int().min(1).max(365).default(90),

  // --- SPEC-NOTIFY-RT-001：订单通知实时化（SSE + PostgreSQL LISTEN/NOTIFY）。
  // 默认关闭；监听器可先启动，通知准入由数据库中的运行时开关控制。
  // 类型 / 范围错误在 config 初始化时非零退出，绝不静默 clamp 或回退默认值。
  NOTIFICATION_REALTIME_ENABLED: realtimeBooleanEnvSchema(),
  NOTIFICATION_REALTIME_HEARTBEAT_MS: integerEnvSchema(5000, 60_000, 20_000),
  NOTIFICATION_REALTIME_MAX_CONNECTIONS_PER_USER: integerEnvSchema(1, 20, 5),
  NOTIFICATION_REALTIME_MAX_CONNECTIONS_PER_IP: integerEnvSchema(1, 200, 20),
  NOTIFICATION_REALTIME_MAX_CONNECTIONS: integerEnvSchema(1, 100_000, 1000),
  NOTIFICATION_REALTIME_MAX_BUFFER_BYTES: integerEnvSchema(16_384, 1_048_576, 65_536),
  NOTIFICATION_REALTIME_CONNECT_RATE_LIMIT_MAX: integerEnvSchema(1, 1000, 30),
  // 必须严格小于现有 10 秒强退上限。
  NOTIFICATION_REALTIME_SHUTDOWN_GRACE_MS: integerEnvSchema(1000, 9000, 5000),

  // --- FakaBridge (Xboard subscription provision). Optional until offers use
  // externalIntegration=faka_bridge. When any of URL/SECRET is set, both must
  // be present. Production path has NO /api/v1 prefix.
  FAKA_BRIDGE_URL: optionalUrlEnvSchema,
  FAKA_BRIDGE_STATUS_URL: optionalUrlEnvSchema,
  /** Optional; defaults to order-paid URL with /order-revoke suffix. */
  FAKA_BRIDGE_REVOKE_URL: optionalUrlEnvSchema,
  FAKA_BRIDGE_SECRET: optionalStringEnvSchema,
  FAKA_BRIDGE_TIMEOUT_MS: z.coerce.number().int().positive().default(5_000),
  FAKA_BRIDGE_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(3),
  // User-facing panel URL in delivery content (not the plugin webhook base).
  FAKA_BRIDGE_PANEL_URL: optionalUrlEnvSchema,

  // --- SPEC-CHAT-BOT-001: QQ/Telegram bot channel (AstrBot plugin). ---------
  // Optional: when unset, /api/bot/* answers 503 and the site keeps working.
  // The bot signs requests with HMAC-SHA256 instead of holding a user JWT.
  BOT_SHARED_SECRET: optionalStringEnvSchema,
  // Dedicated Telegram media bot secret (isolated from QQ BOT_SHARED_SECRET).
  TG_MEDIA_BOT_SECRET: optionalStringEnvSchema,
  // --- Media Pass (Emby + PikPak fulfillment & entitlement lifecycle) -------
  MEDIA_CORE_URL: optionalUrlEnvSchema,
  MEDIA_CORE_SECRET: optionalStringEnvSchema,
  MEDIA_CORE_KEY_ID: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/).default('v1'),
  MEDIA_CORE_TIMEOUT_MS: z.coerce.number().int().positive().default(8_000),
  MEDIA_CORE_CA_CERT_PATH: optionalStringEnvSchema,
  MEDIA_CORE_CA_CERT_B64: optionalStringEnvSchema,
  MEDIA_CORE_ALLOW_HTTP: booleanEnvSchema.default(false),
  MEDIA_SERVICE_NAMESPACE: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/).default('monexus-prod'),
  MEDIA_EMBY_PUBLIC_URL: optionalUrlEnvSchema,
  MEDIA_TG_BOT_USERNAME: optionalStringEnvSchema,
  MEDIA_BASE_QUOTA_BYTES: z.coerce.bigint().positive().default(536_870_912_000n),
  MEDIA_GRACE_DAYS: z.coerce.number().int().min(1).max(90).default(14),
  MEDIA_REMINDER_HOURS: z.coerce.number().int().min(1).max(168).default(72),
  TRAFFIC_RESET_GRANT_ENABLED: realtimeBooleanEnvSchema(),
  TRAFFIC_RESET_REQUESTS_ENABLED: realtimeBooleanEnvSchema(),
  TRAFFIC_RESET_DISPATCH_ENABLED: realtimeBooleanEnvSchema(),
  NEWYEAR_2027_WEB_RESET_ENABLED: realtimeBooleanEnvSchema(),
  NEWYEAR_2027_WEB_RESET_DISPATCH_ENABLED: realtimeBooleanEnvSchema(),
  NEWYEAR_2027_WEB_RESET_MAIL_ENABLED: realtimeBooleanEnvSchema(),
  FESTIVAL_2027_ENABLED: realtimeBooleanEnvSchema(),
  TRAFFIC_RESET_CONFIRM_SECRET: optionalStringEnvSchema,
  TRAFFIC_RESET_PREVIOUS_CONFIRM_SECRET: optionalStringEnvSchema,
  TRAFFIC_RESET_CLIENT_ID: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/).default('monexus'),
  XBOARD_ACCOUNT_QUERY_ENABLED: realtimeBooleanEnvSchema(),
  XBOARD_PAID_RESET_TARGET_V2_ENABLED: realtimeBooleanEnvSchema(),
  XBOARD_INSTANCE_ID: z.preprocess(v => v === '' ? undefined : v,
    z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/).optional()),
  /** 定时催签默认启用；插件侧另有开关，这里是服务端总闸。 */
  BOT_REMINDER_ENABLED: z.coerce.boolean().default(true),
  // SPEC-ENGAGE-001 PW-09：浏览器 Web Push。默认关闭；开启必须配齐 VAPID。
  WEB_PUSH_ENABLED: booleanEnvSchema.default(false),
  WEB_PUSH_VAPID_PUBLIC_KEY: optionalStringEnvSchema,
  WEB_PUSH_VAPID_PRIVATE_KEY: optionalStringEnvSchema,
  WEB_PUSH_SUBJECT: optionalStringEnvSchema,
  // Test-only escape hatch. Production boot refuses true.
  FAKA_BRIDGE_ALLOW_INSECURE_TARGETS: booleanEnvSchema.default(false),

  // --- SPEC-RECHARGE-PAYMENT-V1.2. Default disabled so existing production
  // boots stay valid without payment credentials.
  RECHARGE_MODE: optionalStringEnvSchema,
  RECHARGE_ACCEPT_NEW_ORDERS: booleanEnvSchema.default(false),
  ADMIN_SANDBOX_PAYMENT_ENABLED: booleanEnvSchema.default(false),
  RECHARGE_ENABLED_CURRENCIES: optionalStringEnvSchema,
  // Registered keeps historical webhook/query/refund/dispute adapters loaded.
  // Enabled only gates new quotes/attempts and must be a subset of registered.
  PAYMENT_REGISTERED_PROVIDERS: optionalStringEnvSchema,
  PAYMENT_ENABLED_PROVIDERS: optionalStringEnvSchema,
  PAYMENT_EVENT_ENCRYPTION_KEY: optionalStringEnvSchema,
  PAYMENT_WEBHOOK_PUBLIC_BASE_URL: optionalStringEnvSchema,
  STRIPE_MODE: optionalStringEnvSchema,
  STRIPE_SECRET_KEY: optionalStringEnvSchema,
  STRIPE_WEBHOOK_SECRET: optionalStringEnvSchema,
  STRIPE_API_BASE_URL: optionalUrlEnvSchema,
  PAYPAL_MODE: optionalStringEnvSchema,
  PAYPAL_CLIENT_ID: optionalStringEnvSchema,
  PAYPAL_CLIENT_SECRET: optionalStringEnvSchema,
  PAYPAL_WEBHOOK_ID: optionalStringEnvSchema,
  PAYPAL_API_BASE_URL: optionalUrlEnvSchema,
  WECHAT_PAY_MODE: optionalStringEnvSchema,
  WECHAT_PAY_MCH_ID: optionalStringEnvSchema,
  WECHAT_PAY_APIV3_KEY: optionalStringEnvSchema,
  // Wechatpay-Signature material (platform cert/public key). Not the APIv3 decrypt key.
  WECHAT_PAY_PLATFORM_PUBLIC_KEY: optionalStringEnvSchema,
  WECHAT_PAY_API_BASE_URL: optionalUrlEnvSchema,
  ALIPAY_MODE: optionalStringEnvSchema,
  ALIPAY_APP_ID: optionalStringEnvSchema,
  ALIPAY_GATEWAY_URL: optionalUrlEnvSchema,
  ALIPAY_PUBLIC_KEY: optionalStringEnvSchema,
  VMQFOX_MODE: optionalStringEnvSchema,
  VMQFOX_BASE_URL: optionalStringEnvSchema,
  VMQFOX_ACCOUNT_KEY: optionalStringEnvSchema,
  VMQFOX_MERCHANT_KEY: optionalStringEnvSchema,
  VMQFOX_MAX_AMOUNT_MINOR: optionalStringEnvSchema,
  VMQFOX_REQUEST_TIMEOUT_MS: optionalStringEnvSchema,
  VMQFOX_PROTOCOL_VERSION: optionalStringEnvSchema,

  // --- SPEC-AI-001 §15：后台首次接管前的 AI 配置；地址和模型由后台管理。
  // 超时上限 50s：nginx /api/ 读超时为 60s，需留余量。
  AI_ENABLED: booleanEnvSchema.default(false),
  AI_PRODUCT_COPILOT_ENABLED: booleanEnvSchema.default(false),
  OPENAI_API_KEY: optionalStringEnvSchema,
  AI_CREDENTIALS_ENC_KEY: optionalStringEnvSchema.refine(
    value => !value || /^[a-fA-F0-9]{64}$/.test(value),
    "AI_CREDENTIALS_ENC_KEY must be 64 hex characters",
  ),
  AI_TIMEOUT_MS: z.coerce.number().int().min(5_000).max(50_000).default(40_000),
  // add-paid-customer-service-v1 (S2): process-level hard kill-switch above DB AiRuntimeConfig.
  AI_OUTBOUND_HARD_DISABLED: booleanEnvSchema.default(false),

  // --- add-multi-cs-presence-p2: Redis multi-device CS presence timings.
  // Strict integer validation (no silent clamp); 2 * heartbeatInterval <= leaseTtl.
  CS_PRESENCE_LEASE_TTL_MS: integerEnvSchema(15_000, 300_000, 120_000),
  CS_PRESENCE_HEARTBEAT_INTERVAL_MS: integerEnvSchema(5_000, 120_000, 45_000),
  CS_PRESENCE_SWEEP_INTERVAL_MS: integerEnvSchema(5_000, 120_000, 15_000),
  CS_PRESENCE_MAX_LEASES_PER_MEMBER: integerEnvSchema(1, 32, 8),
  CS_PRESENCE_MERCHANT_SYNC_COOLDOWN_MS: integerEnvSchema(0, 60_000, 5_000),
})

const parsed = envSchema.safeParse(process.env)

if (!parsed.success) {
  console.error('[Config] Invalid environment variables')
  for (const issue of parsed.error.issues) {
    console.error(`[Config] ${issue.path.join('.')}: ${issue.message}`)
  }
  process.exit(1)
}

const env = parsed.data
if (env.CS_PRESENCE_HEARTBEAT_INTERVAL_MS * 2 > env.CS_PRESENCE_LEASE_TTL_MS) {
  console.error('[Config] CS_PRESENCE_HEARTBEAT_INTERVAL_MS * 2 must be <= CS_PRESENCE_LEASE_TTL_MS')
  process.exit(1)
}
const mfaEncryptionKey = parseMfaEncryptionKey(env.MFA_ENCRYPTION_KEY)
const historyKey = env.HISTORY_TOKEN_KEY ? Buffer.from(env.HISTORY_TOKEN_KEY, 'hex') : undefined
const historyCacheEndpoint = (value: string) => {
  const url = new URL(value)
  return url.hostname.toLowerCase() + ':' + (url.port || '6379')
}
if (env.HISTORY_MODE !== 'off' && (!historyKey ||
  hmacKeyReusesOtherSecret(historyKey, env.JWT_SECRET, mfaEncryptionKey, parseAbuseHashKey(env.ABUSE_HASH_KEY)) ||
  (env.HISTORY_MODE === 'queued' && !env.HISTORY_QUEUE_URL) ||
  (env.REDIS_ENABLED && env.HISTORY_QUEUE_URL && historyCacheEndpoint(env.HISTORY_QUEUE_URL) === historyCacheEndpoint(env.REDIS_URL)))) {
  console.error('[Config] History requires an independent 32-byte token key and a separate Redis instance when a queue is configured')
  process.exit(1)
}
const abuseHashKey = parseAbuseHashKey(env.ABUSE_HASH_KEY)
const altchaHmacKey = parseAltchaHmacKey(env.ALTCHA_HMAC_KEY)
const turnstileAllowedHostnames = parseTurnstileAllowedHostnames(env.TURNSTILE_ALLOWED_HOSTNAMES)
const turnstileSiteKey = env.TURNSTILE_SITE_KEY?.trim() || undefined
const turnstileSecretKey = env.TURNSTILE_SECRET_KEY?.trim() || undefined
const humanVerificationProvider = env.HUMAN_VERIFICATION_PROVIDER
const recommendationEventHmacKey = parseCanonicalBase64Key(env.RECOMMENDATION_EVENT_HMAC_KEY)
if (env.RECOMMENDATION_EVENT_HMAC_KEY && (!recommendationEventHmacKey ||
  hmacKeyReusesOtherSecret(recommendationEventHmacKey, env.JWT_SECRET, mfaEncryptionKey, abuseHashKey) ||
  Boolean(altchaHmacKey && recommendationEventHmacKey.equals(altchaHmacKey)))) {
  console.error('[Config] RECOMMENDATION_EVENT_HMAC_KEY must be independent canonical base64 for exactly 32 bytes')
  process.exit(1)
}


if (env.MFA_ENCRYPTION_KEY && !mfaEncryptionKey) {
  console.error('[Config] MFA_ENCRYPTION_KEY must be canonical base64 for exactly 32 bytes')
  process.exit(1)
}

if (env.ABUSE_HASH_KEY && !abuseHashKey) {
  console.error('[Config] ABUSE_HASH_KEY must be canonical base64 for exactly 32 bytes')
  process.exit(1)
}

if (env.ALTCHA_HMAC_KEY && !altchaHmacKey) {
  console.error('[Config] ALTCHA_HMAC_KEY must be canonical base64 for exactly 32 bytes')
  process.exit(1)
}

if (env.TURNSTILE_ALLOWED_HOSTNAMES && !turnstileAllowedHostnames) {
  console.error('[Config] TURNSTILE_ALLOWED_HOSTNAMES must be a comma-separated list of hostnames without schemes, paths, ports, or wildcards')
  process.exit(1)
}

if (env.NODE_ENV === 'production' && !mfaEncryptionKey) {
  console.error('[Config] MFA_ENCRYPTION_KEY is required in production and must be base64 for exactly 32 bytes')
  process.exit(1)
}

let initialAuthNetworkConfig: AuthNetworkRuntimeConfig
try {
  initialAuthNetworkConfig = loadAuthNetworkRuntimeConfig({
    jwtSecret: env.JWT_SECRET,
    mfaEncryptionKey,
    abuseHashKey,
  })
} catch (error) {
  console.error(`[Config] ${error instanceof Error ? error.message : 'Invalid auth network runtime configuration'}`)
  process.exit(1)
}

const EXPECTED_PRODUCTION_TRUST_PROXY_BY_TOPOLOGY: Record<typeof env.DEPLOY_TOPOLOGY, number> = {
  nginx: 1,
  caddy: 2,
  cloudflare_openresty_nginx: 2,
}

if (env.NODE_ENV === 'production' && env.TRUST_PROXY === 0) {
  console.error('[Config] TRUST_PROXY=0 is not allowed in production; set a hop count of 1 or 2')
  process.exit(1)
}
if (env.NODE_ENV === 'production') {
  const expectedTrustProxy = EXPECTED_PRODUCTION_TRUST_PROXY_BY_TOPOLOGY[env.DEPLOY_TOPOLOGY]
  if (env.TRUST_PROXY !== expectedTrustProxy) {
    console.error(
      `[Config] DEPLOY_TOPOLOGY=${env.DEPLOY_TOPOLOGY} requires TRUST_PROXY=${expectedTrustProxy} in production (got TRUST_PROXY=${env.TRUST_PROXY})`,
    )
    process.exit(1)
  }
}
if (env.NODE_ENV === 'production' && !env.COOKIE_SECURE) {
  console.error('[Config] COOKIE_SECURE must be true in production')
  process.exit(1)
}

// Registration and user-mail protection is a security dependency in
// production. Do not permit a deploy to silently start in "off" mode or to
// claim enforcement without the independent HMAC key, a real human-verification
// provider, and a shared required Redis service. HUMAN_VERIFICATION_PROVIDER=off
// is only a non-production/test escape hatch.
function assertHumanVerificationProviderConfig() {
  const productionOrEnforce = env.NODE_ENV === 'production' || env.ABUSE_PROTECTION_MODE === 'enforce'
  if (!productionOrEnforce) return

  if (humanVerificationProvider === 'off') {
    console.error('[Config] HUMAN_VERIFICATION_PROVIDER=off is only allowed in non-production/test when ABUSE_PROTECTION_MODE is not enforce')
    process.exit(1)
  }
  if (humanVerificationProvider === 'altcha') {
    if (!altchaHmacKey) {
      console.error('[Config] ALTCHA_HMAC_KEY is required when HUMAN_VERIFICATION_PROVIDER=altcha and must be base64 for exactly 32 bytes')
      process.exit(1)
    }
    if (hmacKeyReusesOtherSecret(altchaHmacKey, env.JWT_SECRET, mfaEncryptionKey, abuseHashKey)) {
      console.error('[Config] ALTCHA_HMAC_KEY must be independent of JWT_SECRET, MFA_ENCRYPTION_KEY, and ABUSE_HASH_KEY')
      process.exit(1)
    }
  }
  if (humanVerificationProvider === 'turnstile') {
    if (!turnstileSiteKey || !turnstileSecretKey || !turnstileAllowedHostnames?.length) {
      console.error('[Config] TURNSTILE_SITE_KEY, TURNSTILE_SECRET_KEY, and TURNSTILE_ALLOWED_HOSTNAMES are required when HUMAN_VERIFICATION_PROVIDER=turnstile')
      process.exit(1)
    }
  }
}

if (env.NODE_ENV === 'production') {
  if (env.ABUSE_PROTECTION_MODE !== 'enforce') {
    console.error('[Config] ABUSE_PROTECTION_MODE must be enforce in production')
    process.exit(1)
  }
  if (!abuseHashKey) {
    console.error('[Config] ABUSE_HASH_KEY is required in production and must be base64 for exactly 32 bytes')
    process.exit(1)
  }
  if (!env.REDIS_ENABLED || !env.REDIS_REQUIRED) {
    console.error('[Config] REDIS_ENABLED and REDIS_REQUIRED must be true when ABUSE_PROTECTION_MODE=enforce in production')
    process.exit(1)
  }
}

assertHumanVerificationProviderConfig()

// /api/metrics is mounted before the general API rate limiter so a missing
// token would otherwise make operational details publicly scrapeable. The
// deployment preflight checks this too, but startup validation keeps manual
// compose runs and environment drift from bypassing that safeguard.
if (env.NODE_ENV === 'production' && !env.METRICS_TOKEN) {
  console.error('[Config] METRICS_TOKEN is required in production')
  process.exit(1)
}

// Storage env vars are optional in dev/test (we fall back to in-memory
// storage) but in production all four core values must be present so we
// never silently lose user uploads to a process-local Map.
const hasAllStorageVars =
  !!env.STORAGE_ENDPOINT &&
  !!env.STORAGE_BUCKET &&
  !!env.STORAGE_ACCESS_KEY &&
  !!env.STORAGE_SECRET_KEY

if (env.NODE_ENV === 'production' && !hasAllStorageVars) {
  console.error(
    '[Config] STORAGE_ENDPOINT, STORAGE_BUCKET, STORAGE_ACCESS_KEY, and STORAGE_SECRET_KEY are all required in production'
  )
  process.exit(1)
}

// P5 私有交付桶守卫。同名意味着公开图片桶的 anonymous download 策略会波及
// 付费文件——任何环境都直接拒绝启动，而不是等到文件裸奔才发现。
if (env.DELIVERY_STORAGE_BUCKET && env.DELIVERY_STORAGE_BUCKET === env.STORAGE_BUCKET) {
  console.error(
    '[Config] DELIVERY_STORAGE_BUCKET must differ from STORAGE_BUCKET: the public bucket has an anonymous-download policy that would expose paid files'
  )
  process.exit(1)
}
// 生产必须显式配置私有交付桶：缺配置时的回退是**进程内存**——上传"成功"
// 的付费交付文件会在重启后蒸发。旧 .env 直接部署必须在启动时被挡下，
// 而不是静默降级（评审 P0-1）。
if (env.NODE_ENV === 'production') {
  if (!env.DELIVERY_STORAGE_BUCKET || !env.DELIVERY_STORAGE_PUBLIC_ENDPOINT) {
    console.error(
      '[Config] DELIVERY_STORAGE_BUCKET and DELIVERY_STORAGE_PUBLIC_ENDPOINT are required in production: without them delivery files fall back to in-memory storage and are lost on restart'
    )
    process.exit(1)
  }
  if (!hasAllStorageVars) {
    console.error('[Config] DELIVERY_STORAGE_BUCKET requires the STORAGE_* S3 variables in production')
    process.exit(1)
  }
  // presign URL 直接暴露给买家浏览器，http 意味着签名与文件内容明文可嗅探。
  // check-prod-env.sh 只覆盖 compose 预检，直接启动会绕过——必须在配置层
  // 强制（评审 P1）。
  if (new URL(env.DELIVERY_STORAGE_PUBLIC_ENDPOINT).protocol !== 'https:') {
    console.error(
      '[Config] DELIVERY_STORAGE_PUBLIC_ENDPOINT must use https in production: presigned download URLs are handed to buyer browsers'
    )
    process.exit(1)
  }
}

// Mailer: SMTP_HOST opts into real delivery. Without it, dev/test and
// intentionally-unconfigured environments use the console fallback.
const hasSmtp = !!env.SMTP_HOST
const smtpFrom = env.SMTP_FROM ?? env.SMTP_USER
if (env.NODE_ENV === 'production' && hasSmtp && !smtpFrom) {
  console.error(
    '[Config] SMTP_FROM or SMTP_USER is required when SMTP_HOST is set in production'
  )
  process.exit(1)
}

/**
 * Build RFC 5322 From with optional display name.
 * SMTP_FROM is validated as a bare email; name is a separate field so we never
 * break zod email parsing with `"Name" <addr>` in one env var.
 */
export function formatSmtpFromHeader(address: string, displayName: string | undefined): string {
  const name = displayName === undefined ? 'MoNexus' : displayName.trim()
  if (!name) return address
  const escaped = name.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  return `"${escaped}" <${address}>`
}

const smtpFromHeader = smtpFrom
  ? formatSmtpFromHeader(smtpFrom, env.SMTP_FROM_NAME)
  : undefined

// P7b 自动开通外呼守卫。密钥格式任何环境都校验（错格式加密即坏数据）；
// 生产必配显式密钥（商家签名密钥静态加密不允许隐式派生），逃生开关生产拒启。
if (env.WEBHOOK_SECRET_ENC_KEY && !/^[0-9a-fA-F]{64}$/.test(env.WEBHOOK_SECRET_ENC_KEY)) {
  console.error('[Config] WEBHOOK_SECRET_ENC_KEY must be 64 hex characters (32 bytes)')
  process.exit(1)
}

if (env.STORAGE_CREDENTIALS_ENC_KEY && !/^[0-9a-fA-F]{64}$/.test(env.STORAGE_CREDENTIALS_ENC_KEY)) {
  console.error('[Config] STORAGE_CREDENTIALS_ENC_KEY must be 64 hex characters (32 bytes)')
  process.exit(1)
}
if (
  env.STORAGE_CREDENTIALS_ENC_KEY_PREVIOUS
  && !/^[0-9a-fA-F]{64}$/.test(env.STORAGE_CREDENTIALS_ENC_KEY_PREVIOUS)
) {
  console.error('[Config] STORAGE_CREDENTIALS_ENC_KEY_PREVIOUS must be 64 hex characters (32 bytes)')
  process.exit(1)
}
if (env.STORAGE_CREDENTIALS_ENC_KEY_PREVIOUS && !env.STORAGE_CREDENTIALS_ENC_KEY_PREVIOUS_VERSION) {
  console.error('[Config] STORAGE_CREDENTIALS_ENC_KEY_PREVIOUS_VERSION is required when PREVIOUS key is set')
  process.exit(1)
}
if (env.NODE_ENV === 'production') {
  if (!env.WEBHOOK_SECRET_ENC_KEY) {
    console.error('[Config] WEBHOOK_SECRET_ENC_KEY is required in production (merchant webhook secrets are encrypted at rest)')
    process.exit(1)
  }
  if (env.AUTO_PROVISION_ALLOW_INSECURE_TARGETS) {
    console.error('[Config] AUTO_PROVISION_ALLOW_INSECURE_TARGETS must not be enabled in production: it disables the SSRF protections on merchant webhook calls')
    process.exit(1)
  }
}

// SPEC-LEGAL-001 守卫：enforce 但页面总开关未开是配置矛盾（会出现"必须同意
// 但用户根本读不到协议"的死锁），任何环境拒启；生产开启页面必须 enforce
// （公开页面却不采集同意 = 合规姿态形同虚设）；FIXTURE_PATH 是测试逃生，
// 生产拒启（同 AUTO_PROVISION_ALLOW_INSECURE_TARGETS 模式）。
if (env.LEGAL_PAGES_ENFORCEMENT === 'enforce' && !env.LEGAL_PAGES_ENABLED) {
  console.error('[Config] LEGAL_PAGES_ENFORCEMENT=enforce requires LEGAL_PAGES_ENABLED=true')
  process.exit(1)
}
if (env.NODE_ENV === 'production') {
  if (env.LEGAL_PAGES_ENABLED && env.LEGAL_PAGES_ENFORCEMENT !== 'enforce') {
    console.error('[Config] LEGAL_PAGES_ENFORCEMENT must be enforce in production when LEGAL_PAGES_ENABLED=true')
    process.exit(1)
  }
  if (env.LEGAL_PAGES_FIXTURE_PATH) {
    console.error('[Config] LEGAL_PAGES_FIXTURE_PATH must not be set in production: it overrides the built-in legal documents with test fixtures')
    process.exit(1)
  }
}

// SPEC-VALUE-POLICY-P1-001 / D-02: the production deploy environment cannot
// enable shadow or enforce. Staging keeps NODE_ENV=production so the other
// runtime security checks stay on, and opts into shadow/enforce only via
// MONEXUS_DEPLOY_ENV=staging. Unset deploy env defaults to production.
if (
  env.NODE_ENV === 'production'
  && env.MONEXUS_DEPLOY_ENV === 'production'
  && env.POINT_VALUE_POLICY_MODE !== 'off'
) {
  console.error('[Config] POINT_VALUE_POLICY_MODE must be off when MONEXUS_DEPLOY_ENV=production until D-02 is approved')
  process.exit(1)
}

// Realtime listener readiness is deployment-owned. Notification admission is
// checked against SystemConfig at runtime, so the env bootstrap may be off.

// SPEC-ENGAGE-001 PW-09：开启 Web Push 必须配齐 VAPID 密钥与联系方式。
if (env.WEB_PUSH_ENABLED && (!env.WEB_PUSH_VAPID_PUBLIC_KEY || !env.WEB_PUSH_VAPID_PRIVATE_KEY
  || !/^(mailto:|https:\/\/)/.test(env.WEB_PUSH_SUBJECT ?? ''))) {
  console.error('[Config] WEB_PUSH_ENABLED=true requires WEB_PUSH_VAPID_PUBLIC_KEY, WEB_PUSH_VAPID_PRIVATE_KEY and WEB_PUSH_SUBJECT (mailto: or https://)')
  process.exit(1)
}

// AI_* and OPENAI_API_KEY only bootstrap an absent database row. A stale
// bootstrap must not prevent booting an installation managed from the admin UI.
// Missing bootstrap credentials disable AI at runtime, not the whole server.

// FakaBridge: URL and SECRET are all-or-nothing. Status URL is optional.
const fakaUrl = env.FAKA_BRIDGE_URL
const fakaSecret = env.FAKA_BRIDGE_SECRET
const mediaCoreUrl = env.MEDIA_CORE_URL
const mediaCoreSecret = env.MEDIA_CORE_SECRET
if ((mediaCoreUrl && !mediaCoreSecret) || (!mediaCoreUrl && mediaCoreSecret)) {
  console.error('[Config] MEDIA_CORE_URL and MEDIA_CORE_SECRET must both be set or both be unset')
  process.exit(1)
}
const mediaPassEnabled = Boolean(mediaCoreUrl && mediaCoreSecret)
if (env.NODE_ENV === 'production' && env.MEDIA_CORE_ALLOW_HTTP) {
  console.error('[Config] MEDIA_CORE_ALLOW_HTTP must not be enabled in production: Emby passwords and internal RPCs require TLS')
  process.exit(1)
}
if (mediaPassEnabled && env.NODE_ENV === 'production' && !mediaCoreUrl!.startsWith('https://')) {
  console.error('[Config] MEDIA_CORE_URL must use https:// in production')
  process.exit(1)
}
if (env.TG_MEDIA_BOT_SECRET && env.NODE_ENV === 'production' && !env.REDIS_ENABLED) {
  console.error('[Config] TG_MEDIA_BOT_SECRET requires REDIS_ENABLED=true in production for shared nonce replay protection')
  process.exit(1)
}
const distinctMediaSecrets = [
  ['BOT_SHARED_SECRET', env.BOT_SHARED_SECRET],
  ['TG_MEDIA_BOT_SECRET', env.TG_MEDIA_BOT_SECRET],
  ['MEDIA_CORE_SECRET', mediaCoreSecret],
].filter((pair): pair is [string, string] => Boolean(pair[1]))
for (let i = 0; i < distinctMediaSecrets.length; i += 1) {
  if (env.NODE_ENV === 'production' && distinctMediaSecrets[i][1].length < 32) {
    console.error(`[Config] ${distinctMediaSecrets[i][0]} must be at least 32 characters in production`)
    process.exit(1)
  }
  for (let j = i + 1; j < distinctMediaSecrets.length; j += 1) {
    if (distinctMediaSecrets[i][1] === distinctMediaSecrets[j][1]) {
      console.error(`[Config] ${distinctMediaSecrets[i][0]} and ${distinctMediaSecrets[j][0]} must not reuse the same secret`)
      process.exit(1)
    }
  }
}
if (env.XBOARD_PAID_RESET_TARGET_V2_ENABLED && (!env.XBOARD_INSTANCE_ID || !fakaUrl || !fakaSecret)) {
  console.error('[Config] paid reset checkout requires stable instance and bridge credentials')
  process.exit(1)
}
if (env.XBOARD_ACCOUNT_QUERY_ENABLED && (!env.XBOARD_INSTANCE_ID || !fakaUrl || !fakaSecret || !env.BOT_SHARED_SECRET || !env.REDIS_ENABLED)) {
  console.error('[Config] XBOARD_ACCOUNT_QUERY_ENABLED requires XBOARD_INSTANCE_ID, bridge URL/secret, BOT_SHARED_SECRET and Redis')
  process.exit(1)
}
if (env.TRAFFIC_RESET_REQUESTS_ENABLED && (!env.XBOARD_ACCOUNT_QUERY_ENABLED || !env.TRAFFIC_RESET_CONFIRM_SECRET || env.TRAFFIC_RESET_CONFIRM_SECRET.length < 32)) {
  console.error('[Config] reset requests require Xboard queries and a dedicated confirmation secret of at least 32 characters')
  process.exit(1)
}
if ((env.TRAFFIC_RESET_DISPATCH_ENABLED || env.TRAFFIC_RESET_GRANT_ENABLED) && (!env.XBOARD_INSTANCE_ID || !fakaUrl || !fakaSecret)) {
  console.error('[Config] reset grants/dispatch require stable instance and bridge credentials')
  process.exit(1)
}
if (env.NEWYEAR_2027_WEB_RESET_ENABLED && (!env.XBOARD_INSTANCE_ID || !fakaUrl || !fakaSecret || !env.TRAFFIC_RESET_CONFIRM_SECRET || env.TRAFFIC_RESET_CONFIRM_SECRET.length < 32)) {
  console.error('[Config] NEWYEAR_2027_WEB_RESET_ENABLED requires stable instance, bridge credentials, and TRAFFIC_RESET_CONFIRM_SECRET (>= 32 chars)')
  process.exit(1)
}
if (env.NEWYEAR_2027_WEB_RESET_DISPATCH_ENABLED && (!env.XBOARD_INSTANCE_ID || !fakaUrl || !fakaSecret)) {
  console.error('[Config] NEWYEAR_2027_WEB_RESET_DISPATCH_ENABLED requires stable instance and bridge credentials')
  process.exit(1)
}
const fakaPartial = Boolean(fakaUrl) !== Boolean(fakaSecret)
if (fakaPartial) {
  console.error(
    '[Config] FAKA_BRIDGE_URL and FAKA_BRIDGE_SECRET must both be set or both be unset'
  )
  process.exit(1)
}
const rechargeModeParsed = parseRechargeMode(env.RECHARGE_MODE)
if (isParseFailure(rechargeModeParsed)) {
  console.error(`[Config] ${rechargeModeParsed.error}`)
  process.exit(1)
}
const registeredProvidersParsed = parseProviderList(env.PAYMENT_REGISTERED_PROVIDERS)
if (isParseFailure(registeredProvidersParsed)) {
  console.error(`[Config] PAYMENT_REGISTERED_PROVIDERS: ${registeredProvidersParsed.error}`)
  process.exit(1)
}
const enabledProvidersParsed = parseProviderList(env.PAYMENT_ENABLED_PROVIDERS)
if (isParseFailure(enabledProvidersParsed)) {
  console.error(`[Config] PAYMENT_ENABLED_PROVIDERS: ${enabledProvidersParsed.error}`)
  process.exit(1)
}
const enabledCurrenciesParsed = parseEnabledCurrencies(env.RECHARGE_ENABLED_CURRENCIES)
if (isParseFailure(enabledCurrenciesParsed)) {
  console.error(`[Config] ${enabledCurrenciesParsed.error}`)
  process.exit(1)
}

function optionalProviderMode(raw: string | undefined, allowed: readonly ProviderMode[], label: string): ProviderMode | undefined {
  if (!raw) return undefined
  if (!(allowed as readonly string[]).includes(raw)) {
    console.error(`[Config] ${label} must be ${allowed.join(' or ')}`)
    process.exit(1)
  }
  return raw as ProviderMode
}

const stripeMode = optionalProviderMode(env.STRIPE_MODE, ['test', 'live'], 'STRIPE_MODE')
const paypalMode = optionalProviderMode(env.PAYPAL_MODE, ['sandbox', 'live'], 'PAYPAL_MODE')
const wechatPayMode = optionalProviderMode(env.WECHAT_PAY_MODE, ['disabled', 'live'], 'WECHAT_PAY_MODE')
const alipayMode = optionalProviderMode(env.ALIPAY_MODE, ['sandbox', 'live'], 'ALIPAY_MODE')
const vmqfoxMode = optionalProviderMode(env.VMQFOX_MODE, ['disabled', 'live'], 'VMQFOX_MODE')
if (env.VMQFOX_PROTOCOL_VERSION && env.VMQFOX_PROTOCOL_VERSION !== '2') {
  console.error('[Config] VMQFOX_PROTOCOL_VERSION must be 2')
  process.exit(1)
}

const rechargeMode: RechargeMode = rechargeModeParsed
const registeredProviders: PaymentProviderName[] = registeredProvidersParsed
const enabledProviders: PaymentProviderName[] = enabledProvidersParsed
const enabledCurrencies: RechargeCurrency[] = enabledCurrenciesParsed
const productionDeploy = isProductionDeploy(env.NODE_ENV, env.MONEXUS_DEPLOY_ENV)

const paymentEventEncryptionKey = parseCanonicalBase64Key(env.PAYMENT_EVENT_ENCRYPTION_KEY)
if (env.PAYMENT_EVENT_ENCRYPTION_KEY && !paymentEventEncryptionKey) {
  console.error('[Config] PAYMENT_EVENT_ENCRYPTION_KEY must be canonical base64 for exactly 32 bytes')
  process.exit(1)
}

const rechargeGate = evaluateRechargeConfigGates({
  nodeEnv: env.NODE_ENV,
  deployEnv: env.MONEXUS_DEPLOY_ENV,
  rechargeMode,
  acceptNewOrders: env.RECHARGE_ACCEPT_NEW_ORDERS,
  enabledCurrencies,
  registeredProviders,
  enabledProviders,
  webhookPublicBaseUrl: env.PAYMENT_WEBHOOK_PUBLIC_BASE_URL,
  hasEventEncryptionKey: Boolean(paymentEventEncryptionKey),
  adminSandboxEnabled: env.ADMIN_SANDBOX_PAYMENT_ENABLED,
  stripe: {
    mode: stripeMode,
    secretOrKey: env.STRIPE_SECRET_KEY,
    webhookSecret: env.STRIPE_WEBHOOK_SECRET,
    apiBaseUrl: env.STRIPE_API_BASE_URL,
  },
  paypal: {
    mode: paypalMode,
    secretOrKey: env.PAYPAL_CLIENT_SECRET,
    webhookSecret: env.PAYPAL_WEBHOOK_ID,
    apiBaseUrl: env.PAYPAL_API_BASE_URL,
  },
  wechatPay: {
    mode: wechatPayMode,
    secretOrKey: env.WECHAT_PAY_APIV3_KEY,
    webhookSecret: env.WECHAT_PAY_PLATFORM_PUBLIC_KEY,
    apiBaseUrl: env.WECHAT_PAY_API_BASE_URL,
  },
  alipay: {
    mode: alipayMode,
    secretOrKey: env.ALIPAY_APP_ID,
    webhookSecret: env.ALIPAY_PUBLIC_KEY,
    apiBaseUrl: env.ALIPAY_GATEWAY_URL,
  },
  vmqfox: {
    mode: vmqfoxMode,
    secretOrKey: env.VMQFOX_MERCHANT_KEY,
    webhookSecret: env.VMQFOX_MERCHANT_KEY,
    apiBaseUrl: env.VMQFOX_BASE_URL,
  },
})
if (!rechargeGate.ok) {
  console.error(`[Config] ${rechargeGate.message}`)
  process.exit(1)
}

if (env.NODE_ENV === 'production' && env.FAKA_BRIDGE_ALLOW_INSECURE_TARGETS) {
  console.error(
    '[Config] FAKA_BRIDGE_ALLOW_INSECURE_TARGETS must be false in production'
  )
  process.exit(1)
}
if (env.NODE_ENV === 'production') {
  for (const [label, raw] of [
    ['FAKA_BRIDGE_URL', fakaUrl],
    ['FAKA_BRIDGE_STATUS_URL', env.FAKA_BRIDGE_STATUS_URL],
    ['FAKA_BRIDGE_REVOKE_URL', env.FAKA_BRIDGE_REVOKE_URL],
  ] as const) {
    if (!raw) continue
    try {
      const u = new URL(raw)
      if (u.protocol !== 'https:') {
        console.error(`[Config] ${label} must use https in production`)
        process.exit(1)
      }
    } catch {
      console.error(`[Config] ${label} is not a valid URL`)
      process.exit(1)
    }
  }
}

const fakaBridgeEnabled = Boolean(fakaUrl && fakaSecret)

/**
 * HTTPS origin only: no path, query, hash, or userinfo.
 * Used for SHORTLINK_API_BASE_URL / SHORTLINK_PUBLIC_ORIGIN.
 */
function parseHttpsOriginEnv(raw: string | undefined, label: string): string | undefined {
  if (!raw) return undefined
  try {
    const parsed = new URL(raw)
    if (
      parsed.protocol !== 'https:'
      || parsed.username
      || parsed.password
      || parsed.search
      || parsed.hash
      || (parsed.pathname !== '/' && parsed.pathname !== '')
    ) {
      console.error(`[Config] ${label} must be an https origin without path, query, hash, or userinfo`)
      process.exit(1)
    }
    return parsed.origin
  } catch {
    console.error(`[Config] ${label} is not a valid URL`)
    process.exit(1)
  }
}

const shortlinkApiBaseUrl = parseHttpsOriginEnv(env.SHORTLINK_API_BASE_URL, 'SHORTLINK_API_BASE_URL')
const shortlinkPublicOrigin = parseHttpsOriginEnv(env.SHORTLINK_PUBLIC_ORIGIN, 'SHORTLINK_PUBLIC_ORIGIN')
const shortlinkUsername = env.SHORTLINK_USERNAME
const shortlinkPassword = env.SHORTLINK_PASSWORD
const shortlinkGroupId = env.SHORTLINK_GROUP_ID
const shortlinkAny = Boolean(
  shortlinkApiBaseUrl || shortlinkPublicOrigin || shortlinkUsername || shortlinkPassword || shortlinkGroupId,
)
const shortlinkEnabled = Boolean(
  shortlinkApiBaseUrl && shortlinkPublicOrigin && shortlinkUsername && shortlinkPassword && shortlinkGroupId,
)
if (shortlinkAny && !shortlinkEnabled) {
  console.error(
    '[Config] SHORTLINK_API_BASE_URL, SHORTLINK_PUBLIC_ORIGIN, SHORTLINK_USERNAME, SHORTLINK_PASSWORD, and SHORTLINK_GROUP_ID must all be set or all be unset',
  )
  process.exit(1)
}

export const config = {
  nodeEnv: env.NODE_ENV,
  isProduction: env.NODE_ENV === 'production',
  port: env.PORT,
  databaseUrl: env.DATABASE_URL,
  jwtSecret: env.JWT_SECRET,
  frontendOrigin: env.FRONTEND_ORIGIN,
  cookieSecure: env.COOKIE_SECURE,
  mfaEncryptionKey,
  recommendationEventHmacKey,
  userStatusCacheTtlSec: env.USER_STATUS_CACHE_TTL_SEC,
  apiRateLimitMax: env.API_RATE_LIMIT_MAX,
  trustProxy: env.TRUST_PROXY,
  deployTopology: env.DEPLOY_TOPOLOGY,
  processRole: env.PROCESS_ROLE,
  jwtExpiresIn: '15m' as const,
  refreshTokenMaxAgeMs: 7 * 24 * 60 * 60 * 1000,
  checkinReward: 50,
  registerReward: 500,
  inviteReward: 200,
  storage: hasAllStorageVars
    ? {
        kind: 's3' as const,
        endpoint: env.STORAGE_ENDPOINT!,
        region: env.STORAGE_REGION ?? 'us-east-1',
        bucket: env.STORAGE_BUCKET!,
        accessKey: env.STORAGE_ACCESS_KEY!,
        secretKey: env.STORAGE_SECRET_KEY!,
        publicUrlBase: env.STORAGE_PUBLIC_URL_BASE,
        forcePathStyle: env.STORAGE_FORCE_PATH_STYLE,
      }
    : ({ kind: 'memory' as const }),
  deliveryStorage: hasAllStorageVars && env.DELIVERY_STORAGE_BUCKET
    ? {
        kind: 's3' as const,
        endpoint: env.STORAGE_ENDPOINT!,
        region: env.STORAGE_REGION ?? 'us-east-1',
        bucket: env.DELIVERY_STORAGE_BUCKET,
        accessKey: env.STORAGE_ACCESS_KEY!,
        secretKey: env.STORAGE_SECRET_KEY!,
        // 浏览器可达域名；缺省回落内网 endpoint（仅本机直连 MinIO 的场景可用）。
        publicEndpoint: env.DELIVERY_STORAGE_PUBLIC_ENDPOINT ?? env.STORAGE_ENDPOINT!,
        forcePathStyle: env.STORAGE_FORCE_PATH_STYLE,
      }
    : ({ kind: 'memory' as const }),
  // SPEC-STORAGE-001
  storageUiConfigEnabled: env.STORAGE_UI_CONFIG_ENABLED,
  storageConfigSource: env.STORAGE_CONFIG_SOURCE,
  storageCredentialsEncKey: env.STORAGE_CREDENTIALS_ENC_KEY ?? null,
  storageCredentialsEncKeyVersion: env.STORAGE_CREDENTIALS_ENC_KEY_VERSION,
  storageCredentialsEncKeyPrevious: env.STORAGE_CREDENTIALS_ENC_KEY_PREVIOUS ?? null,
  storageCredentialsEncKeyPreviousVersion: env.STORAGE_CREDENTIALS_ENC_KEY_PREVIOUS_VERSION ?? null,
  storageEndpointAllowlist: (env.STORAGE_ENDPOINT_ALLOWLIST ?? '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean),
  mailCredentialsEncKey: env.MAIL_CREDENTIALS_ENC_KEY ?? null,
  integrationCredentialsEncKey: env.INTEGRATION_CREDENTIALS_ENC_KEY ?? null,
  integrationCredentialsEncKeyPrevious: env.INTEGRATION_CREDENTIALS_ENC_KEY_PREVIOUS ?? null,
  mailCredentialsEncKeyPrevious: env.MAIL_CREDENTIALS_ENC_KEY_PREVIOUS ?? null,
  smtpFromName: env.SMTP_FROM_NAME === undefined ? 'MoNexus' : env.SMTP_FROM_NAME.trim(),
  mailer: hasSmtp
    ? {
        kind: 'smtp' as const,
        host: env.SMTP_HOST!,
        port: env.SMTP_PORT,
        secure: env.SMTP_SECURE,
        user: env.SMTP_USER,
        pass: env.SMTP_PASS,
        // 实际生效 From 头：含显示名 + 地址（SMTP_FROM ?? SMTP_USER）。
        // 驱动真实投递；Boolean(from) 仍可用于 deliveryReady。
        from: smtpFromHeader,
        // 可展示发件地址：仅显式 SMTP_FROM 邮箱本体，不回显显示名/SMTP_USER。
        displayFrom: env.SMTP_FROM,
      }
    : ({ kind: 'console' as const }),
  abuseProtectionMode: env.ABUSE_PROTECTION_MODE,
  abuseHashKey,
  humanVerificationProvider,
  altcha: {
    hmacKey: altchaHmacKey,
    maxNumber: env.ALTCHA_MAX_NUMBER,
    challengeTtlSec: env.ALTCHA_CHALLENGE_TTL_SEC,
    solveTimeoutMs: env.ALTCHA_SOLVE_TIMEOUT_MS,
  },
  turnstile: {
    siteKey: turnstileSiteKey,
    secretKey: turnstileSecretKey,
    allowedHostnames: turnstileAllowedHostnames ?? [],
  },
  appBaseUrl: env.APP_BASE_URL ?? env.FRONTEND_ORIGIN,
  shortlink: shortlinkEnabled
    ? {
        enabled: true as const,
        apiBaseUrl: shortlinkApiBaseUrl!,
        publicOrigin: shortlinkPublicOrigin!,
        username: shortlinkUsername!,
        password: shortlinkPassword!,
        groupId: shortlinkGroupId!,
      }
    : {
        enabled: false as const,
        apiBaseUrl: undefined,
        publicOrigin: undefined,
        username: undefined,
        password: undefined,
        groupId: undefined,
      },
  sentryDsn: env.SENTRY_DSN,
  logLevel: env.LOG_LEVEL,
  metricsToken: env.METRICS_TOKEN,
  redisEnabled: env.REDIS_ENABLED,
  redisUrl: env.REDIS_URL,
  redisPassword: env.REDIS_PASSWORD,
  redisTls: env.REDIS_TLS,
  redisRequired: env.REDIS_REQUIRED,
  redisConnectTimeoutMs: env.REDIS_CONNECT_TIMEOUT_MS,
  redisCommandTimeoutMs: env.REDIS_COMMAND_TIMEOUT_MS,
  redisCircuitErrorThreshold: env.REDIS_CIRCUIT_ERROR_THRESHOLD,
  redisCircuitOpenMs: env.REDIS_CIRCUIT_OPEN_MS,
  cacheKeyPrefix: env.CACHE_KEY_PREFIX,
  cacheProductList: env.CACHE_PRODUCT_LIST,
  cacheProductDetail: env.CACHE_PRODUCT_DETAIL,
  cacheProductReviews: env.CACHE_PRODUCT_REVIEWS,
  cacheCategoryRegistry: env.CACHE_CATEGORY_REGISTRY,
  cacheProductListVersionCoalesceMs: env.CACHE_PRODUCT_LIST_VERSION_COALESCE_MS,
  cacheMaxValueBytes: env.CACHE_MAX_VALUE_BYTES,
  browsingHistory: {
    mode: env.HISTORY_MODE,
    tokenKey: env.HISTORY_TOKEN_KEY,
    queueUrl: env.HISTORY_QUEUE_URL,
    queuePrefix: env.HISTORY_QUEUE_PREFIX,
    queueMaxEntries: env.HISTORY_QUEUE_MAX_ENTRIES,
  },
  portableBackupWorkDir: env.PORTABLE_BACKUP_WORK_DIR,
  portableBackupMaxBytes: env.PORTABLE_BACKUP_MAX_BYTES,
  portableRestoreBootstrapToken: env.PORTABLE_RESTORE_BOOTSTRAP_TOKEN,
  passwordResetTokenMaxAgeMs: 30 * 60 * 1000, // 30 min
  pendingRegistrationTokenMaxAgeMs: 30 * 60 * 1000, // 30 min
  emailVerificationTokenMaxAgeMs: 24 * 60 * 60 * 1000, // 24h
  // P7b 自动开通：null = 未显式配置（dev/test 由 JWT_SECRET 派生）。
  webhookSecretEncKey: env.WEBHOOK_SECRET_ENC_KEY ?? null,
  autoProvisionAllowInsecureTargets: env.AUTO_PROVISION_ALLOW_INSECURE_TARGETS,
  pointValuePolicyMode: env.POINT_VALUE_POLICY_MODE,
  monexusDeployEnv: env.MONEXUS_DEPLOY_ENV,
  isProductionDeploy: productionDeploy,
  recharge: {
    mode: rechargeMode,
    acceptNewOrders: env.RECHARGE_ACCEPT_NEW_ORDERS,
    adminSandboxEnabled: env.ADMIN_SANDBOX_PAYMENT_ENABLED,
    enabledCurrencies,
    registeredProviders,
    enabledProviders,
    webhookPublicBaseUrl: env.PAYMENT_WEBHOOK_PUBLIC_BASE_URL,
    eventEncryptionKey: paymentEventEncryptionKey ?? null,
  },
  legalPages: {
    enabled: env.LEGAL_PAGES_ENABLED,
    enforcement: env.LEGAL_PAGES_ENFORCEMENT,
    fixturePath: env.LEGAL_PAGES_FIXTURE_PATH,
  },
  merchantWorkbenchEnabled: env.MERCHANT_WORKBENCH_ENABLED,
  notification: {
    enabled: env.NOTIFICATION_ENABLED,
    emailEnabled: env.NOTIFICATION_EMAIL_ENABLED,
    expiryDays: env.NOTIFICATION_EXPIRY_DAYS,
  },
  ai: {
    enabled: env.AI_ENABLED,
    productCopilotEnabled: env.AI_PRODUCT_COPILOT_ENABLED,
    openaiApiKey: env.OPENAI_API_KEY,
    credentialsEncKey: env.AI_CREDENTIALS_ENC_KEY ?? null,
    timeoutMs: env.AI_TIMEOUT_MS,
    outboundHardDisabled: env.AI_OUTBOUND_HARD_DISABLED,
  },
  notificationRealtime: {
    enabled: env.NOTIFICATION_REALTIME_ENABLED,
    heartbeatMs: env.NOTIFICATION_REALTIME_HEARTBEAT_MS,
    maxConnectionsPerUser: env.NOTIFICATION_REALTIME_MAX_CONNECTIONS_PER_USER,
    maxConnectionsPerIp: env.NOTIFICATION_REALTIME_MAX_CONNECTIONS_PER_IP,
    maxConnections: env.NOTIFICATION_REALTIME_MAX_CONNECTIONS,
    maxBufferBytes: env.NOTIFICATION_REALTIME_MAX_BUFFER_BYTES,
    connectRateLimitMax: env.NOTIFICATION_REALTIME_CONNECT_RATE_LIMIT_MAX,
    shutdownGraceMs: env.NOTIFICATION_REALTIME_SHUTDOWN_GRACE_MS,
  },
  csPresence: {
    leaseTtlMs: env.CS_PRESENCE_LEASE_TTL_MS,
    heartbeatIntervalMs: env.CS_PRESENCE_HEARTBEAT_INTERVAL_MS,
    sweepIntervalMs: env.CS_PRESENCE_SWEEP_INTERVAL_MS,
    maxLeasesPerMember: env.CS_PRESENCE_MAX_LEASES_PER_MEMBER,
    merchantSyncCooldownMs: env.CS_PRESENCE_MERCHANT_SYNC_COOLDOWN_MS,
  },
  // SPEC-CHAT-BOT-001: undefined secret ⇒ bot channel disabled (503).
  trafficReset: { grantsEnabled: env.TRAFFIC_RESET_GRANT_ENABLED, requestsEnabled: env.TRAFFIC_RESET_REQUESTS_ENABLED,
    dispatchEnabled: env.TRAFFIC_RESET_DISPATCH_ENABLED, confirmSecret: env.TRAFFIC_RESET_CONFIRM_SECRET,
    previousConfirmSecret: env.TRAFFIC_RESET_PREVIOUS_CONFIRM_SECRET, clientId: env.TRAFFIC_RESET_CLIENT_ID,
    newyear2027WebEnabled: env.NEWYEAR_2027_WEB_RESET_ENABLED,
    newyear2027DispatchEnabled: env.NEWYEAR_2027_WEB_RESET_DISPATCH_ENABLED,
    newyear2027MailEnabled: env.NEWYEAR_2027_WEB_RESET_MAIL_ENABLED },
  festival2027: { enabled: env.FESTIVAL_2027_ENABLED },
  xboardAccounts: { enabled: env.XBOARD_ACCOUNT_QUERY_ENABLED, instanceId: env.XBOARD_INSTANCE_ID,
    paidResetEnabled: env.XBOARD_PAID_RESET_TARGET_V2_ENABLED },
  webPush: env.WEB_PUSH_ENABLED
    ? {
        enabled: true as const,
        publicKey: env.WEB_PUSH_VAPID_PUBLIC_KEY!,
        privateKey: env.WEB_PUSH_VAPID_PRIVATE_KEY!,
        subject: env.WEB_PUSH_SUBJECT!,
      }
    : ({ enabled: false as const }),
  chatBot: env.BOT_SHARED_SECRET
    ? {
        enabled: true as const,
        secret: env.BOT_SHARED_SECRET,
        reminderEnabled: env.BOT_REMINDER_ENABLED,
      }
    : ({ enabled: false as const, reminderEnabled: false } as const),
  tgMediaBot: env.TG_MEDIA_BOT_SECRET
    ? {
        enabled: true as const,
        secret: env.TG_MEDIA_BOT_SECRET,
        botUsername: env.MEDIA_TG_BOT_USERNAME ?? 'moyuan_media_bot',
      }
    : ({ enabled: false as const, secret: undefined, botUsername: env.MEDIA_TG_BOT_USERNAME ?? 'moyuan_media_bot' } as const),
  mediaPass: mediaPassEnabled
    ? {
        enabled: true as const,
        coreUrl: mediaCoreUrl!.replace(/\/+$/, ''),
        coreSecret: mediaCoreSecret!,
        coreKeyId: env.MEDIA_CORE_KEY_ID,
        timeoutMs: env.MEDIA_CORE_TIMEOUT_MS,
        caCertPath: env.MEDIA_CORE_CA_CERT_PATH,
        caCertB64: env.MEDIA_CORE_CA_CERT_B64,
        allowHttp: env.MEDIA_CORE_ALLOW_HTTP,
        namespace: env.MEDIA_SERVICE_NAMESPACE,
        embyPublicUrl: env.MEDIA_EMBY_PUBLIC_URL ?? 'https://sg-emby.moyuan1.dpdns.org',
        tgBotUsername: env.MEDIA_TG_BOT_USERNAME ?? 'moyuan_media_bot',
        baseQuotaBytes: env.MEDIA_BASE_QUOTA_BYTES,
        graceDays: env.MEDIA_GRACE_DAYS,
        reminderHours: env.MEDIA_REMINDER_HOURS,
      }
    : {
        enabled: false as const,
        coreUrl: undefined,
        coreSecret: undefined,
        coreKeyId: env.MEDIA_CORE_KEY_ID,
        timeoutMs: env.MEDIA_CORE_TIMEOUT_MS,
        caCertPath: env.MEDIA_CORE_CA_CERT_PATH,
        caCertB64: env.MEDIA_CORE_CA_CERT_B64,
        allowHttp: env.MEDIA_CORE_ALLOW_HTTP,
        namespace: env.MEDIA_SERVICE_NAMESPACE,
        embyPublicUrl: env.MEDIA_EMBY_PUBLIC_URL ?? 'https://sg-emby.moyuan1.dpdns.org',
        tgBotUsername: env.MEDIA_TG_BOT_USERNAME ?? 'moyuan_media_bot',
        baseQuotaBytes: env.MEDIA_BASE_QUOTA_BYTES,
        graceDays: env.MEDIA_GRACE_DAYS,
        reminderHours: env.MEDIA_REMINDER_HOURS,
      },
  authNetwork: initialAuthNetworkConfig,
  fakaBridge: fakaBridgeEnabled
    ? {
        enabled: true as const,
        url: fakaUrl!,
        statusUrl: env.FAKA_BRIDGE_STATUS_URL,
        revokeUrl: env.FAKA_BRIDGE_REVOKE_URL,
        secret: fakaSecret!,
        timeoutMs: env.FAKA_BRIDGE_TIMEOUT_MS,
        maxAttempts: env.FAKA_BRIDGE_MAX_ATTEMPTS,
        allowInsecureTargets: env.FAKA_BRIDGE_ALLOW_INSECURE_TARGETS,
        panelUrl: env.FAKA_BRIDGE_PANEL_URL ?? 'https://v.uuwu.de',
      }
    : {
        enabled: false as const,
        url: undefined,
        statusUrl: undefined,
        revokeUrl: undefined,
        secret: undefined,
        timeoutMs: env.FAKA_BRIDGE_TIMEOUT_MS,
        maxAttempts: env.FAKA_BRIDGE_MAX_ATTEMPTS,
        allowInsecureTargets: env.FAKA_BRIDGE_ALLOW_INSECURE_TARGETS,
        panelUrl: env.FAKA_BRIDGE_PANEL_URL ?? 'https://v.uuwu.de',
      },
}

/**
 * Test-only runtime override for `config.authNetwork` so automated tests never
 * rely on host `/run/secrets/` files. Refuses execution outside NODE_ENV=test.
 */
export function setAuthNetworkRuntimeConfigForTests(next: AuthNetworkRuntimeConfig): void {
  if (config.nodeEnv !== 'test') {
    throw new Error('setAuthNetworkRuntimeConfigForTests is only permitted when NODE_ENV=test')
  }
  config.authNetwork = next
}

export function resetAuthNetworkRuntimeConfigForTests(): void {
  if (config.nodeEnv !== 'test') {
    throw new Error('resetAuthNetworkRuntimeConfigForTests is only permitted when NODE_ENV=test')
  }
  config.authNetwork = initialAuthNetworkConfig
}
