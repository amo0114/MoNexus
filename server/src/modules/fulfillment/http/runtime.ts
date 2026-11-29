import type { IntegrationConfigRevision, Prisma } from '@prisma/client'
import { badRequest } from '../../../lib/httpError.js'
import { HTTP_PROVIDER_PATTERN, httpFulfillmentConfigKey, isHttpFulfillmentProvider } from '../../../lib/httpFulfillment.js'
import type { PurchaseFormField } from '../../../lib/purchaseForm.js'
import { decryptIntegrationCredentials } from '../../../lib/runtimeSettings/credentials.js'
import { httpFulfillmentCredentialsSchema, httpFulfillmentSettingsSchema } from './schema.js'

type ConfigReader = Pick<Prisma.TransactionClient, 'integrationConfig'>
export type HttpFulfillmentState = { enabled: boolean; activeRevisionId: string | null }
type HttpOffer = { externalIntegration: string | null; externalInputKeys: string[] }

export function decodeHttpFulfillmentCredentials(key: string, id: string, settings: unknown, ciphertext: string | null) {
  if (!ciphertext) throw new Error('Missing HTTP fulfillment credentials')
  return httpFulfillmentCredentialsSchema.parse(decryptIntegrationCredentials(key, id, settings, ciphertext))
}

export function resolveHttpJobTarget(providerId: string, revision: IntegrationConfigRevision | null) {
  if (!revision || revision.key !== httpFulfillmentConfigKey(providerId)) throw new Error('Invalid HTTP fulfillment revision')
  const settings = httpFulfillmentSettingsSchema.parse(revision.settings)
  return {
    providerId,
    settings,
    ...decodeHttpFulfillmentCredentials(revision.key, revision.id, revision.settings, revision.credentialsCiphertext),
  }
}

export function lockHttpFulfillmentConfig(tx: Prisma.TransactionClient, key: string, exclusive = false) {
  const lockKey = `monexus:integration:${key}`
  return exclusive
    ? tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`
    : tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtext(${lockKey}))`
}

const activeProjection = {
  key: true, enabled: true, activeRevisionId: true, activeRevision: { select: { key: true, settings: true } },
} as const

type ActiveRow = {
  key: string
  enabled: boolean
  activeRevisionId: string | null
  activeRevision: { key: string; settings: Prisma.JsonValue } | null
}

function readActive(row: ActiveRow) {
  const parsed = row.activeRevision?.key === row.key ? httpFulfillmentSettingsSchema.safeParse(row.activeRevision.settings) : null
  return { enabled: row.enabled, activeRevisionId: row.activeRevisionId, settings: parsed?.success ? parsed.data : null }
}

export type HttpFulfillmentActive = ReturnType<typeof readActive>

export async function loadHttpFulfillmentActive(db: ConfigReader, providerId: string) {
  const row = await db.integrationConfig.findUnique({ where: { key: httpFulfillmentConfigKey(providerId) }, select: activeProjection })
  return row ? readActive(row) : null
}

export async function loadHttpFulfillmentActives(db: ConfigReader, providerIds: string[]) {
  const idsByKey = new Map(providerIds.map(id => [httpFulfillmentConfigKey(id), id]))
  const rows = idsByKey.size ? await db.integrationConfig.findMany({
    where: { key: { in: [...idsByKey.keys()] } }, select: activeProjection,
  }) : []
  return new Map(rows.map(row => [idsByKey.get(row.key)!, readActive(row)]))
}

export function httpOfferFieldsAreAllowed(
  keys: string[], allowedInputKeys: string[], purchaseForm: PurchaseFormField[],
): boolean {
  return keys.every(key => allowedInputKeys.includes(key) && purchaseForm.some(field => field.key === key))
}

export function httpOfferIsAvailable(active: HttpFulfillmentActive | undefined | null, offer: HttpOffer, fields: PurchaseFormField[]) {
  return !!active?.enabled && !!active.activeRevisionId && !!active.settings
    && httpOfferFieldsAreAllowed(offer.externalInputKeys, active.settings.allowedInputKeys, fields)
}

export async function assertHttpOfferBinding(tx: Prisma.TransactionClient, input: {
  providerId: string
  keys: string[] | undefined
  purchaseForm: PurchaseFormField[]
  templateKey: string | null
  templateVersion: number | null
  merchantId: number | null
  newBinding: boolean
}) {
  if (input.merchantId !== null || input.templateKey !== 'subscription' || input.templateVersion !== 1) {
    throw badRequest('HTTP 履约仅支持平台自营订阅商品')
  }
  if (!input.keys) throw badRequest('HTTP 履约规格必须明确声明 externalInputKeys')
  await lockHttpFulfillmentConfig(tx, httpFulfillmentConfigKey(input.providerId))
  const active = await loadHttpFulfillmentActive(tx, input.providerId)
  if (!active?.settings || !active.activeRevisionId || (input.newBinding && !active.enabled)
    || !httpOfferFieldsAreAllowed(input.keys, active.settings.allowedInputKeys, input.purchaseForm)) {
    throw badRequest('HTTP 履约配置或外发字段不可用')
  }
}

export async function assertHttpPurchaseFormKeys(tx: Prisma.TransactionClient, productId: number, fields: PurchaseFormField[]) {
  const offers = await tx.$queryRaw<Array<{ externalInputKeys: string[] }>>`
    SELECT "externalInputKeys" FROM "Offer"
    WHERE "productId" = ${productId} AND "externalIntegration" COLLATE "C" ~ ${HTTP_PROVIDER_PATTERN.source}`
  const keys = new Set(fields.map(field => field.key))
  if (offers.some(offer => offer.externalInputKeys.some(key => !keys.has(key)))) {
    throw badRequest('购买表单仍有字段被 HTTP 规格引用')
  }
}

export async function bumpHttpOfferProductVersion(tx: Prisma.TransactionClient, productId: number, providerId: string | null) {
  if (isHttpFulfillmentProvider(providerId)) {
    await tx.product.update({ where: { id: productId }, data: { contentVersion: { increment: 1 } } })
  }
}

/** Called with Product locked. Config writes never acquire product or offer locks. */
export async function lockHttpProductOfferConfigs(tx: Prisma.TransactionClient, productId: number) {
  const rows = await tx.$queryRaw<Array<{ externalIntegration: string }>>`
    SELECT DISTINCT "externalIntegration" FROM "Offer"
    WHERE "productId" = ${productId} AND "status" = 'active'
      AND "externalIntegration" COLLATE "C" ~ ${HTTP_PROVIDER_PATTERN.source}
    ORDER BY "externalIntegration"`
  for (const { externalIntegration } of rows) {
    await lockHttpFulfillmentConfig(tx, httpFulfillmentConfigKey(externalIntegration))
  }
}
