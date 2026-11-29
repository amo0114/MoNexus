import { randomUUID } from 'node:crypto'
import type { IntegrationConfig, IntegrationConfigRevision, Prisma } from '@prisma/client'
import { config } from '../../config/index.js'
import { badRequest, conflict, forbidden, HttpError, notFound, tooManyRequests } from '../../lib/httpError.js'
import { HTTP_CONFIG_PREFIX, HTTP_PROVIDER_PREFIX, HTTP_SLUG_PATTERN, httpFulfillmentConfigKey } from '../../lib/httpFulfillment.js'
import { assertResolvedWebhookTarget, validateWebhookUrl } from '../../lib/outboundWebhook.js'
import { prisma } from '../../lib/prisma.js'
import { parseStoredPurchaseForm } from '../../lib/purchaseForm.js'
import { invalidateProductPublicCache } from '../../lib/productCatalog/publicCache.js'
import { encryptIntegrationCredentials } from '../../lib/runtimeSettings/credentials.js'
import { probeHttpFulfillment } from '../fulfillment/http/protocol.js'
import { decodeHttpFulfillmentCredentials, httpOfferFieldsAreAllowed, lockHttpFulfillmentConfig } from '../fulfillment/http/runtime.js'
import { httpFulfillmentSettingsSchema, type HttpFulfillmentSettings } from '../fulfillment/http/schema.js'
import { commandInTx, peekSensitiveCommand } from '../governance/common.js'
import { requireIntegrationVersion } from './integrationControls.js'

type Tx = Prisma.TransactionClient
type Credentials = { secret: string }

function providerIdOf(key: string) {
  return HTTP_PROVIDER_PREFIX + key.slice(HTTP_CONFIG_PREFIX.length)
}

function settingsOrNull(settings: unknown) {
  const parsed = httpFulfillmentSettingsSchema.safeParse(settings)
  return parsed.success ? parsed.data : null
}

function rowDto(row: IntegrationConfig) {
  return {
    id: providerIdOf(row.key), version: row.version, enabled: row.enabled, activeRevisionId: row.activeRevisionId,
    draft: settingsOrNull(row.draft), tested: row.testedVersion === row.version && row.draftRevisionId !== null,
    credentialsConfigured: row.draftCredentialsCiphertext !== null, encryptionReady: Boolean(config.integrationCredentialsEncKey),
    updatedAt: row.updatedAt.toISOString(),
  }
}

function revisionDto(revision: Pick<IntegrationConfigRevision, 'id' | 'createdAt' | 'settings'>) {
  return { id: revision.id, createdAt: revision.createdAt.toISOString(), settings: settingsOrNull(revision.settings) }
}

async function requireRow(db: Pick<Tx, 'integrationConfig'>, key: string) {
  const row = await db.integrationConfig.findUnique({ where: { key } })
  if (!row) throw notFound('履约实例不存在')
  return row
}

function audit(db: Pick<Tx, 'adminLog'>, actor: number, providerId: string, action: string, version: number, createdAt?: Date, code?: string) {
  return db.adminLog.create({ data: {
    adminUserId: actor, action: `http_fulfillment.${action}`, targetType: 'integrationConfig',
    detail: JSON.stringify({ providerId, version, ...(code ? { code } : {}) }), createdAt,
  } })
}

function requireRoot() {
  if (!config.integrationCredentialsEncKey) throw forbidden('服务器尚未配置集成凭据加密密钥')
}

function decode(key: string, id: string | null, settings: unknown, ciphertext: string | null) {
  try {
    if (!id) throw new Error('Missing revision id')
    return decodeHttpFulfillmentCredentials(key, id, settings, ciphertext)
  } catch {
    throw conflict('履约凭据不可用，请重新填写或恢复原加密密钥')
  }
}

async function assertTarget(settings: HttpFulfillmentSettings) {
  try { await assertResolvedWebhookTarget(validateWebhookUrl(settings.baseUrl)) } catch {
    throw badRequest('HTTP 履约地址不可用或无法解析')
  }
}

export async function listHttpFulfillmentInstances(after: string | undefined, limit: number) {
  const rows = await prisma.integrationConfig.findMany({
    where: { key: { startsWith: HTTP_CONFIG_PREFIX, ...(after ? { gt: httpFulfillmentConfigKey(after) } : {}) } },
    orderBy: { key: 'asc' }, take: limit + 1,
  })
  const items = rows.slice(0, limit).map(rowDto)
  return { items, nextCursor: rows.length > limit ? items.at(-1)!.id : null }
}

export async function getHttpFulfillmentInstance(providerId: string) {
  return rowDto(await requireRow(prisma, httpFulfillmentConfigKey(providerId)))
}

const revisionSelect = { id: true, createdAt: true, settings: true } as const

export async function getHttpFulfillmentRevision(providerId: string, revisionId: string) {
  const revision = await prisma.integrationConfigRevision.findFirst({
    where: { id: revisionId, key: httpFulfillmentConfigKey(providerId) }, select: revisionSelect,
  })
  if (!revision) throw notFound('履约配置修订不存在')
  return revisionDto(revision)
}

export async function listHttpFulfillmentRevisions(providerId: string, after: string | undefined, limit: number) {
  const key = httpFulfillmentConfigKey(providerId)
  await requireRow(prisma, key)
  if (after) await getHttpFulfillmentRevision(providerId, after)
  const rows = await prisma.integrationConfigRevision.findMany({
    where: { key }, ...(after ? { cursor: { id: after }, skip: 1 } : {}),
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: limit + 1, select: revisionSelect,
  })
  const items = rows.slice(0, limit).map(revisionDto)
  return { items, nextCursor: rows.length > limit ? items.at(-1)!.id : null }
}

export async function listBindableHttpFulfillmentProviders() {
  const rows = await prisma.integrationConfig.findMany({
    where: { key: { startsWith: HTTP_CONFIG_PREFIX }, enabled: true, activeRevisionId: { not: null } },
    select: { key: true, activeRevision: { select: { key: true, settings: true } } },
    orderBy: { key: 'asc' },
  })
  return rows.flatMap(row => {
    const settings = row.activeRevision?.key === row.key ? settingsOrNull(row.activeRevision.settings) : null
    return settings && HTTP_SLUG_PATTERN.test(row.key.slice(HTTP_CONFIG_PREFIX.length))
      ? [{ id: providerIdOf(row.key), label: settings.label, allowedInputKeys: settings.allowedInputKeys }]
      : []
  })
}

type Version = { expectedVersion: number }
type Command =
  | { action: 'create'; input: { settings: HttpFulfillmentSettings; credentials: Credentials } }
  | { action: 'draft'; input: Version & { settings: HttpFulfillmentSettings; credentials?: Credentials } }
  | { action: 'rotate-secret'; input: Version & { keyId: string; credentials: Credentials } }
  | { action: 'activate' | 'rewrap'; input: Version }
  | { action: 'intake'; input: Version & { enabled: boolean } }

function decodeHttpFulfillmentCredentialsOrNull(revision: IntegrationConfigRevision) {
  try {
    return decode(revision.key, revision.id, revision.settings, revision.credentialsCiphertext)
  } catch {
    return null
  }
}

async function draftData(tx: Tx, row: IntegrationConfig, settings: HttpFulfillmentSettings, provided?: Credentials, rotate = false) {
  requireRoot()
  const previous = settingsOrNull(row.draft)
  if (!previous) throw conflict('请先保存配置草稿')
  const scopeChanged = previous.baseUrl !== settings.baseUrl
  if (scopeChanged && (!provided || previous.keyId === settings.keyId)) throw badRequest('更换履约地址需要新的凭据和 keyId')

  const keyChanged = settings.keyId !== previous.keyId
  let previousCredentials: Credentials | null
  try {
    previousCredentials = decode(row.key, row.draftRevisionId, row.draft, row.draftCredentialsCiphertext)
  } catch (err) {
    if (!provided || !keyChanged) throw err
    previousCredentials = null
  }
  const credentials = provided ?? previousCredentials
  if (!credentials) throw conflict('履约凭据不可用，请重新填写')
  const secretChanged = previousCredentials === null || credentials.secret !== previousCredentials.secret
  if ((scopeChanged || rotate) && !secretChanged) throw badRequest('请使用新的履约密钥')
  if (secretChanged && !keyChanged) throw badRequest('更换密钥需要新的 keyId')

  const published = await tx.integrationConfigRevision.findMany({
    where: { key: row.key, settings: { path: ['keyId'], equals: settings.keyId } },
  })
  if (published.length && (rotate || scopeChanged || secretChanged || keyChanged)) {
    throw conflict('更换履约凭据必须使用从未发布的 keyId')
  }
  for (const revision of published) {
    if (settingsOrNull(revision.settings)?.baseUrl !== settings.baseUrl
      || decode(revision.key, revision.id, revision.settings, revision.credentialsCiphertext).secret !== credentials.secret) {
      throw conflict('此 keyId 已绑定其他密钥或履约地址')
    }
  }

  if (row.activeRevisionId) {
    const active = await tx.integrationConfigRevision.findUniqueOrThrow({ where: { id: row.activeRevisionId } })
    const activeAddressDiffers = settingsOrNull(active.settings)?.baseUrl !== settings.baseUrl
    const recoveringRotation = rotate && previousCredentials === null
    if (activeAddressDiffers || recoveringRotation) {
      const activeCredentials = decodeHttpFulfillmentCredentialsOrNull(active)
      if (activeAddressDiffers && !activeCredentials) throw conflict('活动履约凭据不可用，恢复后才能更换履约地址')
      if (activeCredentials?.secret === credentials.secret) {
        throw badRequest(activeAddressDiffers ? '更换履约地址需要新的凭据' : '请使用新的履约密钥')
      }
    }
  }
  const draftRevisionId = randomUUID()
  return {
    draft: settings, draftRevisionId, testedVersion: null,
    draftCredentialsCiphertext: encryptIntegrationCredentials(row.key, draftRevisionId, settings, credentials),
  }
}

async function invalidOfferIds(tx: Tx, providerId: string, settings: HttpFulfillmentSettings) {
  const offers = await tx.offer.findMany({
    where: { externalIntegration: providerId },
    select: { id: true, externalInputKeys: true, product: { select: { purchaseForm: true } } },
    orderBy: { id: 'asc' },
  })
  return offers.filter(offer =>
    !httpOfferFieldsAreAllowed(offer.externalInputKeys, settings.allowedInputKeys, parseStoredPurchaseForm(offer.product.purchaseForm)))
    .map(offer => offer.id)
}

async function applyCommand(tx: Tx, actor: number, key: string, providerId: string, command: Command) {
  await lockHttpFulfillmentConfig(tx, key, true)
  if (command.action === 'create') {
    requireRoot()
    if (await tx.integrationConfig.findUnique({ where: { key }, select: { key: true } })) throw conflict('履约实例标识已存在')
    const { settings, credentials } = command.input
    const id = randomUUID()
    const row = await tx.integrationConfig.create({ data: {
      key, version: 1, enabled: false, activeRevisionId: null, draft: settings, draftRevisionId: id,
      draftCredentialsCiphertext: encryptIntegrationCredentials(key, id, settings, credentials), updatedBy: actor,
    } })
    await audit(tx, actor, providerId, command.action, row.version)
    return { result: rowDto(row), invalidate: false }
  }

  const row = await requireRow(tx, key)
  requireIntegrationVersion(row, command.input.expectedVersion)
  const data: Prisma.IntegrationConfigUncheckedUpdateInput = { updatedBy: actor, version: { increment: 1 } }
  let invalidIds: number[] | undefined
  let invalidate = false
  switch (command.action) {
    case 'draft':
      Object.assign(data, await draftData(tx, row, command.input.settings, command.input.credentials))
      break
    case 'rotate-secret': {
      const settings = settingsOrNull(row.draft)
      if (!settings || settings.keyId === command.input.keyId) throw badRequest('密钥轮换必须指定新的 keyId')
      Object.assign(data, await draftData(tx, row, { ...settings, keyId: command.input.keyId }, command.input.credentials, true))
      break
    }
    case 'activate': {
      requireRoot()
      const settings = settingsOrNull(row.draft)
      if (!settings || row.testedVersion !== row.version || !row.draftRevisionId) throw conflict('请先探测当前配置草稿')
      const credentials = decode(key, row.draftRevisionId, row.draft, row.draftCredentialsCiphertext)
      const id = randomUUID()
      await tx.integrationConfigRevision.create({ data: {
        id, key, settings, credentialsCiphertext: encryptIntegrationCredentials(key, id, settings, credentials), createdBy: actor,
      } })
      data.activeRevisionId = id
      data.testedVersion = null
      invalidIds = await invalidOfferIds(tx, providerId, settings)
      invalidate = true
      break
    }
    case 'intake':
      if (command.input.enabled === row.enabled) {
        await audit(tx, actor, providerId, command.action, row.version)
        return { result: rowDto(row), invalidate: false }
      }
      if (command.input.enabled && !row.activeRevisionId) throw conflict('请先发布履约配置')
      data.enabled = command.input.enabled
      data.testedVersion = row.testedVersion === row.version ? row.version + 1 : null
      invalidate = true
      break
    case 'rewrap': {
      requireRoot()
      for (const revision of await tx.integrationConfigRevision.findMany({ where: { key } })) {
        await tx.integrationConfigRevision.update({
          where: { id: revision.id }, data: {
            credentialsCiphertext: encryptIntegrationCredentials(key, revision.id, revision.settings,
              decode(key, revision.id, revision.settings, revision.credentialsCiphertext)),
          },
        })
      }
      if (row.draft && row.draftRevisionId) {
        data.draftCredentialsCiphertext = encryptIntegrationCredentials(key, row.draftRevisionId, row.draft,
          decode(key, row.draftRevisionId, row.draft, row.draftCredentialsCiphertext))
      }
      data.testedVersion = row.testedVersion === row.version ? row.version + 1 : null
      break
    }
  }
  const updated = await tx.integrationConfig.update({ where: { key }, data })
  await audit(tx, actor, providerId, command.action, updated.version)
  return {
    result: { ...rowDto(updated), ...(invalidIds ? { invalidOfferCount: invalidIds.length, invalidOfferIds: invalidIds } : {}) },
    invalidate,
  }
}

async function invalidateProviderProducts(providerId: string) {
  const [, products] = await Promise.all([
    invalidateProductPublicCache(0, { list: true }),
    prisma.offer.findMany({ where: { externalIntegration: providerId }, distinct: ['productId'], select: { productId: true } }),
  ])
  for (let offset = 0; offset < products.length; offset += 16) {
    await Promise.all(products.slice(offset, offset + 16).map(({ productId }) => invalidateProductPublicCache(productId, { detail: true })))
  }
}

type CommandResult = Awaited<ReturnType<typeof applyCommand>>['result']

export async function runHttpFulfillmentCommand(actor: number, requestKey: string, providerId: string, command: Command): Promise<CommandResult> {
  const key = httpFulfillmentConfigKey(providerId)
  const scope = `http-fulfillment:${command.action}`
  const input = { providerId, ...command.input }
  if (command.action === 'create' || command.action === 'draft') {
    const peek = () => peekSensitiveCommand<CommandResult>(prisma, actor, scope, requestKey, input)
    const prior = await peek()
    if (prior) return prior.result
    try { await assertTarget(command.input.settings) } catch (err) {
      const replay = await peek()
      if (replay) return replay.result
      throw err
    }
  }
  let invalidate = false
  const result = await prisma.$transaction(tx => commandInTx(
    tx, actor, scope, requestKey, input,
    async () => {
      const applied = await applyCommand(tx, actor, key, providerId, command)
      invalidate = applied.invalidate
      return applied.result
    }, { sensitive: true },
  ), { timeout: 15_000, maxWait: 5_000 })
  if (invalidate) {
    // Live catalog reads revalidate state even if the post-commit invalidation cannot reach Redis.
    await invalidateProviderProducts(providerId).catch(() => undefined)
  }
  return result
}

const PROBE_WINDOW_MS = 10 * 60_000
const PROBE_LIMIT = 5

async function reserveProbeAttempt(actor: number, providerId: string, version: number) {
  await prisma.$transaction(async tx => {
    // The audit and quota share one commit, across API replicas. Release this
    // lock before the request to the provider.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`http-fulfillment-probe:${actor}`}, 0))`
    const [{ now }] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`
    const recent = await tx.adminLog.findMany({
      where: {
        adminUserId: actor, action: 'http_fulfillment.probe.attempt',
        createdAt: { gt: new Date(now.getTime() - PROBE_WINDOW_MS) },
      },
      orderBy: { createdAt: 'desc' }, take: PROBE_LIMIT, select: { createdAt: true },
    })
    if (recent.length === PROBE_LIMIT) {
      const waitMs = recent.at(-1)!.createdAt.getTime() + PROBE_WINDOW_MS - now.getTime()
      throw tooManyRequests('探测次数过多，请稍后重试', Math.ceil(waitMs / 1000))
    }
    await audit(tx, actor, providerId, 'probe.attempt', version, now)
  })
}

export async function probeHttpFulfillmentDraft(actor: number, providerId: string, expectedVersion: number) {
  const key = httpFulfillmentConfigKey(providerId)
  const row = await requireRow(prisma, key)
  requireIntegrationVersion(row, expectedVersion)
  const settings = settingsOrNull(row.draft)
  if (!settings || !row.draftRevisionId) throw conflict('请先保存配置草稿')
  const credentials = decode(key, row.draftRevisionId, row.draft, row.draftCredentialsCiphertext)
  await reserveProbeAttempt(actor, providerId, row.version)
  const diagnostic = await probeHttpFulfillment({ providerId, settings, ...credentials })
  const result = await prisma.$transaction(async tx => {
    await lockHttpFulfillmentConfig(tx, key, true)
    const latest = await requireRow(tx, key)
    if (diagnostic !== null) await audit(tx, actor, providerId, 'probe.failed', row.version, undefined, diagnostic)
    if (latest.version !== expectedVersion || latest.draftRevisionId !== row.draftRevisionId) return 'stale' as const
    if (diagnostic !== null) return null
    await audit(tx, actor, providerId, 'probe.succeeded', row.version)
    return rowDto(await tx.integrationConfig.update({ where: { key }, data: { testedVersion: latest.version } }))
  })
  if (result === 'stale') throw conflict('草稿已被更新，请重新探测')
  if (!result) throw new HttpError(502, 'INTERNAL_SERVER_ERROR', '远端探测失败，请检查地址、协议和凭据')
  return result
}
