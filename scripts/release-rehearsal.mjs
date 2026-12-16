/**
 * Offline decision aid. Input is stage evidence, never credentials.
 * This tool intentionally has no shell, network, database, or deployment commands.
 */
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const states = new Set(['not_started', 'passed', 'failed', 'unknown'])
const compatibility = new Set(['verified', 'incompatible', 'unverified'])
const stageNames = ['migration', 'api', 'worker', 'web', 'observability']
const digestPattern = /^sha256:[a-f0-9]{64}$/

export function decideRehearsal(facts) {
  if (!facts || typeof facts !== 'object' || Array.isArray(facts)
    || Object.keys(facts).some(k => !['oldDigests', 'newDigests', 'stages', 'oldAppWithNewSchema', 'businessSmoke'].includes(k))
    || ![facts.oldDigests, facts.newDigests].every(set => set && Object.keys(set).length === 3
      && ['api', 'worker', 'web'].every(name => typeof set[name] === 'string' && digestPattern.test(set[name])))
    || !facts.stages || Object.keys(facts.stages).length !== stageNames.length
    || !stageNames.every(k => states.has(facts.stages[k]))
    || !compatibility.has(facts.oldAppWithNewSchema)
    || !states.has(facts.businessSmoke)) {
    throw new Error('Invalid release evidence. Provide known stages, image digests and compatibility only.')
  }
  const s = facts.stages
  if (s.migration === 'unknown' || s.migration === 'failed') {
    return { decision: 'hold_verify_schema', reason: 'First verify what committed; a failed migration step does not prove that no DDL applied.' }
  }
  if (s.migration === 'not_started') {
    if (['api', 'worker', 'web'].some(stage => s[stage] !== 'not_started')) {
      return { decision: 'hold_verify_schema', reason: 'Evidence is inconsistent with the prescribed release order; confirm the observed stack first.' }
    }
    return { decision: 'hold_previous', reason: 'Keep the previous stack; no migration was run in this rehearsal.' }
  }
  const applicationPassed = ['api', 'worker', 'web'].every(stage => s[stage] === 'passed')
  if (applicationPassed && facts.businessSmoke === 'passed') {
    return s.observability === 'passed'
      ? { decision: 'ready_for_owner', reason: 'Application and business smoke verified; continue through normal human approval.' }
      : { decision: 'application_live_observability_incomplete', reason: 'Application already changed. Restore observability separately; do not claim rollback.' }
  }
  if (facts.oldAppWithNewSchema !== 'verified') {
    return { decision: 'hold_forward_fix', reason: 'Old images are not proven compatible with the migrated schema; do not attempt a database rollback.' }
  }
  return { decision: 'owner_verify_image_rollback', reason: 'An image-only rollback is eligible for an isolated rehearsal, not automatically performed.' }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) throw new Error()
    const result = decideRehearsal(JSON.parse(readFileSync(process.argv[2], 'utf8')))
    process.stdout.write(JSON.stringify(result) + '\n')
  } catch {
    process.stderr.write('Usage: node scripts/release-rehearsal.mjs <local evidence JSON>; no network or deploy actions.\n')
    process.exitCode = 1
  }
}
