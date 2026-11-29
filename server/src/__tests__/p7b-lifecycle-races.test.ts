import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

// 与 p7b-auto-provision.test.ts 同款:只 mock callWebhook,其余保持真实实现。
vi.mock('../lib/outboundWebhook.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../lib/outboundWebhook.js')>()
  return { ...actual, callWebhook: vi.fn() }
})

import { config } from '../config/index.js'
import { prisma } from '../lib/prisma.js'
import {
  api,
  authHeader,
  createTestMerchant,
  createTestProduct,
  createTestUser,
  getDefaultOfferId,
  loginAs,
  makeManualService,
} from './helpers.js'
import * as outbound from '../lib/outboundWebhook.js'
import {
  runProvisionBatch,
  __setPreDispatchHookForTests,
  notifyDegradedTasks,
  NOTIFY_LEASE_MS,
} from '../modules/orders/provisionCron.js'
import {
  SmtpMailer,
  SMTP_TOTAL_DEADLINE_MS,
} from '../lib/mailer/smtp.js'
import { createServer as createTcpServer } from 'node:net'
import * as webhookConfigService from '../modules/merchant/webhookConfig.js'
import { __setActiveConfigLockHooksForTests } from '../modules/orders/provisioningConfig.js'
import { CaptureMailer } from '../lib/mailer/capture.js'
import { __setMailerForTesting } from '../lib/mailer/index.js'
import type { MailMessage } from '../lib/mailer/types.js'

/**
 * P7b 复审 P1 回归:配置生命周期的**受控并发**验证。
 *
 * 线性化模型(webhookConfig.ts 文件头):active 配置行的行锁是唯一线性化
 * 点——下单冻结/开关启用/dispatch gate 拿 FOR SHARE,轮换/撤销拿 FOR
 * UPDATE。测试用注入缝把"另一侧"精确插到临界区前后,构造两种时序:
 * - 撤销先胜:下单必须 409 / 开关启用必须被拒 / callWebhook 必须零调用;
 * - 读侧先胜:撤销在行锁上排队,恢复后其扫描必然覆盖读侧刚提交的产物。
 */

const callWebhookMock = vi.mocked(outbound.callWebhook)
let mailer: CaptureMailer
let seq = 0

const flushImmediate = () => new Promise<void>(resolve => setImmediate(() => resolve()))

/** barrier:轮询 pg_stat_activity 直到至少 min 个会话在锁上排队(惯例样板 p6-review-fixes)。 */
async function waitForLockWaiters(min: number): Promise<void> {
  for (let i = 0; i < 250; i++) {
    const rows = await prisma.$queryRaw<{ query: string }[]>`
      SELECT query FROM pg_stat_activity
      WHERE datname = current_database() AND state = 'active' AND wait_event_type = 'Lock'`
    if (rows.length >= min) return
    await new Promise(r => setTimeout(r, 20))
  }
  throw new Error(`barrier: 没有观察到 ${min} 个在锁上排队的会话`)
}

async function setMaxAttempts(value: number) {
  await prisma.systemConfig.upsert({
    where: { key: 'autoProvisionMaxAttempts' },
    update: { value },
    create: { key: 'autoProvisionMaxAttempts', value, description: 'test' },
  })
}

interface Seed {
  tag: string
  merchant: Awaited<ReturnType<typeof createTestMerchant>>['merchant']
  merchantEmail: string
  product: Awaited<ReturnType<typeof createTestProduct>>
  offerId: number
  buyer: Awaited<ReturnType<typeof loginAs>>
}

async function seedAutoProvision(opts?: { autoProvision?: boolean }): Promise<Seed> {
  const tag = `race${seq++}`
  const merchantEmail = `${tag}-m@test.local`
  const { merchant } = await createTestMerchant(merchantEmail, 'pass123', {
    role: 'merchant',
    status: 'active',
    name: `竞态商家-${tag}`,
    contactEmail: merchantEmail,
  })
  const product = await createTestProduct(`竞态服务-${tag}`, 300, 0, [], merchant.id)
  await makeManualService(product.id)
  const offerId = await getDefaultOfferId(product.id)
  await webhookConfigService.saveMyWebhookConfig(merchant.id, `https://hook-${tag}.example.test/provision`)
  if (opts?.autoProvision !== false) {
    await prisma.offer.update({ where: { id: offerId }, data: { autoProvision: true } })
  }
  const buyerEmail = `${tag}-b@test.local`
  await createTestUser(buyerEmail, 'pass123', 'user', 5000)
  const buyer = await loginAs(buyerEmail, 'pass123')
  return { tag, merchant, merchantEmail, product, offerId, buyer }
}

beforeEach(async () => {
  callWebhookMock.mockReset()
  mailer = new CaptureMailer()
  __setMailerForTesting(mailer)
  outbound.__setWebhookDnsResolverForTests(async () => [{ address: '93.184.216.34', family: 4 }])
  await setMaxAttempts(0)
})

afterEach(() => {
  __setMailerForTesting(null)
  __setActiveConfigLockHooksForTests(null)
  __setPreDispatchHookForTests(null)
  outbound.__setWebhookDnsResolverForTests(null)
})

describe('P1 复审回归:下单冻结 × 撤销 的线性化', () => {
  it('撤销先胜:冻结锁必见 revoked → 整单 409,绝不提交引用已撤销配置的任务', async () => {
    const seed = await seedAutoProvision()
    // 时序注入:下单事务已读到 offer.autoProvision=true、行至冻结锁**之前**,
    // 一次完整撤销先提交——这正是复审指出的竞态窗口。
    let fired = false
    __setActiveConfigLockHooksForTests({
      beforeLock: async () => {
        if (fired) return
        fired = true
        await webhookConfigService.revokeMyWebhookConfig(seed.merchant.id)
      },
    })

    const res = await api
      .post('/api/orders')
      .set(authHeader(seed.buyer.accessToken))
      .send({ productId: seed.product.id })
      .expect(409)
    expect(res.body.error.code).toBe('AUTO_PROVISION_UNAVAILABLE')
    expect(fired).toBe(true)
    // 整单回滚:无订单、无任务——绝不静默转人工。
    expect(await prisma.order.count({ where: { productId: seed.product.id } })).toBe(0)
    expect(await prisma.provisionTask.count()).toBe(0)
  })

  it('下单先胜:撤销在配置行锁上排队,恢复后降级扫描覆盖刚提交的新任务', async () => {
    const seed = await seedAutoProvision()
    // 时序注入:下单事务持有 FOR SHARE 时发起撤销,barrier 确认撤销已在
    // FOR UPDATE 上排队,再放行下单提交。
    let revokePromise: Promise<{ revoked: boolean; disabledOffers: number }> | null = null
    __setActiveConfigLockHooksForTests({
      afterLock: async locked => {
        if (revokePromise) return
        expect(locked).not.toBeNull()
        revokePromise = webhookConfigService.revokeMyWebhookConfig(seed.merchant.id)
        await waitForLockWaiters(1)
      },
    })

    const res = await api
      .post('/api/orders')
      .set(authHeader(seed.buyer.accessToken))
      .send({ productId: seed.product.id })
      .expect(201)
    await flushImmediate()
    const revoked = await revokePromise!
    expect(revoked.disabledOffers).toBe(1)

    // 新任务被撤销的降级扫描覆盖:degraded + config_revoked,开关已关。
    const task = await prisma.provisionTask.findUniqueOrThrow({ where: { orderId: res.body.orderId } })
    expect(task.status).toBe('degraded')
    expect(task.lastError).toBe('config_revoked')
    const offer = await prisma.offer.findUniqueOrThrow({ where: { id: seed.offerId } })
    expect(offer.autoProvision).toBe(false)
  })
})

describe('P1 复审回归:规格开关启用 × 撤销 的线性化', () => {
  it('启用先胜:撤销排队恢复后关掉刚启用的开关——不存在开着开关的无配置规格', async () => {
    const seed = await seedAutoProvision({ autoProvision: false })
    const merchantLogin = await loginAs(seed.merchantEmail, 'pass123')

    let revokePromise: Promise<{ revoked: boolean; disabledOffers: number }> | null = null
    __setActiveConfigLockHooksForTests({
      afterLock: async locked => {
        if (revokePromise) return
        expect(locked).not.toBeNull()
        revokePromise = webhookConfigService.revokeMyWebhookConfig(seed.merchant.id)
        await waitForLockWaiters(1)
      },
    })

    await api
      .put(`/api/merchant/products/${seed.product.id}/offers/${seed.offerId}`)
      .set(authHeader(merchantLogin.accessToken))
      .send({ autoProvision: true })
      .expect(200)
    const revoked = await revokePromise!
    // 撤销的关开关扫描覆盖刚启用的规格。
    expect(revoked.disabledOffers).toBe(1)
    const offer = await prisma.offer.findUniqueOrThrow({ where: { id: seed.offerId } })
    expect(offer.autoProvision).toBe(false)
  })

  it('撤销先胜:启用校验必见无 active 配置 → 422 拒绝开启', async () => {
    const seed = await seedAutoProvision({ autoProvision: false })
    const merchantLogin = await loginAs(seed.merchantEmail, 'pass123')

    let fired = false
    __setActiveConfigLockHooksForTests({
      beforeLock: async () => {
        if (fired) return
        fired = true
        await webhookConfigService.revokeMyWebhookConfig(seed.merchant.id)
      },
    })

    const res = await api
      .put(`/api/merchant/products/${seed.product.id}/offers/${seed.offerId}`)
      .set(authHeader(merchantLogin.accessToken))
      .send({ autoProvision: true })
      .expect(400)
    expect(res.body.error.message).toContain('webhook')
    const offer = await prisma.offer.findUniqueOrThrow({ where: { id: seed.offerId } })
    expect(offer.autoProvision).toBe(false)
  })
})

describe('P1 复审回归:dispatch 前生命周期 gate(不可逆外呼的线性化点)', () => {
  it('撤销先于 gate:任务降级,callWebhook **从未被调用**——表单答案不外发', async () => {
    const seed = await seedAutoProvision()
    await api
      .post('/api/orders')
      .set(authHeader(seed.buyer.accessToken))
      .send({ productId: seed.product.id })
      .expect(201)
    await flushImmediate()
    const before = await prisma.provisionTask.findFirstOrThrow({ where: { order: { productId: seed.product.id } } })
    expect(before.status).toBe('pending')

    callWebhookMock.mockResolvedValue({ status: 200, body: JSON.stringify({ content: 'X' }) })
    await setMaxAttempts(5)
    // 时序注入:认领已完成(URL/secret/买家答案已在内存),外呼前一刻撤销
    // 提交——复审指出的「结果 CAS 挡得住交付、挡不住外发」窗口。
    __setPreDispatchHookForTests(async () => {
      __setPreDispatchHookForTests(null)
      await webhookConfigService.revokeMyWebhookConfig(seed.merchant.id)
    })
    await runProvisionBatch()

    // 核心断言:callWebhook 从未被调用。
    expect(callWebhookMock).not.toHaveBeenCalled()
    const task = await prisma.provisionTask.findUniqueOrThrow({ where: { id: before.id } })
    expect(task.status).toBe('degraded')
    expect(task.lastError).toBe('config_revoked')
    // 认领先于撤销:订单已由 system 转 processing,降级后停在 processing 等人工。
    const order = await prisma.order.findUniqueOrThrow({ where: { id: task.orderId } })
    expect(order.status).toBe('processing')
  })

  it('轮换先于 gate 同样拦截:旧任务绝不向(新旧任一)配置外呼', async () => {
    const seed = await seedAutoProvision()
    await api
      .post('/api/orders')
      .set(authHeader(seed.buyer.accessToken))
      .send({ productId: seed.product.id })
      .expect(201)
    await flushImmediate()

    callWebhookMock.mockResolvedValue({ status: 200, body: JSON.stringify({ content: 'X' }) })
    await setMaxAttempts(5)
    __setPreDispatchHookForTests(async () => {
      __setPreDispatchHookForTests(null)
      await webhookConfigService.saveMyWebhookConfig(seed.merchant.id, `https://hook-${seed.tag}-v2.example.test/x`)
    })
    await runProvisionBatch()

    expect(callWebhookMock).not.toHaveBeenCalled()
    const task = await prisma.provisionTask.findFirstOrThrow({ where: { order: { productId: seed.product.id } } })
    expect(task.status).toBe('degraded')
    expect(task.lastError).toBe('config_revoked')
  })
})

describe('P2 复审回归:保存时 DNS 校验接线 + 管理端列表投影', () => {
  it('PUT /api/merchant/webhook-config 对 https://localhost 保存即 400(不再等到首呼)', async () => {
    await createTestMerchant('dns-save@test.local', 'pass123', {
      role: 'merchant',
      status: 'active',
      name: 'DNS 保存校验商家',
    })
    const login = await loginAs('dns-save@test.local', 'pass123')
    // 用真实解析器:localhost 由 /etc/hosts 稳定解析到环回。
    outbound.__setWebhookDnsResolverForTests(null)
    const res = await api
      .put('/api/merchant/webhook-config')
      .set(authHeader(login.accessToken))
      .send({ url: 'https://localhost/hook' })
      .expect(400)
    expect(res.body.error.message).toContain('内网')
  })

  it('GET /api/admin/orders 列表行透出 provisionTask 安全投影(无 leaseToken/webhookConfigId)', async () => {
    const seed = await seedAutoProvision()
    const res = await api
      .post('/api/orders')
      .set(authHeader(seed.buyer.accessToken))
      .send({ productId: seed.product.id })
      .expect(201)
    await flushImmediate()
    await prisma.provisionTask.update({
      where: { orderId: res.body.orderId },
      data: { leaseToken: 'SECRET-LEASE' },
    })

    await createTestUser('race-admin@test.local', 'admin222', 'admin')
    const admin = await loginAs('race-admin@test.local', 'admin222')
    const list = await api.get('/api/admin/orders').set(authHeader(admin.accessToken)).expect(200)
    const row = list.body.items.find((o: { id: number }) => o.id === res.body.orderId)
    expect(row).toBeDefined()
    expect(row.provisionTask).toBeDefined()
    expect(row.provisionTask.status).toBe('pending')
    expect(row.provisionTask).not.toHaveProperty('leaseToken')
    expect(row.provisionTask).not.toHaveProperty('webhookConfigId')
    expect(JSON.stringify(list.body)).not.toContain('SECRET-LEASE')
  })
})

describe('R2-P1 复审回归:撤销 + 立即新建配置 的陈旧 Offer 快照', () => {
  it('冻结临界区内重验开关:陈旧快照的下单必 409,任务绝不指向新配置', async () => {
    const seed = await seedAutoProvision()
    // 时序注入:下单事务已读到 offer.autoProvision=true,行至冻结锁之前——
    // 撤销(关开关)+ 立即新建配置都已提交。此刻存在 active 配置(新),
    // 仅凭配置锁挡不住:必须靠临界区内的 Offer 重验拒单。
    let fired = false
    __setActiveConfigLockHooksForTests({
      beforeLock: async () => {
        if (fired) return
        fired = true
        await webhookConfigService.revokeMyWebhookConfig(seed.merchant.id)
        await webhookConfigService.saveMyWebhookConfig(seed.merchant.id, `https://hook-${seed.tag}-new.example.test/x`)
      },
    })

    const res = await api
      .post('/api/orders')
      .set(authHeader(seed.buyer.accessToken))
      .send({ productId: seed.product.id })
      .expect(409)
    expect(res.body.error.code).toBe('AUTO_PROVISION_UNAVAILABLE')
    expect(fired).toBe(true)
    // 新配置确实存在(active),但任务零条——表单绝不发往已关闭自动开通的规格。
    expect(await prisma.merchantWebhookConfig.count({ where: { merchantId: seed.merchant.id, status: 'active' } })).toBe(1)
    expect(await prisma.provisionTask.count()).toBe(0)
    expect(await prisma.order.count({ where: { productId: seed.product.id } })).toBe(0)
  })
})

describe('R2-P2 复审回归:并发写侧的商家级稳定锁', () => {
  it('并发轮换互相排队:无双 active(P2002)、无误判 404,收敛为恰一条 active', async () => {
    const seed = await seedAutoProvision({ autoProvision: false })
    // 旧实现锁「当前 active 行」:并发轮换的锁定语句快照看不到对方插入的
    // 新行,双双走「无 previous」分支撞部分唯一索引。每商家 advisory lock 下,
    // 六路并发全部成功且串行化。
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        webhookConfigService.saveMyWebhookConfig(seed.merchant.id, `https://hook-${seed.tag}-c${i}.example.test/x`)
      )
    )
    expect(results).toHaveLength(6)
    expect(await prisma.merchantWebhookConfig.count({ where: { merchantId: seed.merchant.id, status: 'active' } })).toBe(1)
    // 种子 1 条 + 并发 6 条,其余全部 revoked。
    expect(await prisma.merchantWebhookConfig.count({ where: { merchantId: seed.merchant.id } })).toBe(7)
  })
})

/** 建一条已降级、未通知的任务(降级邮件类回归共用)。 */
async function seedDegradedTask() {
  const seed = await seedAutoProvision()
  const res = await api
    .post('/api/orders')
    .set(authHeader(seed.buyer.accessToken))
    .send({ productId: seed.product.id })
    .expect(201)
  await flushImmediate()
  await prisma.provisionTask.update({
    where: { orderId: res.body.orderId },
    data: { status: 'degraded', lastError: 'http_502' },
  })
  return { seed, orderId: res.body.orderId as number }
}

describe('R2-P2 复审回归:降级邮件的多实例认领', () => {
  it('两个实例并发扫描同一批降级任务:租约 CAS 认领,只发一封', async () => {
    const notificationEnabled = config.notification.enabled
    config.notification.enabled = true
    onTestFinished(() => { config.notification.enabled = notificationEnabled })
    const { orderId } = await seedDegradedTask()
    const sent: MailMessage[] = []
    // 慢投递放大窗口:两路并发都进入扫描,第二路的认领 CAS 必然 count=0。
    __setMailerForTesting({
      send: async msg => {
        await new Promise(r => setTimeout(r, 80))
        sent.push(msg)
      },
    })
    await Promise.all([notifyDegradedTasks(), notifyDegradedTasks()])
    expect(sent).toHaveLength(1)
    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } })
    expect(sent[0].subject).toContain(order.orderNo)
    const task = await prisma.provisionTask.findUniqueOrThrow({ where: { orderId } })
    expect(task.merchantNotifiedAt).not.toBeNull()
    expect(task.leaseToken).toBeNull()
    expect(await prisma.notification.count({ where: { relatedOrderId: orderId, eventType: 'order.provision_delayed_buyer' } })).toBe(1)
  })

  it('发送失败不落 merchantNotifiedAt 且定向释放租约,下轮重发成功(P5.5 教训)', async () => {
    const { orderId } = await seedDegradedTask()
    __setMailerForTesting({
      send: async () => {
        throw new Error('smtp temporarily unavailable')
      },
    })
    await notifyDegradedTasks()
    const failed = await prisma.provisionTask.findUniqueOrThrow({ where: { orderId } })
    expect(failed.merchantNotifiedAt).toBeNull()
    // 定向释放:无需等租约到期即可重试。
    expect(failed.leaseUntil).toBeNull()

    const sent: MailMessage[] = []
    __setMailerForTesting({ send: async msg => { sent.push(msg) } })
    await notifyDegradedTasks()
    expect(sent).toHaveLength(1)
    expect((await prisma.provisionTask.findUniqueOrThrow({ where: { orderId } })).merchantNotifiedAt).not.toBeNull()
  })

  it('R3 关键窗口:邮件已发出但标记前崩溃 → 在途租约挡重复,到期后重发(至少一次语义)', async () => {
    const { orderId } = await seedDegradedTask()
    // 模拟崩溃现场:上一个 worker 已认领(租约在途)、邮件可能已被 SMTP
    // 接收,但 merchantNotifiedAt CAS 未来得及执行。
    await prisma.provisionTask.update({
      where: { orderId },
      data: { leaseToken: 'dead-worker', leaseUntil: new Date(Date.now() + NOTIFY_LEASE_MS) },
    })
    const sent: MailMessage[] = []
    __setMailerForTesting({ send: async msg => { sent.push(msg) } })

    // 租约未到期:其他实例不得重复认领(SMTP 可能仍在途)。
    await notifyDegradedTasks()
    expect(sent).toHaveLength(0)
    expect((await prisma.provisionTask.findUniqueOrThrow({ where: { orderId } })).merchantNotifiedAt).toBeNull()

    // 租约到期(= worker 确认死亡):重发——宁重复不漏发。
    await prisma.provisionTask.update({
      where: { orderId },
      data: { leaseUntil: new Date(Date.now() - 1000) },
    })
    await notifyDegradedTasks()
    expect(sent).toHaveLength(1)
    const task = await prisma.provisionTask.findUniqueOrThrow({ where: { orderId } })
    expect(task.merchantNotifiedAt).not.toBeNull()
    expect(task.leaseToken).toBeNull()
  })

  it('R3 约束:通知租约窗口必须大于 SMTP 总发送 deadline(在途发送不与重发重叠)', () => {
    // R4 修正:分段超时之和不能作总时限(socketTimeout 是无活动超时、
    // dnsTimeout 有默认 30s)——约束对象改为真实墙钟总 deadline。
    expect(NOTIFY_LEASE_MS).toBeGreaterThan(SMTP_TOTAL_DEADLINE_MS)
  })
})

/**
 * 最小慢滴 SMTP 假服务器:正常完成握手/信封/DATA,在收到报文终止符「.」后
 * 以每 100ms 一个字节"续命"最终响应且永不成行——所有分段超时
 * (connection/greeting/socket-idle)都不会触发,总 deadline 是唯一防线。
 */
function startDripSmtpServer() {
  const state = { connections: 0, closed: 0 }
  const server = createTcpServer(sock => {
    state.connections += 1
    sock.on('close', () => { state.closed += 1 })
    sock.on('error', () => {})
    sock.write('220 drip ESMTP\r\n')
    let buffer = ''
    let inData = false
    sock.on('data', chunk => {
      buffer += chunk.toString('utf8')
      let idx: number
      while ((idx = buffer.indexOf('\r\n')) !== -1) {
        const line = buffer.slice(0, idx)
        buffer = buffer.slice(idx + 2)
        if (inData) {
          if (line === '.') {
            const timer = setInterval(() => { if (!sock.destroyed) sock.write('2') }, 100)
            sock.once('close', () => clearInterval(timer))
          }
          continue
        }
        const cmd = line.toUpperCase()
        if (cmd.startsWith('EHLO') || cmd.startsWith('HELO')) sock.write('250-drip\r\n250 SMTPUTF8\r\n')
        else if (cmd === 'DATA') { inData = true; sock.write('354 go\r\n') }
        else if (cmd === 'QUIT') { sock.write('221 bye\r\n'); sock.end() }
        else sock.write('250 OK\r\n')
      }
    })
  })
  return { server, state }
}

describe('R4 复审回归:SMTP 真实总时限 × 通知租约不重叠', () => {
  it('慢滴 SMTP 最终响应被总 deadline 真实切断——服务端观察到连接关闭,而非仅 Promise 落定', async () => {
    const { server, state } = startDripSmtpServer()
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as { port: number }).port
    try {
      const mailer = new SmtpMailer({
        host: '127.0.0.1', port, secure: false, from: 'ops@test.local', totalDeadlineMs: 800,
      })
      const t0 = Date.now()
      await expect(
        mailer.send({ to: 'merchant@test.local', subject: 'drip', text: 'x' })
      ).rejects.toThrow(/total deadline/)
      expect(Date.now() - t0).toBeLessThan(5000)
      // 真实中断的判据:服务端 socket 关闭(getSocket 持有的 TCP 被 destroy)。
      await vi.waitFor(() => expect(state.closed).toBe(1))
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })

  it('R4 关键窗口:A 的 SMTP 在途存活期间 B 不进入 send;A 被 deadline 终止释放租约后才可重试', async () => {
    const { orderId } = await seedDegradedTask()
    const { server, state } = startDripSmtpServer()
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as { port: number }).port
    try {
      __setMailerForTesting(new SmtpMailer({
        host: '127.0.0.1', port, secure: false, from: 'ops@test.local', totalDeadlineMs: 1200,
      }))
      const instanceA = notifyDegradedTasks()
      // barrier:A 已建立 SMTP 连接 = 已持租约进入 send。
      await vi.waitFor(() => expect(state.connections).toBe(1))

      // B:A 的租约在途 → 认领 CAS 必然 count=0,绝不进入 send(连接数不变)。
      await notifyDegradedTasks()
      expect(state.connections).toBe(1)

      // A 被总 deadline 强制终止(服务端观察到断连)→ 失败路径释放租约。
      await instanceA
      await vi.waitFor(() => expect(state.closed).toBe(1))
      const afterA = await prisma.provisionTask.findUniqueOrThrow({ where: { orderId } })
      expect(afterA.merchantNotifiedAt).toBeNull()
      expect(afterA.leaseUntil).toBeNull()

      // 此后 B 重试才被允许(至少一次语义)。
      const sent: MailMessage[] = []
      __setMailerForTesting({ send: async msg => { sent.push(msg) } })
      await notifyDegradedTasks()
      expect(sent).toHaveLength(1)
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })
})

describe('R5 复审回归:批内逐条认领的租约新鲜度', () => {
  it('前序慢邮件消耗墙钟后,后续任务仍带完整租约进入 send(claimNow 紧贴认领 CAS)', async () => {
    // ≥3 条降级任务,同一批串行处理;每封邮件人为拖慢 400ms。
    const seed = await seedAutoProvision()
    const orderIds: number[] = []
    for (let i = 0; i < 3; i++) {
      const res = await api
        .post('/api/orders')
        .set(authHeader(seed.buyer.accessToken))
        .send({ productId: seed.product.id })
        .expect(201)
      await flushImmediate()
      orderIds.push(res.body.orderId as number)
    }
    await prisma.provisionTask.updateMany({
      where: { orderId: { in: orderIds } },
      data: { status: 'degraded', lastError: 'http_502' },
    })

    const SLOW_MS = 400
    const margins: number[] = []
    __setMailerForTesting({
      send: async () => {
        // 进入 send 的瞬间读取本条在途租约的剩余窗口(唯一持 token 未通知行)。
        const claimed = await prisma.provisionTask.findFirstOrThrow({
          where: { orderId: { in: orderIds }, merchantNotifiedAt: null, leaseToken: { not: null } },
        })
        margins.push(claimed.leaseUntil!.getTime() - Date.now())
        await new Promise(r => setTimeout(r, SLOW_MS))
      },
    })
    await notifyDegradedTasks()

    // 旧缺陷(批次入口一次性取 now):第 n 条进入 send 时剩余窗口
    // ≈ LEASE - (n-1)×SLOW_MS,第三条已被预扣 ~800ms。修复后每条自
    // 认领时刻起算,三条剩余窗口都必须接近完整租约。
    expect(margins).toHaveLength(3)
    for (const margin of margins) {
      expect(margin).toBeGreaterThan(NOTIFY_LEASE_MS - SLOW_MS / 2)
      expect(margin).toBeLessThanOrEqual(NOTIFY_LEASE_MS)
    }
    expect(
      await prisma.provisionTask.count({
        where: { orderId: { in: orderIds }, merchantNotifiedAt: { not: null } },
      })
    ).toBe(3)
  })
})
