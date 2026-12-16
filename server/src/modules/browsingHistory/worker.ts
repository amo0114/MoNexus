import { setTimeout as sleep } from 'node:timers/promises'
import { config } from '../../config/index.js'
import { defineLeasedCron } from '../../lib/leasedCron.js'
import {
  historyConsume,
  historyDelivery,
  historyQueueEntries,
  historyQueueOldestSeconds,
  historyWorkerLastSuccessTimestamp,
} from './metrics.js'
import { persistActorBatch, purgeExpiredHistory } from './persistence.js'
import { HistoryQueue, maxEventAgeMs, newConsumerId } from './queue.js'
import { historyId, type ViewEvent } from './schema.js'

let queue: HistoryQueue | null = null
export function getHistoryQueue() {
  const { queueUrl, queuePrefix, queueMaxEntries, mode } = config.browsingHistory
  if (!queueUrl || mode === 'off') return null
  queue ??= new HistoryQueue(queueUrl, queuePrefix, queueMaxEntries)
  return queue
}

function decode(fields: string[]): ViewEvent | null {
  if (fields.length !== 8) return null
  const pairs = new Map<string, string>()
  for (let i = 0; i < fields.length; i += 2) pairs.set(fields[i], fields[i + 1])
  const userId = Number(pairs.get('u'))
  const productId = Number(pairs.get('p'))
  const generation = pairs.get('g')
  const viewedAt = Number(pairs.get('t'))
  if (!historyId.safeParse(userId).success || !historyId.safeParse(productId).success ||
      generation === undefined || !/^(?:0|[1-9]\d{0,18})$/.test(generation) ||
      BigInt(generation) > 9223372036854775807n || !Number.isSafeInteger(viewedAt) || viewedAt <= 0 ||
      viewedAt > 8_640_000_000_000_000) return null
  return { userId, productId, generation: BigInt(generation), viewedAt: new Date(viewedAt) }
}

type Message = [id: string, fields: string[]]

export async function processHistoryMessages(
  instance: Pick<HistoryQueue, 'acknowledge'>,
  consumer: string,
  messages: Message[],
  now: number,
  signal?: AbortSignal,
  persistBatch: typeof persistActorBatch = persistActorBatch,
) {
  const byUser = new Map<number, { ids: string[]; events: ViewEvent[] }>()
  for (const [id, fields] of messages) {
    if (signal?.aborted) return
    const event = decode(fields)
    if (!event || now - Number(id.split('-')[0]) > maxEventAgeMs) {
      const reason = event ? 'expired' : 'invalid'
      if (await instance.acknowledge(consumer, [id], reason)) historyConsume.inc({ outcome: reason })
      continue
    }
    const group = byUser.get(event.userId) ?? { ids: [], events: [] }
    group.ids.push(id)
    group.events.push(event)
    byUser.set(event.userId, group)
  }
  for (const [userId, { ids, events }] of byUser) {
    // Stop before starting new actor transactions during shutdown; unclaimed
    // entries remain in PEL for another replica to reclaim idempotently.
    if (signal?.aborted) break
    try {
      const result = await persistBatch(userId, events)
      // If this command fails (or the queue disconnected during shutdown), the
      // committed SQL replays idempotently when the pending lease is reclaimed.
      // Never acknowledge before DB commit.
      const acked = await instance.acknowledge(consumer, ids)
      if (acked) {
        historyConsume.inc({ outcome: 'ack' }, acked)
        historyConsume.inc({ outcome: 'rows_written' }, result.written)
        historyConsume.inc({ outcome: 'discarded' }, result.discarded)
        for (const event of events) historyDelivery.observe(Math.max(0, now - event.viewedAt.getTime()) / 1000)
      }
    } catch {
      if (signal?.aborted) break
      historyConsume.inc({ outcome: 'retry' }, ids.length)
    }
  }
}

const expiry = defineLeasedCron({
  name: 'browsing-history-retention',
  intervalMs: 60_000,
  async run() {
    const rows = await purgeExpiredHistory()
    historyConsume.inc({ outcome: 'retention_deleted' }, rows)
  },
})
let stopSignal: AbortController | null = null
let running: Promise<void> | null = null

async function consume(instance: HistoryQueue, signal: AbortSignal) {
  const consumer = newConsumerId()
  let initialized = false
  let nextProbe = 0
  let nextConsumerCleanup = 0
  let nextRecovery = 0
  let recoverCursor = '0-0'
  let clockOffset = 0
  while (!signal.aborted) {
    let idle = 500
    try {
      if (!initialized) {
        await instance.ensureGroup()
        initialized = true
      }
      const now = Date.now()
      if (now >= nextProbe) {
        const observed = await instance.stats()
        clockOffset = observed.now - now
        historyQueueEntries.set(observed.length)
        historyQueueOldestSeconds.set(observed.oldestMs / 1000)
        historyWorkerLastSuccessTimestamp.set(Math.floor(Date.now() / 1000))
        nextProbe = now + 5000
      }
      if (signal.aborted) break
      if (now >= nextConsumerCleanup) {
        await instance.removeIdleConsumers()
        nextConsumerCleanup = now + 60_000
      }
      if (signal.aborted) break
      if (now >= nextRecovery) {
        const reclaimed = await instance.recover(consumer, recoverCursor)
        recoverCursor = reclaimed.next
        nextRecovery = now + (recoverCursor === '0-0' ? 5000 : 500)
        if (reclaimed.entries.length) {
          historyConsume.inc({ outcome: 'reclaimed' }, reclaimed.entries.length)
          await processHistoryMessages(instance, consumer, reclaimed.entries, now + clockOffset, signal)
        }
      }
      if (signal.aborted) break
      const fresh = await instance.next(consumer)
      if (fresh.length) {
        await processHistoryMessages(instance, consumer, fresh, Date.now() + clockOffset, signal)
        // Yield to request processing / other workers, including on backlog.
        idle = 25
      }
    } catch {
      if (signal.aborted) break
      initialized = false
      nextRecovery = 0
      recoverCursor = '0-0'
      historyConsume.inc({ outcome: 'queue_unavailable' })
      idle = 1500
    }
    await sleep(idle, undefined, { signal, ref: false }).catch(() => {})
  }
}

export function startHistoryWorker() {
  if (running || config.browsingHistory.mode === 'off') return
  expiry.start()
  const instance = getHistoryQueue()
  if (!instance) return
  stopSignal = new AbortController()
  running = consume(instance, stopSignal.signal)
}

export async function stopHistoryWorker() {
  expiry.stop()
  stopSignal?.abort()
  const handle = running
  // Never wait for an entire busy batch on SIGTERM. Disconnecting intentionally
  // leaves unconfirmed work in the group; a different process reclaims it.
  const finished = handle?.then(() => true)
  if (finished && !await Promise.race([finished, sleep(2400, false, { ref: false })])) queue?.disconnect()
  await handle
  running = null
  stopSignal = null
  queue?.disconnect()
  queue = null
}
