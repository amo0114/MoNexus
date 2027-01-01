import { createHash } from 'node:crypto'

export const GIB_BYTES = 1024n * 1024n * 1024n
export const DAY_MS = 24 * 60 * 60 * 1000
export const MEDIA_PASS_PROVIDER_ID = 'media_pass'

export type MediaSkuSpec =
  | {
      sku: string
      kind: 'pass_days'
      durationDays: number
      quotaBytes: bigint
      label: string
    }
  | {
      sku: string
      kind: 'quota'
      durationDays: number
      quotaBytes: bigint
      label: string
    }

const SKU_CATALOG: Record<string, MediaSkuSpec> = {
  media_pass_30d: {
    sku: 'media_pass_30d',
    kind: 'pass_days',
    durationDays: 30,
    quotaBytes: 0n,
    label: '媒体通行证 30 天（含 500 GB 基础空间）',
  },
  media_pass_90d: {
    sku: 'media_pass_90d',
    kind: 'pass_days',
    durationDays: 90,
    quotaBytes: 0n,
    label: '媒体通行证 90 天（含 500 GB 基础空间）',
  },
  media_pass_365d: {
    sku: 'media_pass_365d',
    kind: 'pass_days',
    durationDays: 365,
    quotaBytes: 0n,
    label: '媒体通行证 365 天（含 500 GB 基础空间）',
  },
  media_quota_500g_30d: {
    sku: 'media_quota_500g_30d',
    kind: 'quota',
    durationDays: 30,
    quotaBytes: 500n * GIB_BYTES,
    label: '云盘扩容包 +500 GB（独立 30 天）',
  },
}

export function resolveMediaSku(rawSku: string | null | undefined): MediaSkuSpec | null {
  if (!rawSku) return null
  return SKU_CATALOG[rawSku.trim().toLowerCase()] ?? null
}

export function listSupportedMediaSkus(): MediaSkuSpec[] {
  return Object.values(SKU_CATALOG)
}

/**
 * Deterministic canonical policy digest shared byte-for-byte with Python `media-core`
 * so same-version policy content divergence (e.g. after backup restore) is always detected.
 */
export function computeMediaPolicyDigest(payload: {
  serviceNamespace: string
  userId: number
  allowed: boolean
  accountBanned: boolean
  lifecycleState: string
  expiresAt: string | null
  graceUntil: string | null
  baseQuotaBytes: string
  effectiveQuotaBytes: string
  purgeGeneration: number
}): string {
  const canonical = JSON.stringify({
    accountBanned: Boolean(payload.accountBanned),
    allowed: Boolean(payload.allowed),
    baseQuotaBytes: String(payload.baseQuotaBytes),
    effectiveQuotaBytes: String(payload.effectiveQuotaBytes),
    expiresAt: payload.expiresAt ?? null,
    graceUntil: payload.graceUntil ?? null,
    lifecycleState: String(payload.lifecycleState),
    purgeGeneration: Number(payload.purgeGeneration ?? 0),
    serviceNamespace: String(payload.serviceNamespace),
    userId: Number(payload.userId),
  })
  return createHash('sha256').update(canonical, 'utf8').digest('hex')
}
