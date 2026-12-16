import Redis from 'ioredis'
import { randomUUID } from 'node:crypto'

export const consumerGroup = 'history-writers-v1'
const batchSize = 16
const retryIdleMs = 60_000
export const maxEventAgeMs = 15 * 60_000
const verifyEveryMs = 5_000

type WireEntry = [id: string, fields: string[]]
type FileMode = 'appendfsync' | 'appendonly' | 'no-appendfsync-on-rewrite' | 'maxmemory-policy'
export type Admission = 'queued' | 'duplicate' | 'limited' | 'full'
export type TerminalReason = '' | 'invalid' | 'expired'

const admit = `
  local n = redis.call('INCR', KEYS[2])
  if n == 1 then redis.call('PEXPIRE', KEYS[2], 60000) end
  if n > 20 then return 'limited' end
  if redis.call('EXISTS', KEYS[3]) ~= 0 then return 'duplicate' end
  if redis.call('XLEN', KEYS[1]) >= tonumber(ARGV[1]) then return 'full' end
  local clock = redis.call('TIME')
  local at = math.floor(tonumber(clock[1]) * 1000 + tonumber(clock[2]) / 1000)
  redis.call('XADD', KEYS[1], '*', 'u', ARGV[2], 'p', ARGV[3], 'g', ARGV[4], 't', string.format('%.0f', at))
  -- Durable admission must succeed before dedup, not the other way around.
  -- If a full memory limit prevents this optional key, PG remains idempotent.
  redis.pcall('SET', KEYS[3], '1', 'PX', 60000)
  return 'queued'
`

const complete = `
  local total = 0
  for i=4,#ARGV do
    local pending = redis.call('XPENDING', KEYS[1], ARGV[1], ARGV[i], ARGV[i], 1)
    if #pending > 0 and pending[1][2] == ARGV[2] then
      if ARGV[3] ~= '' then
        -- Diagnostics deliberately exclude identifiers, source message ID and payload.
        redis.call('XADD', KEYS[2], 'MAXLEN', 200, '*', 'reason', ARGV[3])
      end
      if redis.call('XACK', KEYS[1], ARGV[1], ARGV[i]) == 1 then
        redis.call('XDEL', KEYS[1], ARGV[i])
        total = total + 1
      end
    end
  end
  return total
`

export class HistoryQueue {
  private validUntil = 0
  private connectionEpoch = 0
  private check: Promise<void> | undefined
  readonly stream: string
  readonly deadLetters: string
  private readonly client: Redis

  constructor(url: string, private readonly prefix: string, private readonly maxEntries: number) {
    this.stream = prefix + ':views-v1'
    this.deadLetters = prefix + ':dead-v1'
    this.client = new Redis(url, {
      connectTimeout: 550, commandTimeout: 350,
      maxRetriesPerRequest: 0, enableOfflineQueue: false, autoResendUnfulfilledCommands: false,
      retryStrategy: attempt => Math.min(100 * attempt, 2000),
    })
    const reset = () => { this.connectionEpoch++; this.validUntil = 0 }
    this.client.on('close', reset)
    this.client.on('ready', reset)
    // Queue failures are reported with bounded metrics, not Redis URL or payload.
    this.client.on('error', () => {})
  }

  async verify() {
    if (this.client.status !== 'ready') throw new Error('history queue is connecting')
    if (Date.now() < this.validUntil) return
    if (this.check) return this.check
    const epoch = this.connectionEpoch
    this.check = (async () => {
      const [pairs, persistence] = await Promise.all([
        this.client.config('GET', 'appendonly', 'appendfsync', 'no-appendfsync-on-rewrite', 'maxmemory-policy'),
        this.client.info('persistence'),
      ])
      if (!Array.isArray(pairs) || !pairs.every(value => typeof value === 'string')) throw new Error('unreadable history queue policy')
      const settings = new Map<FileMode, string>()
      for (let i = 0; i + 1 < pairs.length; i += 2) settings.set(pairs[i] as FileMode, pairs[i + 1])
      if (settings.get('appendonly') !== 'yes' ||
          settings.get('appendfsync') !== 'always' ||
          settings.get('no-appendfsync-on-rewrite') !== 'no' ||
          settings.get('maxmemory-policy') !== 'noeviction' ||
          !/^aof_enabled:1\r?$/m.test(persistence) ||
          !/^aof_last_write_status:ok\r?$/m.test(persistence) ||
          epoch !== this.connectionEpoch || this.client.status !== 'ready') throw new Error('unsafe history queue persistence')
      this.validUntil = Date.now() + verifyEveryMs
    })()
    try { await this.check } finally { this.check = undefined }
  }

  async enqueue(userId: number, productId: number, generation: bigint): Promise<Admission> {
    await this.verify()
    return await this.client.eval(admit, 3,
      this.stream, this.prefix + ':rate:' + userId,
      this.prefix + ':dedup:' + userId + ':' + generation + ':' + productId,
      String(this.maxEntries), String(userId), String(productId), generation.toString()) as Admission
  }

  async ensureGroup() {
    await this.verify()
    try {
      await this.client.xgroup('CREATE', this.stream, consumerGroup, '0', 'MKSTREAM')
    } catch (err) {
      if (!(err instanceof Error) || !err.message.startsWith('BUSYGROUP ')) throw err
    }
  }

  async next(consumer: string): Promise<WireEntry[]> {
    await this.verify()
    const response = await this.client.xreadgroup('GROUP', consumerGroup, consumer, 'COUNT', batchSize, 'STREAMS', this.stream, '>') as [string, WireEntry[]][] | null
    return response?.[0]?.[1] ?? []
  }

  async recover(consumer: string, cursor: string, idleMs = retryIdleMs) {
    await this.verify()
    const [next, entries] = await this.client.xautoclaim(this.stream, consumerGroup, consumer, idleMs, cursor, 'COUNT', batchSize) as [string, WireEntry[], string[]]
    return { next, entries }
  }

  async acknowledge(consumer: string, ids: string[], terminal: TerminalReason = '') {
    if (!ids.length) return 0
    await this.verify()
    return await this.client.eval(complete, 2, this.stream, this.deadLetters, consumerGroup, consumer, terminal, ...ids) as number
  }

  async removeIdleConsumers() {
    await this.verify()
    // Remove only truly idle identities with no pending entries. Lua atomically
    // checks the PEL before DELCONSUMER, which otherwise deletes assigned PELs.
    return this.client.eval(`
      local count = 0
      for _, row in ipairs(redis.call('XINFO','CONSUMERS',KEYS[1],ARGV[1])) do
        local name, pending, idle
        for i=1,#row,2 do
          if row[i]=='name' then name=row[i+1] end
          if row[i]=='pending' then pending=row[i+1] end
          if row[i]=='idle' then idle=row[i+1] end
        end
        if pending==0 and idle >= 3600000 then
          redis.call('XGROUP','DELCONSUMER',KEYS[1],ARGV[1],name)
          count=count+1
        end
      end
      return count
    `, 1, this.stream, consumerGroup)
  }

  async stats() {
    await this.verify()
    const [[seconds, micros], length, first] = await Promise.all([
      this.client.time(),
      this.client.xlen(this.stream),
      this.client.xrange(this.stream, '-', '+', 'COUNT', 1),
    ])
    const now = Number(seconds) * 1000 + Math.floor(Number(micros) / 1000)
    const oldest = first[0] ? Number(first[0][0].split('-')[0]) : now
    return { now, length, oldestMs: Math.max(0, now - oldest) }
  }

  disconnect() {
    this.client.disconnect()
  }
}

export function newConsumerId() {
  return randomUUID()
}
