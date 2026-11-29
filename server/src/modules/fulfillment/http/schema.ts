import { z } from 'zod'
import { config } from '../../../config/index.js'
import { HTTP_INPUT_KEY_PATTERN, HTTP_PROVIDER_PATTERN } from '../../../lib/httpFulfillment.js'
import { validateWebhookUrl } from '../../../lib/outboundWebhook.js'

const RAW_URL = /^(https?):\/\/(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::([0-9]+))?(\/.*)?$/i

export function normalizeHttpFulfillmentBaseUrl(raw: string): string {
  const match = raw.length <= 2048 && !/[^\x21-\x7e]/.test(raw) && RAW_URL.exec(raw)
  const invalid = () => new Error('HTTP 履约地址格式无效')
  if (!match) throw invalid()
  const [, scheme, , port, path = ''] = match
  if (!config.autoProvisionAllowInsecureTargets && (scheme.toLowerCase() !== 'https' || (port && port !== '443'))) {
    throw invalid()
  }
  const prefix = path.endsWith('/') ? path.slice(0, -1) : path
  if (prefix && prefix.slice(1).split('/').some(segment =>
    segment === '.' || segment === '..' || !/^[A-Za-z0-9._~-]+$/.test(segment))) throw invalid()
  const url = validateWebhookUrl(raw)
  const normalized = url.origin + prefix
  if (normalized.length > 2037) throw invalid()
  return normalized
}

const key = z.string().regex(HTTP_INPUT_KEY_PATTERN)
const keyId = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/)
const uniqueKeys = (max: number) => z.array(key).max(max).refine(keys => new Set(keys).size === keys.length)
export const httpExternalInputKeysSchema = uniqueKeys(6).transform(keys => [...keys].sort())
export const httpFulfillmentSettingsSchema = z.object({
  protocolVersion: z.literal(1),
  label: z.string().trim().min(1).max(100).regex(/^[^\u0000]+$/),
  baseUrl: z.string().transform((raw, ctx) => {
    try { return normalizeHttpFulfillmentBaseUrl(raw) } catch {
      ctx.addIssue({ code: 'custom', message: 'HTTP 履约地址格式无效' })
      return z.NEVER
    }
  }),
  keyId,
  supportsCancel: z.boolean(),
  allowedInputKeys: uniqueKeys(16).transform(keys => [...keys].sort()),
}).strict()
export const httpFulfillmentCredentialsSchema = z.object({ secret: z.string().regex(/^[0-9a-f]{64}$/) }).strict()
export type HttpFulfillmentSettings = z.infer<typeof httpFulfillmentSettingsSchema>

export const HTTP_PROTOCOL = 'monexus.fulfillment.v1'
export const operations = ['probe', 'execute', 'query', 'cancel'] as const
export type HttpOperation = typeof operations[number]
const uuid4 = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
const boundedText = (max: number) => z.string().min(1).max(max).refine(value => !value.includes('\0'))
const envelope = z.object({
  protocol: z.literal(HTTP_PROTOCOL),
  providerId: z.string().regex(HTTP_PROVIDER_PATTERN),
  aud: z.string().min(1).max(2037),
  keyId,
  requestId: uuid4,
}).strict()

const request = envelope.extend({ dir: z.literal('request') })
const operationKey = uuid4
export const httpRequestSchema = z.discriminatedUnion('op', [
  request.extend({ op: z.literal('probe') }),
  request.extend({
    op: z.literal('execute'), operationKey, sku: boundedText(64),
    input: z.record(key, boundedText(500)).refine(input => Object.keys(input).length <= 6),
    deliveryKeys: uniqueKeys(8),
  }),
  request.extend({ op: z.literal('query'), operationKey }),
  request.extend({ op: z.literal('cancel'), operationKey }),
])
export type HttpFulfillmentRequest = z.infer<typeof httpRequestSchema>

const evidence = z.object({ reference: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/) }).strict()
const code = z.string().regex(/^[A-Z][A-Z0-9_]{0,39}$/)
const responseDelivery = z.union([
  z.object({ content: boundedText(5000) }).strict(),
  z.object({ structuredContent: z.object({
    values: z.record(key, boundedText(2000).refine(value => !/[\r\n]/.test(value))),
  }).strict() }).strict(),
])
const result = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('succeeded'), delivery: responseDelivery, evidence }).strict(),
  z.object({ kind: z.literal('processing'), retryAfterMs: z.number().int().min(5000).max(300000).optional() }).strict(),
  z.object({ kind: z.literal('unknown'), code }).strict(),
  z.object({ kind: z.literal('not_found') }).strict(),
  z.object({ kind: z.literal('failed_without_effect'), code, evidence }).strict(),
  z.object({ kind: z.literal('cancelled_before_effect'), evidence }).strict(),
])
const response = envelope.extend({ dir: z.literal('response') })
export const httpResponseSchema = z.discriminatedUnion('op', [
  response.extend({ op: z.literal('probe'), httpStatus: z.literal(200), supportsCancel: z.boolean() }),
  response.extend({ op: z.literal('execute'), httpStatus: z.union([z.literal(200), z.literal(202)]), operationKey, result }),
  response.extend({ op: z.literal('query'), httpStatus: z.union([z.literal(200), z.literal(202)]), operationKey, result }),
  response.extend({ op: z.literal('cancel'), httpStatus: z.union([z.literal(200), z.literal(202)]), operationKey, result }),
])
