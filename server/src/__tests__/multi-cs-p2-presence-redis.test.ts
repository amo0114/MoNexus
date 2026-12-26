import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { config } from '../config/index.js'
import {
  buildCanonicalMerchantDigest,
  CLEAR_TENURE_OR_SESSIONS_LUA,
  clearMemberPresenceInShop,
  COMMIT_SHOP_DIGEST_LUA,
  commitShopDigest,
  DEFER_FAILED_SHOP_LUA,
  deferFailedShopInRedis,
  HEARTBEAT_LEASE_LUA,
  heartbeatMemberLease,
  MARK_SHOP_DIRTY_LUA,
  markShopDirtyInRedis,
  presenceHashBase,
  presenceKeys,
  READ_AND_PRUNE_SHOP_LEASES_LUA,
  READ_SHOP_SEQ_LUA,
  readAndPruneShopLeases,
  readOrInitShopSeq,
  RELEASE_LEASE_LUA,
  releaseMemberLease,
  resolvePresenceTimings,
  REVOKE_SESSIONS_AND_LIST_SHOPS_LUA,
  SWEEP_DUE_SHOPS_LUA,
} from '../lib/csPresence.js'
import {
  clearPresenceAfterStaffRevoked,
  clearPresenceForRevokedSessions,
  findActiveShopBuyerRecipients,
  loadShopPresencePgSnapshot,
  merchantCanHandleManualCs,
  readBuyerShopCsStatus,
  readMerchantShopPresence,
  reconcileAndPublishShopPresence,
  syncPresenceAfterDutyStatusChange,
} from '../lib/csPresenceSync.js'
import { csPresenceSyncTotal } from '../lib/metrics.js'
import { prisma } from '../lib/prisma.js'
import * as realtimeCsSync from '../lib/realtimeCsSync.js'
import {
  __resetRedisForTests,
  __setRedisForTests,
  getRedis,
  isRedisConfigured,
  quitRedis,
  runRedisCommandWithTimeout,
  type RedisLike,
} from '../lib/redis.js'
import { createBan, releaseBan } from '../modules/accountGovernance/service.js'
import { hashAuthToken } from '../modules/auth/credentialPrimitives.js'
import { changePassword, resetPasswordWithToken } from '../modules/auth/passwordService.js'
import { refreshAccessToken, revokeRefreshToken } from '../modules/auth/service.js'
import {
  revokeOtherSessions,
  revokeOwnedNonCurrentSession,
} from '../modules/auth/sessionService.js'
import { merchantCapabilities } from '../modules/merchantGovernance/accessPolicy.js'
import { decideMerchant } from '../modules/merchantGovernance/lifecycle.js'
import { heartbeatMerchantPresence } from '../modules/support/csPresenceService.js'
import {
  runCsPresenceExpirySweepBatch,
  startCsPresenceSweepCron,
  stopCsPresenceSweepCron,
} from '../modules/support/csPresenceSweepCron.js'
import { acceptInvite, createInvite, removeStaff } from '../modules/support/merchantMembers.js'
import {
  api,
  authHeader,
  createTestMerchant,
  createTestProduct,
  createTestUser,
  loginAs,
} from './helpers.js'

const REAL_REDIS_MODE = config.redisEnabled === true
if (process.env.REQUIRE_REAL_REDIS_TESTS === 'true' && !REAL_REDIS_MODE) {
  throw new Error('Real Redis checks must not be skipped (set REDIS_ENABLED=true and a reachable REDIS_URL)')
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function makeLeaseId(tag: string) {
  return `lease_${tag}_${randomUUID().replace(/-/g, '').slice(0, 16)}`
}

function makeTicketNo() {
  return `MNTK20261226-${randomUUID().replace(/-/g, '').toUpperCase().slice(0, 12)}`
}

function decodeJwtSid(accessToken: string): string {
  const payload = JSON.parse(Buffer.from(accessToken.split('.')[1], 'base64url').toString('utf8')) as { sid?: string }
  if (!payload.sid) throw new Error('Expected sid in test JWT')
  return payload.sid
}

/**
 * In-memory single-slot RedisLua emulator used ONLY when running in PG-only CI
 * shards (`REDIS_ENABLED=false`). Faithfully executes the exact semantics of all
 * 10 `csPresence.ts` Lua scripts via `RedisLike.eval` so CI asserts real script
 * invocation and state transitions; local real-Redis runs (`REDIS_ENABLED=true
 * REQUIRE_REAL_REDIS_TESTS=true`) bypass this completely and execute against
 * Redis 7.
 */
class FakePresenceRedis implements RedisLike {
  status = 'ready'
  evalCalls = 0
  private strings = new Map<string, { val: string; expiresAt: number | null }>()
  private zsets = new Map<string, { map: Map<string, number>; expiresAt: number | null }>()
  private hashes = new Map<string, { map: Map<string, string>; expiresAt: number | null }>()
  private sets = new Map<string, { set: Set<string>; expiresAt: number | null }>()

  private nowMs() {
    return Date.now()
  }

  private purgeIfExpired(key: string) {
    const now = this.nowMs()
    const s = this.strings.get(key)
    if (s && s.expiresAt !== null && s.expiresAt <= now) this.strings.delete(key)
    const z = this.zsets.get(key)
    if (z && z.expiresAt !== null && z.expiresAt <= now) this.zsets.delete(key)
    const h = this.hashes.get(key)
    if (h && h.expiresAt !== null && h.expiresAt <= now) this.hashes.delete(key)
    const st = this.sets.get(key)
    if (st && st.expiresAt !== null && st.expiresAt <= now) this.sets.delete(key)
  }

  private existsKey(key: string): boolean {
    this.purgeIfExpired(key)
    return this.strings.has(key) || this.zsets.has(key) || this.hashes.has(key) || this.sets.has(key)
  }

  private pttlKey(key: string): number {
    this.purgeIfExpired(key)
    const entry = this.strings.get(key) ?? this.zsets.get(key) ?? this.hashes.get(key) ?? this.sets.get(key)
    if (!entry) return -2
    if (entry.expiresAt === null) return -1
    return Math.max(0, entry.expiresAt - this.nowMs())
  }

  private pexpireKey(key: string, ttlMs: number) {
    this.purgeIfExpired(key)
    const exp = this.nowMs() + ttlMs
    const entry = this.strings.get(key) ?? this.zsets.get(key) ?? this.hashes.get(key) ?? this.sets.get(key)
    if (entry) entry.expiresAt = exp
  }

  private getStr(key: string): string | null {
    this.purgeIfExpired(key)
    return this.strings.get(key)?.val ?? null
  }

  private setStr(key: string, val: string, ttlMs: number | null = null) {
    this.zsets.delete(key)
    this.hashes.delete(key)
    this.sets.delete(key)
    this.strings.set(key, { val, expiresAt: ttlMs !== null ? this.nowMs() + ttlMs : null })
  }

  private incrStr(key: string): number {
    this.purgeIfExpired(key)
    const cur = this.strings.get(key)
    const next = (cur ? Number(cur.val) || 0 : 0) + 1
    this.strings.set(key, { val: String(next), expiresAt: cur?.expiresAt ?? null })
    return next
  }

  private delKey(...keys: string[]): number {
    let n = 0
    for (const k of keys) {
      if (this.strings.delete(k) || this.zsets.delete(k) || this.hashes.delete(k) || this.sets.delete(k)) n += 1
    }
    return n
  }

  private getZset(key: string, create = false) {
    this.purgeIfExpired(key)
    let entry = this.zsets.get(key)
    if (!entry && create) {
      entry = { map: new Map(), expiresAt: null }
      this.zsets.set(key, entry)
    }
    return entry
  }

  private getHash(key: string, create = false) {
    this.purgeIfExpired(key)
    let entry = this.hashes.get(key)
    if (!entry && create) {
      entry = { map: new Map(), expiresAt: null }
      this.hashes.set(key, entry)
    }
    return entry
  }

  private getSet(key: string, create = false) {
    this.purgeIfExpired(key)
    let entry = this.sets.get(key)
    if (!entry && create) {
      entry = { set: new Set(), expiresAt: null }
      this.sets.set(key, entry)
    }
    return entry
  }

  private zadd(key: string, score: number, member: string) {
    this.getZset(key, true)!.map.set(member, score)
  }

  private zrem(key: string, member: string): number {
    const z = this.getZset(key)
    if (!z) return 0
    const removed = z.map.delete(member) ? 1 : 0
    if (z.map.size === 0) this.zsets.delete(key)
    return removed
  }

  private zscore(key: string, member: string): number | null {
    const z = this.getZset(key)
    if (!z || !z.map.has(member)) return null
    return z.map.get(member)!
  }

  private zcard(key: string): number {
    return this.getZset(key)?.map.size ?? 0
  }

  private zrangeSorted(key: string): Array<[string, number]> {
    const z = this.getZset(key)
    if (!z) return []
    return [...z.map.entries()].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))
  }

  private zrangeByScoreMax(key: string, maxScore: number): Array<[string, number]> {
    return this.zrangeSorted(key).filter(([, s]) => s <= maxScore)
  }

  private zpopMin(key: string): [string, number] | null {
    const sorted = this.zrangeSorted(key)
    if (sorted.length === 0) return null
    const [m, s] = sorted[0]
    this.zrem(key, m)
    return [m, s]
  }

  private hset(key: string, field: string, value: string) {
    this.getHash(key, true)!.map.set(field, value)
  }

  private hget(key: string, field: string): string | null {
    return this.getHash(key)?.map.get(field) ?? null
  }

  private hdel(key: string, field: string) {
    const h = this.getHash(key)
    if (!h) return
    h.map.delete(field)
    if (h.map.size === 0) this.hashes.delete(key)
  }

  private hgetallEntries(key: string): Array<[string, string]> {
    const h = this.getHash(key)
    return h ? [...h.map.entries()] : []
  }

  private sadd(key: string, member: string) {
    this.getSet(key, true)!.set.add(member)
  }

  private srem(key: string, member: string) {
    const st = this.getSet(key)
    if (!st) return
    st.set.delete(member)
    if (st.set.size === 0) this.sets.delete(key)
  }

  private smembers(key: string): string[] {
    return [...(this.getSet(key)?.set ?? [])]
  }

  private sismember(key: string, member: string): number {
    return this.getSet(key)?.set.has(member) ? 1 : 0
  }

  private parseDirty(raw: string | null) {
    if (!raw) return null
    const parts = raw.split('|')
    if (parts.length !== 5) return { seq: 0, due: 0, forceFull: 1, hint: 'MULTI', createdAt: 0 }
    return {
      seq: Number(parts[0]) || 0,
      due: Number(parts[1]) || 0,
      forceFull: (Number(parts[2]) || 0) === 1 ? 1 : 0,
      hint: parts[3] || 'MULTI',
      createdAt: Number(parts[4]) || 0,
    }
  }

  private refreshExistingDigestAndSeqTtl(digestKey: string, seqKey: string, digestTtlMs: number, seqTtlMs: number) {
    if (this.existsKey(digestKey)) this.pexpireKey(digestKey, digestTtlMs)
    if (this.existsKey(seqKey)) this.pexpireKey(seqKey, seqTtlMs)
  }

  private syncShopActiveIndex(shopUsersKey: string, dirtyKey: string, activeShopsKey: string, merchantId: string) {
    const sorted = this.zrangeSorted(shopUsersKey)
    const usersMin = sorted.length > 0 ? sorted[0][1] : null
    const parsed = this.parseDirty(this.getStr(dirtyKey))
    const dirtyDue = parsed ? parsed.due : null
    if (usersMin === null && dirtyDue === null) {
      this.zrem(activeShopsKey, merchantId)
    } else {
      const score = usersMin === null ? dirtyDue! : dirtyDue === null ? usersMin : Math.min(usersMin, dirtyDue)
      this.zadd(activeShopsKey, score, merchantId)
    }
  }

  private recomputeMemberIndex(
    leasesKey: string,
    metaKey: string,
    shopUsersKey: string,
    userShopsKey: string,
    merchantId: string,
    userId: string,
    nowMs: number,
    leaseKeyTtlMs: number,
    userShopsTtlMs: number,
  ): number {
    for (const [m] of this.zrangeByScoreMax(leasesKey, nowMs)) {
      this.zrem(leasesKey, m)
      this.hdel(metaKey, m)
    }
    const nextCount = this.zcard(leasesKey)
    if (nextCount === 0) {
      this.delKey(leasesKey, metaKey)
      this.zrem(shopUsersKey, userId)
      this.srem(userShopsKey, merchantId)
    } else {
      const sorted = this.zrangeSorted(leasesKey)
      const maxScore = sorted[sorted.length - 1][1]
      this.zadd(shopUsersKey, maxScore, userId)
      this.sadd(userShopsKey, merchantId)
      this.pexpireKey(userShopsKey, userShopsTtlMs)
      this.pexpireKey(leasesKey, leaseKeyTtlMs)
      this.pexpireKey(metaKey, leaseKeyTtlMs)
      this.pexpireKey(shopUsersKey, leaseKeyTtlMs)
    }
    return nextCount
  }

  private pruneOtherExpiredShopUsers(
    shopUsersKey: string,
    hashBase: string,
    merchantId: string,
    skipUserId: string,
    nowMs: number,
  ): number {
    let pruned = 0
    for (const [uid] of this.zrangeByScoreMax(shopUsersKey, nowMs)) {
      if (uid === skipUserId) continue
      this.zrem(shopUsersKey, uid)
      const uLeases = `${hashBase}:m:${merchantId}:u:${uid}:leases`
      const uMeta = `${hashBase}:m:${merchantId}:u:${uid}:meta`
      const uShops = `${hashBase}:u:${uid}:shops`
      for (const [m] of this.zrangeByScoreMax(uLeases, nowMs)) {
        this.zrem(uLeases, m)
        this.hdel(uMeta, m)
      }
      if (this.zcard(uLeases) === 0) {
        this.delKey(uLeases, uMeta)
        this.srem(uShops, merchantId)
      }
      pruned += 1
    }
    return pruned
  }

  private markDirty(
    seqKey: string,
    dirtyKey: string,
    digestKey: string,
    activeShopsKey: string,
    shopUsersKey: string,
    merchantId: string,
    nowMs: number,
    dueAtMs: number,
    newForceFull: number,
    newColdHint: string,
    seqTtlMs: number,
    dirtyTtlMs: number,
    digestTtlMs: number,
  ): number {
    const newSeq = this.incrStr(seqKey)
    this.pexpireKey(seqKey, seqTtlMs)
    if (this.existsKey(digestKey)) this.pexpireKey(digestKey, digestTtlMs)
    const oldRaw = this.getStr(dirtyKey)
    const oldParsed = this.parseDirty(oldRaw)
    const mergedForceFull = oldRaw !== null || newForceFull === 1 ? 1 : 0
    const mergedColdHint = oldRaw === null && newColdHint && newColdHint !== 'MULTI' ? newColdHint : 'MULTI'
    const originCreatedAt = oldParsed && oldParsed.createdAt > 0 ? oldParsed.createdAt : nowMs
    this.setStr(
      dirtyKey,
      `${newSeq}|${dueAtMs}|${mergedForceFull}|${mergedColdHint}|${originCreatedAt}`,
      dirtyTtlMs,
    )
    this.syncShopActiveIndex(shopUsersKey, dirtyKey, activeShopsKey, merchantId)
    return newSeq
  }

  async get(key: string) {
    return this.getStr(key)
  }

  async set(key: string, value: string, ...args: unknown[]) {
    let ttlMs: number | null = null
    for (let i = 0; i < args.length; i += 1) {
      if (args[i] === 'PX') ttlMs = Number(args[i + 1])
      if (args[i] === 'EX') ttlMs = Number(args[i + 1]) * 1000
    }
    this.setStr(key, value, ttlMs)
    return 'OK'
  }

  async del(...keys: string[]) {
    return this.delKey(...keys)
  }

  async incr(key: string) {
    return this.incrStr(key)
  }

  async ping() {
    return 'PONG'
  }

  async eval(script: string, numberOfKeys: number, ...rest: string[]): Promise<unknown> {
    this.evalCalls += 1
    const KEYS = rest.slice(0, numberOfKeys)
    const ARGV = rest.slice(numberOfKeys)
    const nowMs = this.nowMs()

    if (script === READ_SHOP_SEQ_LUA) {
      const [seqKey] = KEYS
      const seqTtlMs = Number(ARGV[0])
      const v = this.getStr(seqKey)
      if (v === null) {
        const s = this.incrStr(seqKey)
        this.pexpireKey(seqKey, seqTtlMs)
        return s
      }
      return Number(v)
    }

    if (script === HEARTBEAT_LEASE_LUA) {
      const [
        leasesKey, metaKey, floorKey, shopUsersKey, userShopsKey,
        seqKey, dirtyKey, digestKey, activeShopsKey, revokedSidKey,
      ] = KEYS
      const [
        merchantId, userId, sidScope, compositeId, tenureKey,
        staffIdStr, visibility, ttlStr, maxLeasesStr, leaseKeyTtlStr,
        userShopsTtlStr, floorTtlStr, seqTtlStr, dirtyTtlStr, digestTtlStr, hashBase, writeToken = '',
      ] = ARGV
      const staffIdNum = Number(staffIdStr) || 0
      const ttlMs = Number(ttlStr)
      const maxLeases = Number(maxLeasesStr)
      const leaseKeyTtlMs = Number(leaseKeyTtlStr)
      const userShopsTtlMs = Number(userShopsTtlStr)
      const floorTtlMs = Number(floorTtlStr)
      const seqTtlMs = Number(seqTtlStr)
      const dirtyTtlMs = Number(dirtyTtlStr)
      const digestTtlMs = Number(digestTtlStr)

      if (sidScope !== 'legacy' && this.existsKey(revokedSidKey)) return ['SESSION_REVOKED']
      const floorVal = Number(this.getStr(floorKey) ?? '0') || 0
      if (staffIdNum > 0 && staffIdNum < floorVal) return ['STALE_TENURE']
      if (staffIdNum > floorVal) this.setStr(floorKey, String(staffIdNum), floorTtlMs)
      else if (floorVal > 0) this.pexpireKey(floorKey, floorTtlMs)

      for (const [m] of this.zrangeByScoreMax(leasesKey, nowMs)) {
        this.zrem(leasesKey, m)
        this.hdel(metaKey, m)
      }
      let prunedTenure = 0
      for (const [field, val] of this.hgetallEntries(metaKey)) {
        const [mTenure, mStaff] = val.split('|')
        const embStaff = Number(mStaff || '0') || 0
        if ((staffIdNum > 0 && embStaff < staffIdNum) || (staffIdNum === 0 && mTenure !== tenureKey)) {
          this.zrem(leasesKey, field)
          this.hdel(metaKey, field)
          prunedTenure += 1
        }
      }
      const prevCount = this.zcard(leasesKey)
      const prunedOther = this.pruneOtherExpiredShopUsers(shopUsersKey, hashBase, merchantId, userId, nowMs)

      if (this.zscore(leasesKey, compositeId) === null) {
        while (this.zcard(leasesKey) >= maxLeases) {
          const popped = this.zpopMin(leasesKey)
          if (popped) this.hdel(metaKey, popped[0])
          else break
        }
      }
      const expiresAtMs = nowMs + ttlMs
      this.zadd(leasesKey, expiresAtMs, compositeId)
      this.hset(metaKey, compositeId, `${tenureKey}|${staffIdNum}|${sidScope}|${visibility}|${writeToken}`)
      const nextCount = this.recomputeMemberIndex(
        leasesKey, metaKey, shopUsersKey, userShopsKey,
        merchantId, userId, nowMs, leaseKeyTtlMs, userShopsTtlMs,
      )
      this.refreshExistingDigestAndSeqTtl(digestKey, seqKey, digestTtlMs, seqTtlMs)
      const isEdge = prevCount === 0 || prunedTenure > 0 || prunedOther > 0 ? 1 : 0
      let liveSeq = Number(this.getStr(seqKey) ?? '0') || 0
      if (isEdge === 1) {
        const coldHint = prevCount === 0 && prunedOther === 0 && prunedTenure === 0 ? `LO:${userId}` : 'MULTI'
        liveSeq = this.markDirty(
          seqKey, dirtyKey, digestKey, activeShopsKey, shopUsersKey,
          merchantId, nowMs, nowMs, 1, coldHint, seqTtlMs, dirtyTtlMs, digestTtlMs,
        )
      } else {
        this.syncShopActiveIndex(shopUsersKey, dirtyKey, activeShopsKey, merchantId)
      }
      return ['OK', nowMs, prevCount, nextCount, expiresAtMs, liveSeq, isEdge]
    }

    if (script === RELEASE_LEASE_LUA) {
      const [leasesKey, metaKey, shopUsersKey, userShopsKey, seqKey, dirtyKey, digestKey, activeShopsKey] = KEYS
      const [
        merchantId, userId, compositeId, expectedTenureKey,
        leaseKeyTtlStr, userShopsTtlStr, seqTtlStr, dirtyTtlStr, digestTtlStr, hashBase,
        expectedWriteToken = '',
      ] = ARGV
      const leaseKeyTtlMs = Number(leaseKeyTtlStr)
      const userShopsTtlMs = Number(userShopsTtlStr)
      const seqTtlMs = Number(seqTtlStr)
      const dirtyTtlMs = Number(dirtyTtlStr)
      const digestTtlMs = Number(digestTtlStr)

      const initialActiveScore = this.zscore(activeShopsKey, merchantId)
      const hadEntryBefore = this.zscore(shopUsersKey, userId) !== null || this.zcard(leasesKey) > 0

      const expiredSelf = this.zrangeByScoreMax(leasesKey, nowMs)
      const prunedSelfExpired = expiredSelf.length
      for (const [m] of expiredSelf) {
        this.zrem(leasesKey, m)
        this.hdel(metaKey, m)
      }
      const prevCount = this.zcard(leasesKey)
      let liveSeq = Number(this.getStr(seqKey) ?? '0') || 0

      const existingMeta = this.hget(metaKey, compositeId)
      if (existingMeta !== null) {
        const metaParts = existingMeta.split('|')
        const mTenure = metaParts[0]
        if (mTenure !== expectedTenureKey) return ['MISMATCH', 0, prevCount, prevCount, liveSeq, 0]
        if (expectedWriteToken !== '') {
          const mWriteToken = metaParts[4] ?? ''
          if (mWriteToken !== expectedWriteToken) return ['TOKEN_MISMATCH', 0, prevCount, prevCount, liveSeq, 0]
        }
      }
      const removed = this.zrem(leasesKey, compositeId)
      this.hdel(metaKey, compositeId)
      const prunedOther = this.pruneOtherExpiredShopUsers(shopUsersKey, hashBase, merchantId, userId, nowMs)
      const nextCount = this.recomputeMemberIndex(
        leasesKey, metaKey, shopUsersKey, userShopsKey,
        merchantId, userId, nowMs, leaseKeyTtlMs, userShopsTtlMs,
      )
      this.refreshExistingDigestAndSeqTtl(digestKey, seqKey, digestTtlMs, seqTtlMs)
      const wentOffline = hadEntryBefore && nextCount === 0
      const selfNaturalExpiry = hadEntryBefore && prevCount === 0 && nextCount === 0
      const overdueOrphan =
        initialActiveScore !== null
        && initialActiveScore <= nowMs
        && this.zcard(shopUsersKey) === 0
        && !this.existsKey(dirtyKey)
      const needsReconcile = wentOffline || prunedOther > 0 || overdueOrphan
      if (needsReconcile) {
        const coldHint =
          wentOffline && prunedOther === 0 && !overdueOrphan
            ? selfNaturalExpiry
              ? `LP:${userId}`
              : `LF:${userId}`
            : 'MULTI'
        liveSeq = this.markDirty(
          seqKey, dirtyKey, digestKey, activeShopsKey, shopUsersKey,
          merchantId, nowMs, nowMs, 1, coldHint, seqTtlMs, dirtyTtlMs, digestTtlMs,
        )
      } else {
        this.syncShopActiveIndex(shopUsersKey, dirtyKey, activeShopsKey, merchantId)
      }
      return ['OK', removed > 0 ? 1 : 0, prevCount, nextCount, liveSeq, needsReconcile ? 1 : 0]
    }

    if (script === REVOKE_SESSIONS_AND_LIST_SHOPS_LUA) {
      const userShopsKey = KEYS[0]
      const ttlMs = Number(ARGV[0])
      for (let i = 1; i < KEYS.length; i += 1) {
        this.setStr(KEYS[i], '1', ttlMs)
      }
      return this.smembers(userShopsKey)
    }

    if (script === CLEAR_TENURE_OR_SESSIONS_LUA) {
      const [leasesKey, metaKey, floorKey, shopUsersKey, userShopsKey, seqKey, dirtyKey, digestKey, activeShopsKey] = KEYS
      const mode = ARGV[0]
      const merchantId = ARGV[1]
      const userId = ARGV[2]
      const leaseKeyTtlMs = Number(ARGV[3])
      const userShopsTtlMs = Number(ARGV[4])
      const floorTtlMs = Number(ARGV[5])
      const seqTtlMs = Number(ARGV[6])
      const dirtyTtlMs = Number(ARGV[7])
      const digestTtlMs = Number(ARGV[8])
      const revokedSidTtlMs = Number(ARGV[9])
      const hashBase = ARGV[10]
      const newForceFull = Number(ARGV[11])
      const initialActiveScore = this.zscore(activeShopsKey, merchantId)
      const hadEntryBefore = this.zscore(shopUsersKey, userId) !== null || this.zcard(leasesKey) > 0
      const expiredSelf = this.zrangeByScoreMax(leasesKey, nowMs)
      const prunedSelfExpired = expiredSelf.length
      for (const [m] of expiredSelf) {
        this.zrem(leasesKey, m)
        this.hdel(metaKey, m)
      }
      const prevCount = this.zcard(leasesKey)
      const prunedOther = this.pruneOtherExpiredShopUsers(shopUsersKey, hashBase, merchantId, userId, nowMs)
      let liveSeq = Number(this.getStr(seqKey) ?? '0') || 0

      if (mode === 'revoke_tenure') {
        const revokedTenureKey = ARGV[12]
        const revokedStaffIdNum = Number(ARGV[13]) || 0
        const prevDutyStatus = ARGV[14] || 'offline'
        const floorVal = Number(this.getStr(floorKey) ?? '0') || 0
        this.setStr(floorKey, String(Math.max(floorVal, revokedStaffIdNum + 1)), floorTtlMs)
        let removedMatching = 0
        for (const [field, val] of this.hgetallEntries(metaKey)) {
          const [mTenure, mStaff] = val.split('|')
          const embStaff = Number(mStaff || '0') || 0
          if (mTenure === revokedTenureKey || embStaff <= revokedStaffIdNum) {
            this.zrem(leasesKey, field)
            this.hdel(metaKey, field)
            removedMatching += 1
          }
        }
        const nextCount = this.recomputeMemberIndex(
          leasesKey, metaKey, shopUsersKey, userShopsKey,
          merchantId, userId, nowMs, leaseKeyTtlMs, userShopsTtlMs,
        )
        const selfNaturalExpiry = hadEntryBefore && prevCount === 0 && nextCount === 0
        const overdueOrphan =
          initialActiveScore !== null
          && initialActiveScore <= nowMs
          && this.zcard(shopUsersKey) === 0
          && !this.existsKey(dirtyKey)
        const effectiveForceFull = newForceFull === 1 || prunedOther > 0 || overdueOrphan || selfNaturalExpiry ? 1 : 0
        const coldHint =
          prunedOther === 0 && !overdueOrphan && nextCount === 0 && !selfNaturalExpiry && prunedSelfExpired === 0
            ? `MR:${revokedStaffIdNum}:${prevDutyStatus}:${removedMatching > 0 ? '1' : '0'}`
            : 'MULTI'
        liveSeq = this.markDirty(
          seqKey, dirtyKey, digestKey, activeShopsKey, shopUsersKey,
          merchantId, nowMs, nowMs, effectiveForceFull, coldHint, seqTtlMs, dirtyTtlMs, digestTtlMs,
        )
        return ['OK', prevCount, nextCount, liveSeq, 1]
      }

      if (mode === 'rehire_floor') {
        const newStaffIdNum = Number(ARGV[12]) || 0
        const floorVal = Number(this.getStr(floorKey) ?? '0') || 0
        this.setStr(floorKey, String(Math.max(floorVal, newStaffIdNum)), floorTtlMs)
        for (const [field, val] of this.hgetallEntries(metaKey)) {
          const [, mStaff] = val.split('|')
          if ((Number(mStaff || '0') || 0) < newStaffIdNum) {
            this.zrem(leasesKey, field)
            this.hdel(metaKey, field)
          }
        }
        const nextCount = this.recomputeMemberIndex(
          leasesKey, metaKey, shopUsersKey, userShopsKey,
          merchantId, userId, nowMs, leaseKeyTtlMs, userShopsTtlMs,
        )
        const coldHint = prunedOther === 0 ? `MA:${userId}` : 'MULTI'
        liveSeq = this.markDirty(
          seqKey, dirtyKey, digestKey, activeShopsKey, shopUsersKey,
          merchantId, nowMs, nowMs, 1, coldHint, seqTtlMs, dirtyTtlMs, digestTtlMs,
        )
        return ['OK', prevCount, nextCount, liveSeq, 1]
      }

      if (mode === 'sessions') {
        const targetSet = new Set<string>()
        for (let i = 12; i < ARGV.length; i += 1) {
          const sid = ARGV[i]
          if (sid) {
            targetSet.add(sid)
            if (sid !== 'legacy') this.setStr(`${hashBase}:revoked_sid:${sid}`, '1', revokedSidTtlMs)
          }
        }
        for (const [field, val] of this.hgetallEntries(metaKey)) {
          const mSid = val.split('|')[2]
          if (mSid && targetSet.has(mSid)) {
            this.zrem(leasesKey, field)
            this.hdel(metaKey, field)
          }
        }
        const nextCount = this.recomputeMemberIndex(
          leasesKey, metaKey, shopUsersKey, userShopsKey,
          merchantId, userId, nowMs, leaseKeyTtlMs, userShopsTtlMs,
        )
        const wentOffline = hadEntryBefore && nextCount === 0
        const selfNaturalExpiry = hadEntryBefore && prevCount === 0 && nextCount === 0
        const overdueOrphan =
          initialActiveScore !== null
          && initialActiveScore <= nowMs
          && this.zcard(shopUsersKey) === 0
          && !this.existsKey(dirtyKey)
        let transitioned = 0
        if (wentOffline || prunedOther > 0 || overdueOrphan) {
          const effectiveForceFull = newForceFull === 1 || prunedOther > 0 || overdueOrphan || selfNaturalExpiry ? 1 : 0
          const coldHint =
            effectiveForceFull === 1 && wentOffline && prunedOther === 0 && !overdueOrphan
              ? selfNaturalExpiry
                ? `LP:${userId}`
                : `LF:${userId}`
              : 'MULTI'
          liveSeq = this.markDirty(
            seqKey, dirtyKey, digestKey, activeShopsKey, shopUsersKey,
            merchantId, nowMs, nowMs, effectiveForceFull, coldHint, seqTtlMs, dirtyTtlMs, digestTtlMs,
          )
          transitioned = 1
        } else {
          this.syncShopActiveIndex(shopUsersKey, dirtyKey, activeShopsKey, merchantId)
        }
        return ['OK', prevCount, nextCount, liveSeq, transitioned]
      }
      return ['INVALID_MODE', 0, 0, liveSeq, 0]
    }

    if (script === MARK_SHOP_DIRTY_LUA) {
      const [seqKey, dirtyKey, digestKey, activeShopsKey, shopUsersKey] = KEYS
      const [merchantId, forceFullStr, coldHint, seqTtlStr, dirtyTtlStr, digestTtlStr] = ARGV
      return this.markDirty(
        seqKey, dirtyKey, digestKey, activeShopsKey, shopUsersKey,
        merchantId, nowMs, nowMs, Number(forceFullStr), coldHint || 'MULTI',
        Number(seqTtlStr), Number(dirtyTtlStr), Number(digestTtlStr),
      )
    }

    if (script === READ_AND_PRUNE_SHOP_LEASES_LUA) {
      const [shopUsersKey, seqKey, dirtyKey, digestKey, activeShopsKey] = KEYS
      const [
        mode, expectedSeqStr, merchantId, leaseKeyTtlStr, userShopsTtlStr,
        seqTtlStr, dirtyTtlStr, digestTtlStr, hashBase, memberCountStr,
      ] = ARGV
      const expectedSeq = Number(expectedSeqStr)
      const leaseKeyTtlMs = Number(leaseKeyTtlStr)
      const userShopsTtlMs = Number(userShopsTtlStr)
      const seqTtlMs = Number(seqTtlStr)
      const dirtyTtlMs = Number(dirtyTtlStr)
      const digestTtlMs = Number(digestTtlStr)
      const memberCount = Number(memberCountStr) || 0

      const initialActiveScore = this.zscore(activeShopsKey, merchantId)
      let liveSeq = Number(this.getStr(seqKey) ?? '0') || 0
      if (mode === 'reconcile') {
        if (liveSeq !== expectedSeq) return ['SEQ_CONFLICT', liveSeq]
        for (let i = 0; i < memberCount; i += 1) {
          const floorKey = KEYS[5 + i * 4 + 2]
          const expectedStaffId = Number(ARGV[10 + i * 3 + 2]) || 0
          const floorVal = Number(this.getStr(floorKey) ?? '0') || 0
          if (expectedStaffId > 0 && expectedStaffId < floorVal) return ['SEQ_CONFLICT', liveSeq]
        }
      }

      const validUsers = new Set<string>()
      const counts: number[] = []
      const prunedOfflineUids: string[] = []
      let anyOfflinePruned = 0

      for (let i = 0; i < memberCount; i += 1) {
        const leasesKey = KEYS[5 + i * 4]
        const metaKey = KEYS[5 + i * 4 + 1]
        const floorKey = KEYS[5 + i * 4 + 2]
        const userShopsKey = KEYS[5 + i * 4 + 3]
        const uid = ARGV[10 + i * 3]
        const expectedTenureKey = ARGV[10 + i * 3 + 1]
        const expectedStaffId = Number(ARGV[10 + i * 3 + 2]) || 0
        validUsers.add(uid)
        const floorVal = Number(this.getStr(floorKey) ?? '0') || 0
        if (mode === 'passive_read' && expectedStaffId > 0 && expectedStaffId < floorVal) {
          counts.push(-1)
          continue
        }
        const hadEntryBefore = this.zscore(shopUsersKey, uid) !== null || this.zcard(leasesKey) > 0
        if (mode === 'reconcile') {
          for (const [field, val] of this.hgetallEntries(metaKey)) {
            const [mTenure, mStaff] = val.split('|')
            const embStaff = Number(mStaff || '0') || 0
            if ((expectedStaffId > 0 && embStaff < expectedStaffId) || (expectedStaffId === 0 && mTenure !== expectedTenureKey)) {
              this.zrem(leasesKey, field)
              this.hdel(metaKey, field)
            }
          }
        }
        const nextCount = this.recomputeMemberIndex(
          leasesKey, metaKey, shopUsersKey, userShopsKey,
          merchantId, uid, nowMs, leaseKeyTtlMs, userShopsTtlMs,
        )
        if (hadEntryBefore && nextCount === 0) {
          anyOfflinePruned += 1
          prunedOfflineUids.push(uid)
        }
        if (mode === 'passive_read') {
          let matchedCount = 0
          if (nextCount > 0) {
            for (const [field, val] of this.hgetallEntries(metaKey)) {
              if (this.zscore(leasesKey, field) !== null) {
                const [mTenure, mStaff] = val.split('|')
                const embStaff = Number(mStaff || '0') || 0
                if (mTenure === expectedTenureKey && embStaff === expectedStaffId) {
                  matchedCount += 1
                }
              }
            }
          }
          counts.push(matchedCount)
        } else {
          counts.push(nextCount)
        }
      }

      if (mode === 'reconcile') {
        for (const [uid, score] of this.zrangeSorted(shopUsersKey)) {
          if (!validUsers.has(uid) || score <= nowMs) {
            this.zrem(shopUsersKey, uid)
            const uLeases = `${hashBase}:m:${merchantId}:u:${uid}:leases`
            const uMeta = `${hashBase}:m:${merchantId}:u:${uid}:meta`
            const uShops = `${hashBase}:u:${uid}:shops`
            if (!validUsers.has(uid)) {
              this.delKey(uLeases, uMeta)
              this.srem(uShops, merchantId)
            } else {
              for (const [m] of this.zrangeByScoreMax(uLeases, nowMs)) {
                this.zrem(uLeases, m)
                this.hdel(uMeta, m)
              }
              if (this.zcard(uLeases) === 0) {
                this.delKey(uLeases, uMeta)
                this.srem(uShops, merchantId)
              }
            }
            anyOfflinePruned += 1
            prunedOfflineUids.push(uid)
          }
        }
      } else {
        for (const [uid] of this.zrangeByScoreMax(shopUsersKey, nowMs)) {
          this.zrem(shopUsersKey, uid)
          const uLeases = `${hashBase}:m:${merchantId}:u:${uid}:leases`
          const uMeta = `${hashBase}:m:${merchantId}:u:${uid}:meta`
          const uShops = `${hashBase}:u:${uid}:shops`
          for (const [m] of this.zrangeByScoreMax(uLeases, nowMs)) {
            this.zrem(uLeases, m)
            this.hdel(uMeta, m)
          }
          if (this.zcard(uLeases) === 0) {
            this.delKey(uLeases, uMeta)
            this.srem(uShops, merchantId)
          }
          anyOfflinePruned += 1
          prunedOfflineUids.push(uid)
        }
      }

      const overdueOrphan =
        initialActiveScore !== null
        && initialActiveScore <= nowMs
        && this.zcard(shopUsersKey) === 0
        && !this.existsKey(dirtyKey)
      let needsReconcile = 0
      if (anyOfflinePruned > 0 || overdueOrphan) {
        const csv = prunedOfflineUids.join(',')
        const coldHint = !overdueOrphan && csv ? `LP:${csv}` : 'MULTI'
        liveSeq = this.markDirty(
          seqKey, dirtyKey, digestKey, activeShopsKey, shopUsersKey,
          merchantId, nowMs, nowMs, 1, coldHint, seqTtlMs, dirtyTtlMs, digestTtlMs,
        )
        needsReconcile = 1
      } else {
        this.syncShopActiveIndex(shopUsersKey, dirtyKey, activeShopsKey, merchantId)
      }
      const hasDigest = this.existsKey(digestKey) ? 1 : 0
      const liveDirtyRaw = this.getStr(dirtyKey) ?? ''
      return ['OK', nowMs, liveSeq, needsReconcile, overdueOrphan ? 1 : 0, hasDigest, liveDirtyRaw, ...counts]
    }

    if (script === COMMIT_SHOP_DIGEST_LUA) {
      const [seqKey, dirtyKey, digestKey, msyncCdKey, shopUsersKey, activeShopsKey] = KEYS
      const [
        merchantId, commitSeqStr, merchantDigest, buyerShopStatus, fallbackPrevBuyerStatus,
        coldProofMaxAgeStr, hasOriginSeqStr, originSeqStr, hasDeductStr,
        remainingCountStr, totalCountStr, cooldownStr, digestTtlStr, seqTtlStr, dirtyTtlStr,
      ] = ARGV
      const commitSeq = Number(commitSeqStr)
      const coldProofMaxAgeMs = Number(coldProofMaxAgeStr) || 30_000
      const hasOriginSeq = Number(hasOriginSeqStr)
      const originSeq = Number(originSeqStr)
      const hasMerchantDeduction = Number(hasDeductStr)
      const remainingRecipientCount = Number(remainingCountStr)
      const totalMerchantRecipientCount = Number(totalCountStr)
      const cooldownMs = Number(cooldownStr)
      const digestTtlMs = Number(digestTtlStr)
      const seqTtlMs = Number(seqTtlStr)
      const dirtyTtlMs = Number(dirtyTtlStr)

      if (cooldownMs < 0 || digestTtlMs <= 0 || seqTtlMs < digestTtlMs || dirtyTtlMs <= 0 || commitSeq < 1) {
        return ['INVALID_ARGS', 0, 0, 0]
      }
      const liveSeq = Number(this.getStr(seqKey) ?? '0') || 0
      if (liveSeq === 0 || liveSeq !== commitSeq) return ['STALE', liveSeq, 0, 0]

      const dirtyRaw = this.getStr(dirtyKey)
      const parsedDirty = this.parseDirty(dirtyRaw)
      const dirtySeq = parsedDirty?.seq ?? 0
      const dirtyForceFull = parsedDirty?.forceFull ?? 0
      const coldOriginHint = parsedDirty?.hint ?? 'MULTI'
      const originCreatedAtMs = parsedDirty?.createdAt ?? 0

      const oldDigestRaw = this.getStr(digestKey)
      let storedMerchantDigest: string | null = null
      let storedBuyerStatus: string | null = null
      if (oldDigestRaw !== null) {
        const [, sm, sb] = oldDigestRaw.split('|')
        storedMerchantDigest = sm
        storedBuyerStatus = sb
      }

      const singleOriginMatch = hasOriginSeq === 1 && commitSeq === originSeq && liveSeq === originSeq
      let merchantChanged = false
      let buyerChanged = false
      if (oldDigestRaw !== null) {
        merchantChanged = storedMerchantDigest !== merchantDigest
        buyerChanged = storedBuyerStatus !== buyerShopStatus
      } else if (dirtyRaw === null) {
        merchantChanged = false
        buyerChanged = false
      } else {
        merchantChanged = true
        const ageMs = nowMs - originCreatedAtMs
        const proofFresh = originCreatedAtMs > 0 && ageMs >= 0 && ageMs <= coldProofMaxAgeMs
        if (fallbackPrevBuyerStatus && dirtySeq === liveSeq && coldOriginHint !== 'MULTI' && proofFresh) {
          buyerChanged = fallbackPrevBuyerStatus !== buyerShopStatus
        } else {
          buyerChanged = true
        }
      }

      const canDeduct = hasMerchantDeduction === 1 && singleOriginMatch && dirtyForceFull === 0 ? 1 : 0
      const needsMerchantNotify = merchantChanged || dirtyForceFull === 1
      const effectiveRemaining = canDeduct === 1 ? remainingRecipientCount : totalMerchantRecipientCount
      let emitMerchant = 0
      let emitAllMerchant = 0
      const digestValue = `${liveSeq}|${merchantDigest}|${buyerShopStatus}`

      if (!needsMerchantNotify || effectiveRemaining === 0) {
        this.pexpireKey(seqKey, seqTtlMs)
        this.setStr(digestKey, digestValue, digestTtlMs)
        this.delKey(dirtyKey)
        this.syncShopActiveIndex(shopUsersKey, dirtyKey, activeShopsKey, merchantId)
      } else {
        const cdRaw = cooldownMs > 0 ? this.getStr(msyncCdKey) : null
        if (cdRaw === null) {
          emitMerchant = 1
          emitAllMerchant = canDeduct === 1 ? 0 : 1
          if (cooldownMs > 0) this.setStr(msyncCdKey, String(nowMs + cooldownMs), cooldownMs)
          this.pexpireKey(seqKey, seqTtlMs)
          this.setStr(digestKey, digestValue, digestTtlMs)
          this.delKey(dirtyKey)
          this.syncShopActiveIndex(shopUsersKey, dirtyKey, activeShopsKey, merchantId)
        } else {
          let cdExpiresAt = Number(cdRaw) || nowMs + cooldownMs
          if (cdExpiresAt <= nowMs) cdExpiresAt = nowMs + Math.max(100, cooldownMs)
          const keptCreatedAt = originCreatedAtMs > 0 ? originCreatedAtMs : nowMs
          this.pexpireKey(seqKey, seqTtlMs)
          this.setStr(digestKey, digestValue, digestTtlMs)
          this.setStr(dirtyKey, `${liveSeq}|${cdExpiresAt}|1|MULTI|${keptCreatedAt}`, dirtyTtlMs)
          this.syncShopActiveIndex(shopUsersKey, dirtyKey, activeShopsKey, merchantId)
        }
      }
      return ['OK', emitMerchant, buyerChanged ? 1 : 0, emitAllMerchant]
    }

    if (script === SWEEP_DUE_SHOPS_LUA) {
      const [activeShopsKey] = KEYS
      const batchLimit = Number(ARGV[0]) || 100
      const due = this.zrangeByScoreMax(activeShopsKey, nowMs).slice(0, batchLimit)
      const totalActive = this.zcard(activeShopsKey)
      const oldestOverdueMs = due.length > 0 && nowMs > due[0][1] ? nowMs - due[0][1] : 0
      return [nowMs, totalActive, oldestOverdueMs, ...due.map(([mid]) => mid)]
    }

    if (script === DEFER_FAILED_SHOP_LUA) {
      const [seqKey, dirtyKey, digestKey, activeShopsKey] = KEYS
      const [merchantId, deferMsStr, seqTtlStr, dirtyTtlStr, digestTtlStr] = ARGV
      const deferMs = Number(deferMsStr) || 5000
      const seqTtlMs = Number(seqTtlStr)
      const dirtyTtlMs = Number(dirtyTtlStr)
      const digestTtlMs = Number(digestTtlStr)
      let liveSeq = Number(this.getStr(seqKey) ?? '0') || 0
      if (liveSeq === 0) liveSeq = this.incrStr(seqKey)
      this.pexpireKey(seqKey, seqTtlMs)
      this.refreshExistingDigestAndSeqTtl(digestKey, seqKey, digestTtlMs, seqTtlMs)
      const oldParsed = this.parseDirty(this.getStr(dirtyKey))
      const keptCreatedAt = oldParsed && oldParsed.createdAt > 0 ? oldParsed.createdAt : nowMs
      const targetAt = nowMs + deferMs
      this.setStr(dirtyKey, `${liveSeq}|${targetAt}|1|MULTI|${keptCreatedAt}`, dirtyTtlMs)
      this.zadd(activeShopsKey, targetAt, merchantId)
      return ['OK', liveSeq, targetAt]
    }

    // Test inspection helpers executed identically on real Redis 7 & FakePresenceRedis
    if (script === "return redis.call('PTTL', KEYS[1])") return this.pttlKey(KEYS[0])
    if (script === "return redis.call('SISMEMBER', KEYS[1], ARGV[1])") return this.sismember(KEYS[0], ARGV[0])
    if (script === "return redis.call('ZSCORE', KEYS[1], ARGV[1])") {
      const s = this.zscore(KEYS[0], ARGV[0])
      return s === null ? null : String(s)
    }
    if (script === "return redis.call('ZREM', KEYS[1], ARGV[1])") return this.zrem(KEYS[0], ARGV[0])
    if (script === "return redis.call('EXISTS', KEYS[1])") return this.existsKey(KEYS[0]) ? 1 : 0
    if (script === "return redis.call('GET', KEYS[1])") return this.getStr(KEYS[0])
    if (script === "return redis.call('DEL', KEYS[1])") return this.delKey(KEYS[0])
    if (script === "return redis.call('ZCARD', KEYS[1])") return this.zcard(KEYS[0])

    throw new Error(`Unsupported Lua script in FakePresenceRedis: ${script.slice(0, 60)}`)
  }
}

async function redisInspect(cmd: 'PTTL' | 'EXISTS' | 'GET' | 'DEL' | 'ZCARD', key: string) {
  return runRedisCommandWithTimeout(`inspect_${cmd}`, (c) =>
    c.eval(`return redis.call('${cmd}', KEYS[1])`, 1, key),
  )
}

async function redisDelKeys(...keys: string[]) {
  for (const key of keys) {
    await redisInspect('DEL', key)
  }
}

async function redisInspectMember(cmd: 'SISMEMBER' | 'ZSCORE' | 'ZREM', key: string, member: string) {
  return runRedisCommandWithTimeout(`inspect_${cmd}`, (c) =>
    c.eval(`return redis.call('${cmd}', KEYS[1], ARGV[1])`, 1, key, member),
  )
}

async function setupShopWithStaffAndBuyer(prefix: string) {
  const { user: owner, merchant } = await createTestMerchant(`${prefix}-owner@test.local`, 'pass1234', {
    name: `店铺-${prefix}`,
    status: 'active',
  })
  const { user: staffA } = await createTestUser(`${prefix}-staffa@test.local`, 'pass1234', 'user', 1000)
  const { user: staffB } = await createTestUser(`${prefix}-staffb@test.local`, 'pass1234', 'user', 1000)
  const { user: buyer } = await createTestUser(`${prefix}-buyer@test.local`, 'pass1234', 'user', 5000)
  await prisma.user.updateMany({
    where: { id: { in: [owner.id, staffA.id, staffB.id, buyer.id] } },
    data: { emailVerified: new Date() },
  })
  const invA = await createInvite({
    userId: owner.id,
    merchantId: merchant.id,
    merchantName: merchant.name,
    ownerUserId: owner.id,
    memberRole: 'owner',
    staffId: null,
    canRead: true,
    canWrite: true,
    canInviteStaff: true,
    canManageTeamPolicy: true,
  })
  await acceptInvite(staffA.id, invA.token)
  const invB = await createInvite({
    userId: owner.id,
    merchantId: merchant.id,
    merchantName: merchant.name,
    ownerUserId: owner.id,
    memberRole: 'owner',
    staffId: null,
    canRead: true,
    canWrite: true,
    canInviteStaff: true,
    canManageTeamPolicy: true,
  })
  await acceptInvite(staffB.id, invB.token)

  const staffARow = await prisma.merchantStaff.findFirstOrThrow({
    where: { merchantId: merchant.id, userId: staffA.id, status: 'active' },
  })
  const staffBRow = await prisma.merchantStaff.findFirstOrThrow({
    where: { merchantId: merchant.id, userId: staffB.id, status: 'active' },
  })

  const product = await createTestProduct(`商品-${prefix}`, 100, 5, ['card-1'], merchant.id)
  const offer = await prisma.offer.findFirstOrThrow({ where: { productId: product.id } })
  const order = await prisma.order.create({
    data: {
      userId: buyer.id,
      merchantId: merchant.id,
      productId: product.id,
      offerId: offer.id,
      productNameSnapshot: product.name,
      offerNameSnapshot: offer.name,
      price: 100,
      commissionAmount: 10,
      status: 'delivered',
      deliveryModeSnapshot: 'manual_service',
    },
  })
  const ticket = await prisma.supportTicket.create({
    data: {
      ticketNo: makeTicketNo(),
      channel: 'merchant',
      requesterRole: 'user',
      requesterUserId: buyer.id,
      merchantId: merchant.id,
      orderId: order.id,
      category: 'order',
      subject: '测试售后工单',
      status: 'waiting_requester',
      receptionStatus: 'waiting_human',
      firstResponseDueAt: new Date(Date.now() + 86_400_000),
      lastActivityAt: new Date(),
      lastVisibleActivityAt: new Date(),
      requestKey: `req-tk-${prefix}-${randomUUID()}`,
      requestHash: `hash-tk-${prefix}-${randomUUID()}`,
    },
  })

  const ownerAuth = await loginAs(`${prefix}-owner@test.local`, 'pass1234')
  const staffAAuth = await loginAs(`${prefix}-staffa@test.local`, 'pass1234')
  const staffBAuth = await loginAs(`${prefix}-staffb@test.local`, 'pass1234')
  const buyerAuth = await loginAs(`${prefix}-buyer@test.local`, 'pass1234')

  return {
    owner,
    merchant,
    staffA,
    staffB,
    staffARow,
    staffBRow,
    buyer,
    product,
    order,
    ticket,
    ownerAuth,
    staffAAuth,
    staffBAuth,
    buyerAuth,
  }
}

describe(`Multi-CS P2 Redis Presence & Shop Status Sync (${REAL_REDIS_MODE ? 'REAL Redis 7' : 'Injected RedisLike.eval'})`, () => {
  let fakeRedis: FakePresenceRedis | null = null

  beforeEach(async () => {
    if (!REAL_REDIS_MODE) {
      fakeRedis = new FakePresenceRedis()
      __setRedisForTests(fakeRedis)
    } else {
      const stale = await runRedisCommandWithTimeout('keys', (c) =>
        c.keys ? c.keys(`${presenceHashBase()}:*`) : Promise.resolve([]),
      )
      if (stale.length > 0) {
        await runRedisCommandWithTimeout('del', (c) => c.del(...stale))
      }
    }
    expect(isRedisConfigured()).toBe(true)
  })

  afterEach(async () => {
    stopCsPresenceSweepCron()
    vi.restoreAllMocks()
    __resetRedisForTests()
    fakeRedis = null
  })

  afterAll(async () => {
    if (REAL_REDIS_MODE) {
      await quitRedis()
    }
  })

  it('exhaustive merchantCanHandleManualCs aligns 100% with orders.existing.write and suspended-shop semantics', async () => {
    const statuses = ['pending', 'active', 'suspended', 'rejected', null]
    const roles = ['user', 'merchant', 'admin', null]
    for (const status of statuses) {
      for (const ownerBanned of [false, true]) {
        for (const ownerRole of roles) {
          const expected = merchantCapabilities(status, ownerBanned, ownerRole).includes('orders.existing.write')
          expect(
            merchantCanHandleManualCs(status, ownerBanned, ownerRole),
            `status=${status} banned=${ownerBanned} role=${ownerRole}`,
          ).toBe(expected)
        }
      }
    }

    // Suspended shop with unbanned owner retains live human_online on existing after-sales ticket,
    // while /api/pre-sales/entry still returns available=false.
    const fx = await setupShopWithStaffAndBuyer('susp')
    const ownerSelf = (await api.get('/api/merchant-support/self').set(authHeader(fx.ownerAuth.accessToken)).expect(200)).body
    await api
      .put('/api/merchant-support/duty-status')
      .set(authHeader(fx.ownerAuth.accessToken))
      .send({ dutyStatus: 'active', expectedVersion: ownerSelf.dutyStatusVersion, expectedTenureKey: ownerSelf.dutyTenureKey })
      .expect(200)
    await api
      .post('/api/merchant-support/presence/heartbeat')
      .set(authHeader(fx.ownerAuth.accessToken))
      .send({ leaseId: makeLeaseId('susp'), expectedTenureKey: ownerSelf.dutyTenureKey, visibility: 'visible' })
      .expect(200)

    await prisma.merchant.update({ where: { id: fx.merchant.id }, data: { status: 'suspended' } })

    const entry = await api
      .get('/api/pre-sales/entry')
      .query({ merchantId: fx.merchant.id })
      .set(authHeader(fx.buyerAuth.accessToken))
      .expect(200)
    expect(entry.body.available).toBe(false)

    const ticketRes = await api
      .get(`/api/support/tickets/${fx.ticket.ticketNo}`)
      .set(authHeader(fx.buyerAuth.accessToken))
      .expect(200)
    expect(ticketRes.body.shopCsStatus).toEqual({ status: 'human_online', presenceMode: 'redis' })

    // Platform ticket MUST NOT include shopCsStatus
    const platTicket = await prisma.supportTicket.create({
      data: {
        ticketNo: makeTicketNo(),
        channel: 'platform',
        requesterRole: 'user',
        requesterUserId: fx.buyer.id,
        category: 'account',
        subject: '平台工单',
        status: 'open',
        firstResponseDueAt: new Date(Date.now() + 86_400_000),
        requestKey: `req-plat-${randomUUID()}`,
        requestHash: `hash-plat-${randomUUID()}`,
      },
    })
    const platRes = await api
      .get(`/api/support/tickets/${platTicket.ticketNo}`)
      .set(authHeader(fx.buyerAuth.accessToken))
      .expect(200)
    expect(platRes.body.shopCsStatus).toBeUndefined()
  })

  it('enforces privacy boundaries, minimal /release response for owner-banned staff, and disabled/degraded honesty', async () => {
    const fx = await setupShopWithStaffAndBuyer('priv')
    const ownerSelf = (await api.get('/api/merchant-support/self').set(authHeader(fx.ownerAuth.accessToken)).expect(200)).body
    const staffASelf = (await api.get('/api/merchant-support/self').set(authHeader(fx.staffAAuth.accessToken)).expect(200)).body

    const leaseOwner = makeLeaseId('own')
    const leaseStaffA = makeLeaseId('sa')
    await api
      .put('/api/merchant-support/duty-status')
      .set(authHeader(fx.staffAAuth.accessToken))
      .send({ dutyStatus: 'active', expectedVersion: staffASelf.dutyStatusVersion, expectedTenureKey: staffASelf.dutyTenureKey })
      .expect(200)

    // Tenure mismatch on heartbeat -> 409 STATE_CONFLICT
    await api
      .post('/api/merchant-support/presence/heartbeat')
      .set(authHeader(fx.staffAAuth.accessToken))
      .send({ leaseId: leaseStaffA, expectedTenureKey: 'm:999:staff:1', visibility: 'visible' })
      .expect(409)

    await api
      .post('/api/merchant-support/presence/heartbeat')
      .set(authHeader(fx.ownerAuth.accessToken))
      .send({ leaseId: leaseOwner, expectedTenureKey: ownerSelf.dutyTenureKey, visibility: 'visible' })
      .expect(200)
    const hbStaffA = await api
      .post('/api/merchant-support/presence/heartbeat')
      .set(authHeader(fx.staffAAuth.accessToken))
      .send({ leaseId: leaseStaffA, expectedTenureKey: staffASelf.dutyTenureKey, visibility: 'visible' })
      .expect(200)
    expect(hbStaffA.body.ok).toBe(true)
    expect(hbStaffA.body.presenceMode).toBe('redis')
    expect(hbStaffA.body.shopPresence.shopStatus).toBe('human_online')

    // Staff view: colleagues' emails MUST be null, NO leaseId/sid, activeLeaseCount ONLY for self
    const staffPresence = (await api.get('/api/merchant-support/presence').set(authHeader(fx.staffAAuth.accessToken)).expect(200)).body
    const ownerEntryInStaffView = staffPresence.members.find((m: { userId: number }) => m.userId === fx.owner.id)
    const selfEntryInStaffView = staffPresence.members.find((m: { userId: number }) => m.userId === fx.staffA.id)
    expect(ownerEntryInStaffView.email).toBeNull()
    expect(ownerEntryInStaffView.activeLeaseCount).toBeNull()
    expect(selfEntryInStaffView.activeLeaseCount).toBe(1)
    expect(JSON.stringify(staffPresence)).not.toContain(leaseOwner)
    expect(JSON.stringify(staffPresence)).not.toContain(leaseStaffA)

    // Owner view: sees colleague email
    const ownerPresence = (await api.get('/api/merchant-support/presence').set(authHeader(fx.ownerAuth.accessToken)).expect(200)).body
    const staffEntryInOwnerView = ownerPresence.members.find((m: { userId: number }) => m.userId === fx.staffA.id)
    expect(staffEntryInOwnerView.email).toBe(fx.staffA.email)

    // Assignable members carries optional presence fields
    const membersRes = await api.get('/api/merchant-support/members').set(authHeader(fx.staffAAuth.accessToken)).expect(200)
    const saMember = membersRes.body.items.find((m: { id: number }) => m.id === fx.staffA.id)
    expect(saMember.isConnected).toBe(true)
    expect(saMember.presenceState).toBe('online')

    // Canonical digest excludes activeLeaseCount & visibility and sorts by userId ASC
    const d1 = buildCanonicalMerchantDigest(true, 'human_online', [
      { userId: 2, dutyTenureKey: 'm:1:staff:2', role: 'staff', dutyStatus: 'active', presenceState: 'online' },
      { userId: 1, dutyTenureKey: 'm:1:owner', role: 'owner', dutyStatus: 'offline', presenceState: 'standby' },
    ])
    const d2 = buildCanonicalMerchantDigest(true, 'human_online', [
      { userId: 1, dutyTenureKey: 'm:1:owner', role: 'owner', dutyStatus: 'offline', presenceState: 'standby' },
      { userId: 2, dutyTenureKey: 'm:1:staff:2', role: 'staff', dutyStatus: 'active', presenceState: 'online' },
    ])
    expect(d1).toBe(d2)
    expect(d1).not.toContain('|')

    // Owner banned: staffA /heartbeat & GET /presence -> 403, but /release ('any') succeeds with MINIMAL 3-key payload!
    const { user: admin } = await createTestUser('priv-admin@test.local', 'pass1234', 'admin')
    await createBan(admin.id, fx.owner.id, `ban-owner-${randomUUID()}`, {
      reasonCode: 'admin_banned',
      reason: '违规测试',
      expiresAt: null,
    })

    await api
      .post('/api/merchant-support/presence/heartbeat')
      .set(authHeader(fx.staffAAuth.accessToken))
      .send({ leaseId: leaseStaffA, expectedTenureKey: staffASelf.dutyTenureKey, visibility: 'visible' })
      .expect(403)
    await api.get('/api/merchant-support/presence').set(authHeader(fx.staffAAuth.accessToken)).expect(403)

    // Mismatched tenure on release -> released: false, still strictly minimal 3 keys
    const mismatchRel = await api
      .post('/api/merchant-support/presence/release')
      .set(authHeader(fx.staffAAuth.accessToken))
      .send({ leaseId: leaseStaffA, expectedTenureKey: 'm:1:staff:9999' })
      .expect(200)
    expect(Object.keys(mismatchRel.body).sort()).toEqual(['ok', 'presenceMode', 'released'])
    expect(mismatchRel.body).toEqual({ ok: true, presenceMode: 'redis', released: false })

    // Matching tenure on release -> released: true, strictly minimal 3 keys
    const okRel = await api
      .post('/api/merchant-support/presence/release')
      .set(authHeader(fx.staffAAuth.accessToken))
      .send({ leaseId: leaseStaffA, expectedTenureKey: staffASelf.dutyTenureKey })
      .expect(200)
    expect(Object.keys(okRel.body).sort()).toEqual(['ok', 'presenceMode', 'released'])
    expect(okRel.body).toEqual({ ok: true, presenceMode: 'redis', released: true })

    // Disabled mode & degraded mode honesty
    __setRedisForTests(null)
    expect(isRedisConfigured()).toBe(false)
    const disabledBuyer = await readBuyerShopCsStatus(fx.merchant.id)
    expect(disabledBuyer).toEqual({ status: 'unknown', presenceMode: 'disabled' })
    const disabledSweep = await runCsPresenceExpirySweepBatch()
    expect(disabledSweep.skipped).toBe(true)

    // Cron registration skipped when REDIS_ENABLED=false
    const origRedisEnabled = config.redisEnabled
    try {
      ;(config as { redisEnabled: boolean }).redisEnabled = false
      startCsPresenceSweepCron()
      const leaseRow = await prisma.cronLease.findUnique({ where: { name: 'cs_presence_expiry_sweep' } })
      expect(leaseRow).toBeNull()
    } finally {
      ;(config as { redisEnabled: boolean }).redisEnabled = origRedisEnabled
    }

    // Degraded mode (Redis throws) -> never 500, returns degraded/unknown cleanly
    const brokenRedis: RedisLike = {
      get: async () => { throw new Error('redis down') },
      set: async () => { throw new Error('redis down') },
      del: async () => { throw new Error('redis down') },
      incr: async () => { throw new Error('redis down') },
      eval: async () => { throw new Error('redis down') },
      ping: async () => { throw new Error('redis down') },
    }
    __setRedisForTests(brokenRedis)
    const degradedBuyer = await readBuyerShopCsStatus(fx.merchant.id)
    expect(degradedBuyer).toEqual({ status: 'unknown', presenceMode: 'degraded' })
    if (!REAL_REDIS_MODE && fakeRedis) {
      expect(fakeRedis.evalCalls).toBeGreaterThan(0)
    }
  })

  it('R6-P1-01 (A & B): consecutive self writes with reversed Redis callback AND >30s failover revoke single-event proof while isolated no-ops stay silent', async () => {
    const fx = await setupShopWithStaffAndBuyer('r6')
    const publishSpy = vi.spyOn(realtimeCsSync, 'publishCsSyncBestEffortWithOutcome').mockResolvedValue('sent')
    const buyerCalls = () => publishSpy.mock.calls.filter(([, scope]) => scope === 'buyer')

    // ---- Case A1: active -> paused -> offline consecutive writes (0 leases, cold shop, reversed Redis order) ----
    const keys = presenceKeys(fx.merchant.id, fx.staffA.id)
    await redisInspect('DEL', keys.digest)
    await redisInspect('DEL', keys.dirty)
    const t0 = new Date()
    // Put staffA directly in `active` with old timestamp (> 10 min ago), no Redis digest (cold shop).
    await prisma.merchantCsDutyState.upsert({
      where: { merchantId_userId: { merchantId: fx.merchant.id, userId: fx.staffA.id } },
      create: {
        merchantId: fx.merchant.id,
        userId: fx.staffA.id,
        staffId: fx.staffARow.id,
        dutyStatus: 'active',
        statusUpdatedAt: new Date(t0.getTime() - 600_000),
        version: 1,
      },
      update: {
        staffId: fx.staffARow.id,
        dutyStatus: 'active',
        statusUpdatedAt: new Date(t0.getTime() - 600_000),
        version: 1,
      },
    })
    // Simulate PG tx1 (active -> paused) followed immediately by PG tx2 (paused -> offline, < 60s),
    // and tx2's Redis callback arriving FIRST (so recentSelfWrite=true -> 'MULTI').
    await prisma.merchantCsDutyState.update({
      where: { merchantId_userId: { merchantId: fx.merchant.id, userId: fx.staffA.id } },
      data: { dutyStatus: 'offline', statusUpdatedAt: new Date(), version: 3 },
    })
    const pgSigAfterTx2 = (await loadShopPresencePgSnapshot(prisma, fx.merchant.id))!.pgStateSignature
    publishSpy.mockClear()
    await syncPresenceAfterDutyStatusChange({
      merchantId: fx.merchant.id,
      userId: fx.staffA.id,
      prevDutyStatus: 'paused',
      recentSelfWrite: true,
      alreadyNotifiedMerchantUserIds: [],
      expectedPgSignature: pgSigAfterTx2,
    })
    expect(buyerCalls().length).toBe(1)

    // ---- Case A2: isolated paused -> offline (old statusUpdatedAt > 60s, 0 leases, cold shop) -> ZERO false buyer push! ----
    await redisInspect('DEL', keys.digest)
    await redisInspect('DEL', keys.dirty)
    await prisma.merchantCsDutyState.update({
      where: { merchantId_userId: { merchantId: fx.merchant.id, userId: fx.staffA.id } },
      data: {
        dutyStatus: 'paused',
        statusUpdatedAt: new Date(Date.now() - 180_000), // 3 minutes ago (> 60s window)
        version: 4,
      },
    })
    const selfPaused = (await api.get('/api/merchant-support/self').set(authHeader(fx.staffAAuth.accessToken)).expect(200)).body
    publishSpy.mockClear()
    await api
      .put('/api/merchant-support/duty-status')
      .set(authHeader(fx.staffAAuth.accessToken))
      .send({ dutyStatus: 'offline', expectedVersion: selfPaused.dutyStatusVersion, expectedTenureKey: selfPaused.dutyTenureKey })
      .expect(200)
    expect(buyerCalls().length).toBe(0)

    // ---- Case A3: real HTTP active -> offline -> paused within <60s (cold shop) -> buyer notified ----
    await redisInspect('DEL', keys.digest)
    await redisInspect('DEL', keys.dirty)
    await prisma.merchantCsDutyState.update({
      where: { merchantId_userId: { merchantId: fx.merchant.id, userId: fx.staffA.id } },
      data: { dutyStatus: 'active', statusUpdatedAt: new Date(Date.now() - 180_000), version: 10 },
    })
    // Run tx1 (`active -> offline`) directly in PG without Redis callback yet, then tx2 (`offline -> paused`) via HTTP
    await prisma.merchantCsDutyState.update({
      where: { merchantId_userId: { merchantId: fx.merchant.id, userId: fx.staffA.id } },
      data: { dutyStatus: 'offline', statusUpdatedAt: new Date(), version: 11 },
    })
    publishSpy.mockClear()
    await api
      .put('/api/merchant-support/duty-status')
      .set(authHeader(fx.staffAAuth.accessToken))
      .send({ dutyStatus: 'paused', expectedVersion: 11, expectedTenureKey: selfPaused.dutyTenureKey })
      .expect(200)
    expect(buyerCalls().length).toBe(1)

    // ---- Case B1 (P1-07 #1): PURE age expiry (> coldProofMaxAgeMs) while coldOriginHint stays single-event LO:<uid> (NO DEFER before waiting!) ----
    await redisInspect('DEL', keys.digest)
    await redisInspect('DEL', keys.dirty)
    await prisma.merchantCsDutyState.update({
      where: { merchantId_userId: { merchantId: fx.merchant.id, userId: fx.staffA.id } },
      data: { dutyStatus: 'offline', statusUpdatedAt: new Date(Date.now() - 180_000), version: 15 },
    })
    const shortProofTimings = resolvePresenceTimings({ coldProofMaxAgeMs: 120, merchantSyncCooldownMs: 0 })
    const b1Lease = makeLeaseId('r6b1')
    await heartbeatMemberLease(
      {
        merchantId: fx.merchant.id,
        userId: fx.staffA.id,
        sidScope: 'sid-r6-b1',
        leaseId: b1Lease,
        tenureKey: `m:${fx.merchant.id}:staff:${fx.staffARow.id}`,
        staffIdNum: fx.staffARow.id,
        visibility: 'visible',
      },
      shortProofTimings,
    )
    const dirtySingle = String(await redisInspect('GET', keys.dirty))
    // Hint MUST STILL be single-event LO:<uid> (NOT MULTI!) before sleeping past coldProofMaxAgeMs
    expect(dirtySingle.split('|')[3]).toBe(`LO:${fx.staffA.id}`)
    const createdAtSingle = Number(dirtySingle.split('|')[4])
    expect(createdAtSingle).toBeGreaterThan(0)

    // Sleep past 120ms proof window while hint is still LO:<uid> -> age guard ALONE revokes proof and emits conservative buyer sync!
    await sleep(150)
    expect(String(await redisInspect('GET', keys.dirty)).split('|')[3]).toBe(`LO:${fx.staffA.id}`)
    publishSpy.mockClear()
    const failoverRes = await reconcileAndPublishShopPresence(fx.merchant.id, {
      trigger: 'presence_expiry_sweep',
      timings: shortProofTimings,
    })
    expect(failoverRes.ok).toBe(true)
    expect(failoverRes.emitBuyer).toBe(true)
    expect(buyerCalls().length).toBe(1)

    // Subsequent reconcile does NOT duplicate buyer notification
    publishSpy.mockClear()
    const nextRes = await reconcileAndPublishShopPresence(fx.merchant.id, {
      trigger: 'presence_expiry_sweep',
      timings: shortProofTimings,
    })
    expect(nextRes.emitBuyer).toBe(false)
    expect(buyerCalls().length).toBe(0)

    // ---- Case B2: DEFER_FAILED_SHOP_LUA preserves original immutable originCreatedAtMs ----
    await releaseMemberLease({
      merchantId: fx.merchant.id,
      userId: fx.staffA.id,
      sidScope: 'sid-r6-b1',
      leaseId: b1Lease,
      expectedTenureKey: `m:${fx.merchant.id}:staff:${fx.staffARow.id}`,
    })
    await redisInspect('DEL', keys.digest)
    await redisInspect('DEL', keys.dirty)
    await heartbeatMemberLease(
      {
        merchantId: fx.merchant.id,
        userId: fx.staffA.id,
        sidScope: 'sid-r6-b2',
        leaseId: makeLeaseId('r6b2'),
        tenureKey: `m:${fx.merchant.id}:staff:${fx.staffARow.id}`,
        staffIdNum: fx.staffARow.id,
        visibility: 'visible',
      },
      shortProofTimings,
    )
    const createdAtBeforeDefer = Number(String(await redisInspect('GET', keys.dirty)).split('|')[4])
    await sleep(30)
    await deferFailedShopInRedis(fx.merchant.id, 10, shortProofTimings)
    const dirtyAfterDefer = String(await redisInspect('GET', keys.dirty))
    expect(Number(dirtyAfterDefer.split('|')[4])).toBe(createdAtBeforeDefer)
  })

  it('R5-P1-01 & R5-P2-01: cold-shop dual-member concurrent PG duty writes (both orders) + normal sweeper preempting offline vs paused first heartbeat', async () => {
    const fx = await setupShopWithStaffAndBuyer('r5')
    const publishSpy = vi.spyOn(realtimeCsSync, 'publishCsSyncBestEffortWithOutcome').mockResolvedValue('sent')
    const buyerCalls = () => publishSpy.mock.calls.filter(([, scope]) => scope === 'buyer')
    const keys = presenceKeys(fx.merchant.id, fx.staffA.id)

    // Normal sweeper preempting cold `offline` staff first heartbeat -> ZERO false buyer push (human_offline -> human_offline)
    await prisma.merchantCsDutyState.upsert({
      where: { merchantId_userId: { merchantId: fx.merchant.id, userId: fx.staffA.id } },
      create: {
        merchantId: fx.merchant.id,
        userId: fx.staffA.id,
        staffId: fx.staffARow.id,
        dutyStatus: 'offline',
        statusUpdatedAt: new Date(Date.now() - 180_000),
        version: 1,
      },
      update: { dutyStatus: 'offline', statusUpdatedAt: new Date(Date.now() - 180_000), version: 1 },
    })
    await heartbeatMemberLease({
      merchantId: fx.merchant.id,
      userId: fx.staffA.id,
      sidScope: 'sid-r5-off',
      leaseId: makeLeaseId('r5off'),
      tenureKey: `m:${fx.merchant.id}:staff:${fx.staffARow.id}`,
      staffIdNum: fx.staffARow.id,
      visibility: 'visible',
    })
    publishSpy.mockClear()
    const sweepOffline = await reconcileAndPublishShopPresence(fx.merchant.id, { trigger: 'presence_expiry_sweep' })
    expect(sweepOffline.emitBuyer).toBe(false)
    expect(buyerCalls().length).toBe(0)

    // Normal sweeper preempting cold `paused` staff first heartbeat -> 1 buyer push (human_offline -> human_away)
    await redisInspect('DEL', keys.digest)
    await redisInspect('DEL', keys.dirty)
    await prisma.merchantCsDutyState.upsert({
      where: { merchantId_userId: { merchantId: fx.merchant.id, userId: fx.staffB.id } },
      create: {
        merchantId: fx.merchant.id,
        userId: fx.staffB.id,
        staffId: fx.staffBRow.id,
        dutyStatus: 'paused',
        statusUpdatedAt: new Date(Date.now() - 180_000),
        version: 1,
      },
      update: { dutyStatus: 'paused', statusUpdatedAt: new Date(Date.now() - 180_000), version: 1 },
    })
    await heartbeatMemberLease({
      merchantId: fx.merchant.id,
      userId: fx.staffB.id,
      sidScope: 'sid-r5-p',
      leaseId: makeLeaseId('r5p'),
      tenureKey: `m:${fx.merchant.id}:staff:${fx.staffBRow.id}`,
      staffIdNum: fx.staffBRow.id,
      visibility: 'visible',
    })
    publishSpy.mockClear()
    const sweepPaused = await reconcileAndPublishShopPresence(fx.merchant.id, { trigger: 'presence_expiry_sweep' })
    expect(sweepPaused.emitBuyer).toBe(true)
    expect(buyerCalls().length).toBe(1)

    // P1-07 #2 + R2-P1-05: Clean cold-shop helper resetting ALL Redis presence state and ALL PG
    // duty states to `offline` with explicit initial-state assertions before every ordering!
    let dutyVer = 5
    const resetCleanColdShop = async (withConnectedStaffLeases: boolean) => {
      dutyVer += 1
      await redisDelKeys(
        keys.digest,
        keys.dirty,
        keys.seq,
        keys.msyncCd,
        keys.shopUsers,
        keys.memberLeases(fx.owner.id),
        keys.memberMeta(fx.owner.id),
        keys.memberFloor(fx.owner.id),
        keys.userShops(fx.owner.id),
        keys.memberLeases(fx.staffA.id),
        keys.memberMeta(fx.staffA.id),
        keys.memberFloor(fx.staffA.id),
        keys.userShops(fx.staffA.id),
        keys.memberLeases(fx.staffB.id),
        keys.memberMeta(fx.staffB.id),
        keys.memberFloor(fx.staffB.id),
        keys.userShops(fx.staffB.id),
      )
      await redisInspectMember('ZREM', keys.activeShops, String(fx.merchant.id))
      const oldTs = new Date(Date.now() - 180_000)
      for (const [uid, sid] of [
        [fx.owner.id, null],
        [fx.staffA.id, fx.staffARow.id],
        [fx.staffB.id, fx.staffBRow.id],
      ] as const) {
        await prisma.merchantCsDutyState.upsert({
          where: { merchantId_userId: { merchantId: fx.merchant.id, userId: uid } },
          create: { merchantId: fx.merchant.id, userId: uid, staffId: sid, dutyStatus: 'offline', statusUpdatedAt: oldTs, version: dutyVer },
          update: { dutyStatus: 'offline', statusUpdatedAt: oldTs, version: dutyVer },
        })
      }
      if (withConnectedStaffLeases) {
        await heartbeatMemberLease({
          merchantId: fx.merchant.id,
          userId: fx.staffA.id,
          sidScope: `sid-r5-a-${dutyVer}`,
          leaseId: makeLeaseId(`r5a${dutyVer}`),
          tenureKey: `m:${fx.merchant.id}:staff:${fx.staffARow.id}`,
          staffIdNum: fx.staffARow.id,
          visibility: 'visible',
        })
        await heartbeatMemberLease({
          merchantId: fx.merchant.id,
          userId: fx.staffB.id,
          sidScope: `sid-r5-b-${dutyVer}`,
          leaseId: makeLeaseId(`r5b${dutyVer}`),
          tenureKey: `m:${fx.merchant.id}:staff:${fx.staffBRow.id}`,
          staffIdNum: fx.staffBRow.id,
          visibility: 'visible',
        })
        await redisDelKeys(keys.digest, keys.dirty)
      }
      // Explicitly assert initial clean cold-shop state before each concurrency run
      const initialPg = (await loadShopPresencePgSnapshot(prisma, fx.merchant.id))!
      for (const m of initialPg.members) {
        expect(m.dutyStatus).toBe('offline')
      }
      expect(await redisInspect('GET', keys.digest)).toBeNull()
      expect(await redisInspect('GET', keys.dirty)).toBeNull()
      expect(Number(await redisInspect('ZCARD', keys.memberLeases(fx.owner.id)))).toBe(0)
      expect(Number(await redisInspect('ZCARD', keys.memberLeases(fx.staffA.id)))).toBe(withConnectedStaffLeases ? 1 : 0)
      expect(Number(await redisInspect('ZCARD', keys.memberLeases(fx.staffB.id)))).toBe(withConnectedStaffLeases ? 1 : 0)
    }

    // Order 1 (Clean cold shop: A & B both start offline + connected -> both commit offline->active -> A callback then B callback -> exactly 1 buyer push)
    await resetCleanColdShop(true)
    await prisma.merchantCsDutyState.update({
      where: { merchantId_userId: { merchantId: fx.merchant.id, userId: fx.staffA.id } },
      data: { dutyStatus: 'active', statusUpdatedAt: new Date(), version: dutyVer + 1 },
    })
    const sigAfterA1 = (await loadShopPresencePgSnapshot(prisma, fx.merchant.id))!.pgStateSignature
    await prisma.merchantCsDutyState.update({
      where: { merchantId_userId: { merchantId: fx.merchant.id, userId: fx.staffB.id } },
      data: { dutyStatus: 'active', statusUpdatedAt: new Date(), version: dutyVer + 1 },
    })
    const sigAfterAB1 = (await loadShopPresencePgSnapshot(prisma, fx.merchant.id))!.pgStateSignature
    publishSpy.mockClear()
    await syncPresenceAfterDutyStatusChange({
      merchantId: fx.merchant.id,
      userId: fx.staffA.id,
      prevDutyStatus: 'offline',
      recentSelfWrite: false,
      alreadyNotifiedMerchantUserIds: [],
      expectedPgSignature: sigAfterA1,
    })
    await syncPresenceAfterDutyStatusChange({
      merchantId: fx.merchant.id,
      userId: fx.staffB.id,
      prevDutyStatus: 'offline',
      recentSelfWrite: false,
      alreadyNotifiedMerchantUserIds: [],
      expectedPgSignature: sigAfterAB1,
    })
    expect(buyerCalls().length).toBe(1)
    expect(String(await redisInspect('GET', keys.digest)).split('|')[2]).toBe('human_online')

    // Order 2 (Clean cold shop: B callback arrives FIRST with matching sigAfterAB -> hasRecentOtherPgMutation catches A -> then A callback arrives -> cumulative 1 buyer push)
    await resetCleanColdShop(true)
    await prisma.merchantCsDutyState.update({
      where: { merchantId_userId: { merchantId: fx.merchant.id, userId: fx.staffA.id } },
      data: { dutyStatus: 'active', statusUpdatedAt: new Date(), version: dutyVer + 1 },
    })
    const sigAfterA2 = (await loadShopPresencePgSnapshot(prisma, fx.merchant.id))!.pgStateSignature
    await prisma.merchantCsDutyState.update({
      where: { merchantId_userId: { merchantId: fx.merchant.id, userId: fx.staffB.id } },
      data: { dutyStatus: 'active', statusUpdatedAt: new Date(), version: dutyVer + 1 },
    })
    const sigAfterAB2 = (await loadShopPresencePgSnapshot(prisma, fx.merchant.id))!.pgStateSignature
    publishSpy.mockClear()
    await syncPresenceAfterDutyStatusChange({
      merchantId: fx.merchant.id,
      userId: fx.staffB.id,
      prevDutyStatus: 'offline',
      recentSelfWrite: false,
      alreadyNotifiedMerchantUserIds: [],
      expectedPgSignature: sigAfterAB2,
    })
    await syncPresenceAfterDutyStatusChange({
      merchantId: fx.merchant.id,
      userId: fx.staffA.id,
      prevDutyStatus: 'offline',
      recentSelfWrite: false,
      alreadyNotifiedMerchantUserIds: [],
      expectedPgSignature: sigAfterA2,
    })
    expect(buyerCalls().length).toBe(1)
    expect(String(await redisInspect('GET', keys.digest)).split('|')[2]).toBe('human_online')

    // Order 3a (Cross-op interleaving: A PG offline->active commits -> owner offline heartbeat preempts & reconciles -> delayed A duty callback runs -> cumulative exactly 1 buyer push!)
    await resetCleanColdShop(false)
    await prisma.merchantCsDutyState.update({
      where: { merchantId_userId: { merchantId: fx.merchant.id, userId: fx.staffA.id } },
      data: { dutyStatus: 'active', statusUpdatedAt: new Date(), version: dutyVer + 1 },
    })
    const sigAfterACross1 = (await loadShopPresencePgSnapshot(prisma, fx.merchant.id))!.pgStateSignature
    await heartbeatMemberLease({
      merchantId: fx.merchant.id,
      userId: fx.owner.id,
      sidScope: 'sid-r5-cross-a',
      leaseId: makeLeaseId('r5crossA'),
      tenureKey: `m:${fx.merchant.id}:owner`,
      staffIdNum: 0,
      visibility: 'visible',
    })
    publishSpy.mockClear()
    const crossPreempt1 = await reconcileAndPublishShopPresence(fx.merchant.id, { trigger: 'presence_online' })
    expect(crossPreempt1.emitBuyer).toBe(true)
    expect(buyerCalls().length).toBe(1)
    // Now run A's delayed post-commit duty callback — MUST NOT emit a second duplicate buyer push!
    await syncPresenceAfterDutyStatusChange({
      merchantId: fx.merchant.id,
      userId: fx.staffA.id,
      prevDutyStatus: 'offline',
      recentSelfWrite: false,
      alreadyNotifiedMerchantUserIds: [],
      expectedPgSignature: sigAfterACross1,
    })
    expect(buyerCalls().length).toBe(1)
    expect(String(await redisInspect('GET', keys.digest)).split('|')[2]).toBe('human_away')

    // Order 3b (Reverse cross-op interleaving: owner offline heartbeat writes Redis edge -> A PG offline->active commits & callback preempts -> delayed heartbeat reconcile runs -> cumulative exactly 1 buyer push!)
    await resetCleanColdShop(false)
    const hbEdge = await heartbeatMemberLease({
      merchantId: fx.merchant.id,
      userId: fx.owner.id,
      sidScope: 'sid-r5-cross-b',
      leaseId: makeLeaseId('r5crossB'),
      tenureKey: `m:${fx.merchant.id}:owner`,
      staffIdNum: 0,
      visibility: 'visible',
    })
    expect(hbEdge.status === 'OK' && hbEdge.isEdge).toBe(true)
    await prisma.merchantCsDutyState.update({
      where: { merchantId_userId: { merchantId: fx.merchant.id, userId: fx.staffA.id } },
      data: { dutyStatus: 'active', statusUpdatedAt: new Date(), version: dutyVer + 1 },
    })
    const sigAfterACross2 = (await loadShopPresencePgSnapshot(prisma, fx.merchant.id))!.pgStateSignature
    publishSpy.mockClear()
    // A's duty callback runs BEFORE owner heartbeat's reconcile
    await syncPresenceAfterDutyStatusChange({
      merchantId: fx.merchant.id,
      userId: fx.staffA.id,
      prevDutyStatus: 'offline',
      recentSelfWrite: false,
      alreadyNotifiedMerchantUserIds: [],
      expectedPgSignature: sigAfterACross2,
    })
    expect(buyerCalls().length).toBe(1)
    // Now owner heartbeat's delayed reconcile runs — MUST NOT emit a second duplicate buyer push!
    const delayedHbReconcile = await reconcileAndPublishShopPresence(fx.merchant.id, { trigger: 'presence_online' })
    expect(delayedHbReconcile.emitBuyer).toBe(false)
    expect(buyerCalls().length).toBe(1)
    expect(String(await redisInspect('GET', keys.digest)).split('|')[2]).toBe('human_away')
  })

  it('R4-P1-01, R4-P1-03, R3-P1-01/02, R3-P2-01/02/03: overdueOrphan recovery, reverse index -> exact revocation, sustained online > digestTtl, partial release pullback, passive read safety, and error metrics', async () => {
    const fx = await setupShopWithStaffAndBuyer('r34')
    const keys = presenceKeys(fx.merchant.id, fx.staffA.id)

    // Verify default leaseKeyTtlMs >= ttlMs + 300_000 (300s grace window >> 105s failover)
    const defaults = resolvePresenceTimings()
    expect(defaults.leaseKeyTtlMs).toBeGreaterThanOrEqual(defaults.leaseTtlMs + 300_000)

    // R3-P2-01: Cold shop first reconcile succeeds on first attempt with seq PTTL > 0
    const firstSeq = await readOrInitShopSeq(fx.merchant.id)
    expect(firstSeq).toBeGreaterThanOrEqual(1)
    expect(Number(await redisInspect('PTTL', keys.seq))).toBeGreaterThan(0)

    // R4-P1-03: Fresh Redis first heartbeat creates userShopsKey reverse index (SISMEMBER=1, PTTL>0)
    await prisma.merchantCsDutyState.upsert({
      where: { merchantId_userId: { merchantId: fx.merchant.id, userId: fx.staffA.id } },
      create: {
        merchantId: fx.merchant.id,
        userId: fx.staffA.id,
        staffId: fx.staffARow.id,
        dutyStatus: 'active',
        statusUpdatedAt: new Date(Date.now() - 180_000),
        version: 1,
      },
      update: { dutyStatus: 'active', statusUpdatedAt: new Date(Date.now() - 180_000), version: 1 },
    })

    // R3-P1-01: Sustained online session outliving short digestTtlMs refreshes digest TTL without overwriting it
    const shortDigestTimings = resolvePresenceTimings({
      leaseTtlMs: 350,
      digestTtlMs: 400,
      seqTtlMs: 1_000,
      dirtyTtlMs: 1_000,
      leaseKeyTtlMs: 800,
      userShopsTtlMs: 1_000,
      merchantSyncCooldownMs: 0, // Also verifies zero cooldown skips SET PX 0 cleanly!
    })
    const publishSpy = vi.spyOn(realtimeCsSync, 'publishCsSyncBestEffortWithOutcome').mockResolvedValue('sent')
    const lease1 = makeLeaseId('sust1')
    const hb1 = await heartbeatMemberLease(
      {
        merchantId: fx.merchant.id,
        userId: fx.staffA.id,
        sidScope: 'sid-keep',
        leaseId: lease1,
        tenureKey: `m:${fx.merchant.id}:staff:${fx.staffARow.id}`,
        staffIdNum: fx.staffARow.id,
        visibility: 'visible',
      },
      shortDigestTimings,
    )
    expect(hb1.status).toBe('OK')
    expect(Number(await redisInspectMember('SISMEMBER', keys.userShops(fx.staffA.id), String(fx.merchant.id)))).toBe(1)
    expect(Number(await redisInspect('PTTL', keys.userShops(fx.staffA.id)))).toBeGreaterThan(0)

    const rec1 = await reconcileAndPublishShopPresence(fx.merchant.id, {
      trigger: 'presence_online',
      timings: shortDigestTimings,
    })
    expect(rec1.ok).toBe(true)
    expect(rec1.emitBuyer).toBe(true)

    // Keep heartbeating beyond initial digestTtlMs (400ms) -> 2 renewals at 220ms intervals (total 440ms > 400ms)
    for (let i = 0; i < 2; i += 1) {
      await sleep(220)
      const steady = await heartbeatMemberLease(
        {
          merchantId: fx.merchant.id,
          userId: fx.staffA.id,
          sidScope: 'sid-keep',
          leaseId: lease1,
          tenureKey: `m:${fx.merchant.id}:staff:${fx.staffARow.id}`,
          staffIdNum: fx.staffARow.id,
          visibility: 'visible',
        },
        shortDigestTimings,
      )
      expect(steady.status).toBe('OK')
      if (steady.status === 'OK') expect(steady.isEdge).toBe(false)
    }
    // Digest MUST still exist after 360ms (> initial 300ms TTL)!
    expect(Number(await redisInspect('EXISTS', keys.digest))).toBe(1)

    // Active release after sustained online MUST trigger buyer notification (human_online -> human_away)
    publishSpy.mockClear()
    const relRes = await releaseMemberLease(
      {
        merchantId: fx.merchant.id,
        userId: fx.staffA.id,
        sidScope: 'sid-keep',
        leaseId: lease1,
        expectedTenureKey: `m:${fx.merchant.id}:staff:${fx.staffARow.id}`,
      },
      shortDigestTimings,
    )
    expect(relRes.released).toBe(true)
    expect(relRes.needsReconcile).toBe(true)
    const recOff = await reconcileAndPublishShopPresence(fx.merchant.id, {
      trigger: 'presence_offline',
      timings: shortDigestTimings,
    })
    expect(recOff.emitBuyer).toBe(true)
    expect(publishSpy.mock.calls.filter(([, s]) => s === 'buyer').length).toBe(1)

    // Partial release immediately pulls back shopUsersKey & active_shops score to remaining lease maxExpiry
    const leaseEarly = makeLeaseId('early')
    const leaseLate = makeLeaseId('late')
    await heartbeatMemberLease(
      {
        merchantId: fx.merchant.id,
        userId: fx.staffA.id,
        sidScope: 'sid-part',
        leaseId: leaseEarly,
        tenureKey: `m:${fx.merchant.id}:staff:${fx.staffARow.id}`,
        staffIdNum: fx.staffARow.id,
        visibility: 'visible',
      },
      resolvePresenceTimings({ leaseTtlMs: 2_000 }),
    )
    await heartbeatMemberLease(
      {
        merchantId: fx.merchant.id,
        userId: fx.staffA.id,
        sidScope: 'sid-part',
        leaseId: leaseLate,
        tenureKey: `m:${fx.merchant.id}:staff:${fx.staffARow.id}`,
        staffIdNum: fx.staffARow.id,
        visibility: 'visible',
      },
      resolvePresenceTimings({ leaseTtlMs: 8_000 }),
    )
    // Clear dirtyKey via reconcile (cooldown=0) so active_shops score equals leaseLate's expiry (nowMs + 8000)
    await reconcileAndPublishShopPresence(fx.merchant.id, {
      trigger: 'presence_online',
      timings: resolvePresenceTimings({ merchantSyncCooldownMs: 0 }),
    })
    const scoreBeforePartial = Number(await redisInspectMember('ZSCORE', keys.activeShops, String(fx.merchant.id)))
    const userScoreBeforePartial = Number(await redisInspectMember('ZSCORE', keys.shopUsers, String(fx.staffA.id)))
    await releaseMemberLease({
      merchantId: fx.merchant.id,
      userId: fx.staffA.id,
      sidScope: 'sid-part',
      leaseId: leaseLate,
      expectedTenureKey: `m:${fx.merchant.id}:staff:${fx.staffARow.id}`,
    })
    const scoreAfterPartial = Number(await redisInspectMember('ZSCORE', keys.activeShops, String(fx.merchant.id)))
    const userScoreAfterPartial = Number(await redisInspectMember('ZSCORE', keys.shopUsers, String(fx.staffA.id)))
    expect(scoreAfterPartial).toBeLessThan(scoreBeforePartial - 4_000)
    expect(userScoreAfterPartial).toBeLessThan(userScoreBeforePartial - 4_000)

    // Clean up leaseEarly before overdueOrphan test
    await releaseMemberLease({
      merchantId: fx.merchant.id,
      userId: fx.staffA.id,
      sidScope: 'sid-part',
      leaseId: leaseEarly,
      expectedTenureKey: `m:${fx.merchant.id}:staff:${fx.staffARow.id}`,
    })
    await reconcileAndPublishShopPresence(fx.merchant.id, { trigger: 'cleanup' })

    // R4-P1-01: Natural expiry -> outage exceeding leaseKeyTtlMs (leases & users auto-expire) ->
    // buyer passive GET detects overdueOrphan, upgrades dirtyKey, keeps active_shops -> sweeper emits buyer!
    const orphanTimings = resolvePresenceTimings({
      leaseTtlMs: 100,
      leaseKeyTtlMs: 140,
      userShopsTtlMs: 200,
      digestTtlMs: 5_000,
      dirtyTtlMs: 5_000,
      seqTtlMs: 10_000,
      merchantSyncCooldownMs: 0,
    })
    await heartbeatMemberLease(
      {
        merchantId: fx.merchant.id,
        userId: fx.staffA.id,
        sidScope: 'sid-orph',
        leaseId: makeLeaseId('orph'),
        tenureKey: `m:${fx.merchant.id}:staff:${fx.staffARow.id}`,
        staffIdNum: fx.staffARow.id,
        visibility: 'visible',
      },
      orphanTimings,
    )
    await reconcileAndPublishShopPresence(fx.merchant.id, { trigger: 'presence_online', timings: orphanTimings })
    // Wait until both lease (100ms) and leaseKeyTtlMs (140ms) have auto-expired while active_shops remains overdue
    await sleep(200)
    expect(Number(await redisInspect('EXISTS', keys.shopUsers))).toBe(0)
    expect(Number(await redisInspect('EXISTS', keys.dirty))).toBe(0)
    expect(await redisInspectMember('ZSCORE', keys.activeShops, String(fx.merchant.id))).not.toBeNull()

    // Passive read upgrades overdueOrphan -> dirtyKey & keeps active_shops
    const passivePrune = await readAndPruneShopLeases(
      {
        merchantId: fx.merchant.id,
        mode: 'passive_read',
        expectedSeq: -1,
        members: [{ userId: fx.staffA.id, dutyTenureKey: `m:${fx.merchant.id}:staff:${fx.staffARow.id}`, staffIdNum: fx.staffARow.id }],
      },
      orphanTimings,
    )
    expect(passivePrune.status).toBe('OK')
    if (passivePrune.status === 'OK') {
      expect(passivePrune.overdueOrphan).toBe(true)
      expect(passivePrune.needsReconcile).toBe(true)
    }
    expect(Number(await redisInspect('EXISTS', keys.dirty))).toBe(1)
    publishSpy.mockClear()
    const sweepAfterOrphan = await runCsPresenceExpirySweepBatch({ timings: orphanTimings })
    expect(sweepAfterOrphan.processedCount).toBeGreaterThanOrEqual(1)
    expect(publishSpy.mock.calls.filter(([, s]) => s === 'buyer').length).toBe(1)

    // R3-P2-02: Passive read NEVER deletes unexpired new member absent from stale PG snapshot & NEVER writes digestKey
    await redisInspect('DEL', keys.digest)
    await redisInspect('DEL', keys.dirty)
    await heartbeatMemberLease({
      merchantId: fx.merchant.id,
      userId: fx.staffB.id,
      sidScope: 'sid-newm',
      leaseId: makeLeaseId('newm'),
      tenureKey: `m:${fx.merchant.id}:staff:${fx.staffBRow.id}`,
      staffIdNum: fx.staffBRow.id,
      visibility: 'visible',
    })
    // Pass a stale PG snapshot omitting staffB into passive_read
    const staleRead = await readAndPruneShopLeases({
      merchantId: fx.merchant.id,
      mode: 'passive_read',
      expectedSeq: -1,
      members: [{ userId: fx.staffA.id, dutyTenureKey: `m:${fx.merchant.id}:staff:${fx.staffARow.id}`, staffIdNum: fx.staffARow.id }],
    })
    expect(staleRead.status).toBe('OK')
    // staffB MUST remain in shopUsersKey and digestKey MUST remain unwritten!
    expect(await redisInspectMember('ZSCORE', keys.shopUsers, String(fx.staffB.id))).not.toBeNull()
    expect(Number(await redisInspect('EXISTS', keys.digest))).toBe(0)

    // R3-P1-02: Concurrent unthrottled edge invalidates origin-seq merchant deduction so colleagues still receive push
    const originSeq = await markShopDirtyInRedis({
      merchantId: fx.merchant.id,
      forceFullMerchantNotify: false,
      coldOriginHint: `DC:${fx.staffA.id}:offline`,
    })
    // Concurrent colleague edge bumps seq & sets dirtyForceFull=1 before commit
    const concurrentSeq = await markShopDirtyInRedis({
      merchantId: fx.merchant.id,
      forceFullMerchantNotify: true,
      coldOriginHint: `LO:${fx.staffB.id}`,
    })
    const commitRes = await commitShopDigest(
      {
        merchantId: fx.merchant.id,
        commitSeq: concurrentSeq,
        merchantDigest: '1:human_online;test',
        buyerShopStatus: 'human_online',
        fallbackPrevBuyerStatus: '',
        hasOriginSeq: true,
        originSeq,
        hasMerchantDeduction: true,
        remainingRecipientCount: 0,
        totalMerchantRecipientCount: 3,
      },
      resolvePresenceTimings({ merchantSyncCooldownMs: 0 }),
    )
    expect(commitRes.status).toBe('OK')
    if (commitRes.status === 'OK') {
      expect(commitRes.emitMerchant).toBe(true)
      expect(commitRes.emitAllMerchant).toBe(true)
    }

    // R3-P2-03: publishCsSyncBestEffortWithOutcome accurately records outcome="error" when pg_notify fails
    publishSpy.mockRestore()
    const origNotifEnabled = config.notificationRealtime.enabled
    ;(config.notificationRealtime as { enabled: boolean }).enabled = true
    await prisma.systemConfig.upsert({
      where: { key: 'notificationEnabled' },
      create: { key: 'notificationEnabled', value: 1 },
      update: { value: 1 },
    })
    const rawSpy = vi.spyOn(prisma, '$queryRaw').mockRejectedValueOnce(new Error('pg_notify failed'))
    try {
      const outcome = await realtimeCsSync.publishCsSyncBestEffortWithOutcome(fx.owner.id, 'merchant', 'test_err_probe')
      expect(outcome).toBe('error')
      const metricBefore = (await csPresenceSyncTotal.get()).values.find(
        (v) => v.labels.trigger === 'test_err_metric' && v.labels.outcome === 'error',
      )?.value ?? 0
      const withOutSpy = vi.spyOn(realtimeCsSync, 'publishCsSyncBestEffortWithOutcome').mockResolvedValueOnce('error')
      await markShopDirtyInRedis({ merchantId: fx.merchant.id, forceFullMerchantNotify: true, coldOriginHint: 'MULTI' })
      await reconcileAndPublishShopPresence(fx.merchant.id, {
        trigger: 'test_err_metric',
        timings: resolvePresenceTimings({ merchantSyncCooldownMs: 0 }),
      })
      withOutSpy.mockRestore()
      const metricAfter = (await csPresenceSyncTotal.get()).values.find(
        (v) => v.labels.trigger === 'test_err_metric' && v.labels.outcome === 'error',
      )?.value ?? 0
      expect(metricAfter).toBeGreaterThan(metricBefore)
    } finally {
      rawSpy.mockRestore()
      ;(config.notificationRealtime as { enabled: boolean }).enabled = origNotifEnabled
    }
  })

  it('pre-insert eviction on same-ms ties, tenureFloor rehire protection, exact session-scoped cleanup across auth/governance & idempotent replay zero side effects', async () => {
    const fx = await setupShopWithStaffAndBuyer('sess')
    const tenureA = `m:${fx.merchant.id}:staff:${fx.staffARow.id}`

    // Pre-insert eviction with maxLeasesPerMember=2 never evicts the newly inserted lease
    const capTimings = resolvePresenceTimings({ maxLeasesPerMember: 2 })
    const l1 = makeLeaseId('cap1')
    const l2 = makeLeaseId('cap2')
    const l3 = makeLeaseId('cap3')
    await heartbeatMemberLease(
      { merchantId: fx.merchant.id, userId: fx.staffA.id, sidScope: 'sid-cap', leaseId: l1, tenureKey: tenureA, staffIdNum: fx.staffARow.id, visibility: 'visible' },
      capTimings,
    )
    await heartbeatMemberLease(
      { merchantId: fx.merchant.id, userId: fx.staffA.id, sidScope: 'sid-cap', leaseId: l2, tenureKey: tenureA, staffIdNum: fx.staffARow.id, visibility: 'visible' },
      capTimings,
    )
    const third = await heartbeatMemberLease(
      { merchantId: fx.merchant.id, userId: fx.staffA.id, sidScope: 'sid-cap', leaseId: l3, tenureKey: tenureA, staffIdNum: fx.staffARow.id, visibility: 'visible' },
      capTimings,
    )
    expect(third.status).toBe('OK')
    if (third.status === 'OK') expect(third.nextCount).toBe(2)
    // l3 MUST still be present!
    const keys = presenceKeys(fx.merchant.id, fx.staffA.id)
    expect(await redisInspectMember('ZSCORE', keys.memberLeases(fx.staffA.id), `sid-cap:${l3}`)).not.toBeNull()

    // Tenure floor: revoke staffA -> rehire staffA (higher staffId) -> new lease survives delayed old revocation & stale heartbeat rejected
    await removeStaff(
      {
        userId: fx.owner.id,
        merchantId: fx.merchant.id,
        merchantName: fx.merchant.name,
        ownerUserId: fx.owner.id,
        memberRole: 'owner',
        staffId: null,
        canRead: true,
        canWrite: true,
        canInviteStaff: true,
        canManageTeamPolicy: true,
      },
      fx.staffARow.id,
    )
    const invRehire = await createInvite({
      userId: fx.owner.id,
      merchantId: fx.merchant.id,
      merchantName: fx.merchant.name,
      ownerUserId: fx.owner.id,
      memberRole: 'owner',
      staffId: null,
      canRead: true,
      canWrite: true,
      canInviteStaff: true,
      canManageTeamPolicy: true,
    })
    await acceptInvite(fx.staffA.id, invRehire.token)
    const rehiredRow = await prisma.merchantStaff.findFirstOrThrow({
      where: { merchantId: fx.merchant.id, userId: fx.staffA.id, status: 'active' },
    })
    expect(rehiredRow.id).toBeGreaterThan(fx.staffARow.id)
    const newTenure = `m:${fx.merchant.id}:staff:${rehiredRow.id}`
    const newLease = makeLeaseId('rehire')
    const newHb = await heartbeatMemberLease({
      merchantId: fx.merchant.id,
      userId: fx.staffA.id,
      sidScope: 'sid-new-tenure',
      leaseId: newLease,
      tenureKey: newTenure,
      staffIdNum: rehiredRow.id,
      visibility: 'visible',
    })
    expect(newHb.status).toBe('OK')

    // Stale old-tenure heartbeat -> STALE_TENURE
    const staleHb = await heartbeatMemberLease({
      merchantId: fx.merchant.id,
      userId: fx.staffA.id,
      sidScope: 'sid-old-tenure',
      leaseId: makeLeaseId('oldten'),
      tenureKey: tenureA,
      staffIdNum: fx.staffARow.id,
      visibility: 'visible',
    })
    expect(staleHb.status).toBe('STALE_TENURE')

    // Delayed old-tenure revocation MUST NOT wipe newTenure's lease
    await clearPresenceAfterStaffRevoked({
      merchantId: fx.merchant.id,
      revokedUserId: fx.staffA.id,
      revokedStaffId: fx.staffARow.id,
      prevDutyStatus: 'active',
      alreadyNotifiedMerchantUserIds: [],
      expectedPgSignature: null,
    })
    expect(await redisInspectMember('ZSCORE', keys.memberLeases(fx.staffA.id), `sid-new-tenure:${newLease}`)).not.toBeNull()

    // Exact session-scoped revocation: sid-old cleared while sid-new remains online
    const leaseOldSid = makeLeaseId('oldsid')
    const leaseNewSid = makeLeaseId('newsid')
    await heartbeatMemberLease({
      merchantId: fx.merchant.id,
      userId: fx.staffB.id,
      sidScope: 'sid-old-1',
      leaseId: leaseOldSid,
      tenureKey: `m:${fx.merchant.id}:staff:${fx.staffBRow.id}`,
      staffIdNum: fx.staffBRow.id,
      visibility: 'visible',
    })
    await heartbeatMemberLease({
      merchantId: fx.merchant.id,
      userId: fx.staffB.id,
      sidScope: 'sid-new-2',
      leaseId: leaseNewSid,
      tenureKey: `m:${fx.merchant.id}:staff:${fx.staffBRow.id}`,
      staffIdNum: fx.staffBRow.id,
      visibility: 'visible',
    })
    await clearPresenceForRevokedSessions(fx.staffB.id, ['sid-old-1'])
    expect(await redisInspectMember('ZSCORE', keys.memberLeases(fx.staffB.id), `sid-old-1:${leaseOldSid}`)).toBeNull()
    expect(await redisInspectMember('ZSCORE', keys.memberLeases(fx.staffB.id), `sid-new-2:${leaseNewSid}`)).not.toBeNull()
    // Re-heartbeat with revoked sid-old-1 rejected with SESSION_REVOKED
    const revHb = await heartbeatMemberLease({
      merchantId: fx.merchant.id,
      userId: fx.staffB.id,
      sidScope: 'sid-old-1',
      leaseId: makeLeaseId('again'),
      tenureKey: `m:${fx.merchant.id}:staff:${fx.staffBRow.id}`,
      staffIdNum: fx.staffBRow.id,
      visibility: 'visible',
    })
    expect(revHb.status).toBe('SESSION_REVOKED')

    // Real auth paths (P1-07 #3 & P2-06): verify exact key-level lease removal & preservation across ALL auth paths
    const sbLogin1 = await loginAs(fx.staffB.email, 'pass1234')
    const sbLogin2 = await loginAs(fx.staffB.email, 'pass1234')
    const sb1Sid = decodeJwtSid(sbLogin1.accessToken)
    const sb2Sid = decodeJwtSid(sbLogin2.accessToken)
    const sbSelf = (await api.get('/api/merchant-support/self').set(authHeader(sbLogin1.accessToken)).expect(200)).body
    const lLogin1 = makeLeaseId('lg1')
    const lLogin2 = makeLeaseId('lg2')
    await api
      .post('/api/merchant-support/presence/heartbeat')
      .set(authHeader(sbLogin1.accessToken))
      .send({ leaseId: lLogin1, expectedTenureKey: sbSelf.dutyTenureKey, visibility: 'visible' })
      .expect(200)
    await api
      .post('/api/merchant-support/presence/heartbeat')
      .set(authHeader(sbLogin2.accessToken))
      .send({ leaseId: lLogin2, expectedTenureKey: sbSelf.dutyTenureKey, visibility: 'visible' })
      .expect(200)

    // 1. HTTP logout of session 1: exact key deleted for sb1Sid, sb2Sid untouched!
    await api
      .post('/api/auth/logout')
      .set('Cookie', sbLogin1.cookies)
      .send({ expectedSessionId: sb1Sid })
      .expect(200)
    expect(typeof revokeRefreshToken).toBe('function')
    expect(await redisInspectMember('ZSCORE', keys.memberLeases(fx.staffB.id), `${sb1Sid}:${lLogin1}`)).toBeNull()
    expect(await redisInspectMember('ZSCORE', keys.memberLeases(fx.staffB.id), `${sb2Sid}:${lLogin2}`)).not.toBeNull()

    // P2-06: Duplicate logout of already-revoked session 1 produces ZERO Redis eval calls!
    const evalSpyDup = vi.spyOn(getRedis()!, 'eval')
    await api
      .post('/api/auth/logout')
      .set('Cookie', sbLogin1.cookies)
      .send({ expectedSessionId: sb1Sid })
      .expect(200)
    expect(evalSpyDup).not.toHaveBeenCalled()
    evalSpyDup.mockRestore()

    // 2. revokeOwnedNonCurrentSession: deletes target session lease while keeping current session online
    const sbLogin3 = await loginAs(fx.staffB.email, 'pass1234')
    const sbLogin4 = await loginAs(fx.staffB.email, 'pass1234')
    const sb3Sid = decodeJwtSid(sbLogin3.accessToken)
    const sb4Sid = decodeJwtSid(sbLogin4.accessToken)
    const lLogin3 = makeLeaseId('lg3')
    const lLogin4 = makeLeaseId('lg4')
    await api
      .post('/api/merchant-support/presence/heartbeat')
      .set(authHeader(sbLogin3.accessToken))
      .send({ leaseId: lLogin3, expectedTenureKey: sbSelf.dutyTenureKey, visibility: 'visible' })
      .expect(200)
    await api
      .post('/api/merchant-support/presence/heartbeat')
      .set(authHeader(sbLogin4.accessToken))
      .send({ leaseId: lLogin4, expectedTenureKey: sbSelf.dutyTenureKey, visibility: 'visible' })
      .expect(200)

    await revokeOwnedNonCurrentSession({
      userId: fx.staffB.id,
      currentSessionId: sb2Sid,
      targetSessionId: sb3Sid,
    })
    expect(await redisInspectMember('ZSCORE', keys.memberLeases(fx.staffB.id), `${sb3Sid}:${lLogin3}`)).toBeNull()
    expect(await redisInspectMember('ZSCORE', keys.memberLeases(fx.staffB.id), `${sb2Sid}:${lLogin2}`)).not.toBeNull()
    expect(await redisInspectMember('ZSCORE', keys.memberLeases(fx.staffB.id), `${sb4Sid}:${lLogin4}`)).not.toBeNull()

    // 3. revokeOtherSessions: deletes sb4Sid while keeping sb2Sid online
    await revokeOtherSessions({
      userId: fx.staffB.id,
      currentSessionId: sb2Sid,
    })
    expect(await redisInspectMember('ZSCORE', keys.memberLeases(fx.staffB.id), `${sb4Sid}:${lLogin4}`)).toBeNull()
    expect(await redisInspectMember('ZSCORE', keys.memberLeases(fx.staffB.id), `${sb2Sid}:${lLogin2}`)).not.toBeNull()

    // 4. changePassword: deletes sb2Sid lease and sets revoked_sid tombstone
    await changePassword(fx.staffB.id, 'pass1234', 'NewPass1234!', {
      clearCookie: true,
      currentSessionId: sb2Sid,
      expectedSessionId: sb2Sid,
    })
    expect(await redisInspectMember('ZSCORE', keys.memberLeases(fx.staffB.id), `${sb2Sid}:${lLogin2}`)).toBeNull()
    expect(Number(await redisInspect('EXISTS', keys.revokedSid(sb2Sid)))).toBe(1)

    // 5. Real resetPasswordWithToken: revokes active session & deletes its Redis lease!
    const sbAfterPw = await loginAs(fx.staffB.email, 'NewPass1234!')
    const sbResetSid = decodeJwtSid(sbAfterPw.accessToken)
    const lReset = makeLeaseId('rst')
    await api
      .post('/api/merchant-support/presence/heartbeat')
      .set(authHeader(sbAfterPw.accessToken))
      .send({ leaseId: lReset, expectedTenureKey: sbSelf.dutyTenureKey, visibility: 'visible' })
      .expect(200)
    expect(await redisInspectMember('ZSCORE', keys.memberLeases(fx.staffB.id), `${sbResetSid}:${lReset}`)).not.toBeNull()
    const rawResetToken = `reset_${randomUUID().replace(/-/g, '')}`
    await prisma.passwordResetToken.create({
      data: {
        userId: fx.staffB.id,
        tokenHash: hashAuthToken(rawResetToken),
        expiresAt: new Date(Date.now() + 600_000),
      },
    })
    await resetPasswordWithToken(rawResetToken, 'ResetPass5678!')
    expect(await redisInspectMember('ZSCORE', keys.memberLeases(fx.staffB.id), `${sbResetSid}:${lReset}`)).toBeNull()
    expect(Number(await redisInspect('EXISTS', keys.revokedSid(sbResetSid)))).toBe(1)

    // 6. Real refreshAccessToken replay: rotating then replaying old refresh token revokes active session & deletes Redis lease!
    const sbReplayLogin = await loginAs(fx.staffB.email, 'ResetPass5678!')
    const sbReplaySid = decodeJwtSid(sbReplayLogin.accessToken)
    const rawRefreshCookie = sbReplayLogin.cookies
      .map((c) => /^refreshToken=([^;]+)/.exec(c)?.[1])
      .find((v): v is string => Boolean(v))
    expect(rawRefreshCookie).toBeTruthy()
    const rotated = await refreshAccessToken(decodeURIComponent(rawRefreshCookie!))
    const lReplay = makeLeaseId('rpl')
    await api
      .post('/api/merchant-support/presence/heartbeat')
      .set(authHeader(rotated.accessToken))
      .send({ leaseId: lReplay, expectedTenureKey: sbSelf.dutyTenureKey, visibility: 'visible' })
      .expect(200)
    expect(await redisInspectMember('ZSCORE', keys.memberLeases(fx.staffB.id), `${sbReplaySid}:${lReplay}`)).not.toBeNull()
    await expect(refreshAccessToken(decodeURIComponent(rawRefreshCookie!))).rejects.toThrow()
    expect(await redisInspectMember('ZSCORE', keys.memberLeases(fx.staffB.id), `${sbReplaySid}:${lReplay}`)).toBeNull()
    expect(Number(await redisInspect('EXISTS', keys.revokedSid(sbReplaySid)))).toBe(1)

    // P1-07 #4: Governance idempotent replay produces ZERO Redis eval calls and ZERO seq/dirty changes!
    const { user: admin } = await createTestUser('gov-idem-admin@test.local', 'pass1234', 'admin')
    const banKey = `idem-ban-${randomUUID()}`
    const ban = await createBan(admin.id, fx.staffB.id, banKey, {
      reasonCode: 'admin_banned',
      reason: '首次封禁',
      expiresAt: null,
    })
    const seqBeforeBanReplay = await redisInspect('GET', keys.seq)
    const evalSpyBan = vi.spyOn(getRedis()!, 'eval')
    const banReplay = await createBan(admin.id, fx.staffB.id, banKey, {
      reasonCode: 'admin_banned',
      reason: '首次封禁',
      expiresAt: null,
    })
    expect(banReplay.id).toBe(ban.id)
    expect(evalSpyBan).not.toHaveBeenCalled()
    evalSpyBan.mockRestore()
    expect(await redisInspect('GET', keys.seq)).toBe(seqBeforeBanReplay)

    const relKey = `idem-unban-${randomUUID()}`
    await releaseBan(admin.id, fx.staffB.id, ban.id, relKey, {
      expectedVersion: ban.version,
      reason: '测试解封',
    })
    const seqBeforeUnbanReplay = await redisInspect('GET', keys.seq)
    const evalSpyUnban = vi.spyOn(getRedis()!, 'eval')
    await releaseBan(admin.id, fx.staffB.id, ban.id, relKey, {
      expectedVersion: ban.version,
      reason: '测试解封',
    })
    expect(evalSpyUnban).not.toHaveBeenCalled()
    evalSpyUnban.mockRestore()
    expect(await redisInspect('GET', keys.seq)).toBe(seqBeforeUnbanReplay)

    const suspKey = `idem-susp-${randomUUID()}`
    await decideMerchant(admin.id, fx.merchant.id, 'suspend', { reasonCode: 'suspended', note: '停用测试' }, suspKey)
    const seqBeforeSuspReplay = await redisInspect('GET', keys.seq)
    const evalSpySusp = vi.spyOn(getRedis()!, 'eval')
    await decideMerchant(admin.id, fx.merchant.id, 'suspend', { reasonCode: 'suspended', note: '停用测试' }, suspKey)
    expect(evalSpySusp).not.toHaveBeenCalled()
    evalSpySusp.mockRestore()
    expect(await redisInspect('GET', keys.seq)).toBe(seqBeforeSuspReplay)
  })

  it('bounded cross-channel buyer fan-out (waiting_requester, internal note ignored, batch ban check) and sweeper anti-starvation DEFER', async () => {
    const fx = await setupShopWithStaffAndBuyer('fan')
    const { user: buyerPre } = await createTestUser('fan-pre-buyer@test.local', 'pass1234', 'user', 1000)
    const { user: buyerBanned } = await createTestUser('fan-banned-buyer@test.local', 'pass1234', 'user', 1000)
    const { user: buyerOldInternal } = await createTestUser('fan-old-int@test.local', 'pass1234', 'user', 1000)

    const periodGroup = await prisma.customerServicePeriodGroup.create({
      data: { merchantId: fx.merchant.id, status: 'active' },
    })
    // Pre-sales open conversation for buyerPre
    await prisma.preSalesConversation.create({
      data: {
        conversationNo: `PS-FAN-${Date.now()}`,
        merchantId: fx.merchant.id,
        buyerUserId: buyerPre.id,
        servicePeriodGroupId: periodGroup.id,
        sourceType: 'shop',
        status: 'open',
        lastActivityAt: new Date(),
        requestKey: `req-ps-${randomUUID()}`,
        requestHash: `hash-ps-${randomUUID()}`,
      },
    })
    // Pre-sales conversation for banned buyer (MUST be excluded)
    await prisma.preSalesConversation.create({
      data: {
        conversationNo: `PS-BAN-${Date.now()}`,
        merchantId: fx.merchant.id,
        buyerUserId: buyerBanned.id,
        servicePeriodGroupId: periodGroup.id,
        sourceType: 'shop',
        status: 'grace',
        lastActivityAt: new Date(),
        requestKey: `req-psb-${randomUUID()}`,
        requestHash: `hash-psb-${randomUUID()}`,
      },
    })
    await prisma.user.update({ where: { id: buyerBanned.id }, data: { status: 'banned' } })

    // Old after-sales ticket where lastActivityAt is recent (internal note) but lastVisibleActivityAt is 48h old -> MUST be excluded!
    await prisma.supportTicket.create({
      data: {
        ticketNo: makeTicketNo(),
        channel: 'merchant',
        requesterRole: 'user',
        requesterUserId: buyerOldInternal.id,
        merchantId: fx.merchant.id,
        category: 'order',
        subject: '仅内部备注的旧工单',
        status: 'open',
        firstResponseDueAt: new Date(Date.now() + 86_400_000),
        lastActivityAt: new Date(),
        lastVisibleActivityAt: new Date(Date.now() - 48 * 3_600_000),
        requestKey: `req-oi-${randomUUID()}`,
        requestHash: `hash-oi-${randomUUID()}`,
      },
    })

    const recipients = await findActiveShopBuyerRecipients(fx.merchant.id, new Date())
    expect(recipients).toContain(fx.buyer.id) // waiting_requester
    expect(recipients).toContain(buyerPre.id) // pre-sales open
    expect(recipients).not.toContain(buyerBanned.id) // banned filtered out
    expect(recipients).not.toContain(buyerOldInternal.id) // internal-only activity excluded

    // Sweeper failure recovery & anti-starvation: S1 & S2 expire; S1 hits transient error, S2 still converges, S1 retries cleanly!
    const fx2 = await setupShopWithStaffAndBuyer('fan2')
    const shortSweepTimings = resolvePresenceTimings({
      leaseTtlMs: 350,
      leaseKeyTtlMs: 5_000,
      digestTtlMs: 5_000,
      dirtyTtlMs: 5_000,
      seqTtlMs: 10_000,
      merchantSyncCooldownMs: 0,
    })
    for (const shop of [fx, fx2]) {
      await prisma.merchantCsDutyState.upsert({
        where: { merchantId_userId: { merchantId: shop.merchant.id, userId: shop.staffA.id } },
        create: {
          merchantId: shop.merchant.id,
          userId: shop.staffA.id,
          staffId: shop.staffARow.id,
          dutyStatus: 'active',
          statusUpdatedAt: new Date(Date.now() - 180_000),
          version: 1,
        },
        update: { dutyStatus: 'active', statusUpdatedAt: new Date(Date.now() - 180_000), version: 1 },
      })
      await heartbeatMemberLease(
        {
          merchantId: shop.merchant.id,
          userId: shop.staffA.id,
          sidScope: `sid-sw-${shop.merchant.id}`,
          leaseId: makeLeaseId(`sw${shop.merchant.id}`),
          tenureKey: `m:${shop.merchant.id}:staff:${shop.staffARow.id}`,
          staffIdNum: shop.staffARow.id,
          visibility: 'visible',
        },
        shortSweepTimings,
      )
      await reconcileAndPublishShopPresence(shop.merchant.id, {
        trigger: 'presence_online',
        timings: shortSweepTimings,
      })
    }

    await sleep(420)
    const pubSpy = vi.spyOn(realtimeCsSync, 'publishCsSyncBestEffortWithOutcome').mockResolvedValue('sent')
    // P1-07 #5: Inject transient failure AFTER READ_AND_PRUNE empties shopUsersKey for S1, BEFORE COMMIT_SHOP_DIGEST_LUA!
    const liveClient = getRedis()!
    const origEval = liveClient.eval.bind(liveClient)
    let failedCommitShop1 = false
    const evalFaultSpy = vi.spyOn(liveClient, 'eval').mockImplementation(async (script, numKeys, ...args) => {
      if (
        !failedCommitShop1
        && script === COMMIT_SHOP_DIGEST_LUA
        && args[numKeys] === String(fx.merchant.id)
      ) {
        failedCommitShop1 = true
        throw new Error('transient commit failure after users pruned')
      }
      return origEval(script, numKeys, ...args)
    })

    const batch1 = await runCsPresenceExpirySweepBatch({ deferMs: 120, timings: shortSweepTimings })
    evalFaultSpy.mockRestore()
    expect(failedCommitShop1).toBe(true)
    expect(batch1.dueCount).toBeGreaterThanOrEqual(2)
    expect(batch1.processedCount).toBeGreaterThanOrEqual(1) // S2 converged without being starved by S1!
    expect(batch1.failedCount).toBe(1) // S1 deferred after users emptied!
    const keys1 = presenceKeys(fx.merchant.id)
    expect(Number(await redisInspect('ZCARD', keys1.shopUsers))).toBe(0) // users already empty!
    expect(Number(await redisInspect('EXISTS', keys1.dirty))).toBe(1) // dirtyKey retained!
    expect(Number(await redisInspect('EXISTS', keys1.digest))).toBe(1) // digestKey kept alive!
    expect(await redisInspectMember('ZSCORE', keys1.activeShops, String(fx.merchant.id))).not.toBeNull()

    // Wait past deferMs (120ms) and run a REAL second sweeper batch -> S1 is re-claimed & emits buyer sync!
    await sleep(160)
    pubSpy.mockClear()
    const batch2 = await runCsPresenceExpirySweepBatch({ deferMs: 120, timings: shortSweepTimings })
    expect(batch2.dueCount).toBeGreaterThanOrEqual(1)
    expect(batch2.processedCount).toBeGreaterThanOrEqual(1)
    expect(batch2.failedCount).toBe(0)
    expect(pubSpy.mock.calls.some(([uid, scope]) => uid === fx.buyer.id && scope === 'buyer')).toBe(true)
    expect(Number(await redisInspect('EXISTS', keys1.dirty))).toBe(0)
  })

  it('R1 adversarial regressions: P1-01 late release/sessions after expiry, P1-02 prunedOther forces full sync, P1-05 passive_read tenure filter, P1-06 verify rollback, P2-03 consistent degraded mode, and P3-01 digest contract', async () => {
    const fx = await setupShopWithStaffAndBuyer('r1adv')
    const keys = presenceKeys(fx.merchant.id, fx.staffA.id)
    const tenureA = `m:${fx.merchant.id}:staff:${fx.staffARow.id}`
    const tenureB = `m:${fx.merchant.id}:staff:${fx.staffBRow.id}`
    const shortT = resolvePresenceTimings({
      leaseTtlMs: 120,
      leaseKeyTtlMs: 5_000,
      digestTtlMs: 5_000,
      dirtyTtlMs: 5_000,
      seqTtlMs: 10_000,
      merchantSyncCooldownMs: 0,
    })

    await prisma.merchantCsDutyState.upsert({
      where: { merchantId_userId: { merchantId: fx.merchant.id, userId: fx.staffA.id } },
      create: {
        merchantId: fx.merchant.id,
        userId: fx.staffA.id,
        staffId: fx.staffARow.id,
        dutyStatus: 'active',
        statusUpdatedAt: new Date(Date.now() - 180_000),
        version: 1,
      },
      update: { dutyStatus: 'active', statusUpdatedAt: new Date(Date.now() - 180_000), version: 1 },
    })

    // ---- P1-01 (a): last lease naturally expires -> late /release keeps dirtyKey + active_shops & returns released: false ----
    const lExp1 = makeLeaseId('exp1')
    await heartbeatMemberLease(
      { merchantId: fx.merchant.id, userId: fx.staffA.id, sidScope: 'sid-p101a', leaseId: lExp1, tenureKey: tenureA, staffIdNum: fx.staffARow.id, visibility: 'visible' },
      shortT,
    )
    await reconcileAndPublishShopPresence(fx.merchant.id, { trigger: 'presence_online', timings: shortT })
    await sleep(160)
    const lateRel = await releaseMemberLease(
      { merchantId: fx.merchant.id, userId: fx.staffA.id, sidScope: 'sid-p101a', leaseId: lExp1, expectedTenureKey: tenureA },
      shortT,
    )
    expect(lateRel.released).toBe(false)
    expect(lateRel.needsReconcile).toBe(true)
    expect(Number(await redisInspect('EXISTS', keys.dirty))).toBe(1)
    expect(await redisInspectMember('ZSCORE', keys.activeShops, String(fx.merchant.id))).not.toBeNull()
    const pubSpy = vi.spyOn(realtimeCsSync, 'publishCsSyncBestEffortWithOutcome').mockResolvedValue('sent')
    const sw1 = await runCsPresenceExpirySweepBatch({ timings: shortT })
    expect(sw1.processedCount).toBeGreaterThanOrEqual(1)
    expect(pubSpy.mock.calls.some(([uid, scope]) => uid === fx.buyer.id && scope === 'buyer')).toBe(true)

    // ---- P1-01 (b): last lease naturally expires -> late sessions cleanup keeps dirtyKey + active_shops ----
    const lExp2 = makeLeaseId('exp2')
    await heartbeatMemberLease(
      { merchantId: fx.merchant.id, userId: fx.staffA.id, sidScope: 'sid-p101b', leaseId: lExp2, tenureKey: tenureA, staffIdNum: fx.staffARow.id, visibility: 'visible' },
      shortT,
    )
    await reconcileAndPublishShopPresence(fx.merchant.id, { trigger: 'presence_online', timings: shortT })
    await sleep(160)
    const lateClear = await clearMemberPresenceInShop(
      { mode: 'sessions', merchantId: fx.merchant.id, userId: fx.staffA.id, revokedSessionIds: ['sid-p101b'] },
      shortT,
    )
    expect(lateClear.transitioned).toBe(true)
    expect(Number(await redisInspect('EXISTS', keys.dirty))).toBe(1)
    expect(await redisInspectMember('ZSCORE', keys.activeShops, String(fx.merchant.id))).not.toBeNull()
    pubSpy.mockClear()
    const sw2 = await runCsPresenceExpirySweepBatch({ timings: shortT })
    expect(sw2.processedCount).toBeGreaterThanOrEqual(1)
    expect(pubSpy.mock.calls.some(([uid, scope]) => uid === fx.buyer.id && scope === 'buyer')).toBe(true)

    // ---- P1-02: governance sessions & revoke_tenure with forceFull=false MUST force forceFull=1 when prunedOther > 0 ----
    await heartbeatMemberLease(
      { merchantId: fx.merchant.id, userId: fx.staffB.id, sidScope: 'sid-p102b', leaseId: makeLeaseId('p102b'), tenureKey: tenureB, staffIdNum: fx.staffBRow.id, visibility: 'visible' },
      shortT,
    )
    await reconcileAndPublishShopPresence(fx.merchant.id, { trigger: 'presence_online', timings: shortT })
    await sleep(160) // staffB's lease expired, owner's session cleanup runs with forceFullMerchantNotify: false
    const govClear = await clearMemberPresenceInShop(
      { mode: 'sessions', merchantId: fx.merchant.id, userId: fx.owner.id, revokedSessionIds: ['sid-own-noop'], forceFullMerchantNotify: false },
      shortT,
    )
    expect(govClear.transitioned).toBe(true)
    const dirtyP102 = String(await redisInspect('GET', keys.dirty))
    expect(dirtyP102.split('|')[2]).toBe('1') // forceFull MUST be 1 so colleague expiry cannot be deducted!
    const commitP102 = await commitShopDigest(
      {
        merchantId: fx.merchant.id,
        commitSeq: govClear.originSeq,
        merchantDigest: '1:human_away;1:m:1:owner:owner:offline:offline',
        buyerShopStatus: 'human_away',
        fallbackPrevBuyerStatus: '',
        hasOriginSeq: true,
        originSeq: govClear.originSeq,
        hasMerchantDeduction: true,
        remainingRecipientCount: 0,
        totalMerchantRecipientCount: 3,
      },
      shortT,
    )
    expect(commitP102).toEqual({ status: 'OK', emitMerchant: true, emitBuyer: false, emitAllMerchant: true })

    // Same P1-02 check for revoke_tenure with forceFullMerchantNotify=false when prunedOther > 0
    await heartbeatMemberLease(
      { merchantId: fx.merchant.id, userId: fx.staffB.id, sidScope: 'sid-p102r', leaseId: makeLeaseId('p102r'), tenureKey: tenureB, staffIdNum: fx.staffBRow.id, visibility: 'visible' },
      shortT,
    )
    await reconcileAndPublishShopPresence(fx.merchant.id, { trigger: 'presence_online', timings: shortT })
    await sleep(160)
    const revClear = await clearMemberPresenceInShop(
      { mode: 'revoke_tenure', merchantId: fx.merchant.id, userId: fx.staffA.id, revokedTenureKey: tenureA, revokedStaffIdNum: fx.staffARow.id, prevDutyStatus: 'active', forceFullMerchantNotify: false },
      shortT,
    )
    expect(String(await redisInspect('GET', keys.dirty)).split('|')[2]).toBe('1')
    await reconcileAndPublishShopPresence(fx.merchant.id, { trigger: 'cleanup', timings: shortT })
    expect(revClear.originSeq).toBeGreaterThan(0)

    // ---- P1-05: passive_read MUST NOT count stale prior-tenure leases for a rehired member, and MUST NOT delete them ----
    const staleTenure = `m:${fx.merchant.id}:staff:${fx.staffBRow.id}`
    const newerStaffId = fx.staffBRow.id + 50
    const newerTenure = `m:${fx.merchant.id}:staff:${newerStaffId}`
    const staleLease = makeLeaseId('p105')
    await heartbeatMemberLease({
      merchantId: fx.merchant.id,
      userId: fx.staffB.id,
      sidScope: 'sid-p105',
      leaseId: staleLease,
      tenureKey: staleTenure,
      staffIdNum: fx.staffBRow.id,
      visibility: 'visible',
    })
    const passiveNewTenure = await readAndPruneShopLeases({
      merchantId: fx.merchant.id,
      mode: 'passive_read',
      expectedSeq: -1,
      members: [{ userId: fx.staffB.id, dutyTenureKey: newerTenure, staffIdNum: newerStaffId }],
    })
    expect(passiveNewTenure.status).toBe('OK')
    if (passiveNewTenure.status === 'OK') {
      expect(passiveNewTenure.counts).toEqual([0]) // NEVER projects old tenure as live for rehired tenure!
    }
    // Lease MUST remain untouched (passive_read is non-destructive across tenures)
    expect(await redisInspectMember('ZSCORE', keys.memberLeases(fx.staffB.id), `sid-p105:${staleLease}`)).not.toBeNull()

    // ---- P1-06: post-write verifyLiveSessionAndMember throwing on ANY of the 3 PG queries MUST roll back the Redis lease ----
    const staffAMember = {
      userId: fx.staffA.id,
      merchantId: fx.merchant.id,
      merchantName: fx.merchant.name,
      ownerUserId: fx.owner.id,
      memberRole: 'staff' as const,
      staffId: fx.staffARow.id,
      canRead: true,
      canWrite: true,
      canInviteStaff: false,
      canManageTeamPolicy: false,
    }
    // Reset tenureFloor from earlier revoke_tenure simulation before P1-06
    await redisInspect('DEL', keys.memberFloor(fx.staffA.id))
    const staffASid = decodeJwtSid(fx.staffAAuth.accessToken)
    for (const faultTarget of ['refreshToken', 'user', 'merchantStaff'] as const) {
      const lFault = makeLeaseId(`f_${faultTarget}`)
      const spy =
        faultTarget === 'refreshToken'
          ? vi.spyOn(prisma.refreshToken, 'findFirst').mockRejectedValue(new Error('pg refresh fail'))
          : faultTarget === 'user'
            ? vi.spyOn(prisma.user, 'findUnique').mockRejectedValue(new Error('pg ban fail'))
            : vi.spyOn(prisma.merchantStaff, 'findFirst').mockRejectedValue(new Error('pg staff fail'))
      try {
        await expect(
          heartbeatMerchantPresence(staffAMember, staffASid, {
            leaseId: lFault,
            expectedTenureKey: tenureA,
            visibility: 'visible',
          }),
        ).rejects.toThrow()
      } finally {
        spy.mockRestore()
      }
      // Drain sibling Promise.all PG queries started before the mocked branch rejected.
      await sleep(30)
      expect(
        await redisInspectMember('ZSCORE', keys.memberLeases(fx.staffA.id), `${staffASid}:${lFault}`),
        `lease must be rolled back when ${faultTarget} throws`,
      ).toBeNull()
    }

    // ---- R2-P1-01: stalled heartbeat A rollback MUST NEVER delete newer heartbeat B's renewed lease (even same-ms!) ----
    // (a) Direct Lua CAS token test (same ms, same compositeId, same tenure)
    const casLease = makeLeaseId('r2p101cas')
    const casA = await heartbeatMemberLease({
      merchantId: fx.merchant.id,
      userId: fx.staffA.id,
      sidScope: staffASid,
      leaseId: casLease,
      tenureKey: tenureA,
      staffIdNum: fx.staffARow.id,
      visibility: 'visible',
      writeToken: 'tok-stale-a',
    })
    const casB = await heartbeatMemberLease({
      merchantId: fx.merchant.id,
      userId: fx.staffA.id,
      sidScope: staffASid,
      leaseId: casLease,
      tenureKey: tenureA,
      staffIdNum: fx.staffARow.id,
      visibility: 'visible',
      writeToken: 'tok-fresh-b',
    })
    expect(casA.status).toBe('OK')
    expect(casB.status).toBe('OK')
    const staleRollback = await releaseMemberLease({
      merchantId: fx.merchant.id,
      userId: fx.staffA.id,
      sidScope: staffASid,
      leaseId: casLease,
      expectedTenureKey: tenureA,
      expectedWriteToken: 'tok-stale-a',
    })
    expect(staleRollback.status).toBe('MISMATCH')
    expect(staleRollback.released).toBe(false)
    expect(
      await redisInspectMember('ZSCORE', keys.memberLeases(fx.staffA.id), `${staffASid}:${casLease}`),
    ).not.toBeNull()
    // Normal /release (no expectedWriteToken) still removes the lease cleanly
    const normalRelease = await releaseMemberLease({
      merchantId: fx.merchant.id,
      userId: fx.staffA.id,
      sidScope: staffASid,
      leaseId: casLease,
      expectedTenureKey: tenureA,
    })
    expect(normalRelease.status).toBe('OK')
    expect(normalRelease.released).toBe(true)

    // (b) Service-level concurrent race: Heartbeat A stalls in verifyLiveSessionAndMember ->
    // Heartbeat B (same sid, leaseId, tenure) succeeds -> A's PG verify rejects -> B's lease MUST survive!
    await redisDelKeys(keys.memberLeases(fx.staffA.id), keys.memberMeta(fx.staffA.id))
    const raceLease = makeLeaseId('r2p101svc')
    let rejectA!: (err: Error) => void
    let aEnteredVerify!: () => void
    const aEnteredVerifyPromise = new Promise<void>((r) => {
      aEnteredVerify = r
    })
    const aVerifyPromise = new Promise<never>((_resolve, reject) => {
      rejectA = reject
    })
    const origRefreshFindFirst = prisma.refreshToken.findFirst.bind(prisma.refreshToken)
    let interceptedFirst = false
    const raceSpy = vi.spyOn(prisma.refreshToken, 'findFirst').mockImplementation(((...args: Parameters<typeof origRefreshFindFirst>) => {
      if (!interceptedFirst) {
        interceptedFirst = true
        aEnteredVerify()
        return aVerifyPromise as unknown as ReturnType<typeof origRefreshFindFirst>
      }
      return origRefreshFindFirst(...args)
    }) as typeof origRefreshFindFirst)
    try {
      const hbAPromise = heartbeatMerchantPresence(staffAMember, staffASid, {
        leaseId: raceLease,
        expectedTenureKey: tenureA,
        visibility: 'visible',
      })
      await aEnteredVerifyPromise
      // Heartbeat B runs on the exact same (sid, leaseId, tenure) and succeeds!
      const hbBRes = await heartbeatMerchantPresence(staffAMember, staffASid, {
        leaseId: raceLease,
        expectedTenureKey: tenureA,
        visibility: 'visible',
      })
      expect(hbBRes.ok).toBe(true)
      expect(hbBRes.activeLeaseCount).toBe(1)
      const bExpiryMs = Date.parse(hbBRes.leaseExpiresAt!)
      expect(
        Number(await redisInspectMember('ZSCORE', keys.memberLeases(fx.staffA.id), `${staffASid}:${raceLease}`)),
      ).toBe(bExpiryMs)

      // Now A's stalled PG verification fails -> rollback MUST NOT delete B's live lease!
      rejectA(new Error('stalled A verify failed'))
      await expect(hbAPromise).rejects.toThrow('stalled A verify failed')
      expect(
        Number(await redisInspectMember('ZSCORE', keys.memberLeases(fx.staffA.id), `${staffASid}:${raceLease}`)),
      ).toBe(bExpiryMs)
      expect(Number(await redisInspect('ZCARD', keys.memberLeases(fx.staffA.id)))).toBe(1)
    } finally {
      raceSpy.mockRestore()
    }
    await sleep(30)

    // ---- R2-P1-02: governance sessions cleanup encountering owner's own natural expiry while colleague is STILL online MUST NOT drop merchant notify ----
    await redisDelKeys(
      keys.digest,
      keys.dirty,
      keys.msyncCd,
      keys.shopUsers,
      keys.memberLeases(fx.owner.id),
      keys.memberMeta(fx.owner.id),
      keys.memberLeases(fx.staffA.id),
      keys.memberMeta(fx.staffA.id),
      keys.memberLeases(fx.staffB.id),
      keys.memberMeta(fx.staffB.id),
    )
    await prisma.merchantCsDutyState.upsert({
      where: { merchantId_userId: { merchantId: fx.merchant.id, userId: fx.owner.id } },
      create: { merchantId: fx.merchant.id, userId: fx.owner.id, staffId: null, dutyStatus: 'active', statusUpdatedAt: new Date(Date.now() - 180_000), version: 10 },
      update: { dutyStatus: 'active', statusUpdatedAt: new Date(Date.now() - 180_000), version: 10 },
    })
    await prisma.merchantCsDutyState.upsert({
      where: { merchantId_userId: { merchantId: fx.merchant.id, userId: fx.staffB.id } },
      create: { merchantId: fx.merchant.id, userId: fx.staffB.id, staffId: fx.staffBRow.id, dutyStatus: 'offline', statusUpdatedAt: new Date(Date.now() - 180_000), version: 10 },
      update: { dutyStatus: 'offline', statusUpdatedAt: new Date(Date.now() - 180_000), version: 10 },
    })
    // Owner lease expires in 120ms; StaffB lease stays alive for 120s (so prunedOther=0 AND overdueOrphan=false!)
    await heartbeatMemberLease(
      { merchantId: fx.merchant.id, userId: fx.owner.id, sidScope: 'sid-owner-old-exp', leaseId: makeLeaseId('r2p102o'), tenureKey: `m:${fx.merchant.id}:owner`, staffIdNum: 0, visibility: 'visible' },
      shortT,
    )
    await heartbeatMemberLease({
      merchantId: fx.merchant.id,
      userId: fx.staffB.id,
      sidScope: 'sid-staffb-keep',
      leaseId: makeLeaseId('r2p102b'),
      tenureKey: tenureB,
      staffIdNum: fx.staffBRow.id,
      visibility: 'visible',
    })
    await reconcileAndPublishShopPresence(fx.merchant.id, { trigger: 'presence_online', timings: shortT })
    await sleep(160) // Owner's lease naturally expired; StaffB still has live lease!
    const ownerSelfExpClear = await clearMemberPresenceInShop(
      {
        mode: 'sessions',
        merchantId: fx.merchant.id,
        userId: fx.owner.id,
        // Governance revoked a DIFFERENT active login session that had no workbench lease!
        revokedSessionIds: ['sid-owner-different-session'],
        forceFullMerchantNotify: false,
      },
      shortT,
    )
    expect(ownerSelfExpClear.prevCount).toBe(0)
    expect(ownerSelfExpClear.nextCount).toBe(0)
    expect(ownerSelfExpClear.transitioned).toBe(true)
    const dirtyR2P102 = String(await redisInspect('GET', keys.dirty))
    expect(dirtyR2P102.split('|')[2]).toBe('1') // forceFull MUST be 1 even though prunedOther=0 and overdueOrphan=false!
    const commitR2P102 = await commitShopDigest(
      {
        merchantId: fx.merchant.id,
        commitSeq: ownerSelfExpClear.originSeq,
        merchantDigest: '1:human_away;1:m:1:owner:owner:active:away',
        buyerShopStatus: 'human_away',
        fallbackPrevBuyerStatus: '',
        hasOriginSeq: true,
        originSeq: ownerSelfExpClear.originSeq,
        hasMerchantDeduction: true,
        remainingRecipientCount: 0,
        totalMerchantRecipientCount: 3,
      },
      shortT,
    )
    expect(commitR2P102).toEqual({ status: 'OK', emitMerchant: true, emitBuyer: true, emitAllMerchant: true })

    // ---- P2-03 & R2-P2-01: consistent outer & inner presenceMode including degraded reconcile/read with null shopPresence ----
    const liveClient2 = getRedis()!
    const origEval2 = liveClient2.eval.bind(liveClient2)
    // (a) Write fails -> outer AND inner MUST both be degraded (never calling Redis again on read!)
    const failWriteSpy = vi.spyOn(liveClient2, 'eval').mockImplementationOnce(async () => {
      throw new Error('redis write fail')
    })
    const writeFailRes = await heartbeatMerchantPresence(staffAMember, staffASid, {
      leaseId: makeLeaseId('p203w'),
      expectedTenureKey: tenureA,
      visibility: 'visible',
    })
    failWriteSpy.mockRestore()
    expect(writeFailRes.ok).toBe(false)
    expect(writeFailRes.presenceMode).toBe('degraded')
    expect(writeFailRes.shopPresence?.presenceMode).toBe('degraded')

    // (b) Write succeeds, subsequent reconcile/read fails -> outer AND inner MUST both be degraded!
    const failAfterWriteSpy = vi.spyOn(liveClient2, 'eval').mockImplementation(async (script, numKeys, ...args) => {
      if (script === READ_SHOP_SEQ_LUA || script === READ_AND_PRUNE_SHOP_LEASES_LUA) {
        throw new Error('redis read fail after write')
      }
      return origEval2(script, numKeys, ...args)
    })
    const readFailRes = await heartbeatMerchantPresence(staffAMember, staffASid, {
      leaseId: makeLeaseId('p203r'),
      expectedTenureKey: tenureA,
      visibility: 'visible',
    })
    failAfterWriteSpy.mockRestore()
    expect(readFailRes.ok).toBe(false)
    expect(readFailRes.presenceMode).toBe('degraded')
    expect(readFailRes.shopPresence?.presenceMode).toBe('degraded')

    // (c) R2-P2-01: Edge heartbeat writes Redis -> reconcile fails Redis AND PG fallback fails (`shopPresence: null`) ->
    // MUST STILL return `ok: false, presenceMode: 'degraded', activeLeaseCount: null, leaseExpiresAt: null, shopPresence: null`!
    await redisDelKeys(keys.memberLeases(fx.staffA.id), keys.memberMeta(fx.staffA.id))
    const origMerchantFindUnique = prisma.merchant.findUnique.bind(prisma.merchant)
    let merchantFindCount = 0
    const failEdgeReconcileRedisSpy = vi.spyOn(liveClient2, 'eval').mockImplementation(async (script, numKeys, ...args) => {
      if (script === READ_SHOP_SEQ_LUA || script === READ_AND_PRUNE_SHOP_LEASES_LUA) {
        throw new Error('redis reconcile fail')
      }
      return origEval2(script, numKeys, ...args)
    })
    // verifyLiveSessionAndMember calls prisma.merchant.findUnique once (for staffA owned check);
    // the 2nd call is inside reconcile catch PG fallback -> reject it so shopPresence is null!
    const failPgFallbackSpy = vi.spyOn(prisma.merchant, 'findUnique').mockImplementation(((...args: Parameters<typeof origMerchantFindUnique>) => {
      merchantFindCount += 1
      if (merchantFindCount >= 2) {
        return Promise.reject(new Error('pg fallback fail')) as unknown as ReturnType<typeof origMerchantFindUnique>
      }
      return origMerchantFindUnique(...args)
    }) as unknown as typeof origMerchantFindUnique)
    try {
      const edgeNullDegradedRes = await heartbeatMerchantPresence(staffAMember, staffASid, {
        leaseId: makeLeaseId('r2p201edge'),
        expectedTenureKey: tenureA,
        visibility: 'visible',
      })
      expect(edgeNullDegradedRes.ok).toBe(false)
      expect(edgeNullDegradedRes.presenceMode).toBe('degraded')
      expect(edgeNullDegradedRes.activeLeaseCount).toBeNull()
      expect(edgeNullDegradedRes.leaseExpiresAt).toBeNull()
      expect(edgeNullDegradedRes.shopPresence).toBeNull()
    } finally {
      failEdgeReconcileRedisSpy.mockRestore()
      failPgFallbackSpy.mockRestore()
    }

    // (d) R2-P2-01 steady-state (non-edge) heartbeat when PG snapshot throws during passive read ->
    // MUST ALSO return `ok: false, presenceMode: 'degraded', activeLeaseCount: null, leaseExpiresAt: null, shopPresence: null`!
    merchantFindCount = 0
    const failSteadyPgSpy = vi.spyOn(prisma.merchant, 'findUnique').mockImplementation(((...args: Parameters<typeof origMerchantFindUnique>) => {
      merchantFindCount += 1
      if (merchantFindCount >= 2) {
        return Promise.reject(new Error('pg steady read fail')) as unknown as ReturnType<typeof origMerchantFindUnique>
      }
      return origMerchantFindUnique(...args)
    }) as unknown as typeof origMerchantFindUnique)
    try {
      const steadyNullDegradedRes = await heartbeatMerchantPresence(staffAMember, staffASid, {
        leaseId: makeLeaseId('r2p201steady'),
        expectedTenureKey: tenureA,
        visibility: 'visible',
      })
      expect(steadyNullDegradedRes.ok).toBe(false)
      expect(steadyNullDegradedRes.presenceMode).toBe('degraded')
      expect(steadyNullDegradedRes.activeLeaseCount).toBeNull()
      expect(steadyNullDegradedRes.leaseExpiresAt).toBeNull()
      expect(steadyNullDegradedRes.shopPresence).toBeNull()
    } finally {
      failSteadyPgSpy.mockRestore()
    }

    // ---- P3-01: canonical digest `;` encoding & Lua COMMIT_SHOP_DIGEST_LUA round-trip contract ----
    const digest = buildCanonicalMerchantDigest(true, 'human_online', [
      { userId: fx.owner.id, dutyTenureKey: `m:${fx.merchant.id}:owner`, role: 'owner', dutyStatus: 'active', presenceState: 'online' },
    ])
    expect(digest).toContain(';')
    expect(digest).not.toContain('|')
    const seqP3 = await readOrInitShopSeq(fx.merchant.id)
    const c1 = await commitShopDigest(
      {
        merchantId: fx.merchant.id,
        commitSeq: seqP3,
        merchantDigest: digest,
        buyerShopStatus: 'human_online',
        fallbackPrevBuyerStatus: '',
        hasOriginSeq: false,
        originSeq: 0,
        hasMerchantDeduction: false,
        remainingRecipientCount: 1,
        totalMerchantRecipientCount: 1,
      },
      shortT,
    )
    expect(c1.status).toBe('OK')
    // Re-committing identical `;`-delimited digest parses cleanly in Lua and detects zero change!
    const c2 = await commitShopDigest(
      {
        merchantId: fx.merchant.id,
        commitSeq: seqP3,
        merchantDigest: digest,
        buyerShopStatus: 'human_online',
        fallbackPrevBuyerStatus: '',
        hasOriginSeq: false,
        originSeq: 0,
        hasMerchantDeduction: false,
        remainingRecipientCount: 1,
        totalMerchantRecipientCount: 1,
      },
      shortT,
    )
    expect(c2).toEqual({ status: 'OK', emitMerchant: false, emitBuyer: false, emitAllMerchant: false })
  })
})
