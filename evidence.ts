// Read-only audit. Uses only the checked-in public references.
import { calculate } from '@filoz/synapse-core/piece'
import { calibration } from '@filoz/synapse-sdk'
import {
  createPublicClient,
  http,
  parseEventLogs,
  isAddressEqual,
  type Hex,
} from 'viem'
import { readFileSync } from 'node:fs'
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'

const record = JSON.parse(readFileSync('fixtures/calibration.json', 'utf8'))
const { filecoinPay, fwss, usdfc } = calibration.contracts
const rpc = createPublicClient({ chain: calibration, transport: http() })
assert.equal(await rpc.getChainId(), 314159)
const same = (a: Hex, b: Hex) => assert(isAddressEqual(a, b))
same(record.operator, fwss.address)
same(record.token, usdfc.address)
same(record.pay, filecoinPay.address)
const railId = BigInt(record.railId)
const dataSetId = BigInt(record.dataSetId)
const payload = Buffer.alloc(
  4096,
  'Veridex public Calibration storage probe v1\n',
)
assert.equal(
  record.downloadSha256,
  createHash('sha256').update(payload).digest('hex'),
)
assert.equal(record.size, payload.length)
const expected = await calculate(payload)
assert.equal(expected.toString(), record.pieceCid)
assert.equal(record.chain, 314159)
assert.deepEqual(Object.keys(record.transactions).sort(), [
  'commit',
  'deposit',
  'revocation',
  'settlement',
  'termination',
])
for (const [stage, tx] of Object.entries(record.transactions) as [
  string,
  { hash: Hex; block: string },
][]) {
  const receipt = await rpc.getTransactionReceipt({ hash: tx.hash })
  assert.equal(receipt.status, 'success')
  assert.equal(receipt.blockNumber.toString(), tx.block)
  const logs = (address: Hex) =>
    receipt.logs.filter((l) => isAddressEqual(l.address, address))
  const pay = parseEventLogs({
    abi: filecoinPay.abi,
    logs: logs(filecoinPay.address),
  })
  const storage = parseEventLogs({ abi: fwss.abi, logs: logs(fwss.address) })
  if (stage === 'deposit' || stage === 'revocation') {
    const a = pay.find((l) => l.eventName === 'OperatorApprovalUpdated')?.args
    assert(a)
    same(a.client, record.payer)
    same(a.operator, record.operator)
    same(a.token, record.token)
    assert.equal(a.approved, stage === 'deposit')
    if (a.approved) {
      assert.equal(a.rateAllowance, 2000000000000n)
      assert.equal(a.lockupAllowance, 10n ** 18n)
      assert.equal(a.maxLockupPeriod, 86400n)
      const d = pay.find((l) => l.eventName === 'DepositRecorded')?.args
      assert(d)
      same(d.to, record.payer)
      assert.equal(d.amount, 10n ** 18n)
    }
  } else if (stage === 'commit') {
    const d = storage.find((l) => l.eventName === 'DataSetCreated')?.args
    assert(d)
    assert.equal(d.dataSetId, dataSetId)
    assert.equal(d.pdpRailId, railId)
    same(d.payer, record.payer)
    same(d.serviceProvider, record.provider)
    same(d.payee, record.payee)
    assert.equal(d.providerId, BigInt(record.providerId))
    const piece = storage.find((l) => l.eventName === 'PieceAdded')?.args
    assert(piece)
    assert.equal(piece.dataSetId, dataSetId)
    assert.equal(piece.pieceId, BigInt(record.pieceId))
    const rate = pay.find(
      (l) =>
        l.eventName === 'RailRateModified' &&
        l.args.railId === railId &&
        l.args.newRate === BigInt(record.paymentRate),
    )
    assert(rate)
    assert.equal(
      piece.pieceCid.data,
      '0x' + Buffer.from(expected.bytes).toString('hex'),
    )
    const created = pay.find((l) => l.eventName === 'RailCreated')?.args
    assert(created)
    same(created.payer, record.payer)
    same(created.operator, record.operator)
    same(created.payee, record.payee)
    same(created.token, record.token)
    assert.equal(created.railId, railId)
  } else if (stage === 'termination') {
    const event = pay.find((l) => l.eventName === 'RailTerminated')?.args
    assert(event)
    assert.equal(event.endEpoch, BigInt(record.endEpoch))
    assert.equal(event.railId, railId)
  } else if (stage === 'settlement') {
    const event = pay.find((l) => l.eventName === 'RailSettled')?.args
    assert(event)
    assert.equal(event.railId, railId)
    assert.equal(event.totalSettledAmount, 0n)
    assert.equal(event.settledUpTo, BigInt(record.endEpoch) - 1n)
  } else throw Error('Unexpected stage')
  if (stage === 'commit' || stage === 'termination') {
    const fee = pay.find(
      (l) => l.eventName === 'RailOneTimePaymentProcessed',
    )?.args
    assert(fee)
    assert.equal(fee.railId, railId)
    assert.equal(
      fee.netPayeeAmount + fee.networkFee + fee.operatorCommission,
      stage === 'commit' ? 36000000000000000n : 6000000000000000n,
    )
  }
  for (const e of pay)
    if (
      ['RailOneTimePaymentProcessed', 'RailSettled', 'RailFinalized'].includes(
        e.eventName,
      )
    )
      console.log(e.eventName, e.args)
  console.log(stage, tx.block, 'verified')
}
