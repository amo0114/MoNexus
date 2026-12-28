import crypto from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { prisma } from '../lib/prisma.js'
import { completeRegistration, verifyEmailWithToken } from '../modules/auth/service.js'
import {
  __runGrowthRewardCronTickForTests,
} from '../modules/auth/growthRewardCron.js'
import {
  createClaimedReferralGrowthReward,
  createRegistrationGrowthReward,
  releaseMatureGrowthRewards,
  voidGrowthReward,
} from '../modules/auth/growthRewards.js'
import { createTestUser, issueRegistrationTokenViaApi, issueTestInviteCode } from './helpers.js'

const DAY_MS = 24 * 60 * 60 * 1_000

function hashToken(rawToken: string) {
  return crypto.createHash('sha256').update(rawToken).digest('hex')
}

async function setConfig(key: string, value: number) {
  await prisma.systemConfig.upsert({
    where: { key },
    create: { key, value, description: 'RAP growth reward test' },
    update: { value },
  })
}

async function makeEligibleInviter(email: string, balance = 0) {
  const { user } = await createTestUser(email, 'pass123', 'user', balance)
  const inviter = await prisma.user.update({
    where: { id: user.id },
    data: {
      emailVerified: new Date(),
      createdAt: new Date(Date.now() - 31 * DAY_MS),
    },
  })
  return inviter
}

async function createVerificationToken(userId: number, suffix: string) {
  const rawToken = `growth-reward-verification-${suffix}-${crypto.randomUUID()}`
  await prisma.emailVerificationToken.create({
    data: {
      userId,
      tokenHash: hashToken(rawToken),
      expiresAt: new Date(Date.now() + DAY_MS),
    },
  })
  return rawToken
}

async function registerVerifiedViaTwoPhase(email: string, inviteCode?: string) {
  const { token } = await issueRegistrationTokenViaApi({ email, inviteCode })
  const registered = await completeRegistration({ token, password: 'Reg1ster#Flow-2026' })
  return registered.user
}

/**
 * Constructs a legacy unverified account with pending_verification rewards so
 * existing `/api/auth/verify-email` transition & quota-lock coverage stays intact.
 */
async function createLegacyUnverifiedAccount(email: string, inviterId?: number) {
  const { user } = await createTestUser(email, 'Legacy#Pass-2026', 'user', 0)
  await prisma.$transaction(async tx => {
    await createRegistrationGrowthReward(tx, user.id, 500)
    if (inviterId !== undefined) {
      await createClaimedReferralGrowthReward(tx, { inviterId, inviteeId: user.id })
    }
  })
  return user
}

describe('SPEC-RAP-001 growth reward held ledger', () => {
  beforeEach(async () => {
    await prisma.systemConfig.deleteMany()
  })

  afterEach(async () => {
    await prisma.systemConfig.deleteMany()
  })

  it('creates a zero-balance verified account with a single held registration reward via two-phase registration', async () => {
    await setConfig('registerReward', 777)

    const user = await registerVerifiedViaTwoPhase('held-registration@test.local')
    expect(user.points).toBe(0)
    const persisted = await prisma.user.findUniqueOrThrow({ where: { id: user.id } })
    expect(persisted.emailVerified).toBeInstanceOf(Date)

    await expect(prisma.pointAccount.findUniqueOrThrow({ where: { userId: user.id } }))
      .resolves.toMatchObject({ balance: 0 })
    expect(await prisma.pointLog.count({ where: { userId: user.id } })).toBe(0)
    await expect(prisma.growthReward.findFirstOrThrow({
      where: { recipientUserId: user.id, kind: 'registration' },
    })).resolves.toMatchObject({
      amount: 777,
      state: 'held',
      dedupeKey: `registration:${user.id}`,
      availableAt: expect.any(Date),
    })
  })

  it('transitions legacy unverified accounts from pending_verification to held on single-use email verification', async () => {
    const legacyUser = await createLegacyUnverifiedAccount('legacy-unverified@test.local')
    await expect(prisma.growthReward.findFirstOrThrow({
      where: { recipientUserId: legacyUser.id, kind: 'registration' },
    })).resolves.toMatchObject({
      state: 'pending_verification',
      availableAt: null,
    })

    const token = await createVerificationToken(legacyUser.id, 'legacy-unverified')
    await verifyEmailWithToken(legacyUser.id, token)
    await expect(verifyEmailWithToken(legacyUser.id, token)).rejects.toMatchObject({
      status: 400,
      code: 'BAD_REQUEST',
    })
    await expect(prisma.growthReward.findFirstOrThrow({
      where: { recipientUserId: legacyUser.id, kind: 'registration' },
    })).resolves.toMatchObject({
      state: 'held',
      availableAt: expect.any(Date),
    })
  })

  it('binds the claimed one-time code and freezes its tier-adjusted referral amount', async () => {
    // SPEC-INVITE-001 IV-07：被暂停的发码人 → 领用显式 400，注册整体回滚，
    // 不再有静默"注册成功但没建关系"的路径。
    const suspended = await makeEligibleInviter('suspended-referrer@test.local')
    await prisma.user.update({ where: { id: suspended.id }, data: { referralSuspended: true } })
    const suspendedCode = await issueTestInviteCode(suspended.id)
    const suspendedPending = await issueRegistrationTokenViaApi({
      email: 'unbound-invitee@test.local',
      inviteCode: suspendedCode.code,
    })
    await expect(completeRegistration({ token: suspendedPending.token, password: 'Reg1ster#Flow-2026' }))
      .rejects.toMatchObject({ status: 400, message: '邀请码无效或已失效' })
    expect(await prisma.user.findUnique({ where: { email: 'unbound-invitee@test.local' } })).toBeNull()

    const eligible = await makeEligibleInviter('eligible-gold-referrer@test.local', 5_000)
    const code = await issueTestInviteCode(eligible.id)
    await setConfig('inviteReward', 333)
    const boundUser = await registerVerifiedViaTwoPhase('bound-invitee@test.local', code.code)
    const relation = await prisma.inviteRelation.findUniqueOrThrow({ where: { inviteeId: boundUser.id } })
    const reward = await prisma.growthReward.findUniqueOrThrow({ where: { inviteRelationId: relation.id } })

    expect(relation).toMatchObject({ inviterId: eligible.id, status: 'qualified' })
    await expect(prisma.inviteCode.findUniqueOrThrow({ where: { id: code.id } })).resolves.toMatchObject({
      status: 'used',
      usedByUserId: boundUser.id,
    })
    // Default gold bonus is 10%; this amount remains frozen even if SystemConfig changes later.
    expect(reward).toMatchObject({ kind: 'referral', amount: 366, state: 'held' })
    await setConfig('inviteReward', 1)
    expect((await prisma.growthReward.findUniqueOrThrow({ where: { id: reward.id } })).amount).toBe(366)
  })

  it('uses the inviter row lock so only one concurrent legacy verification claims the final quota slot', async () => {
    await setConfig('referralDailyQualifiedLimit', 1)
    await setConfig('referralLifetimeQualifiedLimit', 1)
    const inviter = await makeEligibleInviter('quota-lock-referrer@test.local')

    const first = await createLegacyUnverifiedAccount('quota-lock-a@test.local', inviter.id)
    const second = await createLegacyUnverifiedAccount('quota-lock-b@test.local', inviter.id)
    const firstToken = await createVerificationToken(first.id, 'quota-a')
    const secondToken = await createVerificationToken(second.id, 'quota-b')

    let releaseBarrier: (() => void) | undefined
    const barrier = new Promise<void>(resolve => { releaseBarrier = resolve })
    const attempts = [
      async () => { await barrier; return verifyEmailWithToken(first.id, firstToken) },
      async () => { await barrier; return verifyEmailWithToken(second.id, secondToken) },
    ].map(run => run())
    releaseBarrier!()
    await expect(Promise.all(attempts)).resolves.toHaveLength(2)

    const relations = await prisma.inviteRelation.findMany({
      where: { inviterId: inviter.id },
      orderBy: { inviteeId: 'asc' },
    })
    expect(relations.filter(relation => relation.status === 'qualified')).toHaveLength(1)
    expect(relations.filter(relation => relation.status === 'quota_exhausted')).toHaveLength(1)
    expect(await prisma.growthReward.count({
      where: { recipientUserId: inviter.id, kind: 'referral', state: 'held' },
    })).toBe(1)
    expect(await prisma.growthReward.count({
      where: { recipientUserId: inviter.id, kind: 'referral', state: 'voided' },
    })).toBe(1)
    expect(await prisma.growthReward.count({
      where: { kind: 'registration', recipientUserId: { in: [first.id, second.id] }, state: 'held' },
    })).toBe(2)
  })

  it('uses the inviter row lock so only one concurrent two-phase completion claims the final quota slot', async () => {
    await setConfig('referralDailyQualifiedLimit', 1)
    await setConfig('referralLifetimeQualifiedLimit', 1)
    const inviter = await makeEligibleInviter('quota-lock-2p-referrer@test.local')
    const codeA = await issueTestInviteCode(inviter.id)
    const codeB = await issueTestInviteCode(inviter.id)
    const pendingA = await issueRegistrationTokenViaApi({ email: 'quota-2p-a@test.local', inviteCode: codeA.code })
    const pendingB = await issueRegistrationTokenViaApi({ email: 'quota-2p-b@test.local', inviteCode: codeB.code })

    let releaseBarrier: (() => void) | undefined
    const barrier = new Promise<void>(resolve => { releaseBarrier = resolve })
    const attempts = Promise.all([
      (async () => { await barrier; return completeRegistration({ token: pendingA.token, password: 'Reg1ster#Flow-2026' }) })(),
      (async () => { await barrier; return completeRegistration({ token: pendingB.token, password: 'Reg1ster#Flow-2026' }) })(),
    ])
    releaseBarrier!()
    const results = await attempts
    expect(results).toHaveLength(2)

    const relations = await prisma.inviteRelation.findMany({ where: { inviterId: inviter.id } })
    expect(relations.filter(relation => relation.status === 'qualified')).toHaveLength(1)
    expect(relations.filter(relation => relation.status === 'quota_exhausted')).toHaveLength(1)
  })

  it('releases a mature held reward exactly once and keeps the account and PointLog consistent', async () => {
    await setConfig('registerReward', 321)
    const user = await registerVerifiedViaTwoPhase('release-once@test.local')
    const reward = await prisma.growthReward.findFirstOrThrow({
      where: { recipientUserId: user.id, kind: 'registration' },
    })
    await prisma.growthReward.update({
      where: { id: reward.id },
      data: { availableAt: new Date(Date.now() - 1_000) },
    })

    await expect(releaseMatureGrowthRewards()).resolves.toEqual([
      { outcome: 'granted', rewardId: reward.id },
    ])
    await expect(releaseMatureGrowthRewards()).resolves.toEqual([])
    await expect(prisma.growthReward.findUniqueOrThrow({ where: { id: reward.id } })).resolves.toMatchObject({
      state: 'granted',
      grantedAt: expect.any(Date),
    })
    await expect(prisma.pointAccount.findUniqueOrThrow({ where: { userId: user.id } })).resolves.toMatchObject({
      balance: 321,
    })
    await expect(prisma.pointLog.findMany({ where: { userId: user.id } })).resolves.toEqual([
      expect.objectContaining({ type: 'in', amount: 321, balanceAfter: 321 }),
    ])
    await expect(voidGrowthReward({ rewardId: reward.id, reason: 'admin_void', caseRef: 'RAP-101' }))
      .rejects.toMatchObject({ status: 409, code: 'CONFLICT' })
  })

  it('serializes a racing cron release and admin void without duplicate credit', async () => {
    await setConfig('registerReward', 222)
    const user = await registerVerifiedViaTwoPhase('release-void-race@test.local')
    const reward = await prisma.growthReward.findFirstOrThrow({
      where: { recipientUserId: user.id, kind: 'registration' },
    })
    await prisma.growthReward.update({
      where: { id: reward.id },
      data: { availableAt: new Date(Date.now() - 1_000) },
    })

    const [release, voidResult] = await Promise.allSettled([
      releaseMatureGrowthRewards(),
      voidGrowthReward({ rewardId: reward.id, reason: 'admin_void', caseRef: 'RAP-102' }),
    ])
    expect([release.status, voidResult.status]).toContain('fulfilled')

    const finalReward = await prisma.growthReward.findUniqueOrThrow({ where: { id: reward.id } })
    const account = await prisma.pointAccount.findUniqueOrThrow({ where: { userId: user.id } })
    const logs = await prisma.pointLog.findMany({ where: { userId: user.id } })
    if (finalReward.state === 'granted') {
      expect(account.balance).toBe(222)
      expect(logs).toHaveLength(1)
    } else {
      expect(finalReward.state).toBe('voided')
      expect(account.balance).toBe(0)
      expect(logs).toHaveLength(0)
    }
  })

  it('rolls an entire selected batch back when any reward cannot be accounted', async () => {
    const good = await createTestUser('batch-rollback-good@test.local', 'pass123', 'user', 0)
    const broken = await prisma.user.create({
      data: { email: 'batch-rollback-broken@test.local', password: 'test-password' },
    })
    await prisma.user.update({ where: { id: good.user.id }, data: { emailVerified: new Date() } })
    await prisma.user.update({ where: { id: broken.id }, data: { emailVerified: new Date() } })
    const matureAt = new Date(Date.now() - 1_000)
    const goodReward = await prisma.growthReward.create({
      data: {
        recipientUserId: good.user.id,
        kind: 'registration',
        amount: 100,
        state: 'held',
        availableAt: matureAt,
        dedupeKey: `batch-good:${good.user.id}`,
      },
    })
    await prisma.growthReward.create({
      data: {
        recipientUserId: broken.id,
        kind: 'registration',
        amount: 100,
        state: 'held',
        availableAt: matureAt,
        dedupeKey: `batch-broken:${broken.id}`,
      },
    })

    await expect(releaseMatureGrowthRewards()).rejects.toBeTruthy()
    await expect(prisma.growthReward.findUniqueOrThrow({ where: { id: goodReward.id } })).resolves.toMatchObject({
      state: 'held',
      grantedAt: null,
    })
    await expect(prisma.pointAccount.findUniqueOrThrow({ where: { userId: good.user.id } })).resolves.toMatchObject({
      balance: 0,
    })
    expect(await prisma.pointLog.count({ where: { userId: good.user.id } })).toBe(1)
  })

  it('runs the 90-day abuse-event cleanup through the cron lifecycle without touching recent events', async () => {
    const oldEvent = await prisma.abuseEvent.create({
      data: {
        type: 'registration_rejected',
        createdAt: new Date(Date.now() - 91 * DAY_MS),
      },
    })
    const recentEvent = await prisma.abuseEvent.create({
      data: { type: 'registration_rejected', createdAt: new Date() },
    })

    await __runGrowthRewardCronTickForTests()
    expect(await prisma.abuseEvent.findUnique({ where: { id: oldEvent.id } })).toBeNull()
    await expect(prisma.abuseEvent.findUniqueOrThrow({ where: { id: recentEvent.id } })).resolves.toMatchObject({
      type: 'registration_rejected',
    })
  })
})
