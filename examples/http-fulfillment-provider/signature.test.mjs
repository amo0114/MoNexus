import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { sign, verify } from './signature.mjs'

const { secret, timestamp, vectors } = JSON.parse(readFileSync(new URL('./golden-vectors.json', import.meta.url)))
for (const vector of vectors) {
  test(vector.name, () => {
    const raw = Buffer.from(vector.raw)
    assert.equal(sign(secret, raw, timestamp), vector.signature)
    assert.equal(verify(secret, raw, vector.signature, timestamp), true)
    assert.equal(verify(secret, Buffer.concat([raw, Buffer.from(' ')]), vector.signature, timestamp), false)
    assert.equal(verify(secret, raw, vector.signature, timestamp - 301), false)
    assert.equal(JSON.parse(raw).aud === vector.expectedAud, vector.audAccepted)
  })
}
