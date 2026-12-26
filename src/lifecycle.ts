// Finite observation vocabulary for public examples. No payer or ledger writes.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { verifyExecution } from './execution.ts'
import { reconcile } from './reconcile.ts'
import { cap } from './order.ts'

type Binding = {
  type: 'receipt'
  task: string
  expectedTask: string
  invocation: string
  expectedInvocation: string
}
export function replay(events: (string | Binding)[]) {
  assert.equal(events[0], 'authorize')
  let authority = 'active',
    settlement = 'unsubmitted',
    delivery = 'unknown',
    submissions = 0

  let evidence: string | undefined
  for (const e of events.slice(1)) {
    if (typeof e !== 'string') {
      assert.equal(e.type, 'receipt')
      assert.ok(e.task && e.invocation)
      evidence =
        e.task === e.expectedTask && e.invocation === e.expectedInvocation
          ? 'matched'
          : 'rejected'
      continue
    }
    switch (e) {
      case 'reserve':
        assert.equal(authority, 'active')
        assert.equal(settlement, 'unsubmitted')
        settlement = 'reserved'
        break
      case 'submit':
        assert.equal(authority, 'active')
        assert.equal(settlement, 'reserved')
        submissions++
        settlement = 'pending'
        break
      case 'expire':
      case 'revoke':
        authority = e === 'expire' ? 'expired' : 'revoked'
        break
      case 'timeout':
        assert.equal(settlement, 'pending')
        settlement = 'uncertain'
        break
      case 'confirm':
        assert.equal(settlement, 'uncertain')
        settlement = 'pending'
        break
      case 'delivered':
      case 'retrieval-failed':
        assert.equal(submissions, 1)
        assert.equal(delivery, 'unknown')
        delivery = e === 'delivered' ? 'delivered' : 'failed'
        break
      case 'terminate':
        assert.ok(['pending', 'partial'].includes(settlement))
        settlement = 'partial'
        break
      case 'close':
        assert.ok(['partial', 'final'].includes(settlement))
        settlement = 'final'
        break
      case 'unavailable':
        assert.ok(['pending', 'partial'].includes(settlement))
        settlement = 'unverified'
        break
      default:
        throw Error('unknown lifecycle event')
    }
  }
  return {
    authority,
    submissions,
    delivery,
    settlement,
    ...(evidence ? { evidence } : {}),
  }
}

const read = (name: string) =>
  readFileSync(new URL('../fixtures/' + name, import.meta.url))
export async function historical(method: 'evm' | 'passkey') {
  const { pin, invocation } = JSON.parse(read('flows/pins.json').toString())[
    method
  ]
  const {
    receiptId,
    observation: o,
    auth,
  } = await verifyExecution(read('flows/' + method + '.cbor'), pin, invocation)
  assert.equal(auth.root.owner.kind, method)
  const { chainId, asset, decimals, results } = JSON.parse(
    read('flows/finalization.json').toString(),
  )
  assert.deepEqual(
    [chainId, asset, decimals, results.length],
    [314159, 'tUSDFC', 18, 2],
  )
  const r = results[method === 'evm' ? 0 : 1]
  assert.deepEqual(
    [
      r.method,
      r.invocation,
      r.receiptId,
      r.originalBlock,
      r.originalSettlement,
      r.dataSetId,
      r.railId,
      r.endEpoch,
    ],
    [
      method,
      invocation,
      receiptId,
      o.block,
      o.settlement,
      o.dataSetId,
      o.railId,
      o.endEpoch,
    ],
  )
  assert.equal(r.block, '4346137')
  assert.ok(
    BigInt(r.finalization.block) > BigInt(o.block) &&
      BigInt(r.finalization.block) <= BigInt(r.block),
  )
  assert.match(r.finalization.transaction, /^0x[0-9a-f]{64}$/)
  assert.deepEqual(r.transactions, [r.finalization.transaction])
  const totals = reconcile({
    fixed: BigInt(o.fixed),
    recurring: BigInt(o.recurring),
    locked: 0n,
    funds: cap - BigInt(o.charged),
    settled: BigInt(o.endEpoch),
    end: BigInt(o.endEpoch),
    finalized: true,
  })
  for (const [key, value] of Object.entries(totals))
    assert.equal(r[key], value, key)
  return {
    receiptId,
    invocation,
    transaction: r.finalization.transaction,
    observed: {
      railId: o.railId,
      unsettledEpochs: o.unsettledEpochs,
      original: o.settlement,
      later: r.settlement,
      remainingEpochs: r.unsettledEpochs,
      locked: r.locked,
    },
  }
}
export async function lifecycle() {
  const rows = []
  for (const c of JSON.parse(read('lifecycle/v1.json').toString())) {
    assert.ok(['synthetic', 'calibration'].includes(c.source))
    if (c.source === 'calibration')
      assert.ok(['evm', 'passkey'].includes(c.method))
    const detail =
      c.source === 'synthetic'
        ? { observed: replay(c.events) }
        : await historical(c.method)
    assert.deepEqual(detail.observed, c.expected, c.id)
    rows.push({ ...c, ...detail })
  }
  return rows
}
