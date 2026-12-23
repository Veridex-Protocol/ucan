import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { eventPages, reconcile } from '../src/reconcile.ts'
import { verifyExecution } from '../src/execution.ts'
import { cap } from '../src/order.ts'

test('event pages include each block once, including exact page boundaries', () => {
  const first = 4345646n
  for (const count of [0, 1, 99, 100, 101, 299, 300, 301, 492, 600, 601]) {
    const last = first + BigInt(count) - 1n
    const pages = [...eventPages(first, last)]
    assert.equal(pages.length, Math.ceil(count / 100))
    let next = first
    for (const { fromBlock, toBlock } of pages) {
      assert.equal(fromBlock, next)
      assert.ok(toBlock >= fromBlock && toBlock - fromBlock < 100n)
      next = toBlock + 1n
    }
    assert.equal(next, last + 1n)
  }
})

const read = (name: string) =>
  readFileSync(new URL('../fixtures/flows/' + name, import.meta.url))
test('checkpoint links both original partial receipts to consistent final balances', async () => {
  // A local consistency check only. Use --final for the event and balance audit.
  const pins = JSON.parse(read('pins.json').toString())
  const { chainId, asset, decimals, results } = JSON.parse(
    read('finalization.json').toString(),
  )
  assert.deepEqual(
    [chainId, asset, decimals, results.length],
    [314159, 'tUSDFC', 18, 2],
  )
  for (const [i, method] of ['evm', 'passkey'].entries()) {
    const r = results[i]
    const { pin, invocation } = pins[method]
    const { receiptId, observation: o } = await verifyExecution(
      read(method + '.cbor'),
      pin,
      invocation,
    )
    assert.equal(o.settlement, 'partial')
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
  }
})
