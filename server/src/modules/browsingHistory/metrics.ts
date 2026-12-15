import { Counter, Gauge, Histogram } from 'prom-client'
import { registry } from '../../lib/metrics.js'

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
export const historyDelivery = new Histogram({
  name: 'monexus_history_delivery_seconds',
  help: 'From Redis enqueue to successful processing or generation/visibility discard',
  buckets: [0.25, 0.5, 1, 2, 5, 10, 30, 60, 300, 900],
  registers: [registry],
})
