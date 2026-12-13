import crypto from 'node:crypto'
import { z } from 'zod'
import type { NetworkGeoSource } from '../../lib/authNetworkMetadata.js'

export const AUTH_NETWORK_SNAPSHOT_SOURCES = [
  'session_login',
  'session_latest',
  'security_event',
] as const

export type AuthNetworkSnapshotSource = (typeof AUTH_NETWORK_SNAPSHOT_SOURCES)[number]

export const AUTH_NETWORK_AAD_DOMAIN = 'monexus:auth-network:v1'
export const AUTH_NETWORK_NONCE_BYTES = 12
export const AUTH_NETWORK_AUTH_TAG_BYTES = 16
export const AUTH_NETWORK_KEY_BYTES = 32

export interface AuthNetworkPayloadV1 {
  version: 1
  ip: string | null
  ipv6Prefix56: string | null
  userAgent: string | null
  userAgentTruncated: boolean
  countryCode: string | null
  region: string | null
  city: string | null
  asn: number | null
  asOrganization: string | null
  geoSource: NetworkGeoSource | null
}

export interface AuthNetworkAadContext {
  userId: number
  source: AuthNetworkSnapshotSource
  sessionId: string | null
  securityEventId: number | null
  capturedAt: Date
  expiresAt: Date
  keyVersion: number
}

export class AuthNetworkDecryptError extends Error {
  readonly reason: 'invalid_key' | 'invalid_envelope' | 'auth_failed' | 'invalid_payload'

  constructor(reason: 'invalid_key' | 'invalid_envelope' | 'auth_failed' | 'invalid_payload') {
    super(`Auth network snapshot decryption failed (${reason})`)
    this.name = 'AuthNetworkDecryptError'
    this.reason = reason
  }
}

const payloadV1Schema = z.object({
  version: z.literal(1),
  ip: z.string().nullable(),
  ipv6Prefix56: z.string().nullable(),
  userAgent: z.string().nullable(),
  userAgentTruncated: z.boolean(),
  countryCode: z.string().nullable(),
  region: z.string().nullable(),
  city: z.string().nullable(),
  asn: z.number().int().min(1).max(4_294_967_295).nullable(),
  asOrganization: z.string().nullable(),
  geoSource: z.enum(['trusted_edge', 'offline_mmdb']).nullable(),
}).strict()

/**
 * Normalizes a Date to millisecond precision so the exact timestamp used in
 * AES-GCM AAD matches PostgreSQL TIMESTAMP(3) round-trip values identically.
 */
export function normalizeSnapshotTimestamp(date: Date): Date {
  const ms = date.getTime()
  if (!Number.isFinite(ms)) {
    throw new TypeError('Auth network snapshot timestamp must be a valid Date')
  }
  return new Date(Math.trunc(ms))
}

export function buildAuthNetworkAad(context: AuthNetworkAadContext): Buffer {
  const capturedAt = normalizeSnapshotTimestamp(context.capturedAt)
  const expiresAt = normalizeSnapshotTimestamp(context.expiresAt)
  return Buffer.from(
    JSON.stringify([
      AUTH_NETWORK_AAD_DOMAIN,
      context.userId,
      context.source,
      context.sessionId ?? null,
      context.securityEventId ?? null,
      capturedAt.toISOString(),
      expiresAt.toISOString(),
      context.keyVersion,
    ]),
    'utf8',
  )
}

export function encryptAuthNetworkPayload(
  payload: AuthNetworkPayloadV1,
  aadContext: AuthNetworkAadContext,
  key: Buffer,
): { ciphertext: Buffer; nonce: Buffer; authTag: Buffer } {
  if (!Buffer.isBuffer(key) || key.length !== AUTH_NETWORK_KEY_BYTES) {
    throw new Error('Auth network encryption key must be 32 bytes')
  }
  const validated = payloadV1Schema.parse(payload)
  const nonce = crypto.randomBytes(AUTH_NETWORK_NONCE_BYTES)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce, {
    authTagLength: AUTH_NETWORK_AUTH_TAG_BYTES,
  })
  cipher.setAAD(buildAuthNetworkAad(aadContext))

  const plaintext = Buffer.from(JSON.stringify(validated), 'utf8')
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const authTag = cipher.getAuthTag()
  return { ciphertext, nonce, authTag }
}

export function decryptAuthNetworkPayload(
  encrypted: {
    ciphertext: Uint8Array | Buffer
    nonce: Uint8Array | Buffer
    authTag: Uint8Array | Buffer
  },
  aadContext: AuthNetworkAadContext,
  key: Buffer | undefined,
): AuthNetworkPayloadV1 {
  if (!key || !Buffer.isBuffer(key) || key.length !== AUTH_NETWORK_KEY_BYTES) {
    throw new AuthNetworkDecryptError('invalid_key')
  }
  const ciphertext = Buffer.from(encrypted.ciphertext)
  const nonce = Buffer.from(encrypted.nonce)
  const authTag = Buffer.from(encrypted.authTag)
  if (nonce.length !== AUTH_NETWORK_NONCE_BYTES || authTag.length !== AUTH_NETWORK_AUTH_TAG_BYTES) {
    throw new AuthNetworkDecryptError('invalid_envelope')
  }

  let plaintext: string
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce, {
      authTagLength: AUTH_NETWORK_AUTH_TAG_BYTES,
    })
    decipher.setAAD(buildAuthNetworkAad(aadContext))
    decipher.setAuthTag(authTag)
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
  } catch {
    throw new AuthNetworkDecryptError('auth_failed')
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(plaintext)
  } catch {
    throw new AuthNetworkDecryptError('invalid_payload')
  }

  const checked = payloadV1Schema.safeParse(parsed)
  if (!checked.success) {
    throw new AuthNetworkDecryptError('invalid_payload')
  }
  return checked.data
}
