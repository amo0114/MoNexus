import { randomBytes } from 'node:crypto'
import { config } from '../config/index.js'
import type { CsDutyStatus } from './csAccessPolicy.js'
import { isRedisConfigured, runRedisCommandWithTimeout } from './redis.js'

/**
 * Multi-CS P2 single-slot atomic Redis presence engine (`server/src/lib/`).
 *
 * Strictly zero `modules/*` imports (AG-05 compliant), 100% executed via
 * `RedisLike.eval` under unified hash-tag `${cacheKeyPrefix}:{cs:presence:v1}`
 * using Redis server `TIME` (never host clock).
 */

export type CsPresenceMode = 'redis' | 'degraded' | 'disabled'

export type CsPresenceState =
  | 'online'
  | 'away'
  | 'paused'
  | 'standby'
  | 'offline'
  | 'unknown'

export type ShopCsStatusValue =
  | 'human_online'
  | 'human_away'
  | 'human_offline'
  | 'unknown'

export type ConcreteShopCsStatus = Exclude<ShopCsStatusValue, 'unknown'>

export type PresenceVisibility = 'visible' | 'hidden'

export type PresenceTimings = {
  leaseTtlMs: number
  heartbeatIntervalMs: number
  sweepIntervalMs: number
  maxLeasesPerMember: number
  merchantSyncCooldownMs: number
  leaseKeyTtlMs: number
  userShopsTtlMs: number
  floorTtlMs: number
  digestTtlMs: number
  dirtyTtlMs: number
  seqTtlMs: number
  revokedSidTtlMs: number
  coldProofMaxAgeMs: number
}

export const COLD_PG_CONCURRENCY_WINDOW_MS = 60_000
export const COLD_SINGLE_EVENT_PROOF_MAX_AGE_MS = 30_000

export function resolvePresenceTimings(overrides?: Partial<PresenceTimings>): PresenceTimings {
  const leaseTtlMs = overrides?.leaseTtlMs ?? config.csPresence.leaseTtlMs
  const heartbeatIntervalMs = overrides?.heartbeatIntervalMs ?? config.csPresence.heartbeatIntervalMs
  const sweepIntervalMs = overrides?.sweepIntervalMs ?? config.csPresence.sweepIntervalMs
  const maxLeasesPerMember = overrides?.maxLeasesPerMember ?? config.csPresence.maxLeasesPerMember
  const merchantSyncCooldownMs =
    overrides?.merchantSyncCooldownMs ?? config.csPresence.merchantSyncCooldownMs

  const leaseKeyTtlMs = overrides?.leaseKeyTtlMs ?? Math.max(leaseTtlMs + 300_000, 420_000)
  const userShopsTtlMs = overrides?.userShopsTtlMs ?? Math.max(leaseKeyTtlMs + 120_000, 540_000)
  const floorTtlMs = overrides?.floorTtlMs ?? Math.max(leaseTtlMs * 20, 86_400_000)
  const digestTtlMs = overrides?.digestTtlMs ?? Math.max(leaseTtlMs * 5, 600_000)
  const dirtyTtlMs = overrides?.dirtyTtlMs ?? Math.max(leaseTtlMs * 5, 600_000)
  const seqTtlMs = overrides?.seqTtlMs ?? Math.max(digestTtlMs * 2, 86_400_000)
  const revokedSidTtlMs = overrides?.revokedSidTtlMs ?? Math.max(leaseTtlMs, 120_000)
  const coldProofMaxAgeMs = overrides?.coldProofMaxAgeMs ?? COLD_SINGLE_EVENT_PROOF_MAX_AGE_MS

  return {
    leaseTtlMs,
    heartbeatIntervalMs,
    sweepIntervalMs,
    maxLeasesPerMember,
    merchantSyncCooldownMs,
    leaseKeyTtlMs,
    userShopsTtlMs,
    floorTtlMs,
    digestTtlMs,
    dirtyTtlMs,
    seqTtlMs,
    revokedSidTtlMs,
    coldProofMaxAgeMs,
  }
}

export function presenceHashBase(): string {
  return `${config.cacheKeyPrefix}:{cs:presence:v1}`
}

export function presenceKeys(merchantId: number, userId?: number) {
  const base = presenceHashBase()
  const shopBase = `${base}:m:${merchantId}`
  return {
    base,
    activeShops: `${base}:active_shops`,
    shopUsers: `${shopBase}:users`,
    seq: `${shopBase}:seq`,
    dirty: `${shopBase}:dirty`,
    digest: `${shopBase}:digest`,
    msyncCd: `${shopBase}:msync_cd`,
    memberLeases: (uid: number = userId ?? 0) => `${shopBase}:u:${uid}:leases`,
    memberMeta: (uid: number = userId ?? 0) => `${shopBase}:u:${uid}:meta`,
    memberFloor: (uid: number = userId ?? 0) => `${shopBase}:u:${uid}:tenure_floor`,
    userShops: (uid: number = userId ?? 0) => `${base}:u:${uid}:shops`,
    revokedSid: (sidScope: string) => `${base}:revoked_sid:${sidScope}`,
  }
}

export function normalizeSidScope(sid: string | null | undefined): string {
  if (typeof sid === 'string' && sid.length > 0 && !sid.includes('|') && !sid.includes(':')) {
    return sid
  }
  return 'legacy'
}

export function deriveMemberPresenceState(
  presenceMode: CsPresenceMode,
  dutyStatus: CsDutyStatus,
  activeLeaseCount: number | null,
): { isConnected: boolean | null; presenceState: CsPresenceState } {
  if (presenceMode !== 'redis' || activeLeaseCount === null) {
    return { isConnected: null, presenceState: 'unknown' }
  }
  const isConnected = activeLeaseCount >= 1
  if (dutyStatus === 'active') {
    return { isConnected, presenceState: isConnected ? 'online' : 'away' }
  }
  if (dutyStatus === 'paused') {
    return { isConnected, presenceState: isConnected ? 'paused' : 'offline' }
  }
  return { isConnected, presenceState: isConnected ? 'standby' : 'offline' }
}

export type CanonicalMemberInput = {
  userId: number
  dutyTenureKey: string
  role: 'owner' | 'staff'
  dutyStatus: CsDutyStatus
  presenceState: CsPresenceState
}

export function deriveShopBuyerStatus(
  canHandleManualCs: boolean,
  presenceMode: CsPresenceMode,
  members: readonly Pick<CanonicalMemberInput, 'dutyStatus' | 'presenceState'>[],
): ShopCsStatusValue {
  if (presenceMode !== 'redis') return 'unknown'
  if (!canHandleManualCs) return 'human_offline'
  let onlineActive = 0
  let onlinePaused = 0
  let disconnectedActive = 0
  for (const m of members) {
    if (m.presenceState === 'online') onlineActive += 1
    else if (m.presenceState === 'paused') onlinePaused += 1
    else if (m.presenceState === 'away') disconnectedActive += 1
  }
  if (onlineActive >= 1) return 'human_online'
  if (onlinePaused >= 1 || disconnectedActive >= 1) return 'human_away'
  return 'human_offline'
}

/**
 * Canonical merchant-level presence digest.
 * Strictly sorted by `userId ASC`, includes ONLY edge-significant fields, and
 * excludes `activeLeaseCount` (1 <-> 2 tabs), `asOf`, `leaseExpiresAt`,
 * `visibility`, `email`, and display names. Never contains `|`.
 */
export function buildCanonicalMerchantDigest(
  canHandleManualCs: boolean,
  shopStatus: ConcreteShopCsStatus,
  members: readonly CanonicalMemberInput[],
): string {
  const sorted = [...members].sort((a, b) => a.userId - b.userId)
  const membersPart = sorted
    .map((m) => `${m.userId}:${m.dutyTenureKey}:${m.role}:${m.dutyStatus}:${m.presenceState}`)
    .join(',')
  return `${canHandleManualCs ? 1 : 0}:${shopStatus};${membersPart}`
}

export type ParsedDirtyState = {
  dirtySeq: number
  dueAtMs: number
  forceFull: boolean
  coldOriginHint: string
  originCreatedAtMs: number
}

export function parseDirtyRaw(raw: string | null | undefined): ParsedDirtyState | null {
  if (!raw) return null
  const parts = raw.split('|')
  if (parts.length !== 5) return null
  const dirtySeq = Number(parts[0])
  const dueAtMs = Number(parts[1])
  const forceFull = parts[2] === '1'
  const coldOriginHint = parts[3] || 'MULTI'
  const originCreatedAtMs = Number(parts[4])
  if (
    !Number.isFinite(dirtySeq)
    || !Number.isFinite(dueAtMs)
    || !Number.isFinite(originCreatedAtMs)
  ) {
    return null
  }
  return {
    dirtySeq,
    dueAtMs,
    forceFull,
    coldOriginHint,
    originCreatedAtMs,
  }
}

export type ParsedColdOriginHint =
  | { kind: 'lease_online'; userId: number }
  | { kind: 'lease_offline'; userId: number }
  | { kind: 'duty_change'; userId: number; prevDutyStatus: CsDutyStatus }
  | { kind: 'member_removed'; staffId: number; prevDutyStatus: CsDutyStatus; prevConnected: boolean }
  | { kind: 'member_added'; userId: number }
  | { kind: 'leases_pruned'; userIds: number[] }
  | { kind: 'multi' }

export function parseColdOriginHint(hint: string | null | undefined): ParsedColdOriginHint {
  if (!hint || hint === 'MULTI') return { kind: 'multi' }
  const parts = hint.split(':')
  const tag = parts[0]
  if (tag === 'LO' && parts.length === 2) {
    const userId = Number(parts[1])
    if (Number.isInteger(userId) && userId > 0) return { kind: 'lease_online', userId }
  } else if (tag === 'LF' && parts.length === 2) {
    const userId = Number(parts[1])
    if (Number.isInteger(userId) && userId > 0) return { kind: 'lease_offline', userId }
  } else if (tag === 'DC' && parts.length === 3) {
    const userId = Number(parts[1])
    const prevDuty = parts[2]
    if (
      Number.isInteger(userId)
      && userId > 0
      && (prevDuty === 'active' || prevDuty === 'paused' || prevDuty === 'offline')
    ) {
      return { kind: 'duty_change', userId, prevDutyStatus: prevDuty }
    }
  } else if (tag === 'MR' && parts.length === 4) {
    const staffId = Number(parts[1])
    const prevDuty = parts[2]
    const prevConn = parts[3]
    if (
      Number.isInteger(staffId)
      && staffId >= 0
      && (prevDuty === 'active' || prevDuty === 'paused' || prevDuty === 'offline')
      && (prevConn === '0' || prevConn === '1')
    ) {
      return {
        kind: 'member_removed',
        staffId,
        prevDutyStatus: prevDuty,
        prevConnected: prevConn === '1',
      }
    }
  } else if (tag === 'MA' && parts.length === 2) {
    const userId = Number(parts[1])
    if (Number.isInteger(userId) && userId > 0) return { kind: 'member_added', userId }
  } else if (tag === 'LP' && parts.length === 2 && parts[1].length > 0) {
    const userIds = parts[1]
      .split(',')
      .map((s) => Number(s))
      .filter((n) => Number.isInteger(n) && n > 0)
    if (userIds.length > 0) return { kind: 'leases_pruned', userIds }
  }
  return { kind: 'multi' }
}

// ===========================================================================
// Shared Lua helpers embedded into single-slot scripts.
// ===========================================================================

const LUA_HELPERS = `
local function redisNowMs()
  local t = redis.call('TIME')
  return tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
end

local function parseDirty(raw)
  if raw == false or raw == nil then
    return nil
  end
  local s, d, f, h, c = string.match(raw, '^([^|]+)|([^|]+)|([^|]+)|([^|]*)|([^|]+)$')
  if not s then
    return { seq = 0, due = 0, forceFull = 1, hint = 'MULTI', createdAt = 0 }
  end
  return {
    seq = tonumber(s) or 0,
    due = tonumber(d) or 0,
    forceFull = (tonumber(f) or 1) == 1 and 1 or 0,
    hint = (h ~= '' and h) or 'MULTI',
    createdAt = tonumber(c) or 0
  }
end

local function refreshExistingDigestAndSeqTtl(digestKey, seqKey, digestTtlMs, seqTtlMs)
  if redis.call('EXISTS', digestKey) == 1 then
    redis.call('PEXPIRE', digestKey, digestTtlMs)
  end
  if redis.call('EXISTS', seqKey) == 1 then
    redis.call('PEXPIRE', seqKey, seqTtlMs)
  end
end

local function syncShopActiveIndex(shopUsersKey, dirtyKey, activeShopsKey, merchantId)
  local usersMin = nil
  local firstUser = redis.call('ZRANGE', shopUsersKey, 0, 0, 'WITHSCORES')
  if firstUser and #firstUser >= 2 then
    usersMin = tonumber(firstUser[2])
  end
  local dirtyDue = nil
  local dirtyRaw = redis.call('GET', dirtyKey)
  if dirtyRaw ~= false then
    local parsed = parseDirty(dirtyRaw)
    if parsed then
      dirtyDue = parsed.due
    end
  end
  if usersMin == nil and dirtyDue == nil then
    redis.call('ZREM', activeShopsKey, merchantId)
  else
    local score = usersMin
    if score == nil or (dirtyDue ~= nil and dirtyDue < score) then
      score = dirtyDue
    end
    redis.call('ZADD', activeShopsKey, score, merchantId)
  end
end

local function recomputeMemberIndex(
  leasesKey, metaKey, shopUsersKey, userShopsKey,
  merchantId, userId, nowMs, leaseKeyTtlMs, userShopsTtlMs
)
  local expired = redis.call('ZRANGEBYSCORE', leasesKey, '-inf', nowMs)
  for i = 1, #expired do
    redis.call('ZREM', leasesKey, expired[i])
    redis.call('HDEL', metaKey, expired[i])
  end
  local nextCount = tonumber(redis.call('ZCARD', leasesKey)) or 0
  if nextCount == 0 then
    redis.call('DEL', leasesKey, metaKey)
    redis.call('ZREM', shopUsersKey, userId)
    redis.call('SREM', userShopsKey, merchantId)
  else
    local top = redis.call('ZREVRANGE', leasesKey, 0, 0, 'WITHSCORES')
    if top and #top >= 2 then
      redis.call('ZADD', shopUsersKey, tonumber(top[2]), userId)
    end
    redis.call('SADD', userShopsKey, merchantId)
    redis.call('PEXPIRE', userShopsKey, userShopsTtlMs)
    redis.call('PEXPIRE', leasesKey, leaseKeyTtlMs)
    redis.call('PEXPIRE', metaKey, leaseKeyTtlMs)
    redis.call('PEXPIRE', shopUsersKey, leaseKeyTtlMs)
  end
  return nextCount
end

local function pruneOtherExpiredShopUsers(shopUsersKey, hashBase, merchantId, skipUserId, nowMs)
  local expiredUsers = redis.call('ZRANGEBYSCORE', shopUsersKey, '-inf', nowMs)
  local pruned = 0
  for i = 1, #expiredUsers do
    local uid = expiredUsers[i]
    if uid ~= skipUserId then
      redis.call('ZREM', shopUsersKey, uid)
      local uLeases = hashBase .. ':m:' .. merchantId .. ':u:' .. uid .. ':leases'
      local uMeta = hashBase .. ':m:' .. merchantId .. ':u:' .. uid .. ':meta'
      local uShops = hashBase .. ':u:' .. uid .. ':shops'
      local expL = redis.call('ZRANGEBYSCORE', uLeases, '-inf', nowMs)
      for j = 1, #expL do
        redis.call('ZREM', uLeases, expL[j])
        redis.call('HDEL', uMeta, expL[j])
      end
      if (tonumber(redis.call('ZCARD', uLeases)) or 0) == 0 then
        redis.call('DEL', uLeases, uMeta)
        redis.call('SREM', uShops, merchantId)
      end
      pruned = pruned + 1
    end
  end
  return pruned
end

local function markDirty(
  seqKey, dirtyKey, digestKey, activeShopsKey, shopUsersKey,
  merchantId, nowMs, dueAtMs, newForceFull, newColdHint,
  seqTtlMs, dirtyTtlMs, digestTtlMs
)
  local newSeq = tonumber(redis.call('INCR', seqKey))
  redis.call('PEXPIRE', seqKey, seqTtlMs)
  if redis.call('EXISTS', digestKey) == 1 then
    redis.call('PEXPIRE', digestKey, digestTtlMs)
  end
  local oldDirtyRaw = redis.call('GET', dirtyKey)
  local oldParsed = parseDirty(oldDirtyRaw)
  local mergedForceFull = (oldDirtyRaw ~= false or newForceFull == 1) and 1 or 0
  local mergedColdHint = 'MULTI'
  if oldDirtyRaw == false and newColdHint ~= '' and newColdHint ~= 'MULTI' then
    mergedColdHint = newColdHint
  end
  local originCreatedAt = nowMs
  if oldParsed ~= nil and oldParsed.createdAt > 0 then
    originCreatedAt = oldParsed.createdAt
  end
  redis.call(
    'SET',
    dirtyKey,
    tostring(newSeq) .. '|' .. tostring(dueAtMs) .. '|' .. tostring(mergedForceFull) .. '|' .. mergedColdHint .. '|' .. tostring(originCreatedAt),
    'PX',
    dirtyTtlMs
  )
  syncShopActiveIndex(shopUsersKey, dirtyKey, activeShopsKey, merchantId)
  return newSeq
end
`

// 1. READ_SHOP_SEQ_LUA
export const READ_SHOP_SEQ_LUA = `
local seqKey = KEYS[1]
local seqTtlMs = tonumber(ARGV[1])
local v = redis.call('GET', seqKey)
if v == false then
  local s = tonumber(redis.call('INCR', seqKey))
  redis.call('PEXPIRE', seqKey, seqTtlMs)
  return s
end
return tonumber(v)
`

// 2. HEARTBEAT_LEASE_LUA
export const HEARTBEAT_LEASE_LUA = `${LUA_HELPERS}
local leasesKey = KEYS[1]
local metaKey = KEYS[2]
local floorKey = KEYS[3]
local shopUsersKey = KEYS[4]
local userShopsKey = KEYS[5]
local seqKey = KEYS[6]
local dirtyKey = KEYS[7]
local digestKey = KEYS[8]
local activeShopsKey = KEYS[9]
local revokedSidKey = KEYS[10]

local merchantId = ARGV[1]
local userId = ARGV[2]
local sidScope = ARGV[3]
local compositeId = ARGV[4]
local tenureKey = ARGV[5]
local staffIdNum = tonumber(ARGV[6]) or 0
local visibility = ARGV[7]
local ttlMs = tonumber(ARGV[8])
local maxLeases = tonumber(ARGV[9])
local leaseKeyTtlMs = tonumber(ARGV[10])
local userShopsTtlMs = tonumber(ARGV[11])
local floorTtlMs = tonumber(ARGV[12])
local seqTtlMs = tonumber(ARGV[13])
local dirtyTtlMs = tonumber(ARGV[14])
local digestTtlMs = tonumber(ARGV[15])
local hashBase = ARGV[16]
local writeToken = ARGV[17] or ''

local nowMs = redisNowMs()

if sidScope ~= 'legacy' and redis.call('EXISTS', revokedSidKey) == 1 then
  return {'SESSION_REVOKED'}
end

local floorVal = tonumber(redis.call('GET', floorKey) or '0') or 0
if staffIdNum > 0 and staffIdNum < floorVal then
  return {'STALE_TENURE'}
end
if staffIdNum > floorVal then
  redis.call('SET', floorKey, tostring(staffIdNum), 'PX', floorTtlMs)
elseif floorVal > 0 then
  redis.call('PEXPIRE', floorKey, floorTtlMs)
end

-- Prune expired leases first to compute accurate pre-heartbeat count.
local expiredSelf = redis.call('ZRANGEBYSCORE', leasesKey, '-inf', nowMs)
for i = 1, #expiredSelf do
  redis.call('ZREM', leasesKey, expiredSelf[i])
  redis.call('HDEL', metaKey, expiredSelf[i])
end

-- Prune strictly older-tenure leases for this member.
local prunedTenure = 0
local allMeta = redis.call('HGETALL', metaKey)
for i = 1, #allMeta, 2 do
  local field = allMeta[i]
  local val = allMeta[i + 1]
  local mTenure, mStaff = string.match(val, '^([^|]+)|([^|]+)|')
  local embStaff = tonumber(mStaff or '0') or 0
  if (staffIdNum > 0 and embStaff < staffIdNum) or (staffIdNum == 0 and mTenure ~= tenureKey) then
    redis.call('ZREM', leasesKey, field)
    redis.call('HDEL', metaKey, field)
    prunedTenure = prunedTenure + 1
  end
end

local prevCount = tonumber(redis.call('ZCARD', leasesKey)) or 0
local prunedOther = pruneOtherExpiredShopUsers(shopUsersKey, hashBase, merchantId, userId, nowMs)

-- Pre-insert eviction so the newly inserted lease is never evicted on same-ms ties.
if redis.call('ZSCORE', leasesKey, compositeId) == false then
  while (tonumber(redis.call('ZCARD', leasesKey)) or 0) >= maxLeases do
    local popped = redis.call('ZPOPMIN', leasesKey, 1)
    if popped and #popped >= 1 then
      redis.call('HDEL', metaKey, popped[1])
    else
      break
    end
  end
end

local expiresAtMs = nowMs + ttlMs
redis.call('ZADD', leasesKey, expiresAtMs, compositeId)
redis.call('HSET', metaKey, compositeId, tenureKey .. '|' .. tostring(staffIdNum) .. '|' .. sidScope .. '|' .. visibility .. '|' .. writeToken)

local nextCount = recomputeMemberIndex(
  leasesKey, metaKey, shopUsersKey, userShopsKey,
  merchantId, userId, nowMs, leaseKeyTtlMs, userShopsTtlMs
)
refreshExistingDigestAndSeqTtl(digestKey, seqKey, digestTtlMs, seqTtlMs)

local isEdge = (prevCount == 0 or prunedTenure > 0 or prunedOther > 0) and 1 or 0
local liveSeq = tonumber(redis.call('GET', seqKey) or '0') or 0
if isEdge == 1 then
  local coldHint = (prevCount == 0 and prunedOther == 0 and prunedTenure == 0) and ('LO:' .. userId) or 'MULTI'
  liveSeq = markDirty(
    seqKey, dirtyKey, digestKey, activeShopsKey, shopUsersKey,
    merchantId, nowMs, nowMs, 1, coldHint,
    seqTtlMs, dirtyTtlMs, digestTtlMs
  )
else
  syncShopActiveIndex(shopUsersKey, dirtyKey, activeShopsKey, merchantId)
end

return {'OK', nowMs, prevCount, nextCount, expiresAtMs, liveSeq, isEdge}
`

// 3. RELEASE_LEASE_LUA
export const RELEASE_LEASE_LUA = `${LUA_HELPERS}
local leasesKey = KEYS[1]
local metaKey = KEYS[2]
local shopUsersKey = KEYS[3]
local userShopsKey = KEYS[4]
local seqKey = KEYS[5]
local dirtyKey = KEYS[6]
local digestKey = KEYS[7]
local activeShopsKey = KEYS[8]

local merchantId = ARGV[1]
local userId = ARGV[2]
local compositeId = ARGV[3]
local expectedTenureKey = ARGV[4]
local leaseKeyTtlMs = tonumber(ARGV[5])
local userShopsTtlMs = tonumber(ARGV[6])
local seqTtlMs = tonumber(ARGV[7])
local dirtyTtlMs = tonumber(ARGV[8])
local digestTtlMs = tonumber(ARGV[9])
local hashBase = ARGV[10]
local expectedWriteToken = ARGV[11] or ''

local nowMs = redisNowMs()

-- Capture shop/member index presence BEFORE pruning expired entries so late
-- releases after natural TTL expiry never drop the active_shops scan entry (P1-01).
local initialActiveScore = redis.call('ZSCORE', activeShopsKey, merchantId)
local hadEntryBefore = (redis.call('ZSCORE', shopUsersKey, userId) ~= false)
  or ((tonumber(redis.call('ZCARD', leasesKey)) or 0) > 0)

-- Expire stale leases first so prevCount reflects live leases before release.
local expiredSelf = redis.call('ZRANGEBYSCORE', leasesKey, '-inf', nowMs)
local prunedSelfExpired = #expiredSelf
for i = 1, #expiredSelf do
  redis.call('ZREM', leasesKey, expiredSelf[i])
  redis.call('HDEL', metaKey, expiredSelf[i])
end
local prevCount = tonumber(redis.call('ZCARD', leasesKey)) or 0
local liveSeq = tonumber(redis.call('GET', seqKey) or '0') or 0

local existingMeta = redis.call('HGET', metaKey, compositeId)
if existingMeta ~= false then
  local mTenure = string.match(existingMeta, '^([^|]+)|')
  if mTenure ~= expectedTenureKey then
    return {'MISMATCH', 0, prevCount, prevCount, liveSeq, 0}
  end
  if expectedWriteToken ~= '' then
    local mWriteToken = string.match(existingMeta, '^[^|]+|[^|]+|[^|]+|[^|]+|([^|]*)$')
    if mWriteToken ~= expectedWriteToken then
      return {'TOKEN_MISMATCH', 0, prevCount, prevCount, liveSeq, 0}
    end
  end
end

local removed = tonumber(redis.call('ZREM', leasesKey, compositeId)) or 0
redis.call('HDEL', metaKey, compositeId)
local prunedOther = pruneOtherExpiredShopUsers(shopUsersKey, hashBase, merchantId, userId, nowMs)

local nextCount = recomputeMemberIndex(
  leasesKey, metaKey, shopUsersKey, userShopsKey,
  merchantId, userId, nowMs, leaseKeyTtlMs, userShopsTtlMs
)
refreshExistingDigestAndSeqTtl(digestKey, seqKey, digestTtlMs, seqTtlMs)

local wentOffline = (hadEntryBefore and nextCount == 0)
local selfNaturalExpiry = (hadEntryBefore and prevCount == 0 and nextCount == 0)
local overdueOrphan = (
  initialActiveScore ~= false
  and tonumber(initialActiveScore) <= nowMs
  and (tonumber(redis.call('ZCARD', shopUsersKey)) or 0) == 0
  and redis.call('EXISTS', dirtyKey) == 0
)
local needsReconcile = (wentOffline or prunedOther > 0 or overdueOrphan)
if needsReconcile then
  local coldHint = (wentOffline and prunedOther == 0 and not overdueOrphan)
    and (selfNaturalExpiry and ('LP:' .. userId) or ('LF:' .. userId))
    or 'MULTI'
  liveSeq = markDirty(
    seqKey, dirtyKey, digestKey, activeShopsKey, shopUsersKey,
    merchantId, nowMs, nowMs, 1, coldHint,
    seqTtlMs, dirtyTtlMs, digestTtlMs
  )
else
  syncShopActiveIndex(shopUsersKey, dirtyKey, activeShopsKey, merchantId)
end

return {'OK', removed > 0 and 1 or 0, prevCount, nextCount, liveSeq, needsReconcile and 1 or 0}
`

// 4. REVOKE_SESSIONS_AND_LIST_SHOPS_LUA
export const REVOKE_SESSIONS_AND_LIST_SHOPS_LUA = `
local userShopsKey = KEYS[1]
local tombstoneTtlMs = tonumber(ARGV[1])
for i = 2, #KEYS do
  redis.call('SET', KEYS[i], '1', 'PX', tombstoneTtlMs)
end
return redis.call('SMEMBERS', userShopsKey)
`

// 5. CLEAR_TENURE_OR_SESSIONS_LUA
export const CLEAR_TENURE_OR_SESSIONS_LUA = `${LUA_HELPERS}
local leasesKey = KEYS[1]
local metaKey = KEYS[2]
local floorKey = KEYS[3]
local shopUsersKey = KEYS[4]
local userShopsKey = KEYS[5]
local seqKey = KEYS[6]
local dirtyKey = KEYS[7]
local digestKey = KEYS[8]
local activeShopsKey = KEYS[9]

local mode = ARGV[1] -- revoke_tenure | rehire_floor | sessions
local merchantId = ARGV[2]
local userId = ARGV[3]
local leaseKeyTtlMs = tonumber(ARGV[4])
local userShopsTtlMs = tonumber(ARGV[5])
local floorTtlMs = tonumber(ARGV[6])
local seqTtlMs = tonumber(ARGV[7])
local dirtyTtlMs = tonumber(ARGV[8])
local digestTtlMs = tonumber(ARGV[9])
local revokedSidTtlMs = tonumber(ARGV[10])
local hashBase = ARGV[11]
local newForceFull = tonumber(ARGV[12]) or 1

local nowMs = redisNowMs()

local initialActiveScore = redis.call('ZSCORE', activeShopsKey, merchantId)
local hadEntryBefore = (redis.call('ZSCORE', shopUsersKey, userId) ~= false)
  or ((tonumber(redis.call('ZCARD', leasesKey)) or 0) > 0)

local expiredSelf = redis.call('ZRANGEBYSCORE', leasesKey, '-inf', nowMs)
local prunedSelfExpired = #expiredSelf
for i = 1, #expiredSelf do
  redis.call('ZREM', leasesKey, expiredSelf[i])
  redis.call('HDEL', metaKey, expiredSelf[i])
end
local prevCount = tonumber(redis.call('ZCARD', leasesKey)) or 0
local prunedOther = pruneOtherExpiredShopUsers(shopUsersKey, hashBase, merchantId, userId, nowMs)

local liveSeq = tonumber(redis.call('GET', seqKey) or '0') or 0
local transitioned = 0

if mode == 'revoke_tenure' then
  local revokedTenureKey = ARGV[13]
  local revokedStaffIdNum = tonumber(ARGV[14]) or 0
  local prevDutyStatus = ARGV[15] or 'offline'

  local floorVal = tonumber(redis.call('GET', floorKey) or '0') or 0
  local nextFloor = math.max(floorVal, revokedStaffIdNum + 1)
  redis.call('SET', floorKey, tostring(nextFloor), 'PX', floorTtlMs)

  local allMeta = redis.call('HGETALL', metaKey)
  local removedMatching = 0
  for i = 1, #allMeta, 2 do
    local field = allMeta[i]
    local val = allMeta[i + 1]
    local mTenure, mStaff = string.match(val, '^([^|]+)|([^|]+)|')
    local embStaff = tonumber(mStaff or '0') or 0
    if mTenure == revokedTenureKey or embStaff <= revokedStaffIdNum then
      redis.call('ZREM', leasesKey, field)
      redis.call('HDEL', metaKey, field)
      removedMatching = removedMatching + 1
    end
  end

  local nextCount = recomputeMemberIndex(
    leasesKey, metaKey, shopUsersKey, userShopsKey,
    merchantId, userId, nowMs, leaseKeyTtlMs, userShopsTtlMs
  )
  -- P1-02 + R2-P1-02: if any colleague expired concurrently, an overdue orphan was detected,
  -- or this member's own leases had already naturally expired before revocation, forbid recipient deduction.
  local selfNaturalExpiry = (hadEntryBefore and prevCount == 0 and nextCount == 0)
  local overdueOrphan = (
    initialActiveScore ~= false
    and tonumber(initialActiveScore) <= nowMs
    and (tonumber(redis.call('ZCARD', shopUsersKey)) or 0) == 0
    and redis.call('EXISTS', dirtyKey) == 0
  )
  local effectiveForceFull = (newForceFull == 1 or prunedOther > 0 or overdueOrphan or selfNaturalExpiry) and 1 or 0
  local coldHint = (prunedOther == 0 and not overdueOrphan and nextCount == 0 and not selfNaturalExpiry and prunedSelfExpired == 0)
    and ('MR:' .. tostring(revokedStaffIdNum) .. ':' .. prevDutyStatus .. ':' .. (removedMatching > 0 and '1' or '0'))
    or 'MULTI'
  liveSeq = markDirty(
    seqKey, dirtyKey, digestKey, activeShopsKey, shopUsersKey,
    merchantId, nowMs, nowMs, effectiveForceFull, coldHint,
    seqTtlMs, dirtyTtlMs, digestTtlMs
  )
  return {'OK', prevCount, nextCount, liveSeq, 1}

elseif mode == 'rehire_floor' then
  local newStaffIdNum = tonumber(ARGV[13]) or 0
  local floorVal = tonumber(redis.call('GET', floorKey) or '0') or 0
  local nextFloor = math.max(floorVal, newStaffIdNum)
  redis.call('SET', floorKey, tostring(nextFloor), 'PX', floorTtlMs)

  local allMeta = redis.call('HGETALL', metaKey)
  for i = 1, #allMeta, 2 do
    local field = allMeta[i]
    local val = allMeta[i + 1]
    local _, mStaff = string.match(val, '^([^|]+)|([^|]+)|')
    local embStaff = tonumber(mStaff or '0') or 0
    if embStaff < newStaffIdNum then
      redis.call('ZREM', leasesKey, field)
      redis.call('HDEL', metaKey, field)
    end
  end

  local nextCount = recomputeMemberIndex(
    leasesKey, metaKey, shopUsersKey, userShopsKey,
    merchantId, userId, nowMs, leaseKeyTtlMs, userShopsTtlMs
  )
  local coldHint = (prunedOther == 0) and ('MA:' .. userId) or 'MULTI'
  liveSeq = markDirty(
    seqKey, dirtyKey, digestKey, activeShopsKey, shopUsersKey,
    merchantId, nowMs, nowMs, 1, coldHint,
    seqTtlMs, dirtyTtlMs, digestTtlMs
  )
  return {'OK', prevCount, nextCount, liveSeq, 1}

elseif mode == 'sessions' then
  local targetSet = {}
  for i = 13, #ARGV do
    local sid = ARGV[i]
    if sid and sid ~= '' then
      targetSet[sid] = true
      if sid ~= 'legacy' then
        redis.call('SET', hashBase .. ':revoked_sid:' .. sid, '1', 'PX', revokedSidTtlMs)
      end
    end
  end

  local allMeta = redis.call('HGETALL', metaKey)
  for i = 1, #allMeta, 2 do
    local field = allMeta[i]
    local val = allMeta[i + 1]
    local _, _, mSid = string.match(val, '^([^|]+)|([^|]+)|([^|]+)|')
    if mSid and targetSet[mSid] then
      redis.call('ZREM', leasesKey, field)
      redis.call('HDEL', metaKey, field)
    end
  end

  local nextCount = recomputeMemberIndex(
    leasesKey, metaKey, shopUsersKey, userShopsKey,
    merchantId, userId, nowMs, leaseKeyTtlMs, userShopsTtlMs
  )
  local wentOffline = (hadEntryBefore and nextCount == 0)
  local selfNaturalExpiry = (hadEntryBefore and prevCount == 0 and nextCount == 0)
  local overdueOrphan = (
    initialActiveScore ~= false
    and tonumber(initialActiveScore) <= nowMs
    and (tonumber(redis.call('ZCARD', shopUsersKey)) or 0) == 0
    and redis.call('EXISTS', dirtyKey) == 0
  )
  if wentOffline or prunedOther > 0 or overdueOrphan then
    -- P1-02 + R2-P1-02: if any colleague expired concurrently, an overdue orphan was detected,
    -- or this user's own leases had already naturally expired before session revocation,
    -- force full merchant sync so independent natural expiry is never deducted.
    local effectiveForceFull = (newForceFull == 1 or prunedOther > 0 or overdueOrphan or selfNaturalExpiry) and 1 or 0
    local coldHint = (effectiveForceFull == 1 and wentOffline and prunedOther == 0 and not overdueOrphan)
      and (selfNaturalExpiry and ('LP:' .. userId) or ('LF:' .. userId))
      or 'MULTI'
    liveSeq = markDirty(
      seqKey, dirtyKey, digestKey, activeShopsKey, shopUsersKey,
      merchantId, nowMs, nowMs, effectiveForceFull, coldHint,
      seqTtlMs, dirtyTtlMs, digestTtlMs
    )
    transitioned = 1
  else
    syncShopActiveIndex(shopUsersKey, dirtyKey, activeShopsKey, merchantId)
  end
  return {'OK', prevCount, nextCount, liveSeq, transitioned}
end

return {'INVALID_MODE', 0, 0, liveSeq, 0}
`

// 6. MARK_SHOP_DIRTY_LUA
export const MARK_SHOP_DIRTY_LUA = `${LUA_HELPERS}
local seqKey = KEYS[1]
local dirtyKey = KEYS[2]
local digestKey = KEYS[3]
local activeShopsKey = KEYS[4]
local shopUsersKey = KEYS[5]

local merchantId = ARGV[1]
local newForceFull = tonumber(ARGV[2]) or 1
local newColdHint = ARGV[3] or 'MULTI'
local seqTtlMs = tonumber(ARGV[4])
local dirtyTtlMs = tonumber(ARGV[5])
local digestTtlMs = tonumber(ARGV[6])

local nowMs = redisNowMs()
local newSeq = markDirty(
  seqKey, dirtyKey, digestKey, activeShopsKey, shopUsersKey,
  merchantId, nowMs, nowMs, newForceFull, newColdHint,
  seqTtlMs, dirtyTtlMs, digestTtlMs
)
return newSeq
`

// 7. READ_AND_PRUNE_SHOP_LEASES_LUA
export const READ_AND_PRUNE_SHOP_LEASES_LUA = `${LUA_HELPERS}
local shopUsersKey = KEYS[1]
local seqKey = KEYS[2]
local dirtyKey = KEYS[3]
local digestKey = KEYS[4]
local activeShopsKey = KEYS[5]

local mode = ARGV[1] -- reconcile | passive_read
local expectedSeq = tonumber(ARGV[2]) or -1
local merchantId = ARGV[3]
local leaseKeyTtlMs = tonumber(ARGV[4])
local userShopsTtlMs = tonumber(ARGV[5])
local seqTtlMs = tonumber(ARGV[6])
local dirtyTtlMs = tonumber(ARGV[7])
local digestTtlMs = tonumber(ARGV[8])
local hashBase = ARGV[9]
local memberCount = tonumber(ARGV[10]) or 0

local nowMs = redisNowMs()

-- Capture active_shops score BEFORE any loop mutations so overdue orphans are never lost.
local initialActiveScore = redis.call('ZSCORE', activeShopsKey, merchantId)
local liveSeq = tonumber(redis.call('GET', seqKey) or '0') or 0

if mode == 'reconcile' then
  if liveSeq ~= expectedSeq then
    return {'SEQ_CONFLICT', liveSeq}
  end
  for i = 1, memberCount do
    local floorKey = KEYS[5 + (i - 1) * 4 + 3]
    local expectedStaffId = tonumber(ARGV[10 + (i - 1) * 3 + 3]) or 0
    local floorVal = tonumber(redis.call('GET', floorKey) or '0') or 0
    if expectedStaffId > 0 and expectedStaffId < floorVal then
      return {'SEQ_CONFLICT', liveSeq}
    end
  end
end

local validUserSet = {}
local counts = {}
local prunedOfflineUids = {}
local anyOfflinePruned = 0

for i = 1, memberCount do
  local leasesKey = KEYS[5 + (i - 1) * 4 + 1]
  local metaKey = KEYS[5 + (i - 1) * 4 + 2]
  local floorKey = KEYS[5 + (i - 1) * 4 + 3]
  local userShopsKey = KEYS[5 + (i - 1) * 4 + 4]

  local uid = ARGV[10 + (i - 1) * 3 + 1]
  local expectedTenureKey = ARGV[10 + (i - 1) * 3 + 2]
  local expectedStaffId = tonumber(ARGV[10 + (i - 1) * 3 + 3]) or 0
  validUserSet[uid] = true

  local floorVal = tonumber(redis.call('GET', floorKey) or '0') or 0
  if mode == 'passive_read' and expectedStaffId > 0 and expectedStaffId < floorVal then
    -- PG snapshot lags behind newer tenure; do not touch newer leases.
    counts[i] = -1
  else
    local hadEntryBefore = (redis.call('ZSCORE', shopUsersKey, uid) ~= false)
      or ((tonumber(redis.call('ZCARD', leasesKey)) or 0) > 0)

    if mode == 'reconcile' then
      -- Safe to prune strictly older-tenure leases because liveSeq == expectedSeq.
      local allMeta = redis.call('HGETALL', metaKey)
      for j = 1, #allMeta, 2 do
        local field = allMeta[j]
        local val = allMeta[j + 1]
        local mTenure, mStaff = string.match(val, '^([^|]+)|([^|]+)|')
        local embStaff = tonumber(mStaff or '0') or 0
        if (expectedStaffId > 0 and embStaff < expectedStaffId)
          or (expectedStaffId == 0 and mTenure ~= expectedTenureKey) then
          redis.call('ZREM', leasesKey, field)
          redis.call('HDEL', metaKey, field)
        end
      end
    end

    local nextCount = recomputeMemberIndex(
      leasesKey, metaKey, shopUsersKey, userShopsKey,
      merchantId, uid, nowMs, leaseKeyTtlMs, userShopsTtlMs
    )
    if hadEntryBefore and nextCount == 0 then
      anyOfflinePruned = anyOfflinePruned + 1
      table.insert(prunedOfflineUids, uid)
    end
    if mode == 'passive_read' then
      -- P1-05: passive_read MUST NEVER destructively delete other tenures' leases,
      -- yet MUST project ONLY leases matching the member's live expected tenure.
      local matchedCount = 0
      if nextCount > 0 then
        local allMeta = redis.call('HGETALL', metaKey)
        for j = 1, #allMeta, 2 do
          local field = allMeta[j]
          local val = allMeta[j + 1]
          if redis.call('ZSCORE', leasesKey, field) ~= false then
            local mTenure, mStaff = string.match(val, '^([^|]+)|([^|]+)|')
            local embStaff = tonumber(mStaff or '0') or 0
            if mTenure == expectedTenureKey and embStaff == expectedStaffId then
              matchedCount = matchedCount + 1
            end
          end
        end
      end
      counts[i] = matchedCount
    else
      counts[i] = nextCount
    end
  end
end

if mode == 'reconcile' then
  -- Reconcile mode: prune expired OR non-PG-member entries from shopUsersKey.
  local allShopUsers = redis.call('ZRANGE', shopUsersKey, 0, -1, 'WITHSCORES')
  for i = 1, #allShopUsers, 2 do
    local uid = allShopUsers[i]
    local score = tonumber(allShopUsers[i + 1]) or 0
    if not validUserSet[uid] or score <= nowMs then
      redis.call('ZREM', shopUsersKey, uid)
      local uLeases = hashBase .. ':m:' .. merchantId .. ':u:' .. uid .. ':leases'
      local uMeta = hashBase .. ':m:' .. merchantId .. ':u:' .. uid .. ':meta'
      local uShops = hashBase .. ':u:' .. uid .. ':shops'
      if not validUserSet[uid] then
        redis.call('DEL', uLeases, uMeta)
        redis.call('SREM', uShops, merchantId)
      else
        local expL = redis.call('ZRANGEBYSCORE', uLeases, '-inf', nowMs)
        for j = 1, #expL do
          redis.call('ZREM', uLeases, expL[j])
          redis.call('HDEL', uMeta, expL[j])
        end
        if (tonumber(redis.call('ZCARD', uLeases)) or 0) == 0 then
          redis.call('DEL', uLeases, uMeta)
          redis.call('SREM', uShops, merchantId)
        end
      end
      anyOfflinePruned = anyOfflinePruned + 1
      table.insert(prunedOfflineUids, uid)
    end
  end
else
  -- Passive read mode: NEVER delete unexpired users absent from PG snapshot; prune ONLY by Redis time.
  local expiredShopUsers = redis.call('ZRANGEBYSCORE', shopUsersKey, '-inf', nowMs)
  for i = 1, #expiredShopUsers do
    local uid = expiredShopUsers[i]
    redis.call('ZREM', shopUsersKey, uid)
    local uLeases = hashBase .. ':m:' .. merchantId .. ':u:' .. uid .. ':leases'
    local uMeta = hashBase .. ':m:' .. merchantId .. ':u:' .. uid .. ':meta'
    local uShops = hashBase .. ':u:' .. uid .. ':shops'
    local expL = redis.call('ZRANGEBYSCORE', uLeases, '-inf', nowMs)
    for j = 1, #expL do
      redis.call('ZREM', uLeases, expL[j])
      redis.call('HDEL', uMeta, expL[j])
    end
    if (tonumber(redis.call('ZCARD', uLeases)) or 0) == 0 then
      redis.call('DEL', uLeases, uMeta)
      redis.call('SREM', uShops, merchantId)
    end
    anyOfflinePruned = anyOfflinePruned + 1
    table.insert(prunedOfflineUids, uid)
  end
end

local overdueOrphan = (
  initialActiveScore ~= false
  and tonumber(initialActiveScore) <= nowMs
  and (tonumber(redis.call('ZCARD', shopUsersKey)) or 0) == 0
  and redis.call('EXISTS', dirtyKey) == 0
)

local needsReconcile = 0
if anyOfflinePruned > 0 or overdueOrphan then
  local prunedCsv = table.concat(prunedOfflineUids, ',')
  local coldHint = ((not overdueOrphan) and prunedCsv ~= '') and ('LP:' .. prunedCsv) or 'MULTI'
  liveSeq = markDirty(
    seqKey, dirtyKey, digestKey, activeShopsKey, shopUsersKey,
    merchantId, nowMs, nowMs, 1, coldHint,
    seqTtlMs, dirtyTtlMs, digestTtlMs
  )
  needsReconcile = 1
else
  syncShopActiveIndex(shopUsersKey, dirtyKey, activeShopsKey, merchantId)
end

local hasDigest = redis.call('EXISTS', digestKey)
local liveDirtyRaw = redis.call('GET', dirtyKey)
if liveDirtyRaw == false then
  liveDirtyRaw = ''
end

local res = {'OK', nowMs, liveSeq, needsReconcile, overdueOrphan and 1 or 0, hasDigest, liveDirtyRaw}
for i = 1, memberCount do
  table.insert(res, counts[i])
end
return res
`

// 8. COMMIT_SHOP_DIGEST_LUA
export const COMMIT_SHOP_DIGEST_LUA = `${LUA_HELPERS}
local seqKey = KEYS[1]
local dirtyKey = KEYS[2]
local digestKey = KEYS[3]
local msyncCdKey = KEYS[4]
local shopUsersKey = KEYS[5]
local activeShopsKey = KEYS[6]

local merchantId = ARGV[1]
local commitSeq = tonumber(ARGV[2]) or 0
local merchantDigest = ARGV[3]
local buyerShopStatus = ARGV[4]
local fallbackPrevBuyerStatus = ARGV[5] or ''
local coldProofMaxAgeMs = tonumber(ARGV[6]) or 30000
local hasOriginSeq = tonumber(ARGV[7]) or 0
local originSeq = tonumber(ARGV[8]) or 0
local hasMerchantDeduction = tonumber(ARGV[9]) or 0
local remainingRecipientCount = tonumber(ARGV[10]) or 0
local totalMerchantRecipientCount = tonumber(ARGV[11]) or 0
local cooldownMs = tonumber(ARGV[12]) or 0
local digestTtlMs = tonumber(ARGV[13])
local seqTtlMs = tonumber(ARGV[14])
local dirtyTtlMs = tonumber(ARGV[15])

if cooldownMs < 0 or digestTtlMs <= 0 or seqTtlMs < digestTtlMs or dirtyTtlMs <= 0 or commitSeq < 1 then
  return {'INVALID_ARGS', 0, 0, 0}
end

local nowMs = redisNowMs()
local liveSeq = tonumber(redis.call('GET', seqKey) or '0') or 0
if liveSeq == 0 or liveSeq ~= commitSeq then
  return {'STALE', liveSeq, 0, 0}
end

local dirtyRaw = redis.call('GET', dirtyKey)
local parsedDirty = parseDirty(dirtyRaw)
local dirtySeq = parsedDirty and parsedDirty.seq or 0
local dirtyForceFull = parsedDirty and parsedDirty.forceFull or 0
local coldOriginHint = parsedDirty and parsedDirty.hint or 'MULTI'
local originCreatedAtMs = parsedDirty and parsedDirty.createdAt or 0

local oldDigestRaw = redis.call('GET', digestKey)
local storedMerchantDigest = nil
local storedBuyerStatus = nil
if oldDigestRaw ~= false then
  local _, sm, sb = string.match(oldDigestRaw, '^([^|]+)|([^|]*)|([^|]+)$')
  storedMerchantDigest = sm
  storedBuyerStatus = sb
end

local singleOriginMatch = (hasOriginSeq == 1 and commitSeq == originSeq and liveSeq == originSeq)
local merchantChanged = false
local buyerChanged = false

if oldDigestRaw ~= false then
  merchantChanged = (storedMerchantDigest ~= merchantDigest)
  buyerChanged = (storedBuyerStatus ~= buyerShopStatus)
elseif dirtyRaw == false then
  merchantChanged = false
  buyerChanged = false
else
  merchantChanged = true
  local ageMs = nowMs - originCreatedAtMs
  local proofFresh = (originCreatedAtMs > 0 and ageMs >= 0 and ageMs <= coldProofMaxAgeMs)
  if fallbackPrevBuyerStatus ~= '' and dirtySeq == liveSeq and coldOriginHint ~= 'MULTI' and proofFresh then
    buyerChanged = (fallbackPrevBuyerStatus ~= buyerShopStatus)
  else
    buyerChanged = true
  end
end

local canDeduct = (hasMerchantDeduction == 1 and singleOriginMatch and dirtyForceFull == 0) and 1 or 0
local needsMerchantNotify = merchantChanged or (dirtyForceFull == 1)
local effectiveRemaining = (canDeduct == 1) and remainingRecipientCount or totalMerchantRecipientCount

local emitMerchant = 0
local emitAllMerchant = 0
local digestValue = tostring(liveSeq) .. '|' .. merchantDigest .. '|' .. buyerShopStatus

if (not needsMerchantNotify) or effectiveRemaining == 0 then
  redis.call('PEXPIRE', seqKey, seqTtlMs)
  redis.call('SET', digestKey, digestValue, 'PX', digestTtlMs)
  redis.call('DEL', dirtyKey)
  syncShopActiveIndex(shopUsersKey, dirtyKey, activeShopsKey, merchantId)
else
  local cdRaw = (cooldownMs > 0) and redis.call('GET', msyncCdKey) or false
  if cdRaw == false then
    emitMerchant = 1
    emitAllMerchant = (canDeduct == 1) and 0 or 1
    if cooldownMs > 0 then
      redis.call('SET', msyncCdKey, tostring(nowMs + cooldownMs), 'PX', cooldownMs)
    end
    redis.call('PEXPIRE', seqKey, seqTtlMs)
    redis.call('SET', digestKey, digestValue, 'PX', digestTtlMs)
    redis.call('DEL', dirtyKey)
    syncShopActiveIndex(shopUsersKey, dirtyKey, activeShopsKey, merchantId)
  else
    local cdExpiresAt = tonumber(cdRaw) or (nowMs + cooldownMs)
    if cdExpiresAt <= nowMs then
      cdExpiresAt = nowMs + math.max(100, cooldownMs)
    end
    local keptCreatedAt = (originCreatedAtMs > 0) and originCreatedAtMs or nowMs
    redis.call('PEXPIRE', seqKey, seqTtlMs)
    redis.call('SET', digestKey, digestValue, 'PX', digestTtlMs)
    redis.call(
      'SET',
      dirtyKey,
      tostring(liveSeq) .. '|' .. tostring(cdExpiresAt) .. '|1|MULTI|' .. tostring(keptCreatedAt),
      'PX',
      dirtyTtlMs
    )
    syncShopActiveIndex(shopUsersKey, dirtyKey, activeShopsKey, merchantId)
  end
end

return {'OK', emitMerchant, buyerChanged and 1 or 0, emitAllMerchant}
`

// 9. SWEEP_DUE_SHOPS_LUA
export const SWEEP_DUE_SHOPS_LUA = `${LUA_HELPERS}
local activeShopsKey = KEYS[1]
local batchLimit = tonumber(ARGV[1]) or 100
local nowMs = redisNowMs()

local due = redis.call('ZRANGEBYSCORE', activeShopsKey, '-inf', nowMs, 'WITHSCORES', 'LIMIT', 0, batchLimit)
local totalActive = tonumber(redis.call('ZCARD', activeShopsKey)) or 0
local oldestOverdueMs = 0
local shops = {}
for i = 1, #due, 2 do
  local mid = due[i]
  local score = tonumber(due[i + 1]) or nowMs
  table.insert(shops, mid)
  if i == 1 and nowMs > score then
    oldestOverdueMs = nowMs - score
  end
end

local res = {nowMs, totalActive, oldestOverdueMs}
for i = 1, #shops do
  table.insert(res, shops[i])
end
return res
`

// 10. DEFER_FAILED_SHOP_LUA
export const DEFER_FAILED_SHOP_LUA = `${LUA_HELPERS}
local seqKey = KEYS[1]
local dirtyKey = KEYS[2]
local digestKey = KEYS[3]
local activeShopsKey = KEYS[4]

local merchantId = ARGV[1]
local deferMs = tonumber(ARGV[2]) or 5000
local seqTtlMs = tonumber(ARGV[3])
local dirtyTtlMs = tonumber(ARGV[4])
local digestTtlMs = tonumber(ARGV[5])

local nowMs = redisNowMs()
local liveSeq = tonumber(redis.call('GET', seqKey) or '0') or 0
if liveSeq == 0 then
  liveSeq = tonumber(redis.call('INCR', seqKey))
  redis.call('PEXPIRE', seqKey, seqTtlMs)
else
  redis.call('PEXPIRE', seqKey, seqTtlMs)
end
refreshExistingDigestAndSeqTtl(digestKey, seqKey, digestTtlMs, seqTtlMs)

local oldParsed = parseDirty(redis.call('GET', dirtyKey))
local keptCreatedAt = (oldParsed ~= nil and oldParsed.createdAt > 0) and oldParsed.createdAt or nowMs
local targetAt = nowMs + deferMs

redis.call(
  'SET',
  dirtyKey,
  tostring(liveSeq) .. '|' .. tostring(targetAt) .. '|1|MULTI|' .. tostring(keptCreatedAt),
  'PX',
  dirtyTtlMs
)
redis.call('ZADD', activeShopsKey, targetAt, merchantId)
return {'OK', liveSeq, targetAt}
`

// ===========================================================================
// Typed wrappers around `runRedisCommandWithTimeout` + `RedisLike.eval`
// ===========================================================================

export function isPresenceRedisEnabled(): boolean {
  return isRedisConfigured()
}

export async function readOrInitShopSeq(
  merchantId: number,
  overrides?: Partial<PresenceTimings>,
): Promise<number> {
  const timings = resolvePresenceTimings(overrides)
  const keys = presenceKeys(merchantId)
  const raw = await runRedisCommandWithTimeout('cs_presence_read_seq', (client) =>
    client.eval(READ_SHOP_SEQ_LUA, 1, keys.seq, String(timings.seqTtlMs)),
  )
  return Number(raw)
}

export type HeartbeatLeaseResult =
  | { status: 'SESSION_REVOKED' }
  | { status: 'STALE_TENURE' }
  | {
      status: 'OK'
      nowMs: number
      prevCount: number
      nextCount: number
      expiresAtMs: number
      seq: number
      isEdge: boolean
    }

export async function heartbeatMemberLease(
  input: {
    merchantId: number
    userId: number
    sidScope: string
    leaseId: string
    tenureKey: string
    staffIdNum: number
    visibility: PresenceVisibility
    writeToken?: string
  },
  overrides?: Partial<PresenceTimings>,
): Promise<HeartbeatLeaseResult> {
  const timings = resolvePresenceTimings(overrides)
  const keys = presenceKeys(input.merchantId, input.userId)
  const compositeId = `${input.sidScope}:${input.leaseId}`
  const writeToken = input.writeToken && input.writeToken.length > 0
    ? input.writeToken
    : randomBytes(12).toString('hex')
  const raw = (await runRedisCommandWithTimeout('cs_presence_heartbeat', (client) =>
    client.eval(
      HEARTBEAT_LEASE_LUA,
      10,
      keys.memberLeases(input.userId),
      keys.memberMeta(input.userId),
      keys.memberFloor(input.userId),
      keys.shopUsers,
      keys.userShops(input.userId),
      keys.seq,
      keys.dirty,
      keys.digest,
      keys.activeShops,
      keys.revokedSid(input.sidScope),
      String(input.merchantId),
      String(input.userId),
      input.sidScope,
      compositeId,
      input.tenureKey,
      String(input.staffIdNum),
      input.visibility,
      String(timings.leaseTtlMs),
      String(timings.maxLeasesPerMember),
      String(timings.leaseKeyTtlMs),
      String(timings.userShopsTtlMs),
      String(timings.floorTtlMs),
      String(timings.seqTtlMs),
      String(timings.dirtyTtlMs),
      String(timings.digestTtlMs),
      keys.base,
      writeToken,
    ),
  )) as unknown[]

  const code = String(raw?.[0] ?? '')
  if (code === 'SESSION_REVOKED') return { status: 'SESSION_REVOKED' }
  if (code === 'STALE_TENURE') return { status: 'STALE_TENURE' }
  return {
    status: 'OK',
    nowMs: Number(raw[1]),
    prevCount: Number(raw[2]),
    nextCount: Number(raw[3]),
    expiresAtMs: Number(raw[4]),
    seq: Number(raw[5]),
    isEdge: Number(raw[6]) === 1,
  }
}

export type ReleaseLeaseResult = {
  status: 'OK' | 'MISMATCH'
  released: boolean
  prevCount: number
  nextCount: number
  seq: number
  needsReconcile: boolean
}

export async function releaseMemberLease(
  input: {
    merchantId: number
    userId: number
    sidScope: string
    leaseId: string
    expectedTenureKey: string
    expectedWriteToken?: string
  },
  overrides?: Partial<PresenceTimings>,
): Promise<ReleaseLeaseResult> {
  const timings = resolvePresenceTimings(overrides)
  const keys = presenceKeys(input.merchantId, input.userId)
  const compositeId = `${input.sidScope}:${input.leaseId}`
  const raw = (await runRedisCommandWithTimeout('cs_presence_release', (client) =>
    client.eval(
      RELEASE_LEASE_LUA,
      8,
      keys.memberLeases(input.userId),
      keys.memberMeta(input.userId),
      keys.shopUsers,
      keys.userShops(input.userId),
      keys.seq,
      keys.dirty,
      keys.digest,
      keys.activeShops,
      String(input.merchantId),
      String(input.userId),
      compositeId,
      input.expectedTenureKey,
      String(timings.leaseKeyTtlMs),
      String(timings.userShopsTtlMs),
      String(timings.seqTtlMs),
      String(timings.dirtyTtlMs),
      String(timings.digestTtlMs),
      keys.base,
      input.expectedWriteToken ?? '',
    ),
  )) as unknown[]

  const code = String(raw?.[0] ?? '')
  if (code === 'MISMATCH' || code === 'TOKEN_MISMATCH') {
    return {
      status: 'MISMATCH',
      released: false,
      prevCount: Number(raw[2]),
      nextCount: Number(raw[3]),
      seq: Number(raw[4]),
      needsReconcile: false,
    }
  }
  return {
    status: 'OK',
    released: Number(raw[1]) === 1,
    prevCount: Number(raw[2]),
    nextCount: Number(raw[3]),
    seq: Number(raw[4]),
    needsReconcile: Number(raw[5]) === 1,
  }
}

export async function revokeSessionsAndListUserShops(
  userId: number,
  revokedSessionIds: readonly string[],
  overrides?: Partial<PresenceTimings>,
): Promise<number[]> {
  const timings = resolvePresenceTimings(overrides)
  const keys = presenceKeys(0, userId)
  const nonLegacySids = [...new Set(revokedSessionIds.filter((s) => s && s !== 'legacy'))]
  const keyArgs = [keys.userShops(userId), ...nonLegacySids.map((s) => keys.revokedSid(s))]
  const raw = (await runRedisCommandWithTimeout('cs_presence_revoke_list_shops', (client) =>
    client.eval(
      REVOKE_SESSIONS_AND_LIST_SHOPS_LUA,
      keyArgs.length,
      ...keyArgs,
      String(timings.revokedSidTtlMs),
    ),
  )) as unknown[]
  if (!Array.isArray(raw)) return []
  return raw
    .map((v) => Number(v))
    .filter((n) => Number.isInteger(n) && n > 0)
}

export type ClearMemberPresenceResult = {
  prevCount: number
  nextCount: number
  originSeq: number
  transitioned: boolean
}

export async function clearMemberPresenceInShop(
  input:
    | {
        mode: 'revoke_tenure'
        merchantId: number
        userId: number
        revokedTenureKey: string
        revokedStaffIdNum: number
        prevDutyStatus: CsDutyStatus
        forceFullMerchantNotify: boolean
      }
    | {
        mode: 'rehire_floor'
        merchantId: number
        userId: number
        newStaffIdNum: number
      }
    | {
        mode: 'sessions'
        merchantId: number
        userId: number
        revokedSessionIds: readonly string[]
        forceFullMerchantNotify?: boolean
      },
  overrides?: Partial<PresenceTimings>,
): Promise<ClearMemberPresenceResult> {
  const timings = resolvePresenceTimings(overrides)
  const keys = presenceKeys(input.merchantId, input.userId)
  const forceFullArg =
    input.mode === 'revoke_tenure'
      ? input.forceFullMerchantNotify
        ? '1'
        : '0'
      : input.mode === 'sessions'
        ? input.forceFullMerchantNotify === false
          ? '0'
          : '1'
        : '1'
  const baseArgs = [
    input.mode,
    String(input.merchantId),
    String(input.userId),
    String(timings.leaseKeyTtlMs),
    String(timings.userShopsTtlMs),
    String(timings.floorTtlMs),
    String(timings.seqTtlMs),
    String(timings.dirtyTtlMs),
    String(timings.digestTtlMs),
    String(timings.revokedSidTtlMs),
    keys.base,
    forceFullArg,
  ]
  const extraArgs =
    input.mode === 'revoke_tenure'
      ? [input.revokedTenureKey, String(input.revokedStaffIdNum), input.prevDutyStatus]
      : input.mode === 'rehire_floor'
        ? [String(input.newStaffIdNum)]
        : [...new Set(input.revokedSessionIds.filter((s) => Boolean(s)))]

  const raw = (await runRedisCommandWithTimeout('cs_presence_clear', (client) =>
    client.eval(
      CLEAR_TENURE_OR_SESSIONS_LUA,
      9,
      keys.memberLeases(input.userId),
      keys.memberMeta(input.userId),
      keys.memberFloor(input.userId),
      keys.shopUsers,
      keys.userShops(input.userId),
      keys.seq,
      keys.dirty,
      keys.digest,
      keys.activeShops,
      ...baseArgs,
      ...extraArgs,
    ),
  )) as unknown[]

  return {
    prevCount: Number(raw?.[1] ?? 0),
    nextCount: Number(raw?.[2] ?? 0),
    originSeq: Number(raw?.[3] ?? 0),
    transitioned: Number(raw?.[4] ?? 0) === 1,
  }
}

export async function markShopDirtyInRedis(
  input: {
    merchantId: number
    forceFullMerchantNotify: boolean
    coldOriginHint: string
  },
  overrides?: Partial<PresenceTimings>,
): Promise<number> {
  const timings = resolvePresenceTimings(overrides)
  const keys = presenceKeys(input.merchantId)
  const raw = await runRedisCommandWithTimeout('cs_presence_mark_dirty', (client) =>
    client.eval(
      MARK_SHOP_DIRTY_LUA,
      5,
      keys.seq,
      keys.dirty,
      keys.digest,
      keys.activeShops,
      keys.shopUsers,
      String(input.merchantId),
      input.forceFullMerchantNotify ? '1' : '0',
      input.coldOriginHint,
      String(timings.seqTtlMs),
      String(timings.dirtyTtlMs),
      String(timings.digestTtlMs),
    ),
  )
  return Number(raw)
}

export type ReadAndPruneMemberInput = {
  userId: number
  dutyTenureKey: string
  staffIdNum: number
}

export type ReadAndPruneShopResult =
  | { status: 'SEQ_CONFLICT'; liveSeq: number }
  | {
      status: 'OK'
      nowMs: number
      liveSeq: number
      needsReconcile: boolean
      overdueOrphan: boolean
      hasDigest: boolean
      liveDirtyRaw: string
      counts: number[]
    }

export async function readAndPruneShopLeases(
  input: {
    merchantId: number
    mode: 'reconcile' | 'passive_read'
    expectedSeq: number
    members: readonly ReadAndPruneMemberInput[]
  },
  overrides?: Partial<PresenceTimings>,
): Promise<ReadAndPruneShopResult> {
  const timings = resolvePresenceTimings(overrides)
  const keys = presenceKeys(input.merchantId)
  const keyArgs: string[] = [
    keys.shopUsers,
    keys.seq,
    keys.dirty,
    keys.digest,
    keys.activeShops,
  ]
  const memberArgs: string[] = []
  for (const m of input.members) {
    keyArgs.push(
      keys.memberLeases(m.userId),
      keys.memberMeta(m.userId),
      keys.memberFloor(m.userId),
      keys.userShops(m.userId),
    )
    memberArgs.push(String(m.userId), m.dutyTenureKey, String(m.staffIdNum))
  }

  const raw = (await runRedisCommandWithTimeout('cs_presence_read_prune', (client) =>
    client.eval(
      READ_AND_PRUNE_SHOP_LEASES_LUA,
      keyArgs.length,
      ...keyArgs,
      input.mode,
      String(input.expectedSeq),
      String(input.merchantId),
      String(timings.leaseKeyTtlMs),
      String(timings.userShopsTtlMs),
      String(timings.seqTtlMs),
      String(timings.dirtyTtlMs),
      String(timings.digestTtlMs),
      keys.base,
      String(input.members.length),
      ...memberArgs,
    ),
  )) as unknown[]

  const code = String(raw?.[0] ?? '')
  if (code === 'SEQ_CONFLICT') {
    return { status: 'SEQ_CONFLICT', liveSeq: Number(raw[1] ?? 0) }
  }
  const counts: number[] = []
  for (let i = 0; i < input.members.length; i += 1) {
    counts.push(Number(raw[7 + i] ?? 0))
  }
  return {
    status: 'OK',
    nowMs: Number(raw[1]),
    liveSeq: Number(raw[2]),
    needsReconcile: Number(raw[3]) === 1,
    overdueOrphan: Number(raw[4]) === 1,
    hasDigest: Number(raw[5]) === 1,
    liveDirtyRaw: String(raw[6] ?? ''),
    counts,
  }
}

export type CommitShopDigestResult =
  | { status: 'STALE'; liveSeq: number }
  | {
      status: 'OK'
      emitMerchant: boolean
      emitBuyer: boolean
      emitAllMerchant: boolean
    }

export async function commitShopDigest(
  input: {
    merchantId: number
    commitSeq: number
    merchantDigest: string
    buyerShopStatus: ConcreteShopCsStatus
    fallbackPrevBuyerStatus: ConcreteShopCsStatus | ''
    hasOriginSeq: boolean
    originSeq: number
    hasMerchantDeduction: boolean
    remainingRecipientCount: number
    totalMerchantRecipientCount: number
  },
  overrides?: Partial<PresenceTimings>,
): Promise<CommitShopDigestResult> {
  const timings = resolvePresenceTimings(overrides)
  const keys = presenceKeys(input.merchantId)
  const raw = (await runRedisCommandWithTimeout('cs_presence_commit_digest', (client) =>
    client.eval(
      COMMIT_SHOP_DIGEST_LUA,
      6,
      keys.seq,
      keys.dirty,
      keys.digest,
      keys.msyncCd,
      keys.shopUsers,
      keys.activeShops,
      String(input.merchantId),
      String(input.commitSeq),
      input.merchantDigest,
      input.buyerShopStatus,
      input.fallbackPrevBuyerStatus,
      String(timings.coldProofMaxAgeMs),
      input.hasOriginSeq ? '1' : '0',
      String(input.originSeq),
      input.hasMerchantDeduction ? '1' : '0',
      String(input.remainingRecipientCount),
      String(input.totalMerchantRecipientCount),
      String(timings.merchantSyncCooldownMs),
      String(timings.digestTtlMs),
      String(timings.seqTtlMs),
      String(timings.dirtyTtlMs),
    ),
  )) as unknown[]

  const code = String(raw?.[0] ?? '')
  if (code !== 'OK') {
    return { status: 'STALE', liveSeq: Number(raw?.[1] ?? 0) }
  }
  return {
    status: 'OK',
    emitMerchant: Number(raw[1]) === 1,
    emitBuyer: Number(raw[2]) === 1,
    emitAllMerchant: Number(raw[3]) === 1,
  }
}

export type SweepDueShopsResult = {
  nowMs: number
  totalActiveShops: number
  oldestOverdueMs: number
  dueMerchantIds: number[]
}

export async function sweepDueShopsInRedis(batchLimit = 100): Promise<SweepDueShopsResult> {
  const keys = presenceKeys(0)
  const raw = (await runRedisCommandWithTimeout('cs_presence_sweep_due', (client) =>
    client.eval(SWEEP_DUE_SHOPS_LUA, 1, keys.activeShops, String(batchLimit)),
  )) as unknown[]
  const nowMs = Number(raw?.[0] ?? 0)
  const totalActiveShops = Number(raw?.[1] ?? 0)
  const oldestOverdueMs = Number(raw?.[2] ?? 0)
  const dueMerchantIds: number[] = []
  if (Array.isArray(raw)) {
    for (let i = 3; i < raw.length; i += 1) {
      const id = Number(raw[i])
      if (Number.isInteger(id) && id > 0) dueMerchantIds.push(id)
    }
  }
  return { nowMs, totalActiveShops, oldestOverdueMs, dueMerchantIds }
}

export async function deferFailedShopInRedis(
  merchantId: number,
  deferMs = 5_000,
  overrides?: Partial<PresenceTimings>,
): Promise<void> {
  const timings = resolvePresenceTimings(overrides)
  const keys = presenceKeys(merchantId)
  await runRedisCommandWithTimeout('cs_presence_defer_failed', (client) =>
    client.eval(
      DEFER_FAILED_SHOP_LUA,
      4,
      keys.seq,
      keys.dirty,
      keys.digest,
      keys.activeShops,
      String(merchantId),
      String(deferMs),
      String(timings.seqTtlMs),
      String(timings.dirtyTtlMs),
      String(timings.digestTtlMs),
    ),
  )
}
