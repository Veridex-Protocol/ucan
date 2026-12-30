import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { createPrivateKey } from 'node:crypto'
import { encode } from '@ipld/dag-cbor'
import { id, requireThat as check } from '../src/tokens.ts'
import { issue, verifyExecution, validateOrder } from '../src/execution.ts'
import { loadAuth } from '../src/order.ts'
import { follow, observe, type References } from '../src/reconcile.ts'

async function main() {
  const [action, path, pin, invocation] = process.argv.slice(2)
  if (action === 'issue') {
    const auth = loadAuth(path)
    const key = createPrivateKey(readFileSync(path + '/executor.pem'))
    const trusted = readFileSync(path + '/trust.txt', 'utf8')
    const stage = (name: string) => {
      const data = JSON.parse(readFileSync(path + '/' + name + '.json', 'utf8'))
      check(
        data.chain === 314159 &&
          data.payer === auth.root.order.payer &&
          data.stage === name,
        'run mismatch',
      )
      return data
    }
    const db = new DatabaseSync(path + '/ledger.sqlite', { readOnly: true })
    const row = db
      .prepare('SELECT tx,accepted_at FROM submissions WHERE invocation=?')
      .get(id(auth.request))
    db.close()
    check(
      row &&
        typeof row.accepted_at === 'number' &&
        row.tx === stage('commit').hash,
      'journal mismatch',
    )
    await validateOrder(auth, trusted, row.accepted_at)
    const termination = stage('termination')
    check(
      !existsSync(path + '/settle-start.json') ||
        existsSync(path + '/after-settlement.json'),
      'unresolved settlement transaction',
    )
    const refs: References = {
      deposit: stage('deposit').hash,
      commit: stage(
        existsSync(path + '/replacement.json') ? 'replacement' : 'commit',
      ).hash,
      termination: termination.confirmedTxHash ?? termination.txHash,
      settlement: existsSync(path + '/after-settlement.json')
        ? stage('settlement').hash
        : null,
      revocation: stage('revocation').hash,
    }
    const observation = await observe(auth.root.order, refs, row.accepted_at)
    const v = stage('verified')
    check(
      v.downloadSha256 === observation.downloadSha256 &&
        v.railId === observation.railId &&
        v.dataSetId === observation.dataSetId &&
        stage('closed').block === observation.block,
      'storage evidence mismatch',
    )
    const receipt = await issue(auth, trusted, observation, key)
    const bytes = encode({ auth, observation, receipt })
    await verifyExecution(bytes, trusted, id(auth.request))
    writeFileSync(path + '/receipt.cbor', bytes, { flag: 'wx' })
    console.log(
      JSON.stringify(
        {
          pin: trusted,
          invocation: id(auth.request),
          receipt: id(receipt),
          observation,
        },
        null,
        2,
      ),
    )
    return
  }
  check(
    ['verify', 'audit', 'latest'].includes(action) && pin && invocation,
    'Usage: node scripts/receipts.ts issue DIR | verify|audit|latest FILE ENROLLMENT_CID INVOCATION_CID',
  )
  const result = await verifyExecution(readFileSync(path), pin, invocation)
  const { auth, observation, task, receiptId } = result
  if (action !== 'verify') {
    const actual = await observe(
      auth.root.order,
      observation.refs,
      observation.acceptedAt,
    )
    check(id(encode(actual)) === id(encode(observation)), 'chain disagreement')
  }
  if (action === 'latest')
    return console.log(
      JSON.stringify(
        { receiptId, latest: await follow(auth.root.order, observation) },
        null,
        2,
      ),
    )
  console.log(
    JSON.stringify(
      {
        checked:
          action !== 'verify' ? 'signatures and chain' : 'signatures only',
        method: auth.root.owner.kind,
        task,
        receiptId,
        observation,
      },
      null,
      2,
    ),
  )
}
main().catch((e) => {
  console.error(e.shortMessage ?? String(e.message).slice(0, 270))
  process.exitCode = 1
})
