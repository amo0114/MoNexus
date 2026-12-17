import { describe, expect, it } from 'vitest'
import { prisma } from '../lib/prisma.js'
import { decideMerchant } from '../modules/merchantGovernance/lifecycle.js'
import { api, authHeader, createTestMerchant, createTestUser, loginAs } from './helpers.js'

async function session(name: string, role: 'user' | 'admin' = 'user') {
  const { user } = await createTestUser(name + '@merchant-access.test', 'pass123', role)
  return { user, headers: authHeader((await loginAs(user.email, 'pass123')).accessToken) }
}

async function shop() {
  const { user, merchant } = await createTestMerchant('shop@merchant-access.test', 'pass123', { role: 'merchant', status: 'active' })
  return { user, merchant, headers: authHeader((await loginAs(user.email, 'pass123')).accessToken) }
}

const form = { name: '合成测试商店', contactEmail: 'contact@merchant-access.test' }

describe('正常商家资格与店铺工作身份', () => {
  it('管理员无自助申请动作；普通账号可申请并查看本人待审状态', async () => {
    const admin = await session('operational-admin', 'admin')
    const applicant = await session('applicant')
    const own = await api.get('/api/merchant/application').set(admin.headers).expect(200)
    expect(own.body).toMatchObject({ allowedActions: [], blockers: [{ code: 'MERCHANT_APPLICATION_ADMIN' }] })
    const profile = await api.get('/api/auth/me').set(admin.headers).expect(200)
    expect(profile.body.merchantApplicationAccess).toMatchObject({ entry: 'none', allowedActions: [] })

    const available = await api.get('/api/merchant/application').set(applicant.headers).expect(200)
    expect(available.body.allowedActions).toEqual(['submit'])
    await api.post('/api/merchant/register').set(applicant.headers).send(form).expect(201)
    expect((await api.get('/api/merchant/application').set(applicant.headers).expect(200)).body).toMatchObject({ status: 'pending', allowedActions: [] })
  })

  it('在职客服入口提示退出；主动退出后能申请，历史岗位不被删除', async () => {
    const owner = await shop(), staff = await session('staff')
    const invitation = await api.post('/api/merchant-support/staff/invites').set(owner.headers).expect(201)
    await api.post('/api/merchant-support/join').set(staff.headers).send({ token: invitation.body.token }).expect(200)
    expect((await api.get('/api/merchant/application').set(staff.headers).expect(200)).body)
      .toMatchObject({ allowedActions: [], blockers: [{ code: 'MERCHANT_APPLICATION_STAFF_ACTIVE' }] })
    expect((await api.get('/api/auth/me').set(staff.headers).expect(200)).body)
      .toMatchObject({ merchantApplicationAccess: { entry: 'none' }, merchantStaff: { merchantId: owner.merchant.id } })
    await api.post('/api/merchant/register').set(staff.headers).send(form).expect(403)
    expect(await prisma.merchant.findUnique({ where: { userId: staff.user.id } })).toBeNull()
    await api.post('/api/merchant-support/leave').set(staff.headers).expect(204)
    await api.post('/api/merchant/register').set(staff.headers).send(form).expect(201)
    expect(await prisma.merchantStaff.findFirstOrThrow({ where: { userId: staff.user.id } })).toMatchObject({ status: 'revoked' })
  })

  it('并发的两种正常入职选择最终只产生一种新身份', async () => {
    const owner = await shop(), candidate = await session('choose')
    const invitation = (await api.post('/api/merchant-support/staff/invites').set(owner.headers).expect(201)).body
    const [application, employment] = await Promise.all([
      api.post('/api/merchant/register').set(candidate.headers).send(form),
      api.post('/api/merchant-support/join').set(candidate.headers).send({ token: invitation.token }),
    ])
    expect(application.status === 201 || employment.status === 200).toBe(true)
    expect(application.status === 201 && employment.status === 200).toBe(false)
    if (application.status === 201) {
      expect([403, 409]).toContain(employment.status)
    } else {
      expect([403, 409]).toContain(application.status)
    }
    const own = await prisma.merchant.findUnique({ where: { userId: candidate.user.id } })
    const staff = await prisma.merchantStaff.findFirst({ where: { userId: candidate.user.id, status: 'active' } })
    expect(Number(!!own) + Number(!!staff)).toBe(1)
  })

  it('历史待审人保留原店客服工作及申请，退出前不被批准成为新店主', async () => {
    const admin = await session('reviewer', 'admin'), owner = await shop(), staff = await session('legacy')
    await prisma.merchantStaff.create({ data: { merchantId: owner.merchant.id, userId: staff.user.id, invitedByUserId: owner.user.id } })
    const pending = await prisma.merchant.create({ data: { userId: staff.user.id, name: '历史待审记录', status: 'pending' } })
    expect((await api.get('/api/merchant-support/self').set(staff.headers).expect(200)).body)
      .toMatchObject({ memberRole: 'staff', merchantId: owner.merchant.id })
    expect((await api.get('/api/merchant/application').set(staff.headers).expect(200)).body)
      .toMatchObject({ merchantId: pending.id, status: 'pending', allowedActions: [] })
    const decision = { reasonCode: 'policy_review', note: '仅合成数据的现行资格验收' }
    await expect(decideMerchant(admin.user.id, pending.id, 'approve', decision, 'legacy-needs-staff-exit')).rejects.toMatchObject({ status: 409 })
    expect(await prisma.merchant.findUniqueOrThrow({ where: { id: pending.id } })).toMatchObject({ status: 'pending' })
    await api.post('/api/merchant-support/leave').set(staff.headers).expect(204)
    await expect(decideMerchant(admin.user.id, pending.id, 'approve', decision, 'legacy-after-staff-exit'))
      .resolves.toMatchObject({ status: 'active', merchantId: pending.id })
  })

  it('历史驳回在职客服退出前不能重提，退出后可在原申请上重提', async () => {
    const owner = await shop(), staff = await session('legacy-rejected')
    await prisma.merchantStaff.create({ data: { merchantId: owner.merchant.id, userId: staff.user.id, invitedByUserId: owner.user.id } })
    const rejected = await prisma.merchant.create({ data: { userId: staff.user.id, name: '历史驳回记录', status: 'rejected', lifecycleVersion: 1 } })
    expect((await api.get('/api/merchant/application').set(staff.headers).expect(200)).body)
      .toMatchObject({
        merchantId: rejected.id,
        status: 'rejected',
        allowedActions: [],
        blockers: [{ code: 'MERCHANT_APPLICATION_STAFF_ACTIVE' }],
      })
    const resubmitBody = {
      name: '重新提交店铺',
      description: '补充材料',
      contactEmail: 'resubmit@merchant-access.test',
      contactPhone: '13800000001',
      expectedLifecycleVersion: 1,
    }
    await api.post('/api/merchant/application/resubmit')
      .set(staff.headers)
      .set('Idempotency-Key', 'legacy-rejected-blocked')
      .send(resubmitBody)
      .expect(403)
    await api.post('/api/merchant-support/leave').set(staff.headers).expect(204)
    const resubmitted = await api.post('/api/merchant/application/resubmit')
      .set(staff.headers)
      .set('Idempotency-Key', 'legacy-rejected-allowed')
      .send(resubmitBody)
      .expect(200)
    expect(resubmitted.body).toMatchObject({ merchantId: rejected.id, status: 'pending', lifecycleVersion: 2 })
  })

  it('店主封禁后在职客服仍不能读原店会话，但可主动退出并解除入驻与审批阻塞', async () => {
    const admin = await session('ban-reviewer', 'admin'), owner = await shop(), staff = await session('banned-owner-staff')
    const invitation = await api.post('/api/merchant-support/staff/invites').set(owner.headers).expect(201)
    await api.post('/api/merchant-support/join').set(staff.headers).send({ token: invitation.body.token }).expect(200)
    await prisma.user.update({ where: { id: owner.user.id }, data: { status: 'banned' } })

    await api.get('/api/merchant-support/self').set(staff.headers).expect(403)
    await api.get('/api/merchant-support/tickets').set(staff.headers).expect(403)
    expect((await api.get('/api/merchant/application').set(staff.headers).expect(200)).body)
      .toMatchObject({ allowedActions: [], blockers: [{ code: 'MERCHANT_APPLICATION_STAFF_ACTIVE' }] })
    await api.post('/api/merchant/register').set(staff.headers).send(form).expect(403)

    await api.post('/api/merchant-support/leave').set(staff.headers).expect(204)
    const afterLeave = await api.get('/api/merchant/application').set(staff.headers).expect(200)
    expect(afterLeave.body).toMatchObject({ allowedActions: ['submit'], blockers: [] })
    const created = await api.post('/api/merchant/register').set(staff.headers).send(form).expect(201)
    await expect(decideMerchant(admin.user.id, created.body.id, 'approve', { reasonCode: 'policy_review', note: '退出封禁店铺后批准' }, 'after-banned-shop-leave'))
      .resolves.toMatchObject({ status: 'active', merchantId: created.body.id })
  })

  it('审批与退出竞争时保持预期状态码且不产生双重有效身份', async () => {
    const admin = await session('race-reviewer', 'admin'), owner = await shop(), staff = await session('race-legacy')
    await prisma.merchantStaff.create({ data: { merchantId: owner.merchant.id, userId: staff.user.id, invitedByUserId: owner.user.id } })
    const pending = await prisma.merchant.create({ data: { userId: staff.user.id, name: '竞态待审记录', status: 'pending' } })
    const [leaveRes, approveRes] = await Promise.allSettled([
      api.post('/api/merchant-support/leave').set(staff.headers),
      decideMerchant(admin.user.id, pending.id, 'approve', { reasonCode: 'policy_review', note: '并发核查' }, 'race-approve-vs-leave'),
    ])
    expect(leaveRes.status).toBe('fulfilled')
    if (leaveRes.status === 'fulfilled') expect(leaveRes.value.status).toBe(204)
    if (approveRes.status === 'rejected') {
      expect(approveRes.reason).toMatchObject({ status: 409 })
    } else {
      expect(approveRes.value).toMatchObject({ status: 'active', merchantId: pending.id })
    }
    const activeStaff = await prisma.merchantStaff.findFirst({ where: { userId: staff.user.id, status: 'active' } })
    expect(activeStaff).toBeNull()
  })

  it('停用账号不经营，仍可读本人历史并保留客服必要能力', async () => {
    const owner = await shop()
    const active = await api.get('/api/auth/me').set(owner.headers).expect(200)
    expect(active.body.merchantCapabilities).toContain('operations.read')
    await api.get('/api/merchant/dashboard/summary').set(owner.headers).expect(200)
    await api.get('/api/merchant/stats').set(owner.headers).expect(200)
    await prisma.merchant.update({ where: { id: owner.merchant.id }, data: { status: 'suspended' } })
    const suspended = await api.get('/api/auth/me').set(owner.headers).expect(200)
    expect(suspended.body.merchantCapabilities).toEqual(expect.arrayContaining(['history.read', 'orders.existing.write']))
    expect(suspended.body.merchantCapabilities).not.toContain('operations.read')
    await api.get('/api/merchant/dashboard/summary').set(owner.headers).expect(403)
    await api.get('/api/merchant/stats').set(owner.headers).expect(403)
    await api.get('/api/merchant/orders').set(owner.headers).expect(200)
    await api.get('/api/merchant/settlements').set(owner.headers).expect(200)
    expect((await api.get('/api/merchant-support/self').set(owner.headers).expect(200)).body).toMatchObject({ canWrite: true })
  })

  it('店主失去商家角色后，已有邀请不能继续增加客服', async () => {
    const owner = await shop(), candidate = await session('invite-after-role-change')
    const invite = await api.post('/api/merchant-support/staff/invites').set(owner.headers).expect(201)
    await prisma.user.update({ where: { id: owner.user.id }, data: { role: 'user' } })
    await api.post('/api/merchant-support/join').set(candidate.headers).send({ token: invite.body.token }).expect(409)
    expect(await prisma.merchantStaff.count({ where: { merchantId: owner.merchant.id } })).toBe(0)
  })

  it('异常历史 user+active 组合安全降级为历史只读，不授予经营读写能力', async () => {
    const anomalous = await session('anomalous-user-active', 'user')
    const merchant = await prisma.merchant.create({ data: { userId: anomalous.user.id, name: '异常历史店', status: 'active' } })
    const staff = await session('legacy-shop-staff')
    await prisma.merchantStaff.create({ data: { merchantId: merchant.id, userId: staff.user.id, invitedByUserId: anomalous.user.id } })
    for (const member of [anomalous, staff]) {
      expect((await api.get('/api/merchant-support/self').set(member.headers).expect(200)).body.canWrite).toBe(false)
      await api.post('/api/merchant-support/tickets/T-1/escalate').set(member.headers).expect(403)
    }
    await api.post('/api/merchant-support/staff/invites').set(anomalous.headers).expect(403)
    const profile = await api.get('/api/auth/me').set(anomalous.headers).expect(200)
    expect(profile.body.merchantCapabilities).toEqual(['application.read', 'history.read'])
    await api.get('/api/merchant/stats').set(anomalous.headers).expect(403)
    await api.get('/api/merchant/dashboard/summary').set(anomalous.headers).expect(403)
    await api.put('/api/merchant/me').set(anomalous.headers).send({ name: '改名' }).expect(403)
    await api.get('/api/merchant/orders').set(anomalous.headers).expect(200)
    await api.get('/api/merchant/settlements').set(anomalous.headers).expect(200)
    await api.get('/api/merchant/me').set(anomalous.headers).expect(200)
  })
})
