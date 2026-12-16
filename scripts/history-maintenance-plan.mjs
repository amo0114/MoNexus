import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

const modes = new Set(['off', 'read-only', 'queued'])
const decisions = new Set(['pause', 'restore-rehearsal', 'resume-after-restore', 'retire'])
const label = /^[a-z0-9][a-z0-9:_-]{2,63}$/
const queuesDrained = (input) => input.oldQueueUnread === 0 && input.oldQueuePending === 0
const validCount = (value) => Number.isSafeInteger(value) && value >= 0

/**
 * Offline precondition checker. Inputs describe a scenario, not live software
 * state or approval. Never connects to PostgreSQL, Redis or orchestrators.
 */
export function historyMaintenancePlan(input) {
  if (!input || typeof input !== 'object' || !decisions.has(input.intent) ||
      !Array.isArray(input.nodeModes) || !input.nodeModes.length ||
      !input.nodeModes.every((mode) => modes.has(mode)) ||
      !label.test(input.oldNamespace ?? '') || !validCount(input.oldQueueUnread) ||
      !validCount(input.oldQueuePending)) {
    return { ready: false, decision: 'invalid_input', actions: [] }
  }
  if (new Set(input.nodeModes).size !== 1) {
    return { ready: false, decision: 'mixed_node_modes', actions: ['verify-all-api-worker-modes'] }
  }
  const mode = input.nodeModes[0]
  if (input.intent === 'pause') {
    if (mode === 'queued') return { ready: false, decision: 'stop-new-writes-first', actions: ['stage-read-only-all-nodes'] }
    if (mode === 'off') return { ready: false, decision: 'off-is-not-drain', actions: ['keep-data', 'review-isolated-read-only-drain'] }
    return queuesDrained(input)
      ? { ready: true, decision: 'drained-read-only', actions: ['keep-history-readable-and-expiring'] }
      : { ready: false, decision: 'drain-pending', actions: ['keep-worker-and-existing-namespace', 'observe-unread-and-pending'] }
  }
  if (input.intent === 'retire') {
    // Even empty Streams say nothing about disk AOF, PG data or backups.
    return { ready: false, decision: 'retention-owner-required', actions: ['keep-data', 'approve-backup-aof-and-database-retention-separately'] }
  }
  if (mode === 'queued') {
    return { ready: false, decision: 'stop-new-writes-first', actions: ['stage-read-only-all-nodes'] }
  }
  if (!label.test(input.replacementNamespace ?? '') || input.replacementNamespace === input.oldNamespace ||
      input.replacementObservedUnused !== true) {
    return { ready: false, decision: 'fresh-unbound-namespace-required', actions: ['never-replay-old-stream-against-restored-postgres'] }
  }
  if (input.intent === 'restore-rehearsal') {
    return { ready: true, decision: 'safe-to-plan-isolated-rehearsal', actions: ['preserve-old-stream-without-replay', 'rehearse-delete-generation-and-new-event'] }
  }
  if (input.isolatedNoReplayVerified !== true || input.isolatedNewEventVerified !== true ||
      input.unsettledOldQueueDispositionReviewed !== true) {
    return { ready: false, decision: 'missing-isolated-evidence-or-old-queue-review', actions: ['preserve-old-stream-without-replay'] }
  }
  return { ready: true, decision: 'ready-for-human-review-not-execution', actions: ['record-restore-evidence', 'request-separate-enable-approval'] }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Deliberately require an explicit local report; no env, subprocess, URL or live command.
  try {
    if (process.argv.length !== 3 || !process.argv[2].endsWith('.json')) throw new Error('Missing local JSON fixture')
    const plan = historyMaintenancePlan(JSON.parse(await readFile(process.argv[2], 'utf8')))
    console.log(JSON.stringify(plan))
    process.exitCode = plan.ready ? 0 : 1
  } catch {
    console.error('Expected one local JSON fixture; see docs/operations/history-maintenance-review.md.')
    process.exitCode = 2
  }
}
