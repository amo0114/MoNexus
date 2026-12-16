import assert from 'node:assert/strict'
import { test } from 'node:test'
import { historyMaintenancePlan } from './history-maintenance-plan.mjs'

const pause = { intent: 'pause', nodeModes: ['read-only', 'read-only'], oldNamespace: 'isolated:v1', oldQueueUnread: 0, oldQueuePending: 0 }
const restore = {
  ...pause, intent: 'resume-after-restore', replacementNamespace: 'isolated:v2', replacementObservedUnused: true,
}
test('read-only pause distinguishes empty queue, pending delivery, mixed nodes, and off', () => {
  assert.equal(historyMaintenancePlan(pause).decision, 'drained-read-only')
  assert.equal(historyMaintenancePlan({ ...pause, oldQueuePending: 1 }).decision, 'drain-pending')
  assert.equal(historyMaintenancePlan({ ...pause, oldQueueUnread: 1 }).decision, 'drain-pending')
  assert.equal(historyMaintenancePlan({ ...pause, nodeModes: ['read-only', 'queued'] }).decision, 'mixed_node_modes')
  assert.equal(historyMaintenancePlan({ ...pause, nodeModes: ['off'] }).decision, 'off-is-not-drain')
})
test('restore needs a known unused new namespace and explicit isolated end-to-end observations', () => {
  assert.equal(historyMaintenancePlan({ ...restore, intent: 'restore-rehearsal' }).decision, 'safe-to-plan-isolated-rehearsal')
  assert.equal(historyMaintenancePlan({ ...restore, replacementNamespace: pause.oldNamespace }).ready, false)
  assert.equal(historyMaintenancePlan({ ...restore, replacementObservedUnused: false }).ready, false)
  assert.equal(historyMaintenancePlan(restore).ready, false)
  assert.equal(historyMaintenancePlan({
    ...restore, isolatedNoReplayVerified: true, isolatedNewEventVerified: true, unsettledOldQueueDispositionReviewed: true,
  }).decision, 'ready-for-human-review-not-execution')
})
test('nothing treats retirement or an invalid pending count as safe deletion authorization', () => {
  assert.equal(historyMaintenancePlan({ ...pause, intent: 'retire' }).decision, 'retention-owner-required')
  assert.equal(historyMaintenancePlan({ ...pause, oldQueuePending: null }).decision, 'invalid_input')
})
