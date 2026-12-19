import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { flow } from './signing.ts'
import { service } from '../src/service.ts'
import { purchase } from '../src/tokens.ts'
import { reconcile, validateReport } from '../src/reconcile.ts'
import { cap } from '../src/order.ts'
import { verifyExecution } from '../src/execution.ts'
import { decode, encode } from '@ipld/dag-cbor'

async function order() {
  const f = await flow()
  const { token: proof } = await f.owner.sign({ ...f.data, cmd: purchase })
  const { token: request } = await f.agent.sign({
    ...f.invoke(proof),
    cmd: purchase,
  })
  return {
    binding: { ...f.binding, action: purchase } as const,
    input: { proof, request },
    legacy: f.input,
  }
}
test('only one worker claims the paid action, including across restart', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ucan-claim-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { binding, input, legacy } = await order()
  const open = () => service(join(dir, 'db'), binding)
  const a = open(),
    b = open()
  t.after(() => b.close())
  assert.throws(() => a.reserve(legacy), /command/)
  assert.equal(a.dryRun(input).status, 'eligible')
  assert.throws(() => b.claim(input), /missing hold/)
  a.reserve(input)
  assert.equal(b.claim(input).status, 'claimed')
  assert.throws(() => a.claim(input), /already claimed/)
  a.close()
  const c = open()
  t.after(() => c.close())
  assert.equal(c.submission(input.request)?.tx, null)
  assert.throws(() => c.claim(input), /already claimed/)
  const tx = '0x' + '12'.repeat(32)
  b.submitted(input.request, tx)
  assert.equal(c.submission(input.request)?.tx, tx)
  assert.throws(() => c.submitted(input.request, tx), /submission state/)
})
test('recheck quote, window and revocation between hold and submission', async (t) => {
  const { binding: original, input } = await order()
  const binding = { ...original }
  const s = service(':memory:', binding)
  t.after(() => s.close())
  s.reserve(input)
  const quote = binding.currentQuote,
    now = binding.clock
  binding.currentQuote = () => ({ ...quote(), setup: 1 })
  assert.throws(() => s.claim(input), /quote/)
  binding.currentQuote = quote
  binding.clock = () => quote().expires
  assert.throws(() => s.claim(input), /quote/)
  binding.clock = () => now() + 604800
  assert.throws(() => s.claim(input), /time/)
  binding.clock = now
  s.revoke(input.proof)
  assert.throws(() => s.claim(input), /revoked/)
  assert.equal(s.submission(input.request), undefined)
})
test('reservation authority cannot be used for a paid action', async (t) => {
  const f = await flow()
  const s = service(':memory:', f.binding)
  t.after(() => s.close())
  s.reserve(f.input)
  assert.throws(() => s.claim(f.input), /command/)
})
test('balance conservation, unpaid epochs and explicit finalization', () => {
  const p = {
    fixed: 3n,
    recurring: 1n,
    locked: 2n,
    funds: cap - 4n,
    settled: 10n,
    end: 12n,
    finalized: false,
  }
  const result = reconcile(p)
  assert.equal(result.settlement, 'partial')
  assert.equal(result.available, String(cap - 6n))
  assert.equal(result.unsettledEpochs, '2')
  assert.equal(
    reconcile({ ...p, settled: 12n }).settlement,
    'terminated-pending',
  )
  assert.equal(
    reconcile({ ...p, settled: 12n, locked: 0n, finalized: true }).settlement,
    'final',
  )
  for (const change of [
    { settled: 13n },
    { finalized: true },
    { locked: cap },
    { locked: -1n },
    { funds: cap },
    { fixed: cap + 1n },
    { settled: 12n, finalized: true },
  ])
    assert.throws(() => reconcile({ ...p, ...change }))
})

const sample = (name: string) =>
  readFileSync(new URL('../fixtures/flows/' + name, import.meta.url))
const pins = JSON.parse(sample('pins.json').toString())
for (const method of ['evm', 'passkey']) {
  const bytes = sample(method + '.cbor')
  const { pin, invocation } = pins[method]
  const other = method === 'evm' ? 'passkey' : 'evm'
  const verify = (b: Uint8Array) => verifyExecution(b, pin, invocation)
  test(
    method + ' public receipt verifies offline and matches report',
    async () => {
      const { auth, observation, task, receiptId } = await verify(bytes)
      assert.equal(auth.root.owner.kind, method)
      assert.deepEqual(
        { method, task, receiptId, observation },
        JSON.parse(sample(method + '.json').toString()),
      )
      assert.equal(observation.settlement, 'partial')
      assert.equal(observation.charged, '42000000000000000')
      assert.equal(
        BigInt(observation.locked),
        BigInt(observation.paymentRate) * BigInt(observation.unsettledEpochs),
      )
      assert.equal(observation.operatorRevoked, true)
      for (const change of [
        { settlement: 'final' },
        { locked: '0' },
        { available: '1' },
        { operatorRevoked: false },
        { networkFee: '0' },
        { unsettledEpochs: '0' },
      ])
        assert.throws(() =>
          validateReport({ ...observation, ...change }, auth.root.order),
        )
    },
  )
  test(
    method +
      ' fails closed on swapped issuer, wrong invocation and altered evidence',
    async () => {
      await assert.rejects(
        verifyExecution(bytes, pins[other].pin, invocation),
        /enrollment/,
      )
      await assert.rejects(
        verifyExecution(bytes, pin, pins[other].invocation),
        /invocation/,
      )
      const original = decode(bytes) as {
        auth: Record<string, Uint8Array>
        receipt: Uint8Array
        observation: Record<string, unknown>
      }
      const second = decode(sample(other + '.cbor')) as typeof original
      await assert.rejects(
        verify(encode({ ...original, receipt: second.receipt })),
        /signature/,
      )
      for (const field of ['request', 'hold', 'proof']) {
        await assert.rejects(
          verify(
            encode({
              ...original,
              auth: { ...original.auth, [field]: second.auth[field] },
            }),
          ),
        )
      }
      for (const change of [
        { settlement: 'final' },
        { charged: '0' },
        { refs: second.observation.refs },
        { railId: '1' },
        { dataSetId: '1' },
        { downloadSha256: '00' },
      ]) {
        await assert.rejects(
          verify(
            encode({
              ...original,
              observation: { ...original.observation, ...change },
            }),
          ),
          /receipt binding/,
        )
      }
      await assert.rejects(verify(bytes.subarray(0, -1)))
    },
  )
}
test('recording the transaction revokes new work across service connections', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ucan-submit-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { binding, input } = await order()
  const a = service(join(dir, 'db'), binding),
    b = service(join(dir, 'db'), binding)
  t.after(() => {
    a.close()
    b.close()
  })
  a.reserve(input)
  a.claim(input)
  const tx = '0x' + '34'.repeat(32)
  a.submitted(input.request, tx, input.proof)
  assert.throws(() => b.reserve(input), /revoked/)
  assert.equal(b.submission(input.request)?.tx, tx)
})
