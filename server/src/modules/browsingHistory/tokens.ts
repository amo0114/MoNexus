import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { config } from '../../config/index.js'
import { HttpError } from '../../lib/httpError.js'
import { historyId, maxShown } from './schema.js'

const contextLifetimeMs = 60 * 60 * 1000
const cursorLifetimeMs = 15 * 60 * 1000
const validGeneration = z.string().refine(value =>
  /^(?:0|[1-9][0-9]{0,18})$/.test(value) && BigInt(value) <= 9223372036854775807n,
)

function purposeKey(purpose: 'context:v1' | 'cursor:v1') {
  const root = config.browsingHistory.tokenKey
  if (!root) throw new Error('missing browsing history token key')
  return createHmac('sha256', Buffer.from(root, 'hex')).update('monexus:browsing-history:' + purpose).digest()
}

export function staleHistoryContext() {
  return new HttpError(409, 'HISTORY_CONTEXT_CHANGED', '浏览记录已更新，请刷新后重试')
}

function mac(userId: number, text: string) {
  return createHmac('sha256', purposeKey('context:v1')).update(userId + ':' + text).digest()
}

export function signContext(userId: number, generation: bigint) {
  const value = generation.toString() + '.' + (Date.now() + contextLifetimeMs)
  return value + '.' + mac(userId, value).toString('base64url')
}

// The client carries a previously issued context but cannot choose an epoch.
// It is not an auth credential nor proof that the detail was actually viewed.
export function verifyContext(userId: number, token: string): bigint {
  const parts = token.split('.')
  const [generation, expiresAt, signature] = parts
  if (parts.length !== 3 || !validGeneration.safeParse(generation).success ||
      !/^\d{13}$/.test(expiresAt) || Number(expiresAt) <= Date.now() ||
      !/^[\w-]{43}$/.test(signature)) throw staleHistoryContext()
  const supplied = Buffer.from(signature, 'base64url')
  const expected = mac(userId, generation + '.' + expiresAt)
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw staleHistoryContext()
  return BigInt(generation)
}

const pageCursor = z.object({
  g: validGeneration, t: z.number().int().min(0).max(8_640_000_000_000_000),
  p: historyId, n: z.number().int().min(1).max(maxShown - 1), e: z.number().int(),
})
type CursorPayload = z.infer<typeof pageCursor>
export type PageCursor = Pick<CursorPayload, 't' | 'p' | 'n'> & { generation: bigint }

export function signCursor(userId: number, cursor: PageCursor): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', purposeKey('cursor:v1'), iv)
  cipher.setAAD(Buffer.from('history:v1:' + userId))
  const payload: CursorPayload = {
    g: cursor.generation.toString(), t: cursor.t, p: cursor.p, n: cursor.n, e: Date.now() + cursorLifetimeMs,
  }
  const compressed = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), compressed]).toString('base64url')
}

export function readCursor(userId: number, token: string): PageCursor {
  try {
    const binary = Buffer.from(token, 'base64url')
    if (binary.length <= 28 || binary.toString('base64url') !== token) throw new Error('invalid cursor')
    const decipher = createDecipheriv('aes-256-gcm', purposeKey('cursor:v1'), binary.subarray(0, 12))
    decipher.setAAD(Buffer.from('history:v1:' + userId))
    decipher.setAuthTag(binary.subarray(12, 28))
    const plaintext = Buffer.concat([decipher.update(binary.subarray(28)), decipher.final()])
    const { g, t, p, n, e } = pageCursor.parse(JSON.parse(plaintext.toString()))
    if (e <= Date.now()) throw new Error('expired cursor')
    return { generation: BigInt(g), t, p, n }
  } catch {
    throw new HttpError(400, 'VALIDATION_ERROR', '浏览记录分页已失效，请重新加载')
  }
}
