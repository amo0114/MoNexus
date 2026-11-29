import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { config } from '../config/index.js'
import { computeOfferCheckoutVersion } from '../lib/offers.js'
import { prisma } from '../lib/prisma.js'
import { encryptIntegrationCredentials } from '../lib/runtimeSettings/credentials.js'
import { getHttpFulfillmentInstance, probeHttpFulfillmentDraft, runHttpFulfillmentCommand } from '../modules/admin/httpFulfillmentAdmin.js'
import { checkProductReadiness } from '../modules/catalog/publicationReadiness.js'
import { getCheckoutPreview } from '../modules/checkout/service.js'
import * as apply from '../modules/fulfillment/apply.js'
import { parseStrictHttpJson, signHttpFulfillment, verifyHttpFulfillment } from '../modules/fulfillment/http/protocol.js'
import { normalizeHttpFulfillmentBaseUrl, type HttpFulfillmentSettings } from '../modules/fulfillment/http/schema.js'
import { processFulfillmentJob, runFulfillmentJobBatch } from '../modules/fulfillment/jobProvider.js'
import { cancelUnacceptedOrder } from '../modules/orders/cancellation.js'
import { createOrder } from '../modules/orders/service.js'
import { api, authHeader, createTestProduct, createTestUser, loginAs, makeManualService } from './helpers.js'
import { expectOpenApiResponse } from './openapiContract.js'

const execFileAsync = promisify(execFile)
const example = resolve('../examples/http-fulfillment-provider')
const integrationRoute = '/api/admin/integrations/http-fulfillment'
const providerId = 'http_game'
const configKey = 'fulfillment:http:game'
const credentials = { secret: randomBytes(32).toString('hex') }
const rotatedCredentials = { secret: randomBytes(32).toString('hex') }
const keyId = 'key-v1'
const purchaseForm = [
  { key: 'region', label: '区域', type: 'text', required: false },
  { key: 'playerId', label: '玩家编号', type: 'text', required: true },
  { key: 'privateNote', label: '店内备注', type: 'text', required: false },
]
const deliveryFields = [{ key: 'account', label: '开通账号', sensitive: true }]

let sandbox: string
const children = new Set<ChildProcess>()
const originalKey = config.integrationCredentialsEncKey
const originalInsecure = config.autoProvisionAllowInsecureTargets
beforeEach(async () => {
  sandbox = await mkdtemp(join(tmpdir(), 'monexus-http-fixture-'))
  config.integrationCredentialsEncKey = randomBytes(32).toString('hex')
  config.autoProvisionAllowInsecureTargets = true
})
afterEach(async () => {
  vi.restoreAllMocks()
  config.integrationCredentialsEncKey = originalKey
  config.autoProvisionAllowInsecureTargets = originalInsecure
  await Promise.all([...children].map(async child => {
    if (child.exitCode != null || child.signalCode != null) return
    const exited = new Promise<void>(resolve => child.once('exit', () => resolve()))
    child.kill('SIGTERM')
    await Promise.race([exited, delay(5000, undefined, { ref: false })])
    if (child.exitCode == null && child.signalCode == null) {
      child.kill('SIGKILL')
      await exited
    }
  }))
  children.clear()
  await rm(sandbox, { recursive: true, force: true })
})

async function freePort() {
  const server = createServer()
  await new Promise<void>((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject))
  const port = (server.address() as { port: number }).port
  await new Promise<void>(resolve => server.close(() => resolve()))
  return port
}

async function startFixture(executable: string, args: string[], env: NodeJS.ProcessEnv, ready: string, timeoutMs = 12_000) {
  const child = spawn(executable, args, { stdio: ['ignore', 'pipe', 'pipe'], env })
  children.add(child)
  // Retain only whether startup completed. Child logs can include environment details.
  child.stderr.resume()
  await new Promise<void>((resolve, reject) => {
    const initial = setTimeout(() => reject(new Error(`Fixture did not start: ${executable}`)), timeoutMs)
    let output = ''
    child.stdout.on('data', chunk => {
      if (!output.includes(ready)) {
        output += String(chunk)
        if (output.includes(ready)) { clearTimeout(initial); resolve() }
      }
    })
    child.once('error', () => { clearTimeout(initial); reject(new Error(`Failed starting fixture: ${executable}`)) })
    child.once('exit', code => { clearTimeout(initial); reject(new Error(`Fixture exited before startup: ${code}`)) })
  })
  return child
}

async function pythonFixture(label: string, mount = '/a', supportsCancel = true, instanceId = providerId) {
  const port = await freePort()
  const baseUrl = `http://127.0.0.1:${port}${mount}`
  const database = join(sandbox, label + '.sqlite')
  const fault = join(sandbox, label + '.fault')
  const start = () => startFixture('python3', [
    join(example, 'provider.py'), '--database', database, '--provider-id', instanceId,
    '--aud', baseUrl, '--port', String(port), '--fault-file', fault, ...(supportsCancel ? [] : ['--no-cancel']),
  ], {
    ...process.env, PYTHONDONTWRITEBYTECODE: '1',
    MONEXUS_HTTP_KEYS_JSON: JSON.stringify({ [keyId]: credentials.secret, 'key-v2': rotatedCredentials.secret }),
  }, 'READY')
  const child = await start()
  const effectCount = async () => {
    const { stdout } = await execFileAsync('python3', [
      join(example, 'provider.py'), '--database', database, '--count-effects',
    ], { env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } })
    return Number(stdout.trim())
  }
  return { baseUrl, setFault: (mode: string) => writeFile(fault, mode), effectCount, start, child }
}

function settings(baseUrl: string, extra: Partial<HttpFulfillmentSettings> = {}): HttpFulfillmentSettings {
  return {
    protocolVersion: 1, label: '游戏开通', baseUrl, keyId, supportsCancel: true,
    allowedInputKeys: ['playerId', 'region'], ...extra,
  }
}

async function storeActive(baseUrl: string, id = providerId, options: { supportsCancel?: boolean } = {}) {
  const key = 'fulfillment:http:' + id.slice(5)
  const revisionId = randomUUID()
  const snapshot = settings(baseUrl, options)
  await prisma.integrationConfigRevision.create({ data: {
    id: revisionId, key, settings: snapshot,
    credentialsCiphertext: encryptIntegrationCredentials(key, revisionId, snapshot, credentials),
  } })
  await prisma.integrationConfig.create({ data: { key, version: 1, enabled: true, activeRevisionId: revisionId } })
  return revisionId
}

async function makeOffer(offerProvider = providerId, structured = false, keys = ['playerId', 'region']) {
  const product = await createTestProduct('订阅履约', 100, 0, [])
  await makeManualService(product.id)
  await prisma.product.update({ where: { id: product.id }, data: {
    templateKey: 'subscription', templateVersion: 1, purchaseForm,
  } })
  const offer = await prisma.offer.findFirstOrThrow({ where: { productId: product.id } })
  return prisma.offer.update({ where: { id: offer.id }, data: {
    externalIntegration: offerProvider, externalSku: `p-${product.id}`, externalInputKeys: keys,
    validityDays: 30, ...(structured ? { deliveryFields } : {}),
  } })
}

async function offerOrder(userId: number, offer: Awaited<ReturnType<typeof makeOffer>>, extra = {}) {
  const preview = await getCheckoutPreview(userId, offer.productId, offer.id)
  const terms = preview.httpFulfillment as { revisionId: string }
  expect(preview.purchasable).toBe(true)
  const input = {
    offerId: offer.id, expectedPrice: preview.price, expectedCheckoutVersion: preview.checkoutVersion,
    expectedPurchaseFormVersion: preview.purchaseFormVersion, expectedHttpFulfillmentRevisionId: terms.revisionId,
    formAnswers: { playerId: '玩家🐉', privateNote: '仅内部', region: '华东' },
    idempotencyKey: randomUUID(), ...extra,
  }
  const order = await createOrder(userId, offer.productId, input)
  const job = await prisma.fulfillmentJob.findUniqueOrThrow({ where: { orderId: order.orderId } })
  return { order, input, job }
}

async function due(id: number) {
  await prisma.fulfillmentJob.update({ where: { id }, data: { nextAttemptAt: new Date(0) } })
}

async function pointState(userId: number) {
  return prisma.pointAccount.findUniqueOrThrow({ where: { userId }, select: { balance: true, frozenBalance: true } })
}

describe('HTTP fulfillment v1', () => {
  it('authenticates golden Unicode and whitespace bytes and rejects non-canonical URL structures', async () => {
    const fixture = JSON.parse(await readFile(join(example, 'golden-vectors.json'), 'utf8'))
    for (const vector of fixture.vectors) {
      const bytes = Buffer.from(vector.raw)
      expect(signHttpFulfillment(fixture.secret, bytes, fixture.timestamp)).toBe(vector.signature)
      expect(verifyHttpFulfillment(fixture.secret, bytes, vector.signature, fixture.timestamp)).toBe(true)
      expect(verifyHttpFulfillment(fixture.secret, bytes, vector.signature, fixture.timestamp + 301)).toBe(false)
      expect((parseStrictHttpJson(bytes) as { aud: string }).aud === vector.expectedAud).toBe(vector.audAccepted)
    }
    for (const body of ['\uFEFF{}', '{"x":1,"\\u0078":2}', '{"x":"\\u0000"}', '{"x":"\\ud800"}']) {
      expect(() => parseStrictHttpJson(Buffer.from(body))).toThrow()
    }
    expect(() => parseStrictHttpJson(Buffer.from([0xff]))).toThrow()

    config.autoProvisionAllowInsecureTargets = false
    expect(normalizeHttpFulfillmentBaseUrl('HTTPS://Ops.Example.com:443/plugins/Game/')).toBe('https://ops.example.com/plugins/Game')
    expect(normalizeHttpFulfillmentBaseUrl('https://xn--bcher-kva.example/')).toBe('https://xn--bcher-kva.example')
    for (const url of [
      'https://example.com/a//', 'https://example.com//', 'https://example.com/a/../b', 'https://example.com/./b',
      'https://example.com/%2f', 'https://example.com/%255c', 'https://example.com/?', 'https://example.com/#',
      'https://@example.com', 'https://example.com:/a', 'https://example.com:444/a', 'https://example.com/a\\b',
      'https://example.com/é', 'https://example.com\n', 'https://127.0.0.1/a', 'http://example.com/a',
    ]) expect(() => normalizeHttpFulfillmentBaseUrl(url), url).toThrow()
  })

  it('publishes, freezes disclosed fields, rejects old terms after narrowing, and replays finished intents', async () => {
    const provider = await pythonFixture('admin')
    const { user: admin } = await createTestUser('http-admin@test.local', 'pass123', 'admin')
    const { user } = await createTestUser('http-buyer@test.local', 'pass123', 'user', 1000)
    const adminAuth = authHeader((await loginAs(admin.email, 'pass123')).accessToken)
    const buyerAuth = authHeader((await loginAs(user.email, 'pass123')).accessToken)

    await api.get(integrationRoute).set(buyerAuth).expect(403)
    const initial = { slug: 'game', settings: settings(provider.baseUrl + '/'), credentials }
    await api.post(integrationRoute).set(adminAuth).send(initial).expect(400)
    const createKey = randomUUID()
    const created = await api.post(integrationRoute).set(adminAuth).set('Idempotency-Key', createKey).send(initial).expect(201)
    expectOpenApiResponse(created, 'POST', integrationRoute)
    expect(created.body).toMatchObject({ id: providerId, version: 1, enabled: false, activeRevisionId: null })
    expect(created.body.draft.baseUrl).toBe(provider.baseUrl)
    expect(JSON.stringify(created.body)).not.toContain(credentials.secret)
    const replayCreate = await api.post(integrationRoute).set(adminAuth).set('Idempotency-Key', createKey).send(initial).expect(201)
    expect(replayCreate.body).toEqual(created.body)
    await api.post(integrationRoute).set(adminAuth).set('Idempotency-Key', createKey)
      .send({ ...initial, credentials: rotatedCredentials }).expect(409)

    const path = `${integrationRoute}/${providerId}`
    await api.put(path + '/intake').set(adminAuth).set('Idempotency-Key', randomUUID()).send({ expectedVersion: 1, enabled: true }).expect(409)
    await api.post(path + '/probe').set(adminAuth).send({ expectedVersion: 1 }).expect(200)
    const published = await api.post(path + '/activate').set(adminAuth).set('Idempotency-Key', randomUUID())
      .send({ expectedVersion: 1 }).expect(200)
    expectOpenApiResponse(published, 'POST', integrationRoute + '/{id}/activate')
    const revision = published.body.activeRevisionId
    expect(published.body).toMatchObject({ enabled: false, version: 2, invalidOfferCount: 0 })
    await api.put(path + '/intake').set(adminAuth).set('Idempotency-Key', randomUUID())
      .send({ expectedVersion: 2, enabled: true }).expect(200)

    const { user: operator } = await createTestUser('http-catalog-operator@test.local', 'pass123', 'admin')
    await prisma.adminAuthorization.update({ where: { userId: operator.id }, data: { tier: 'operator' } })
    await prisma.adminPermissionGrant.create({ data: {
      userId: operator.id, grantedBy: admin.id, permissionCode: 'catalog.write', reason: 'catalog fixture',
    } })
    const catalogAuth = authHeader((await loginAs(operator.email, 'pass123')).accessToken)
    await api.get(integrationRoute).set(catalogAuth).expect(403)
    const chooser = await api.get('/api/admin/products/fulfillment-providers').set(catalogAuth).expect(200)
    expectOpenApiResponse(chooser, 'GET', '/api/admin/products/fulfillment-providers')
    expect(chooser.body.providers).toContainEqual({ id: providerId, label: '游戏开通', allowedInputKeys: ['playerId', 'region'] })
    const revisions = await api.get(path + '/revisions').set(adminAuth).expect(200)
    expectOpenApiResponse(revisions, 'GET', integrationRoute + '/{id}/revisions')
    const detail = await api.get(path + '/revisions/' + revision).set(adminAuth).expect(200)
    expectOpenApiResponse(detail, 'GET', integrationRoute + '/{id}/revisions/{revisionId}')
    expect(detail.body).toMatchObject({ id: revision, settings: { baseUrl: provider.baseUrl } })

    const offer = await makeOffer(providerId, true)
    const offersPath = `/api/admin/products/${offer.productId}/offers`
    const addOffer = {
      name: '第二套餐', price: 100, originalPrice: null, attributes: {}, deliveryMode: 'manual_service', stockMode: 'unlimited',
      validityDays: 30, fixedContentType: 'text', fixedContent: null, fixedFileId: null, fixedStructuredContent: null,
      deliveryFields: null, autoProvision: false, externalIntegration: providerId, externalSku: 'second',
    }
    await api.post(offersPath).set(adminAuth).send(addOffer).expect(400)
    const sibling = await api.post(offersPath).set(adminAuth).send({ ...addOffer, externalInputKeys: [] }).expect(201)
    expect(sibling.body.externalInputKeys).toEqual([])
    const patchOffer = (input: Record<string, unknown>) => api.patch(`${offersPath}/${sibling.body.id}`).set(adminAuth).send(input)
    await patchOffer({ externalInputKeys: ['playerId'] }).expect(409)
    const patched = await patchOffer({
      expectedCheckoutVersion: sibling.body.checkoutVersion, externalInputKeys: ['playerId'],
    }).expect(200)
    expect(patched.body.externalInputKeys).toEqual(['playerId'])
    expect(patched.body.checkoutVersion).not.toBe(sibling.body.checkoutVersion)

    const checkout = await api.get('/api/checkout/preview').set(buyerAuth)
      .query({ productId: offer.productId, offerId: offer.id }).expect(200)
    expectOpenApiResponse(checkout, 'GET', '/api/checkout/preview')
    expect(checkout.body.httpFulfillment).toEqual({
      providerId, label: '游戏开通', revisionId: revision,
      forwardedFields: [{ key: 'region', label: '区域' }, { key: 'playerId', label: '玩家编号' }],
    })
    await expect(createOrder(user.id, offer.productId, { offerId: offer.id, expectedPrice: 100 })).rejects.toMatchObject({ code: 'CHECKOUT_CHANGED' })
    const first = await offerOrder(user.id, offer)
    expect(first.job).toMatchObject({ configRevisionId: revision, protocolVersion: 1, inputSnapshot: { playerId: '玩家🐉', region: '华东' } })
    expect(first.job.operationKey).toMatch(/^[0-9a-f-]{14}4/)
    expect(await pointState(user.id)).toEqual({ balance: 900, frozenBalance: 100 })
    const normalDigest = computeOfferCheckoutVersion({ ...offer, externalIntegration: 'demo_license' })
    expect(computeOfferCheckoutVersion({ ...offer, externalIntegration: 'demo_license', externalInputKeys: ['different'] })).toBe(normalDigest)
    expect(computeOfferCheckoutVersion({ ...offer, externalInputKeys: [] })).not.toBe(computeOfferCheckoutVersion(offer))

    const draft = await api.put(path + '/draft').set(adminAuth).set('Idempotency-Key', randomUUID())
      .send({ expectedVersion: 3, settings: settings(provider.baseUrl, { allowedInputKeys: ['playerId'] }) }).expect(200)
    expect(draft.body).toMatchObject({ version: 4, tested: false, activeRevisionId: revision })
    await api.post(path + '/probe').set(adminAuth).send({ expectedVersion: 4 }).expect(200)
    const narrow = await api.post(path + '/activate').set(adminAuth).set('Idempotency-Key', randomUUID())
      .send({ expectedVersion: 4 }).expect(200)
    expect(narrow.body).toMatchObject({ enabled: true, invalidOfferCount: 1, invalidOfferIds: [offer.id] })
    expect((await checkProductReadiness(offer.productId)).details)
      .toContainEqual(expect.objectContaining({ code: 'FULFILLMENT_CONFIG_INVALID', offerId: offer.id }))
    const publish = await api.post(`/api/admin/products/${offer.productId}/publish`).set(adminAuth).expect(422)
    expect(publish.body.error).toMatchObject({
      code: 'PRODUCT_NOT_READY', details: expect.arrayContaining([expect.objectContaining({ code: 'FULFILLMENT_CONFIG_INVALID', offerId: offer.id })]),
    })
    expect((await getCheckoutPreview(user.id, offer.productId, offer.id)).purchasable).toBe(false)

    await expect(createOrder(user.id, offer.productId, { ...first.input, idempotencyKey: randomUUID() }))
      .rejects.toMatchObject({ code: 'CHECKOUT_CHANGED' })
    expect((await createOrder(user.id, offer.productId, first.input)).orderId).toBe(first.order.orderId)
    expect(await processFulfillmentJob(first.job.id)).toBe('delivered')
    expect((await prisma.deliveryRecord.findUniqueOrThrow({ where: { orderId: first.order.orderId } })).structuredContent)
      .toMatchObject({ fields: deliveryFields, values: { account: expect.stringContaining('已开通') } })
    await expect(createOrder(user.id, offer.productId, { ...first.input, idempotencyKey: randomUUID(), renewalOfOrderId: first.order.orderId }))
      .rejects.toMatchObject({ code: 'CHECKOUT_CHANGED' })
    expect(await pointState(user.id)).toEqual({ balance: 900, frozenBalance: 0 })
    expect(await provider.effectCount()).toBe(1)
  })

  it('requires fresh credentials on destination changes and publishes a rotated secret only after probe', async () => {
    const provider = await pythonFixture('rotation')
    const { user: admin } = await createTestUser('http-rotation-admin@test.local', 'pass123', 'admin')
    const command = (input: Parameters<typeof runHttpFulfillmentCommand>[3]) =>
      runHttpFulfillmentCommand(admin.id, randomUUID(), providerId, input)
    const original = settings(provider.baseUrl)
    await command({ action: 'create', input: { settings: original, credentials } })
    await expect(command({
      action: 'draft', input: { expectedVersion: 1, settings: { ...original, baseUrl: provider.baseUrl.replace(/\/a$/, '/b') } },
    })).rejects.toMatchObject({ status: 400 })
    await probeHttpFulfillmentDraft(admin.id, providerId, 1)
    const published = await command({ action: 'activate', input: { expectedVersion: 1 } })
    await command({ action: 'intake', input: { expectedVersion: 2, enabled: true } })
    const rotated = await command({
      action: 'rotate-secret', input: { expectedVersion: 3, keyId: 'key-v2', credentials: rotatedCredentials },
    })
    expect(rotated).toMatchObject({ version: 4, enabled: true, tested: false, activeRevisionId: published.activeRevisionId })
    await expect(command({ action: 'activate', input: { expectedVersion: 4 } })).rejects.toMatchObject({ status: 409 })
    await probeHttpFulfillmentDraft(admin.id, providerId, 4)
    const active = await command({ action: 'activate', input: { expectedVersion: 4 } })
    expect(active.activeRevisionId).not.toBe(published.activeRevisionId)
    expect(active.enabled).toBe(true)
    await expect(command({
      action: 'draft', input: { expectedVersion: 5, settings: original, credentials: rotatedCredentials },
    })).rejects.toMatchObject({ status: 409 })
    const rewrapped = await command({ action: 'rewrap', input: { expectedVersion: 5 } })
    expect(rewrapped).toMatchObject({ activeRevisionId: active.activeRevisionId, enabled: true, version: 6 })
    expect(await getHttpFulfillmentInstance(providerId)).toEqual(rewrapped)
    expect(await prisma.integrationConfigRevision.count({ where: { key: configKey } })).toBe(2)
    const auth = authHeader((await loginAs(admin.email, 'pass123')).accessToken)
    const probes = await Promise.all(Array.from({ length: 4 }, () =>
      api.post(`${integrationRoute}/${providerId}/probe`).set(auth).send({ expectedVersion: 6 })))
    expect(probes.map(response => response.status).sort()).toEqual([200, 200, 200, 429])
    expect(Number(probes.find(response => response.status === 429)?.headers['retry-after'])).toBeGreaterThan(0)
    expect(await prisma.adminLog.count({ where: { adminUserId: admin.id, action: 'http_fulfillment.probe.attempt' } })).toBe(5)
  })

  it('keeps processing and retries on the old frozen prefix after rotation or pause, independently of another instance', async () => {
    const old = await pythonFixture('old', '/a')
    const next = await pythonFixture('new', '/b')
    const alternate = await pythonFixture('alternate', '/c', true, 'http_alternate')
    const revision = await storeActive(old.baseUrl)
    await storeActive(alternate.baseUrl, 'http_alternate')
    const { user } = await createTestUser('http-dual@test.local', 'pass123', 'user', 1000)
    const offer = await makeOffer()
    const first = await offerOrder(user.id, offer)
    await old.setFault('processing')
    expect(await processFulfillmentJob(first.job.id)).toBe('retry')
    const accepted = await prisma.fulfillmentJob.findUniqueOrThrow({ where: { id: first.job.id } })
    expect(accepted.remoteAcceptedAt).toBeInstanceOf(Date)
    expect(accepted.attempts).toBe(1)

    const newRevision = randomUUID()
    const snapshot = settings(next.baseUrl, { keyId: 'key-v2' })
    await prisma.integrationConfigRevision.create({ data: {
      id: newRevision, key: configKey, settings: snapshot,
      credentialsCiphertext: encryptIntegrationCredentials(configKey, newRevision, snapshot, rotatedCredentials),
    } })
    await prisma.integrationConfig.update({ where: { key: configKey }, data: { enabled: false, activeRevisionId: newRevision } })
    const alternateOrder = await offerOrder(user.id, await makeOffer('http_alternate'))
    await due(first.job.id)
    expect(await runFulfillmentJobBatch()).toBe(2)
    const finished = await prisma.fulfillmentJob.findUniqueOrThrow({ where: { id: first.job.id } })
    expect(finished).toMatchObject({ status: 'succeeded', attempts: 1, configRevisionId: revision, remoteAcceptedAt: accepted.remoteAcceptedAt })
    expect(await old.effectCount()).toBe(1)
    expect(await next.effectCount()).toBe(0)
    expect(await alternate.effectCount()).toBe(1)
    expect(await processFulfillmentJob(alternateOrder.job.id)).toBe('skipped')
  })

  it('holds unknown transport outcomes, then reconciles a committed effect and refunds only a durable tombstone', async () => {
    const provider = await pythonFixture('failures')
    await storeActive(provider.baseUrl)
    const { user } = await createTestUser('http-faults@test.local', 'pass123', 'user', 4000)
    const offer = await makeOffer()
    for (const fault of ['redirect', 'unauthorized', 'not_found', 'conflict', 'rate_limit', 'server_error', 'duplicate_signature', 'wrong_aud', 'bad_signature', 'truncated']) {
      await provider.setFault(fault)
      const placed = await offerOrder(user.id, offer)
      expect(await processFulfillmentJob(placed.job.id), fault).toBe('retry')
      const job = await prisma.fulfillmentJob.findUniqueOrThrow({ where: { id: placed.job.id } })
      expect(job.lastError).toMatch(/^(INVALID_RESPONSE|UNEXPECTED_STATUS)$/)
      expect(job.remoteAcceptedAt).toBeNull()
      expect(await prisma.deliveryRecord.count({ where: { orderId: placed.order.orderId } })).toBe(0)
    }
    expect(await pointState(user.id)).toEqual({ balance: 3000, frozenBalance: 1000 })

    await provider.setFault('commit_then_disconnect')
    const placed = await offerOrder(user.id, offer)
    const effectsBefore = Number(await provider.effectCount())
    expect(await processFulfillmentJob(placed.job.id)).toBe('retry')
    await provider.setFault('normal')
    await due(placed.job.id)
    expect(await processFulfillmentJob(placed.job.id)).toBe('delivered')
    expect(await provider.effectCount()).toBe(effectsBefore + 1)
    expect(await prisma.pointLog.count({ where: { orderId: placed.order.orderId, type: 'out' } })).toBe(1)

    await provider.setFault('defer')
    const cancellable = await offerOrder(user.id, offer)
    expect(await processFulfillmentJob(cancellable.job.id)).toBe('retry')
    expect(await cancelUnacceptedOrder(cancellable.order.orderId, { kind: 'buyer', userId: user.id })).toBe('cancel_pending')
    expect(await processFulfillmentJob(cancellable.job.id)).toBe('refunded')
    expect(await cancelUnacceptedOrder(cancellable.order.orderId, { kind: 'buyer', userId: user.id })).toBe('cancelled')
    expect(await prisma.pointLog.count({ where: { orderId: cancellable.order.orderId, type: 'release' } })).toBe(1)

    await provider.setFault('failed_without_effect')
    const rejected = await offerOrder(user.id, offer)
    expect(await processFulfillmentJob(rejected.job.id)).toBe('refunded')
    expect((await prisma.fulfillmentJob.findUniqueOrThrow({ where: { id: rejected.job.id } })).evidence)
      .toMatchObject({ reference: expect.stringMatching(/^fixture:/) })
  }, 40_000)

  it('honors the execution attempt cap after a crashed claim and delays a damaged frozen revision', async () => {
    const provider = await pythonFixture('attempts')
    const revision = await storeActive(provider.baseUrl)
    const { user } = await createTestUser('http-cap@test.local', 'pass123', 'user', 1000)
    const offer = await makeOffer()
    const capped = await offerOrder(user.id, offer)
    await prisma.fulfillmentJob.update({ where: { id: capped.job.id }, data: { attempts: capped.job.maxAttempts } })
    expect(await processFulfillmentJob(capped.job.id)).toBe('reconcile')
    expect(await provider.effectCount()).toBe(0)
    await prisma.integrationConfigRevision.update({ where: { id: revision }, data: { credentialsCiphertext: 'unavailable' } })
    const damaged = await offerOrder(user.id, offer)
    expect(await processFulfillmentJob(damaged.job.id)).toBe('retry')
    const deferred = await prisma.fulfillmentJob.findUniqueOrThrow({ where: { id: damaged.job.id } })
    expect(deferred).toMatchObject({ lastError: 'CONFIG_UNAVAILABLE', attempts: 0 })
    expect(deferred.nextAttemptAt.valueOf()).toBeGreaterThan(Date.now() + 4 * 60_000)
    expect(await pointState(user.id)).toEqual({ balance: 800, frozenBalance: 200 })
  })

  it('keeps the provider nonce, operation replay and cancellation tombstone across process restarts and key ids', async () => {
    const provider = await pythonFixture('nonce', '/b')
    const operationKey = randomUUID()
    const intent = {
      protocol: 'monexus.fulfillment.v1', dir: 'request', op: 'execute', providerId, aud: provider.baseUrl, keyId,
      requestId: randomUUID(), operationKey, sku: 'monthly', input: { playerId: '测试🐉' }, deliveryKeys: [],
    }
    const send = async (message: Record<string, unknown>, secret = credentials.secret) => {
      const body = Buffer.from(JSON.stringify(message, null, 2))
      const timestamp = Math.floor(Date.now() / 1000)
      return fetch(provider.baseUrl + '/v1/' + message.op, {
        method: 'POST', body, headers: { 'content-type': 'application/json', 'x-monexus-signature': signHttpFulfillment(secret, body, timestamp) },
      })
    }
    expect((await send({ ...intent, aud: provider.baseUrl.replace(/\/b$/, '/a') })).status).toBe(401)
    const first = await send(intent)
    expect(first.status).toBe(200)
    const bytes = Buffer.from(await first.arrayBuffer())
    expect(verifyHttpFulfillment(credentials.secret, bytes, first.headers.get('x-monexus-signature')!, Math.floor(Date.now() / 1000))).toBe(true)
    const exited = new Promise(resolve => provider.child.once('exit', resolve))
    provider.child.kill('SIGTERM')
    await exited
    await provider.start()

    expect((await send(intent)).status).toBe(409)
    const duplicate = await send({ ...intent, requestId: randomUUID(), keyId: 'key-v2' }, rotatedCredentials.secret)
    expect((await duplicate.json()).result.kind).toBe('succeeded')
    const tombstoneKey = randomUUID()
    const { sku: _sku, input: _input, deliveryKeys: _deliveryKeys, ...envelope } = intent
    const cancelled = await send({ ...envelope, op: 'cancel', operationKey: tombstoneKey, requestId: randomUUID() })
    expect((await cancelled.json()).result.kind).toBe('cancelled_before_effect')
    const late = await send({ ...intent, operationKey: tombstoneKey, requestId: randomUUID() })
    expect((await late.json()).result.kind).toBe('cancelled_before_effect')
    expect(await provider.effectCount()).toBe(1)
  })

  it('requires an unleased reconcile job for manual delivery, rolls back on failure and commits one receipt and charge', async () => {
    const provider = await pythonFixture('manual')
    await storeActive(provider.baseUrl)
    const { user: admin } = await createTestUser('http-manual-admin@test.local', 'pass123', 'admin')
    const { user } = await createTestUser('http-manual@test.local', 'pass123', 'user', 1000)
    const auth = authHeader((await loginAs(admin.email, 'pass123')).accessToken)
    const offer = await makeOffer(providerId, true)
    const placed = await offerOrder(user.id, offer)
    const { orderId } = placed.order
    const path = `/api/admin/orders/${orderId}/fulfillment-review`
    const requestKey = randomUUID()
    const input = {
      action: 'confirm_delivered', evidence: '供应商工单已按操作键确认交付的可审计证据',
      structuredContent: { values: { account: '仅交付记录可见的补录值' } },
    }
    const submit = (body = input, key = requestKey) => api.post(path).set(auth).set('Idempotency-Key', key).send(body)
    await api.post(path).set(auth).send(input).expect(400)
    await submit().expect(409)
    await prisma.fulfillmentJob.update({ where: { id: placed.job.id }, data: { status: 'needs_reconcile', leaseUntil: new Date(Date.now() + 60_000) } })
    await submit().expect(409)
    await prisma.fulfillmentJob.update({ where: { id: placed.job.id }, data: { leaseUntil: null } })
    const before = await api.get(`/api/admin/orders/${orderId}`).set(auth).expect(200)
    expect(before.body.fulfillmentReviewActions).toContain('confirm_delivered')
    await submit({ ...input, structuredContent: { values: { account: 'a', wrongKey: 'b' } } } as typeof input).expect(400)
    const fakeDelivery = vi.spyOn(apply, 'deliverExternalResultInTx').mockRejectedValueOnce(new Error('fixture failure before capture'))
    await submit().expect(500)
    fakeDelivery.mockRestore()
    expect(await prisma.adminCommandReceipt.count({ where: { id: `${admin.id}:${requestKey}` } })).toBe(0)
    expect(await pointState(user.id)).toEqual({ balance: 900, frozenBalance: 100 })

    const [one, replay] = await Promise.all([submit().expect(200), submit().expect(200)])
    expect(one.body).toEqual({ orderId, outcome: 'delivered' })
    expectOpenApiResponse(one, 'POST', '/api/admin/orders/{id}/fulfillment-review')
    expect(replay.body).toEqual(one.body)
    await submit({ ...input, evidence: input.evidence + '另一主体' }).expect(409)
    expect(await pointState(user.id)).toEqual({ balance: 900, frozenBalance: 0 })
    expect(await prisma.pointLog.count({ where: { orderId, type: 'out' } })).toBe(1)
    const receipt = await prisma.adminCommandReceipt.findUniqueOrThrow({ where: { id: `${admin.id}:${requestKey}` } })
    expect(receipt.resultSafe).toEqual(one.body)
    const audit = await prisma.adminLog.findMany({ where: { action: 'fulfillment.confirm_delivered', targetId: orderId } })
    expect(audit).toHaveLength(1)
    expect(audit[0].detail).toBe(input.evidence)
    expect(await prisma.deliveryRecord.findUniqueOrThrow({ where: { orderId } })).toMatchObject({
      structuredContent: { fields: deliveryFields, values: input.structuredContent.values },
    })
  })

  it('marks a genuine HTTP job as owned and enforces the database dispatch contract', async () => {
    const provider = await pythonFixture('constraints')
    const revision = await storeActive(provider.baseUrl)
    const otherRevision = await storeActive(provider.baseUrl, 'http_other')
    const { user } = await createTestUser('http-constraints@test.local', 'pass123', 'user', 1000)
    const offer = await makeOffer()
    const placed = await offerOrder(user.id, offer)
    await expect(prisma.integrationConfig.update({ where: { key: configKey }, data: { activeRevisionId: otherRevision } })).rejects.toThrow()
    await expect(prisma.integrationConfig.update({ where: { key: configKey }, data: { activeRevisionId: null } })).rejects.toThrow()
    await expect(prisma.integrationConfigRevision.update({ where: { id: revision }, data: { settings: settings(provider.baseUrl + '/wrong') } })).rejects.toThrow()
    await expect(prisma.integrationConfigRevision.delete({ where: { id: revision } })).rejects.toThrow()
    await expect(prisma.fulfillmentJob.update({ where: { id: placed.job.id }, data: { skuSnapshot: 'different' } })).rejects.toThrow()
    await expect(prisma.fulfillmentJob.update({ where: { id: placed.job.id }, data: { providerId: 'demo_license' } })).rejects.toThrow()
    for (const invalid of [`ARRAY[['playerId','region']]`, `ARRAY['playerId', NULL]`, `ARRAY['region','region']`, `ARRAY['bad key']`]) {
      await expect(prisma.$executeRawUnsafe(`UPDATE "Offer" SET "externalInputKeys" = ${invalid}::text[] WHERE id = $1`, offer.id)).rejects.toThrow()
    }
    await expect(prisma.offer.update({ where: { id: offer.id }, data: { externalIntegration: 'httpxgame' } })).rejects.toThrow()
    const { user: admin } = await createTestUser('http-queue-admin@test.local', 'pass123', 'admin')
    const auth = authHeader((await loginAs(admin.email, 'pass123')).accessToken)
    const queue = await api.get('/api/admin/orders').set(auth).query({ fulfillmentReview: 'true' }).expect(200)
    expect(queue.body.items).toEqual([])
    await prisma.fulfillmentJob.update({ where: { id: placed.job.id }, data: { status: 'needs_reconcile' } })
    const changed = await api.get('/api/admin/orders').set(auth).query({ fulfillmentReview: 'true' }).expect(200)
    expect(changed.body.items).toHaveLength(1)
  })

  it('accepts checkout in an API process and dispatches exactly once from a separate worker process', async () => {
    const provider = await pythonFixture('roles')
    await storeActive(provider.baseUrl)
    const { user } = await createTestUser('http-roles@test.local', 'pass123', 'user', 1000)
    const token = (await loginAs(user.email, 'pass123')).accessToken
    const offer = await makeOffer()
    const apiPort = await freePort()
    const workerPort = await freePort()
    const env = {
      ...process.env, NODE_ENV: 'development', REDIS_ENABLED: 'false',
      AUTO_PROVISION_ALLOW_INSECURE_TARGETS: 'true', DOTENV_CONFIG_PATH: '/dev/null',
      INTEGRATION_CREDENTIALS_ENC_KEY: config.integrationCredentialsEncKey!,
      JWT_SECRET: config.jwtSecret,
    }
    // Use the production entry point. The source runner is available in backend
    // test jobs that intentionally run before emitting dist.
    const entry = existsSync('dist/main.js')
      ? ['dist/main.js'] : ['--import', 'tsx', 'src/main.ts']
    await startFixture(process.execPath, entry, { ...env, PORT: String(apiPort), PROCESS_ROLE: 'api' }, 'MoNexus API running')
    const base = `http://127.0.0.1:${apiPort}`
    const authorization = 'Bearer ' + token
    const previewResponse = await fetch(base + `/api/checkout/preview?productId=${offer.productId}&offerId=${offer.id}`, { headers: { authorization } })
    expect(previewResponse.status).toBe(200)
    const preview = await previewResponse.json()
    const response = await fetch(base + '/api/orders', {
      method: 'POST', headers: { authorization, 'content-type': 'application/json', 'idempotency-key': randomUUID() },
      body: JSON.stringify({
        productId: offer.productId, offerId: offer.id, expectedPrice: preview.price, expectedCheckoutVersion: preview.checkoutVersion,
        expectedPurchaseFormVersion: preview.purchaseFormVersion, expectedHttpFulfillmentRevisionId: preview.httpFulfillment.revisionId,
        formAnswers: { playerId: '角色验证' },
      }),
    })
    expect(response.status).toBe(201)
    const { orderId } = await response.json()
    await delay(300)
    expect(await provider.effectCount()).toBe(0)
    expect(await pointState(user.id)).toEqual({ balance: 900, frozenBalance: 100 })
    await startFixture(process.execPath, entry, { ...env, PORT: String(workerPort), PROCESS_ROLE: 'worker' }, 'MoNexus API running')
    await vi.waitFor(async () => expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe('delivered'),
      { timeout: 8000, interval: 100 })
    expect(await provider.effectCount()).toBe(1)
    expect(await pointState(user.id)).toEqual({ balance: 900, frozenBalance: 0 })
  }, 40_000)
})
