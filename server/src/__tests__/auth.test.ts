import { describe, it, expect, vi } from 'vitest'
import bcrypt from 'bcryptjs'
import { api, createTestUser, createTestMerchant, issueRegistrationTokenViaApi, loginAs, registerTwoPhaseViaApi } from './helpers.js'
import { CaptureMailer } from '../lib/mailer/capture.js'
import { __setMailerForTesting } from '../lib/mailer/index.js'
import { drainRegistrationMailWorker } from '../modules/auth/registrationMailWorker.js'
import { loginUser, refreshAccessToken } from '../modules/auth/service.js'
import { prisma } from '../lib/prisma.js'
import { registerStoredObject } from '../lib/storage/storedObjectRegistry.js'
import avatarPresetUrls from '../modules/auth/avatarPresetUrls.json' with { type: 'json' }

function sessionIdFromAccessToken(accessToken: string): string {
  const payload = JSON.parse(Buffer.from(accessToken.split('.')[1], 'base64url').toString('utf8')) as { sid?: unknown }
  if (typeof payload.sid !== 'string') throw new Error('Expected an access token session id')
  return payload.sid
}

describe('Two-phase registration (/api/auth/register/{start,inspect,complete})', () => {
  it('retires legacy POST /api/auth/register with 410 REGISTRATION_FLOW_UPGRADED when registration is open', async () => {
    const res = await api
      .post('/api/auth/register')
      .send({ email: 'legacy-route@test.local', password: 'Reg1ster#Flow-2026' })
      .expect(410)
    expect(res.body.error.code).toBe('REGISTRATION_FLOW_UPGRADED')
    expect(await prisma.user.count({ where: { email: 'legacy-route@test.local' } })).toBe(0)
  })

  it('should register a new user through start -> mail -> inspect -> complete and return access token + verified user', async () => {
    const { token } = await issueRegistrationTokenViaApi({ email: 'newuser@test.local' })

    const inspect = await api
      .post('/api/auth/register/inspect')
      .send({ token })
      .expect(200)
    expect(inspect.body).toEqual({
      maskedEmail: 'ne***@test.local',
      hasInviteCode: false,
      expiresAt: expect.any(String),
    })

    const res = await api
      .post('/api/auth/register/complete')
      .send({ token, password: 'Reg1ster#Flow-2026' })
      .expect(201)

    expect(res.body.accessToken).toBeDefined()
    expect(res.body.user).toBeDefined()
    expect(res.body.user.email).toBe('newuser@test.local')
    expect(res.body.user.role).toBe('user')
    expect(res.body.user.status).toBeDefined()
    const createdUser = await prisma.user.findUniqueOrThrow({ where: { id: res.body.user.id } })
    expect(createdUser.emailVerified).toBeInstanceOf(Date)
    // Registration rewards enter held cooldown immediately after email-proof registration;
    // spendable balance remains zero until cooldown matures.
    expect(res.body.user.points).toBe(0)
    const cookies = (res.headers['set-cookie'] as unknown) as string[]
    expect(cookies.some(c => c.startsWith('refreshToken='))).toBe(true)
  })

  it('returns an indistinguishable 202 for duplicate emails and sends a safety notice instead of 409', async () => {
    await createTestUser('dup@test.local')
    const mailer = new CaptureMailer()
    __setMailerForTesting(mailer)
    try {
      const dupRes = await api
        .post('/api/auth/register/start')
        .send({ email: 'dup@test.local' })
        .expect(202)
      const freshRes = await api
        .post('/api/auth/register/start')
        .send({ email: 'fresh-compare@test.local' })
        .expect(202)

      expect(dupRes.body).toEqual(freshRes.body)
      expect(dupRes.body.status).toBe('verification_required')

      await drainRegistrationMailWorker()
      const dupMail = mailer.lastTo('dup@test.local')
      const freshMail = mailer.lastTo('fresh-compare@test.local')
      expect(dupMail?.subject).toContain('账号安全提醒')
      expect(dupMail?.text).not.toContain('#token=')
      expect(freshMail?.subject).toContain('完成账号注册')
      expect(freshMail?.text).toContain('/register/complete#token=')
    } finally {
      __setMailerForTesting(null)
    }
  })

  it('rejects short, common and low-entropy passwords on body.password without consuming the registration token', async () => {
    const { token } = await issueRegistrationTokenViaApi({ email: 'weak-password@test.local' })
    for (const password of ['123456', 'qwerty', '111111', 'abc123', 'iloveyou', 'admin123', 'P@ssw0rd', 'Monexus2026!']) {
      const res = await api
        .post('/api/auth/register/complete')
        .send({ token, password })
        .expect(400)

      expect(res.body.error.code).toBe('VALIDATION_ERROR')
      expect(res.body.error.details).toEqual([{ field: 'body.password', message: expect.any(String) }])
    }
    expect(await prisma.user.count({ where: { email: 'weak-password@test.local' } })).toBe(0)

    // The same link stays valid after correctable weak-password retries.
    await api
      .post('/api/auth/register/complete')
      .send({ token, password: 'Xk9#mQ2vLp' })
      .expect(201)
  })

  it('rejects passwords derived from the email local part or nickname without consuming the token', async () => {
    const emailCase = await issueRegistrationTokenViaApi({ email: 'zhangwei.chen@test.local' })
    const res1 = await api
      .post('/api/auth/register/complete')
      .send({ token: emailCase.token, password: 'zhangwei.chen1' })
      .expect(400)
    expect(res1.body.error.details).toEqual([{ field: 'body.password', message: expect.any(String) }])

    const nickCase = await issueRegistrationTokenViaApi({ email: 'nick-check@test.local' })
    const res2 = await api
      .post('/api/auth/register/complete')
      .send({ token: nickCase.token, password: 'Lanternfish88', nickname: 'Lanternfish' })
      .expect(400)
    expect(res2.body.error.details).toEqual([{ field: 'body.password', message: expect.any(String) }])
  })

  it('should reject invalid email on register/start', async () => {
    const res = await api
      .post('/api/auth/register/start')
      .send({ email: 'notanemail' })
      .expect(400)

    expect(res.body.error.code).toBe('VALIDATION_ERROR')
  })

  it('persists a friendly default nickname and keeps it across profile reads and login', async () => {
    const res = await registerTwoPhaseViaApi({
      email: 'auto-nick@test.local',
      password: 'Reg1ster#Flow-2026',
      expectStatus: 201,
    })

    expect(res.body.user.nickname).toMatch(/^[\u4e00-\u9fff]+$/)
    const stored = await prisma.user.findUniqueOrThrow({ where: { id: res.body.user.id } })
    expect(stored.nickname).toBe(res.body.user.nickname)
    expect(stored.nicknameIsGenerated).toBe(true)
    expect(res.body.user.avatarUrl).toBeNull()
    const me = await api.get('/api/auth/me').set('Authorization', `Bearer ${res.body.accessToken}`).expect(200)
    expect(me.body.nickname).toBe(stored.nickname)
    const login = await api.post('/api/auth/login').send({ email: stored.email, password: 'Reg1ster#Flow-2026' }).expect(200)
    expect(login.body.user.nickname).toBe(stored.nickname)
    const cookies = login.headers['set-cookie'] as unknown as string[]
    const refreshed = await api.post('/api/auth/refresh').set('Cookie', cookies)
      .send({ expectedSessionId: sessionIdFromAccessToken(login.body.accessToken) }).expect(200)
    const refreshedMe = await api.get('/api/auth/me').set('Authorization', `Bearer ${refreshed.body.accessToken}`).expect(200)
    expect(refreshedMe.body.nickname).toBe(stored.nickname)
  })

  it('accepts optional nickname on register complete', async () => {
    const res = await registerTwoPhaseViaApi({
      email: 'custom-nick@test.local',
      password: 'Reg1ster#Flow-2026',
      nickname: '  小明同学  ',
      expectStatus: 201,
    })

    expect(res.body.user.nickname).toBe('小明同学')
    const stored = await prisma.user.findUniqueOrThrow({ where: { id: res.body.user.id } })
    expect(stored.nicknameIsGenerated).toBe(false)
  })

  it('keeps a manually chosen legacy-looking nickname on registration', async () => {
    const res = await registerTwoPhaseViaApi({
      email: 'manual-legacy-nick@test.local',
      password: 'Reg1ster#Flow-2026',
      nickname: 'mn_23456789',
      expectStatus: 201,
    })
    expect(res.body.user.nickname).toBe('mn_23456789')
    const stored = await prisma.user.findUniqueOrThrow({ where: { id: res.body.user.id } })
    expect(stored.nicknameIsGenerated).toBe(false)
  })
})

describe('POST /api/auth/login', () => {
  it('should login with correct credentials', async () => {
    const { user } = await createTestUser('login-test@test.local', 'mypassword')

    const res = await api
      .post('/api/auth/login')
      .send({ email: 'login-test@test.local', password: 'mypassword' })
      .expect(200)

    expect(res.body.accessToken).toBeDefined()
    expect(res.body.user.email).toBe(user.email)
    expect(res.body.user.status).toBeDefined()
    const cookies = (res.headers['set-cookie'] as unknown) as string[]
    expect(cookies.some(c => c.startsWith('refreshToken='))).toBe(true)
  })

  it('does not reveal a ban or an unknown email without the right password', async () => {
    const { user, password } = await createTestUser('banned-login@test.local', 'Right#Pass-2026')
    await prisma.user.update({ where: { id: user.id }, data: { status: '已封禁' } })

    const bannedWrong = await api.post('/api/auth/login').send({ email: user.email, password: 'wrong-password' }).expect(401)
    const unknown = await api.post('/api/auth/login').send({ email: 'nobody-here@test.local', password: 'wrong-password' }).expect(401)
    expect(bannedWrong.body.error).toEqual(unknown.body.error)

    const bannedRight = await api.post('/api/auth/login').send({ email: user.email, password }).expect(400)
    expect(bannedRight.body.error.message).toBe('账号已被封禁')
  })

  it('runs a bcrypt comparison for unknown emails too, so timing does not reveal existence', async () => {
    const compare = vi.spyOn(bcrypt, 'compare')
    try {
      await api.post('/api/auth/login').send({ email: 'timing-unknown@test.local', password: 'whatever' }).expect(401)
      expect(compare).toHaveBeenCalledTimes(1)
    } finally {
      compare.mockRestore()
    }
  })

  it('should reject wrong password', async () => {
    await createTestUser('wrongpw@test.local', 'correct')
    const res = await api
      .post('/api/auth/login')
      .send({ email: 'wrongpw@test.local', password: 'wrong' })
      .expect(401)

    expect(res.body.error.code).toBe('UNAUTHENTICATED')
  })
})

describe('POST /api/auth/refresh', () => {
  it('should issue new access token with valid refresh cookie', async () => {
    await createTestUser('refresh-test@test.local', 'pass123')
    const { cookies, accessToken } = await loginAs('refresh-test@test.local', 'pass123')

    const res = await api
      .post('/api/auth/refresh')
      .set('Cookie', cookies)
      .send({ expectedSessionId: sessionIdFromAccessToken(accessToken) })
      .expect(200)

    expect(res.body.accessToken).toBeDefined()
    expect(typeof res.body.accessToken).toBe('string')
    // new refresh token cookie should be set
    const newCookies = (res.headers['set-cookie'] as unknown) as string[]
    expect(newCookies.some(c => c.startsWith('refreshToken='))).toBe(true)
  })

  it('should reject missing refresh token', async () => {
    const res = await api
      .post('/api/auth/refresh')
      .expect(401)

    expect(res.body.error.code).toBe('UNAUTHENTICATED')
  })

  it('does not rotate a refresh cookie from a different session', async () => {
    const firstUser = await createTestUser('refresh-session-a@test.local', 'pass123')
    const secondUser = await createTestUser('refresh-session-b@test.local', 'pass123')
    const firstSession = await loginAs(firstUser.user.email, firstUser.password)
    const secondSession = await loginAs(secondUser.user.email, secondUser.password)

    const mismatch = await api
      .post('/api/auth/refresh')
      .set('Cookie', secondSession.cookies)
      .send({ expectedSessionId: sessionIdFromAccessToken(firstSession.accessToken) })
      .expect(409)
    expect(mismatch.body.error.code).toBe('SESSION_CHANGED')
    expect(mismatch.headers['set-cookie']).toBeUndefined()

    await api
      .post('/api/auth/refresh')
      .set('Cookie', secondSession.cookies)
      .send({ expectedSessionId: sessionIdFromAccessToken(secondSession.accessToken) })
      .expect(200)
  })

  it('allows only one concurrent rotation and treats the other use as replay', async () => {
    const { user, password } = await createTestUser('refresh-concurrent@test.local', 'pass123')
    const session = await loginUser(user.email, password)
    if (session.kind !== 'authenticated') throw new Error('Expected non-admin login session')

    const attempts = await Promise.allSettled([
      refreshAccessToken(session.refreshToken),
      refreshAccessToken(session.refreshToken),
    ])

    expect(attempts.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(attempts.filter(result => result.status === 'rejected')).toHaveLength(1)

    // The replay policy revokes the whole family, including the one successor
    // that may have been returned to the winning parallel request.
    expect(await prisma.refreshToken.count({ where: { userId: user.id } })).toBe(2)
    expect(await prisma.refreshToken.count({ where: { userId: user.id, revoked: false } })).toBe(0)
  })
})

describe('POST /api/auth/logout', () => {
  it('should clear refresh token cookie', async () => {
    await createTestUser('logout-test@test.local', 'pass123')
    const { cookies, accessToken } = await loginAs('logout-test@test.local', 'pass123')

    const res = await api
      .post('/api/auth/logout')
      .set('Cookie', cookies)
      .send({ expectedSessionId: sessionIdFromAccessToken(accessToken) })
      .expect(200)

    expect(res.body.ok).toBe(true)
  })

  it('does not revoke or clear a cookie that belongs to a newer session', async () => {
    const firstUser = await createTestUser('logout-session-a@test.local', 'pass123')
    const secondUser = await createTestUser('logout-session-b@test.local', 'pass123')
    const firstSession = await loginAs(firstUser.user.email, firstUser.password)
    const secondSession = await loginAs(secondUser.user.email, secondUser.password)

    const mismatch = await api
      .post('/api/auth/logout')
      .set('Cookie', secondSession.cookies)
      .send({ expectedSessionId: sessionIdFromAccessToken(firstSession.accessToken) })
      .expect(409)
    expect(mismatch.body.error.code).toBe('SESSION_CHANGED')
    expect(mismatch.headers['set-cookie']).toBeUndefined()

    await api
      .post('/api/auth/refresh')
      .set('Cookie', secondSession.cookies)
      .send({ expectedSessionId: sessionIdFromAccessToken(secondSession.accessToken) })
      .expect(200)
  })
})

describe('GET /api/auth/me', () => {
  it('should return current user profile', async () => {
    const { user } = await createTestUser('me-test@test.local', 'pass123')
    const { accessToken } = await loginAs('me-test@test.local', 'pass123')

    const res = await api
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200)

    expect(res.body.email).toBe(user.email)
    expect(res.body.role).toBe(user.role)
    expect(res.body.status).toBeDefined()
    expect(res.body.points).toBeDefined()
  })

  it('should return merchant profile for merchant user', async () => {
    const { user, merchant } = await createTestMerchant('merchant-me@test.local', 'pass123', {
      status: 'active',
      role: 'merchant',
      name: '商家A',
      commissionRate: 0.15,
    })
    const { accessToken } = await loginAs('merchant-me@test.local', 'pass123')

    const res = await api
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200)

    expect(res.body.email).toBe(user.email)
    expect(res.body.role).toBe('merchant')
    expect(res.body.merchant.id).toBe(merchant.id)
    expect(res.body.merchant.name).toBe('商家A')
    expect(res.body.merchant.status).toBe('active')
    expect(Number(res.body.merchant.commissionRate)).toBe(0.15)
  })

  it('should reject without token', async () => {
    await api.get('/api/auth/me').expect(401)
  })
})

describe('PATCH /api/auth/me', () => {
  it('marks an explicit nickname as manual without changing a selected Three Kingdoms avatar', async () => {
    const { user } = await createTestUser('nickname-avatar-preserved@test.local', 'pass123')
    await prisma.user.update({ where: { id: user.id }, data: { nickname: '爱喝茶的小军师', nicknameIsGenerated: true } })
    const { accessToken } = await loginAs(user.email, 'pass123')
    const authorization = `Bearer ${accessToken}`
    const avatarUrl = avatarPresetUrls[5]
    await api.patch('/api/auth/me').set('Authorization', authorization).send({ avatarUrl }).expect(200)
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).nicknameIsGenerated).toBe(true)
    const saved = await api.patch('/api/auth/me').set('Authorization', authorization).send({ nickname: 'mn_23456789' }).expect(200)
    expect(saved.body.avatarUrl).toBe(avatarUrl)
    expect(saved.body.nickname).toBe('mn_23456789')
    const stored = await prisma.user.findUniqueOrThrow({ where: { id: user.id } })
    expect(stored.nicknameIsGenerated).toBe(false)
    const reloaded = await api.get('/api/auth/me').set('Authorization', authorization).expect(200)
    expect(reloaded.body.nickname).toBe('mn_23456789')
    expect(reloaded.body.avatarUrl).toBe(avatarUrl)
  })

  it('persists every published preset and returns it after reloading the profile', async () => {
    await createTestUser('preset-avatar@test.local', 'pass123')
    const { accessToken } = await loginAs('preset-avatar@test.local', 'pass123')
    expect(avatarPresetUrls).toHaveLength(24)
    for (const avatarUrl of avatarPresetUrls) {
      const saved = await api.patch('/api/auth/me').set('Authorization', `Bearer ${accessToken}`).send({ avatarUrl }).expect(200)
      expect(saved.body.avatarUrl).toBe(avatarUrl)
    }
    const reloaded = await api.get('/api/auth/me').set('Authorization', `Bearer ${accessToken}`).expect(200)
    expect(reloaded.body.avatarUrl).toBe(avatarPresetUrls.at(-1))
    await api.patch('/api/auth/me').set('Authorization', `Bearer ${accessToken}`).send({ avatarUrl: null }).expect(200)
    const cleared = await api.get('/api/auth/me').set('Authorization', `Bearer ${accessToken}`).expect(200)
    expect(cleared.body.avatarUrl).toBeNull()
  })

  it('rejects forged preset paths without changing the stored avatar', async () => {
    await createTestUser('invalid-preset-avatar@test.local', 'pass123')
    const { accessToken } = await loginAs('invalid-preset-avatar@test.local', 'pass123')
    const valid = avatarPresetUrls[0]
    await api.patch('/api/auth/me').set('Authorization', `Bearer ${accessToken}`).send({ avatarUrl: valid }).expect(200)
    for (const avatarUrl of [
      '/assets/avatars/three-kingdoms/v2.3/unknown.webp',
      '/assets/avatars/three-kingdoms/v2.3/wei-cao-pi.webp',
      valid.replace('/v2.3/', '/v999/'), `${valid}?redirect=1`, `${valid}#fragment`,
      `${valid}/../evil.webp`, `https://evil.example${valid}`, `//evil.example${valid}`, '/assets/other.webp',
      valid.replace('wei-cao-cao', '%77ei-cao-cao'),
    ]) {
      await api.patch('/api/auth/me').set('Authorization', `Bearer ${accessToken}`).send({ avatarUrl }).expect(400)
    }
    const reloaded = await api.get('/api/auth/me').set('Authorization', `Bearer ${accessToken}`).expect(200)
    expect(reloaded.body.avatarUrl).toBe(valid)
  })

  const registerUploadedAvatar = (objectKey: string) => registerStoredObject({
    providerConfigId: null, bucketRole: 'public', objectKey, mimeType: 'image/png', source: 'upload_image',
  })

  it('updates nickname and avatarUrl', async () => {
    await registerUploadedAvatar('abc.png')
    await createTestUser('patch-me@test.local', 'pass123')
    const { accessToken } = await loginAs('patch-me@test.local', 'pass123')

    const res = await api
      .patch('/api/auth/me')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ nickname: '新昵称', avatarUrl: 'http://localhost:3000/uploads/abc.png' })
      .expect(200)

    expect(res.body.nickname).toBe('新昵称')
    expect(res.body.avatarUrl).toBe('http://localhost:3000/uploads/abc.png')
  })

  it('rejects external avatar URL (platform storage only)', async () => {
    await createTestUser('patch-me-ext@test.local', 'pass123')
    const { accessToken } = await loginAs('patch-me-ext@test.local', 'pass123')

    const res = await api
      .patch('/api/auth/me')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ avatarUrl: 'https://evil.example.com/tracker.png' })
      .expect(400)

    expect(res.body.error.code).toBe('BAD_REQUEST')

    // Prefix/path-only matching used to accept these; only the registered
    // object's canonical URL is allowed.
    await registerUploadedAvatar('abc.png')
    for (const avatarUrl of [
      'http://localhost:3000.evil.example/uploads/abc.png',
      'https://evil.example/uploads/abc.png',
      'http://localhost:3000/uploads/unregistered.png',
      'http://localhost:3000/uploads/abc.png?track=1',
    ]) {
      await api.patch('/api/auth/me').set('Authorization', `Bearer ${accessToken}`).send({ avatarUrl }).expect(400)
    }
  })

  it('clears avatarUrl with null', async () => {
    await registerUploadedAvatar('abc.png')
    await createTestUser('patch-me-clear@test.local', 'pass123')
    const { accessToken } = await loginAs('patch-me-clear@test.local', 'pass123')

    await api
      .patch('/api/auth/me')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ avatarUrl: 'http://localhost:3000/uploads/abc.png' })
      .expect(200)

    const res = await api
      .patch('/api/auth/me')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ avatarUrl: null })
      .expect(200)

    expect(res.body.avatarUrl).toBeNull()
  })
})
