import { readFileSync } from 'node:fs'
import { encode } from '@ipld/dag-cbor'
import { verifyExecution } from '../src/execution.ts'
import { follow, observe } from '../src/reconcile.ts'
import { id, requireThat as check } from '../src/tokens.ts'
const file = (name: string) =>
  readFileSync(new URL('../fixtures/flows/' + name, import.meta.url))

// Both rails finalized before this public checkpoint. Pin the height so that
// reviewers can replay the same bounded query long after the purchases.
const checkpoint = 4346137n
async function main() {
  const mode = process.argv[2]
  check(
    process.argv.length === 2 ||
      (process.argv.length === 3 &&
        ['--online', '--latest', '--final', '--export-final'].includes(mode)),
    'Usage: node scripts/check-flows.ts [--online|--latest|--final|--export-final]',
  )
  const pins = JSON.parse(file('pins.json').toString())
  const results = []
  for (const method of ['evm', 'passkey']) {
    const { pin, invocation } = pins[method]
    const {
      auth,
      task,
      receiptId,
      observation: o,
    } = await verifyExecution(file(method + '.cbor'), pin, invocation)
    check(auth.root.owner.kind === method, 'owner method')
    const report = { method, task, receiptId, observation: o }
    check(
      id(encode(report)) ===
        id(encode(JSON.parse(file(method + '.json').toString()))),
      'report mismatch',
    )
    if (mode) {
      const actual = await observe(auth.root.order, o.refs, o.acceptedAt)
      check(id(encode(actual)) === id(encode(o)), 'chain disagreement')
    }
    if (mode === '--final' || mode === '--export-final') {
      const later = await follow(auth.root.order, o, checkpoint)
      check(
        o.settlement === 'partial' &&
          later.settlement === 'final' &&
          later.finalization,
        'missing finalization evidence',
      )
      results.push({
        method,
        invocation,
        receiptId,
        dataSetId: o.dataSetId,
        originalBlock: o.block,
        originalSettlement: o.settlement,
        ...later,
        finalization: later.finalization,
      })
      continue
    }
    console.log(
      method,
      mode ? 'signed snapshot + Calibration' : 'signed snapshot (offline)',
      receiptId,
      'dataset',
      o.dataSetId,
      'rail',
      o.railId,
      o.settlement,
      'charged',
      o.charged,
      'locked',
      o.locked,
    )
    if (mode === '--latest')
      console.log('Later chain state', await follow(auth.root.order, o))
  }
  if (results.length) {
    const evidence = { chainId: 314159, asset: 'tUSDFC', decimals: 18, results }
    if (mode === '--export-final')
      return console.log(JSON.stringify(evidence, null, 2))
    check(
      id(encode(evidence)) ===
        id(encode(JSON.parse(file('finalization.json').toString()))),
      'finalization report mismatch',
    )
    for (const r of results)
      console.log(
        r.method,
        'rail',
        r.railId,
        'final at block',
        r.finalization.block,
        r.finalization.transaction,
      )
  }
}
main().catch((e) => {
  console.error(e.shortMessage ?? String(e.message).slice(0, 270))
  process.exitCode = 1
})
