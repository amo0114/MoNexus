import { z } from 'zod'
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import type { RemoteObservation } from '../../../extension-contracts/fulfillment.js'
import { canonicalDeliveryText, validateDeliveryValues, type DeliveryField } from '../../../lib/deliveryFields.js'
import { callWebhookBytes, classifyWebhookFailure, type WebhookBytesResult } from '../../../lib/outboundWebhook.js'
import { HTTP_PROTOCOL, httpRequestSchema, httpResponseSchema, type HttpFulfillmentRequest, type HttpFulfillmentSettings } from './schema.js'

const REQUEST_MAX_BYTES = 32 * 1024
const SIGNATURE = /^t=(0|[1-9][0-9]{0,15}),v1=([0-9a-f]{64})$/
const JSON_TYPE = /^application\/json(?:[ \t]*;[ \t]*charset[ \t]*=[ \t]*(?:utf-8|"utf-8"))?$/i

function mac(secret: string, raw: Buffer, timestamp: string) {
  return createHmac('sha256', secret).update(timestamp + '.', 'ascii').update(raw).digest()
}

export function signHttpFulfillment(secret: string, raw: Buffer, timestamp: number): string {
  return `t=${timestamp},v1=${mac(secret, raw, String(timestamp)).toString('hex')}`
}

export function verifyHttpFulfillment(secret: string, raw: Buffer, header: string, now: number): boolean {
  const match = SIGNATURE.exec(header)
  if (!match || Math.abs(now - Number(match[1])) > 300) return false
  return timingSafeEqual(mac(secret, raw, match[1]), Buffer.from(match[2], 'hex'))
}

/** Parse once, then check decoded string tokens for NUL and per-object duplicate keys. */
export function parseStrictHttpJson(raw: Buffer): unknown {
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw)
  const value: unknown = JSON.parse(text)
  const containers: Array<Set<string> | null> = []
  const objectSeparator = /\s*:/y
  const tokens = /"(?:[^"\\]|\\[\s\S])*"|[{}\[\]]/g
  for (const match of text.matchAll(tokens)) {
    const token = match[0]
    if (token === '{') containers.push(new Set())
    else if (token === '[') containers.push(null)
    else if (token === '}' || token === ']') containers.pop()
    else {
      const decoded: string = JSON.parse(token)
      if (/[\u0000\uD800-\uDFFF]/u.test(decoded)) throw new SyntaxError('Invalid JSON string')
      const keys = containers.at(-1)
      objectSeparator.lastIndex = match.index! + token.length
      if (keys && objectSeparator.test(text)) {
        if (keys.has(decoded)) throw new SyntaxError('Duplicate JSON key')
        keys.add(decoded)
      }
    }
  }
  return value
}

type Exchange = { providerId: string; settings: HttpFulfillmentSettings; secret: string }
type JobRequest =
  | { op: 'execute'; operationKey: string; sku: string; input: Record<string, unknown>; deliveryKeys: string[] }
  | { op: 'query' | 'cancel'; operationKey: string }
type Request = JobRequest | { op: 'probe' }

class ProtocolFailure extends Error {
  constructor(readonly code: string) { super(code) }
}

async function exchange(target: Exchange, extra: Request) {
  const { providerId, settings, secret } = target
  const message = httpRequestSchema.safeParse({
    protocol: HTTP_PROTOCOL, dir: 'request', providerId, aud: settings.baseUrl,
    keyId: settings.keyId, requestId: randomUUID(), ...extra,
  })
  if (!message.success) throw new ProtocolFailure('INVALID_REQUEST')
  const raw = Buffer.from(JSON.stringify(message.data))
  if (raw.length > REQUEST_MAX_BYTES) throw new ProtocolFailure('INVALID_REQUEST')
  const signature = signHttpFulfillment(secret, raw, Math.floor(Date.now() / 1000))
  const reply = await callWebhookBytes(settings.baseUrl + '/v1/' + extra.op, raw, signature, { strictResponseHeaders: true })
  return verifyReply(secret, message.data, reply, Math.floor(Date.now() / 1000))
}

const statusCodes = new Map([
  [401, 'REMOTE_AUTH'], [403, 'REMOTE_AUTH'], [404, 'REMOTE_404'],
  [409, 'REMOTE_CONFLICT'], [429, 'RATE_LIMITED'],
])

function unexpectedStatus(status: number) {
  return statusCodes.get(status)
    ?? (status >= 300 && status < 400 ? 'REDIRECT'
      : status >= 400 && status < 500 ? 'REMOTE_4XX'
      : status >= 500 && status < 600 ? 'REMOTE_5XX'
      : 'UNEXPECTED_STATUS')
}

const replyAssociation = z.object({
  httpStatus: z.number().int(),
  op: z.string(),
  providerId: z.string(),
  aud: z.string(),
  keyId: z.string(),
  requestId: z.string(),
  operationKey: z.string().optional(),
})

function verifyReply(secret: string, request: HttpFulfillmentRequest, reply: WebhookBytesResult, now: number) {
  if (reply.status !== 200 && (reply.status !== 202 || request.op === 'probe')) {
    throw new ProtocolFailure(unexpectedStatus(reply.status))
  }
  if (!JSON_TYPE.test(reply.contentType ?? '')) throw new ProtocolFailure('INVALID_RESPONSE')
  if (!verifyHttpFulfillment(secret, reply.body, reply.signature ?? '', now)) {
    throw new ProtocolFailure('INVALID_SIGNATURE')
  }
  const body = parseStrictHttpJson(reply.body)
  const association = replyAssociation.safeParse(body)
  if (!association.success) throw new ProtocolFailure('INVALID_RESPONSE')
  const response = association.data
  if (response.httpStatus !== reply.status || response.op !== request.op
    || response.providerId !== request.providerId || response.aud !== request.aud
    || response.keyId !== request.keyId || response.requestId !== request.requestId
    || (request.op !== 'probe' && response.operationKey !== undefined && response.operationKey !== request.operationKey)) {
    throw new ProtocolFailure('RESPONSE_MISMATCH')
  }

  const parsed = httpResponseSchema.safeParse(body)
  if (!parsed.success) throw new ProtocolFailure('INVALID_RESPONSE')
  if (parsed.data.op !== 'probe' && ((reply.status === 202 && parsed.data.result.kind !== 'processing')
    || (parsed.data.result.kind === 'not_found' && request.op !== 'query'))) {
    throw new ProtocolFailure('INVALID_RESPONSE')
  }
  return parsed.data
}

/** Only local diagnostic codes are returned to the administrative probe. */
export async function probeHttpFulfillment(target: Exchange): Promise<string | null> {
  try {
    const reply = await exchange(target, { op: 'probe' })
    return reply.op === 'probe' && reply.supportsCancel === target.settings.supportsCancel ? null : 'INVALID_RESPONSE'
  } catch (err) {
    return failureCode(err)
  }
}

const transportCodes: Record<string, string> = {
  timeout: 'REMOTE_TIMEOUT', dns_error: 'DNS_FAILED', dns_blocked: 'TARGET_BLOCKED', url_invalid: 'TARGET_BLOCKED',
  tls_error: 'TLS_FAILED', connect_error: 'CONNECTION_FAILED', body_too_large: 'INVALID_RESPONSE',
  truncated_response: 'INVALID_RESPONSE', duplicate_response_header: 'INVALID_RESPONSE',
  duplicate_signature_header: 'INVALID_SIGNATURE',
}

function failureCode(err: unknown) {
  if (err instanceof ProtocolFailure) return err.code
  if (err instanceof SyntaxError || err instanceof TypeError) return 'INVALID_RESPONSE'
  return transportCodes[classifyWebhookFailure(err)] ?? 'REMOTE_IO_FAILED'
}

export async function observeHttpFulfillment(target: Exchange, request: JobRequest, fields: DeliveryField[]): Promise<RemoteObservation> {
  try {
    const reply = await exchange(target, request)
    if (reply.op === 'probe') throw new ProtocolFailure('INVALID_RESPONSE')
    const result = reply.result
    if (result.kind !== 'succeeded') return result

    const delivery = result.delivery
    if ('content' in delivery) {
      if (fields.length || !delivery.content.trim()) throw new ProtocolFailure('INVALID_RESPONSE')
      return { ...result, delivery }
    }

    const raw = delivery.structuredContent.values
    if (!fields.length || Object.keys(raw).length !== fields.length || fields.some(field => !Object.hasOwn(raw, field.key))) {
      throw new ProtocolFailure('INVALID_RESPONSE')
    }
    let values
    try { values = validateDeliveryValues(fields, raw) } catch {
      throw new ProtocolFailure('INVALID_RESPONSE')
    }
    const content = canonicalDeliveryText(fields, values)
    if (content.length > 5000) throw new ProtocolFailure('INVALID_RESPONSE')
    return { ...result, delivery: { content, structuredContent: { fields, values } } }
  } catch (err) {
    return { kind: 'unknown', code: failureCode(err) }
  }
}
