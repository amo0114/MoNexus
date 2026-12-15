import { Counter, Gauge, Histogram } from 'prom-client'
import { registry } from '../../lib/metrics.js'

export const HISTORY_ENQUEUE_OUTCOMES = [
  'queued',
  'duplicate',
  'limited',
  'full',
  'unavailable',
] as const

export const HISTORY_CONSUME_OUTCOMES = [
  'ack',
  'rows_written',
  'discarded',
  'reclaimed',
  'retry',
  'invalid',
  'expired',
  'queue_unavailable',
  'retention_deleted',
] as const

export const historyEnqueue = new Counter({
  name: 'monexus_history_enqueue_total',
  help: 'Account browsing history enqueue outcomes (no user or product labels)',
  labelNames: ['outcome'] as const,
  registers: [registry],
})
export const historyConsume = new Counter({
  name: 'monexus_history_consume_total',
  help: 'Browsing history worker outcomes (no user or product labels)',
  labelNames: ['outcome'] as const,
  registers: [registry],
})
export const historyQueueEntries = new Gauge({
  name: 'monexus_history_queue_entries',
  help: 'Entries retained in the dedicated browsing history stream, as seen by a worker',
  registers: [registry],
})
export const historyQueueOldestSeconds = new Gauge({
  name: 'monexus_history_queue_oldest_seconds',
  help: 'Age of the oldest outstanding browsing history stream entry',
  registers: [registry],
})
export const historyWorkerLastSuccessTimestamp = new Gauge({
  name: 'monexus_history_worker_last_success_timestamp_seconds',
  help: 'Unix timestamp of the last healthy browsing history consumer loop probe',
  registers: [registry],
})
export const historyDelivery = new Histogram({
  name: 'monexus_history_delivery_seconds',
  help: 'From Redis enqueue to successful processing or generation/visibility discard',
  buckets: [0.25, 0.5, 1, 2, 5, 10, 30, 60, 300, 900],
  registers: [registry],
})

/**
 * Pre-initialize every bounded alert counter series at 0 before listening so
 * Prometheus increase() observes the very first invalid/expired/degraded event.
 */
export function initHistoryMetrics(): number {
  let initialized = 0
  for (const outcome of HISTORY_ENQUEUE_OUTCOMES) {
    historyEnqueue.inc({ outcome }, 0)
    initialized += 1
  }
  for (const outcome of HISTORY_CONSUME_OUTCOMES) {
    historyConsume.inc({ outcome }, 0)
    initialized += 1
  }
  return initialized
}
