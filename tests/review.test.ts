import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { assessStoragePurchase } from '../src/agents.ts'
import { lifecycle, replay } from '../src/lifecycle.ts'

const sample = () =>
  JSON.parse(readFileSync('fixtures/agents/partial.json', 'utf8'))
const assess = ({ uploadResult, ...scope }: ReturnType<typeof sample>) =>
  assessStoragePurchase(scope, uploadResult)
test('portable lifecycle cases include both signed flows and negative scenarios', async () => {
  const rows = await lifecycle()
  assert.equal(new Set(rows.map((r) => r.id)).size, 15)
  assert.deepEqual(
    rows.filter((r) => r.source === 'calibration').map((r) => r.method),
    ['evm', 'passkey'],
  )
  for (const events of [
    'submit',
    'reserve revoke submit',
    'reserve submit close',
    'reserve submit timeout submit',
    'reserve submit terminate close terminate',
    'reserve submit unavailable close',
  ]) {
    assert.throws(() => replay(['authorize', ...events.split(' ')]))
  }
})
test('put success can be partial and provider replacements can still complete', () => {
  const c = sample()
  assert.deepEqual(assess(c), {
    policy: 'within supplied limits',
    reasons: [],
    requestedCopies: 2,
    reportedCopies: 1,
    reportedDelivery: 'partial',
    failedAttempts: 1,
    settlement: 'unverified',
    remainingLiability: 'unknown',
    automaticRetry: false,
  })
  const data = c.uploadResult.data
  data.copyFailures[0].providerId = '103'
  data.resource.copies.push({
    providerId: '102',
    dataSetId: '12',
    pieceId: '8',
  })
  assert.equal(assess(c).reportedDelivery, 'complete')
  assert.equal(assess(c).settlement, 'unverified')
  data.resource.copies[1].providerId = '101'
  assert.throws(() => assess(c))
})
test('CLI errors, plans, missing counts and ambiguous envelopes cannot attest delivery', () => {
  for (const patch of [
    { dryRun: true },
    { state: 'pending' },
    { requestedCopies: undefined },
    { requestedCopies: 0 },
  ]) {
    const c = sample()
    Object.assign(c.uploadResult.data, patch)
    assert.throws(() => assess(c))
  }
  const c = sample()
  c.uploadResult.error = { code: 'failed' }
  assert.throws(() => assess(c))
  delete c.uploadResult.data
  assert.throws(() => assess(c))
})
test('compare scope independently of claimed CLI success, including exact integer amounts', () => {
  for (const change of [
    (c: ReturnType<typeof sample>) => (c.delegation.revoked = true),
    (c) => (c.at = c.delegation.expires),
    (c) => (c.quote.maxAtto = '5000000000000000001'),
    (c) => (c.uploadResult.data.operationId = 'elsewhere'),
    (c) => (c.quote.pieceCid = 'other'),
    (c) => (c.uploadResult.data.resource.payer = 'other'),
    (c) => (c.uploadResult.data.resource.chainId = 314),
    (c) => (c.uploadResult.data.resource.copies[0].providerId = '999'),
    (c) => (c.delegation.copies = 1),
  ] as ((c: ReturnType<typeof sample>) => unknown)[]) {
    const c = sample()
    change(c)
    assert.equal(assess(c).policy, 'mismatch')
  }
})
