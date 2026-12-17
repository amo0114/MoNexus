import assert from 'node:assert/strict'
import test from 'node:test'
import { decideRehearsal } from './release-rehearsal.mjs'

const digests = s => ({ api: 'sha256:' + s.repeat(64), worker: 'sha256:' + s.repeat(64), web: 'sha256:' + s.repeat(64) })
const evidence = (changes, compatibility = 'verified', businessSmoke = 'not_started') => ({
  oldDigests: digests('0'), newDigests: digests('1'), oldAppWithNewSchema: compatibility, businessSmoke,
  stages: { migration: 'passed', api: 'passed', worker: 'passed', web: 'passed', observability: 'passed', ...changes },
})

test('classifies migration before attempting image-only recovery', () => {
  assert.equal(decideRehearsal(evidence({ migration: 'not_started', api: 'not_started', worker: 'not_started', web: 'not_started' })).decision, 'hold_previous')
  assert.equal(decideRehearsal(evidence({ migration: 'not_started' })).decision, 'hold_verify_schema')
  assert.equal(decideRehearsal(evidence({ migration: 'failed' })).decision, 'hold_verify_schema')
  assert.equal(decideRehearsal(evidence({ migration: 'unknown' })).decision, 'hold_verify_schema')
})

test('distinguishes a compatible image fallback from schema requiring a forward fix', () => {
  assert.equal(decideRehearsal(evidence({ web: 'failed' })).decision, 'owner_verify_image_rollback')
  assert.equal(decideRehearsal(evidence({ web: 'failed' }, 'incompatible')).decision, 'hold_forward_fix')
  assert.equal(decideRehearsal(evidence({ worker: 'failed' }, 'unverified')).decision, 'hold_forward_fix')
})

test('separates app rollout, observability, business smoke and human approval', () => {
  assert.equal(decideRehearsal(evidence({ observability: 'failed' }, 'verified', 'passed')).decision, 'application_live_observability_incomplete')
  assert.equal(decideRehearsal(evidence({}, 'verified', 'passed')).decision, 'ready_for_owner')
  assert.equal(decideRehearsal(evidence({}, 'verified', 'unknown')).decision, 'owner_verify_image_rollback')
  assert.throws(() => decideRehearsal({ ...evidence({}), command: 'irrelevant' }), /Invalid release evidence/)
})
