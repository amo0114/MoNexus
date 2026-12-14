import type { Prisma } from '@prisma/client'
import { config } from '../../config/index.js'
import type { NetworkGeoSource, NetworkRequestMetadata } from '../../lib/authNetworkMetadata.js'
import { logger } from '../../lib/logger.js'
import {
  authNetworkDecryptFailuresTotal,
  authNetworkGeoTotal,
  authNetworkSnapshotsTotal,
} from '../../lib/metrics.js'
import { prisma } from '../../lib/prisma.js'
import { hashAbuseEventIp } from './abuseEvents.js'
import {
  AuthNetworkDecryptError,
  decryptAuthNetworkPayload,
  encryptAuthNetworkPayload,
  normalizeSnapshotTimestamp,
  type AuthNetworkPayloadV1,
  type AuthNetworkSnapshotSource,
} from './networkSnapshotCrypto.js'

const ONE_DAY_MS = 24 * 60 * 60 * 1000
export const AUTH_NETWORK_HASH_VERSION = 1

export interface DecryptedNetworkSnapshotDto {
  capturedAt: string
  expiresAt: string
  ip: string | null
  ipVersion: 4 | 6 | null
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

function resolveActiveEncryptionKey(): { keyVersion: number; key: Buffer } | null {
  if (!config.authNetwork.enabled) return null
  const keyVersion = config.authNetwork.activeKeyVersion
  const key = config.authNetwork.keysByVersion.get(keyVersion)
  if (!key) return null
  return { keyVersion, key }
}

function buildPayloadV1(network: NetworkRequestMetadata): AuthNetworkPayloadV1 {
  return {
    version: 1,
    ip: network.ip,
    ipv6Prefix56: network.ipv6Prefix56,
    userAgent: network.userAgent,
    userAgentTruncated: network.userAgentTruncated,
    countryCode: network.geo.countryCode,
    region: network.geo.region,
    city: network.geo.city,
    asn: network.geo.asn,
    asOrganization: network.geo.asOrganization,
    geoSource: network.geo.geoSource,
  }
}

function computeIpCorrelationHash(ip: string | null): string | null {
  if (!ip || !config.abuseHashKey) return null
  try {
    return hashAbuseEventIp(ip)
  } catch {
    return null
  }
}

function buildEncryptedSnapshotFields(input: {
  userId: number
  source: AuthNetworkSnapshotSource
  sessionId: string | null
  securityEventId: number | null
  network: NetworkRequestMetadata
  capturedAt: Date
  expiresAt: Date
  keyVersion: number
  key: Buffer
}) {
  const payload = buildPayloadV1(input.network)
  authNetworkGeoTotal.inc({ availability: payload.geoSource ? 'available' : 'unavailable' })
  const encrypted = encryptAuthNetworkPayload(
    payload,
    {
      userId: input.userId,
      source: input.source,
      sessionId: input.sessionId,
      securityEventId: input.securityEventId,
      capturedAt: input.capturedAt,
      expiresAt: input.expiresAt,
      keyVersion: input.keyVersion,
    },
    input.key,
  )

  return {
    capturedAt: input.capturedAt,
    expiresAt: input.expiresAt,
    ipVersion: input.network.ipVersion,
    ipCorrelationHash: computeIpCorrelationHash(input.network.ip),
    hashVersion: AUTH_NETWORK_HASH_VERSION,
    ciphertext: new Uint8Array(encrypted.ciphertext),
    nonce: new Uint8Array(encrypted.nonce),
    authTag: new Uint8Array(encrypted.authTag),
    keyVersion: input.keyVersion,
  }
}

/**
 * Persists encrypted network snapshots for a session issuance or refresh rotation.
 * - `login`: writes both `session_login` and `session_latest`.
 * - `refresh`: upserts only `session_latest` (never overwriting `session_login`).
 * Skips silently when the snapshot encryption key is not configured or metadata is absent.
 */
export async function recordSessionNetworkSnapshots(
  tx: Prisma.TransactionClient,
  input: {
    userId: number
    sessionId: string
    mode: 'login' | 'refresh'
    network?: NetworkRequestMetadata | null
    now?: Date
  },
): Promise<void> {
  const sources: AuthNetworkSnapshotSource[] = input.mode === 'login'
    ? ['session_login', 'session_latest']
    : ['session_latest']

  if (!config.authNetwork.enabled) {
    for (const source of sources) authNetworkSnapshotsTotal.inc({ source, outcome: 'skipped_disabled' })
    return
  }
  if (!input.network) {
    for (const source of sources) authNetworkSnapshotsTotal.inc({ source, outcome: 'skipped_no_metadata' })
    return
  }
  const activeKey = resolveActiveEncryptionKey()
  if (!activeKey) {
    for (const source of sources) authNetworkSnapshotsTotal.inc({ source, outcome: 'skipped_no_key' })
    return
  }

  const capturedAt = normalizeSnapshotTimestamp(input.now ?? new Date())
  const expiresAt = new Date(capturedAt.getTime() + config.authNetwork.retentionDays * ONE_DAY_MS)

  for (const source of sources) {
    let fields: ReturnType<typeof buildEncryptedSnapshotFields>
    try {
      fields = buildEncryptedSnapshotFields({
        userId: input.userId,
        source,
        sessionId: input.sessionId,
        securityEventId: null,
        network: input.network,
        capturedAt,
        expiresAt,
        keyVersion: activeKey.keyVersion,
        key: activeKey.key,
      })
    } catch {
      authNetworkSnapshotsTotal.inc({ source, outcome: 'encrypt_failed' })
      logger.warn({ code: 'AUTH_NETWORK_ENCRYPT_FAILED', source }, 'auth network snapshot encryption failed')
      return
    }

    await tx.authNetworkSnapshot.upsert({
      where: {
        userId_sessionId_source: {
          userId: input.userId,
          sessionId: input.sessionId,
          source,
        },
      },
      create: {
        userId: input.userId,
        sessionId: input.sessionId,
        securityEventId: null,
        source,
        ...fields,
      },
      update: fields,
    })
    authNetworkSnapshotsTotal.inc({ source, outcome: 'captured' })
  }
}

/**
 * Persists an encrypted network snapshot bound to a specific SecurityEvent ID.
 * Uses `sessionId = null` so multiple security events in the same session never
 * collide on `(userId, sessionId, source)`.
 */
export async function recordSecurityEventNetworkSnapshot(
  client: Pick<Prisma.TransactionClient, 'authNetworkSnapshot'>,
  input: {
    userId: number
    securityEventId: number
    network?: NetworkRequestMetadata | null
    now?: Date
  },
): Promise<boolean> {
  if (!config.authNetwork.enabled) {
    authNetworkSnapshotsTotal.inc({ source: 'security_event', outcome: 'skipped_disabled' })
    return false
  }
  if (!input.network) {
    authNetworkSnapshotsTotal.inc({ source: 'security_event', outcome: 'skipped_no_metadata' })
    return false
  }
  const activeKey = resolveActiveEncryptionKey()
  if (!activeKey) {
    authNetworkSnapshotsTotal.inc({ source: 'security_event', outcome: 'skipped_no_key' })
    return false
  }

  const capturedAt = normalizeSnapshotTimestamp(input.now ?? new Date())
  const expiresAt = new Date(capturedAt.getTime() + config.authNetwork.retentionDays * ONE_DAY_MS)

  let fields: ReturnType<typeof buildEncryptedSnapshotFields>
  try {
    fields = buildEncryptedSnapshotFields({
      userId: input.userId,
      source: 'security_event',
      sessionId: null,
      securityEventId: input.securityEventId,
      network: input.network,
      capturedAt,
      expiresAt,
      keyVersion: activeKey.keyVersion,
      key: activeKey.key,
    })
  } catch {
    authNetworkSnapshotsTotal.inc({ source: 'security_event', outcome: 'encrypt_failed' })
    logger.warn({ code: 'AUTH_NETWORK_ENCRYPT_FAILED', source: 'security_event' }, 'auth network snapshot encryption failed')
    return false
  }

  await client.authNetworkSnapshot.create({
    data: {
      userId: input.userId,
      sessionId: null,
      securityEventId: input.securityEventId,
      source: 'security_event',
      ...fields,
    },
  })
  authNetworkSnapshotsTotal.inc({ source: 'security_event', outcome: 'captured' })
  return true
}

/**
 * Post-commit bounded writer for replay security events so an optional snapshot
 * storage error can never roll back core D4 replay session revocation.
 */
export async function recordReplaySecurityEventNetworkSnapshotBestEffort(input: {
  userId: number
  securityEventId: number
  network?: NetworkRequestMetadata | null
  now?: Date
}): Promise<void> {
  try {
    await recordSecurityEventNetworkSnapshot(prisma, input)
  } catch {
    authNetworkSnapshotsTotal.inc({ source: 'security_event', outcome: 'write_failed' })
    logger.warn({ code: 'AUTH_NETWORK_REPLAY_SNAPSHOT_FAILED' }, 'post-commit replay network snapshot write failed')
  }
}

type StoredSnapshotRow = {
  userId: number
  sessionId: string | null
  securityEventId: number | null
  source: string
  capturedAt: Date
  expiresAt: Date
  ipVersion: number | null
  ciphertext: Uint8Array
  nonce: Uint8Array
  authTag: Uint8Array
  keyVersion: number
}

type DecryptRowResult =
  | { kind: 'ok'; dto: DecryptedNetworkSnapshotDto }
  | { kind: 'expired' }
  | { kind: 'failed' }

function decryptStoredSnapshotRow(
  row: StoredSnapshotRow,
  expectedSource: AuthNetworkSnapshotSource,
  getNow: () => Date,
): DecryptRowResult {
  // Re-check expiration right before decryption so a row that crossed its TTL
  // while waiting on the transaction or DB read is never decrypted.
  if (normalizeSnapshotTimestamp(row.expiresAt).getTime() <= getNow().getTime()) {
    return { kind: 'expired' }
  }
  if (row.source !== expectedSource) {
    authNetworkDecryptFailuresTotal.inc({ reason: 'source_mismatch' })
    return { kind: 'failed' }
  }
  const key = config.authNetwork.keysByVersion.get(row.keyVersion)
  if (!key) {
    authNetworkDecryptFailuresTotal.inc({ reason: 'missing_key_version' })
    logger.warn({ code: 'AUTH_NETWORK_KEY_UNAVAILABLE' }, 'auth network snapshot key version unavailable')
    return { kind: 'failed' }
  }

  try {
    const payload = decryptAuthNetworkPayload(
      {
        ciphertext: row.ciphertext,
        nonce: row.nonce,
        authTag: row.authTag,
      },
      {
        userId: row.userId,
        source: expectedSource,
        sessionId: row.sessionId,
        securityEventId: row.securityEventId,
        capturedAt: row.capturedAt,
        expiresAt: row.expiresAt,
        keyVersion: row.keyVersion,
      },
      key,
    )

    const ipVersion: 4 | 6 | null = row.ipVersion === 4 ? 4 : row.ipVersion === 6 ? 6 : null
    return {
      kind: 'ok',
      dto: {
        capturedAt: normalizeSnapshotTimestamp(row.capturedAt).toISOString(),
        expiresAt: normalizeSnapshotTimestamp(row.expiresAt).toISOString(),
        ip: payload.ip,
        ipVersion,
        ipv6Prefix56: payload.ipv6Prefix56,
        userAgent: payload.userAgent,
        userAgentTruncated: payload.userAgentTruncated,
        countryCode: payload.countryCode,
        region: payload.region,
        city: payload.city,
        asn: payload.asn,
        asOrganization: payload.asOrganization,
        geoSource: payload.geoSource,
      },
    }
  } catch (error) {
    const reason = error instanceof AuthNetworkDecryptError ? error.reason : 'unexpected'
    authNetworkDecryptFailuresTotal.inc({ reason })
    logger.warn({ code: 'AUTH_NETWORK_DECRYPT_FAILED', reason }, 'auth network snapshot decryption failed')
    return { kind: 'failed' }
  }
}

export async function readSessionNetworkSnapshots(
  db: Pick<Prisma.TransactionClient, 'authNetworkSnapshot'>,
  userId: number,
  sessionId: string,
  now: Date | (() => Date) = () => new Date(),
): Promise<{
  login: DecryptedNetworkSnapshotDto | null
  latest: DecryptedNetworkSnapshotDto | null
  availability: 'available' | 'partial' | 'unavailable'
  count: number
}> {
  const getNow = typeof now === 'function' ? now : () => now
  // Never select or decrypt expired rows even before the retention cron purges them.
  const queryNow = getNow()
  const rows = await db.authNetworkSnapshot.findMany({
    where: {
      userId,
      sessionId,
      source: { in: ['session_login', 'session_latest'] },
      expiresAt: { gt: queryNow },
    },
    select: {
      userId: true,
      sessionId: true,
      securityEventId: true,
      source: true,
      capturedAt: true,
      expiresAt: true,
      ipVersion: true,
      ciphertext: true,
      nonce: true,
      authTag: true,
      keyVersion: true,
    },
  })

  let login: DecryptedNetworkSnapshotDto | null = null
  let latest: DecryptedNetworkSnapshotDto | null = null
  let anyDecryptFailed = false
  for (const row of rows) {
    if (row.source === 'session_login') {
      const result = decryptStoredSnapshotRow(row, 'session_login', getNow)
      if (result.kind === 'ok') login = result.dto
      else if (result.kind === 'failed') anyDecryptFailed = true
    } else if (row.source === 'session_latest') {
      const result = decryptStoredSnapshotRow(row, 'session_latest', getNow)
      if (result.kind === 'ok') latest = result.dto
      else if (result.kind === 'failed') anyDecryptFailed = true
    }
  }

  // Fail closed for the entire group if any unexpired snapshot row fails
  // authenticated decryption or key resolution (never leak partial plaintext).
  if (anyDecryptFailed) {
    return { login: null, latest: null, availability: 'unavailable', count: 0 }
  }

  const count = (login ? 1 : 0) + (latest ? 1 : 0)
  const availability = count === 2 ? 'available' : count === 1 ? 'partial' : 'unavailable'
  return { login, latest, availability, count }
}

export async function readSecurityEventNetworkSnapshot(
  db: Pick<Prisma.TransactionClient, 'authNetworkSnapshot'>,
  userId: number,
  securityEventId: number,
  now: Date | (() => Date) = () => new Date(),
): Promise<{
  network: DecryptedNetworkSnapshotDto | null
  availability: 'available' | 'unavailable'
  count: number
}> {
  const getNow = typeof now === 'function' ? now : () => now
  const queryNow = getNow()
  const row = await db.authNetworkSnapshot.findFirst({
    where: {
      userId,
      securityEventId,
      source: 'security_event',
      expiresAt: { gt: queryNow },
    },
    select: {
      userId: true,
      sessionId: true,
      securityEventId: true,
      source: true,
      capturedAt: true,
      expiresAt: true,
      ipVersion: true,
      ciphertext: true,
      nonce: true,
      authTag: true,
      keyVersion: true,
    },
  })

  if (!row) {
    return { network: null, availability: 'unavailable', count: 0 }
  }
  const result = decryptStoredSnapshotRow(row, 'security_event', getNow)
  const network = result.kind === 'ok' ? result.dto : null
  return {
    network,
    availability: network ? 'available' : 'unavailable',
    count: network ? 1 : 0,
  }
}
