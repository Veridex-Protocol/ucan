import assert from 'node:assert/strict'
import test from 'node:test'
import { createPublicKey } from 'node:crypto'

import { flow, authenticator, ethereum } from './signing.ts'
import { testKey } from './fixture.ts'
import {
  receiptTag,
  readDecision,
  readStatement,
  signStatement,
  taskId,
} from '../src/receipt.ts'
import { decisionService } from '../src/decide.ts'
import { cid, did, seal } from '../src/tokens.ts'

for (const owner of [ethereum(7), authenticator(7)]) {
  test(
    owner.key.kind +
      ' | signed hold, identical retry, refused overspend and revocation',
    async (t) => {
      const f = await flow(owner)
      const s = decisionService(':memory:', f.binding)
      t.after(() => s.close())
      const verify = (b: Uint8Array, request: Uint8Array) =>
        readDecision(
          b,
          createPublicKey(f.binding.service),
          f.agent.key,
          request,
          f.binding.clock(),
        )
      const first = s.decide(f.input)
      assert(first.evidence)
      const ok = verify(first.receipt, f.input.request)
      assert('ok' in ok && ok.ok.hold.equals(cid(first.evidence)))
      const retry = s.decide(f.input)
      assert.equal(retry.status, 'replay')
      assert.deepEqual(verify(retry.receipt, f.input.request), ok)
      for (const [n, reason] of [
        [13, 'budget'],
        [14, 'revoked'],
      ] as const) {
        if (n === 14) s.revoke(f.input.proof)
        const { token: request } = await f.agent.sign(
          f.invoke(f.input.proof, n),
        )
        const denied = s.decide({ ...f.input, request })
        const out = verify(denied.receipt, request)
        assert('error' in out && out.error.reason === reason)
        assert.equal(denied.evidence, undefined)
        assert.throws(() => verify(denied.receipt, f.input.request))
      }
      const bad = f.input.request.slice()
      bad[4] ^= 1
      assert.throws(() => s.decide({ ...f.input, request: bad }))
    },
  )
}
test('two valid invocations share one task but cannot swap payment evidence', async (t) => {
  const f = await flow()
  const s = decisionService(':memory:', f.binding)
  t.after(() => s.close())
  const { receipt } = s.decide(f.input)
  const key = createPublicKey(f.binding.service)
  const other = { ...f.request, exp: f.request.exp - 1 }
  const { token } = await f.agent.sign(other)
  assert(!cid(token).equals(cid(f.input.request)))
  assert(taskId(other).equals(taskId(f.request)))
  readStatement(receipt, key, taskId(other), f.binding.clock())
  assert.throws(
    () => readDecision(receipt, key, f.agent.key, token, f.binding.clock()),
    /binding/,
  )
})
const signer = testKey(3),
  key = createPublicKey(signer)
const { request } = await flow()
const ran = taskId(request)
const receipt = signStatement(signer, {
  ran,
  out: { error: { reason: 'unavailable' } },
  iat: 10,
  exp: 20,
})
const payload = readStatement(receipt, key, ran, 10)
test('finite assertion uses inclusive issue and exclusive expiry', () => {
  for (const at of [10, 19]) readStatement(receipt, key, ran, at)
  for (const at of [9, 20, 21, NaN])
    assert.throws(() => readStatement(receipt, key, ran, at))
  assert.throws(() =>
    readStatement(receipt, createPublicKey(testKey(4)), ran, 10),
  )
})
for (const [name, patch] of Object.entries({
  audience: { aud: did(key) },
  subject: { sub: did(testKey(4)) },
  issuer: { iss: did(testKey(4)) },
  proofs: { prf: [ran] },
  oldCommand: { cmd: '/ucan/assert' },
  nonce: { nonce: new Uint8Array(0) },
  missingResult: { args: { ran, out: {} } },
  bothResults: { args: { ran, out: { ok: null, error: null } } },
  wrongTask: { args: { ran: cid(receipt), out: { ok: null } } },
  badExpiry: { exp: 9 },
  noIssuedTime: { iat: null },
  metadataOutsideProfile: { meta: {} },
})) {
  test('reject signed statement outside the profile: ' + name, () => {
    const bytes = seal(signer, receiptTag, { ...payload, ...patch })
    assert.throws(() => readStatement(bytes, key, ran, 10))
  })
}
