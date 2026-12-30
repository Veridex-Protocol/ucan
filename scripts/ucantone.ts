// Exchange original envelopes with the pinned Go implementation.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createPublicKey } from 'node:crypto'
import { decode, encode } from '@ipld/dag-cbor'
import { verifyExecution } from '../src/execution.ts'
import { cid, did, id } from '../src/tokens.ts'
import { readStatement, signStatement, receiptTag } from '../src/receipt.ts'
import { testKey } from '../tests/fixture.ts'

const file = (name: string) => readFileSync('fixtures/flows/' + name)
const pins = JSON.parse(file('pins.json').toString())
const cases: { ID: string; Wire: string; Issuer: string; Task: string }[] = []
const expected: { status: string; ok: string | null; error: string | null }[] =
  []
const base64 = (b: Uint8Array) => Buffer.from(b).toString('base64')
function add(
  ID: string,
  bytes: Uint8Array,
  Issuer: string,
  Task: string,
  status: string,
  ok?: unknown,
  error?: unknown,
) {
  cases.push({ ID, Wire: base64(bytes), Issuer, Task })
  expected.push({
    status,
    ok: ok === undefined ? null : base64(encode(ok)),
    error: error === undefined ? null : base64(encode(error)),
  })
}
for (const method of ['evm', 'passkey']) {
  const bytes = file(method + '.cbor')
  const { pin, invocation } = pins[method]
  const { auth, task, observation, receiptId } = await verifyExecution(
    bytes,
    pin,
    invocation,
  )
  const { receipt } = decode(bytes) as { receipt: Uint8Array }
  assert.equal(id(receipt), receiptId)
  add(method, receipt, auth.root.executor, task, 'verified', {
    invocation: cid(auth.request),
    delegation: cid(auth.proof),
    hold: cid(auth.hold),
    observation: cid(encode(observation)),
    result: 'stored-and-retrieved',
    settlement: observation.settlement,
  })
}
const key = testKey(3),
  pub = createPublicKey(key),
  issuer = did(pub)
const ran = cid(encode({ fixture: 'receipt' })),
  task = ran.toString(),
  now = 1900000000
const data = {
  ran,
  out: { error: { reason: 'budget' } },
  iat: now - 100,
  exp: now + 60,
}
const wire = signStatement(key, data)
function alter(b: Uint8Array) {
  const envelope = decode(b) as [
    Uint8Array,
    Record<string, { args: { out: unknown } }>,
  ]
  envelope[1][receiptTag].args.out = { ok: { changed: true } }
  return encode(envelope)
}
add('error', wire, issuer, task, 'verified', undefined, data.out.error)
add('unexpected-issuer', wire, did(testKey(4)), task, 'issuer')
add('different-task', wire, issuer, cases[0].Task, 'task')
add(
  'expired',
  signStatement(key, { ...data, exp: now - 1 }),
  issuer,
  task,
  'invalid',
)
add('altered', alter(wire), issuer, task, 'invalid')
const go = spawnSync('go', ['run', '-mod=readonly', '.'], {
  cwd: 'interop/ucantone',
  encoding: 'utf8',
  timeout: 180000,
  input: JSON.stringify({ task, cases }),
})
assert.equal(go.status, 0, go.stderr)
const { results, generated } = JSON.parse(go.stdout)
assert.equal(results.length, cases.length)
const forward = cases.map(({ ID }, i) => {
  const r = results[i]
  assert.equal(r.ID, ID)
  assert.deepEqual(
    { status: r.Status, ok: r.OK, error: r.Failure },
    expected[i],
    ID,
  )
  return { id: ID, expected: expected[i].status, actual: r.Status }
})
assert.equal(generated.length, 3)
const [success, error, short] = generated.map((v: string) =>
  Buffer.from(v, 'base64'),
)
for (const [b, out] of [
  [success, { ok: {} }],
  [error, { error: {} }],
] as const) {
  assert.deepEqual(readStatement(b, pub, ran, now).args.out, out)
}
assert.throws(
  () => readStatement(success, createPublicKey(testKey(4)), ran, now),
  /signature/,
)
assert.throws(
  () => readStatement(success, pub, cid(wire), now),
  /receipt binding/,
)
assert.throws(
  () => readStatement(success, pub, ran, now + 60),
  /assertion window/,
)
assert.throws(() => readStatement(alter(success), pub, ran, now), /signature/)
assert.throws(() => readStatement(short, pub, ran, now), /nonce/)
console.log(
  JSON.stringify({
    forward,
    reverse: {
      verified: ['ok', 'error'],
      rejected: ['issuer', 'task', 'expired', 'altered'],
      unsupported: ['12-byte nonce'],
    },
    profile: 'direct executor only',
  }),
)
