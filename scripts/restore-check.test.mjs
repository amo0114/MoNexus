import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

test('refuses a supplied target before inspecting the backup and never prints it', () => {
  for (const override of [
    { RESTORE_TARGET_URL: 'untrusted-rehearsal-target.example/fiction' },
    { ALLOW_PRODUCTION_RESTORE: 'true' },
    { PSQL_COMMAND: 'unexpected-external-command' },
  ]) {
    const result = spawnSync('bash', ['scripts/restore-check.sh'], { env: { PATH: process.env.PATH, ...override }, encoding: 'utf8' })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /Existing connection targets and restore overrides are no longer accepted/)
    for (const value of Object.values(override)) assert.ok(!result.stderr.includes(value))
  }
})
test('requires a real local archive and describes the isolated target', () => {
  const help = spawnSync('bash', ['scripts/restore-check.sh', '--help'], { encoding: 'utf8' })
  assert.equal(help.status, 0)
  assert.match(help.stdout, /networking disabled/)
  const missing = spawnSync('bash', ['scripts/restore-check.sh'], { env: { PATH: process.env.PATH }, encoding: 'utf8' })
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /BACKUP must be an existing/)
})
