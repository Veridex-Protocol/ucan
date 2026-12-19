import { readFileSync } from 'node:fs'
import { encode } from '@ipld/dag-cbor'
import { verifyExecution } from './src/execution.ts'
import { follow, observe } from './src/reconcile.ts'
import { id, requireThat as check } from './src/tokens.ts'
const file = (name: string) =>
  readFileSync(new URL('./fixtures/flows/' + name, import.meta.url))
async function main() {
  const latest = process.argv[2] === '--latest'
  const online = latest || process.argv[2] === '--online'
  check(
    process.argv.length === (online ? 3 : 2),
    'Usage: node check-flows.ts [--online|--latest]',
  )
  const pins = JSON.parse(file('pins.json').toString())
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
    if (online) {
      const actual = await observe(auth.root.order, o.refs, o.acceptedAt)
      check(id(encode(actual)) === id(encode(o)), 'chain disagreement')
    }
    if (latest) console.log(await follow(auth.root.order, o))
    console.log(
      method,
      online ? 'signatures + Calibration' : 'offline signatures and totals',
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
  }
}
main().catch((e) => {
  console.error(e.shortMessage ?? String(e.message).slice(0, 270))
  process.exitCode = 1
})
