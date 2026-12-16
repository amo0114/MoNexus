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
    expect((await api.get('/api/merchant-support/self').set(owner.headers).expect(200)).body).toMatchObject({ canWrite: true })
  })
})
