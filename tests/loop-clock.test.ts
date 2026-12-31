import assert from 'node:assert/strict'
import test from 'node:test'
import { loopClock } from '../scripts/loop-clock.ts'
import { cid } from '../src/tokens.ts'

const proof = Uint8Array.of(1)
const prf = [cid(proof)]

test('Loop clock separates the invocation from the linked delegation', () => {
  const request = { exp: 30, prf }
  const grant = { nbf: 10, exp: 20 }
  const at = (now: number) => loopClock(request, grant, proof, now)
  assert.equal(at(9), 'proof_not_yet_valid')
  assert.equal(at(10), 'valid')
  assert.equal(at(20), 'valid')
  assert.equal(at(21), 'proof_expired')
  const permanent = { exp: null }
  assert.equal(loopClock(request, permanent, proof, 30), 'valid')
  assert.equal(loopClock(request, permanent, proof, 31), 'expired')
  assert.equal(loopClock({ exp: null, prf }, permanent, proof, 31), 'valid')
})

test('Loop clock rejects missing, extra and substituted proofs', () => {
  for (const links of [[], [...prf, ...prf], [cid(Uint8Array.of(2))]]) {
    assert.equal(
      loopClock({ exp: 20, prf: links }, { exp: 20 }, proof, 10),
      'proof_mismatch',
    )
  }
})
