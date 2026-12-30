import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { calibration } from '@filoz/synapse-sdk'
import { encodeAbiParameters, encodeEventTopics, type Hex } from 'viem'
import { withHistory, type HistoryClient } from '../src/history.ts'
import { closingEvidence, type Report } from '../src/reconcile.ts'

const read = (name: string) =>
  JSON.parse(
    readFileSync(
      new URL('../fixtures/flows/' + name + '.json', import.meta.url),
      'utf8',
    ),
  )
const report: Report = read('evm').observation
const closing = read('finalization').results[0].finalization
const hash: Hex = closing.transaction
const blockNumber = BigInt(closing.block)
const through = 4346137n
const railId = BigInt(report.railId)
const endEpoch = BigInt(report.endEpoch)
const blockHash = '0x' + 'ab'.repeat(32)
const pay = calibration.contracts.filecoinPay
function example() {
  const log = {
    address: pay.address,
    blockHash,
    blockNumber,
    transactionHash: hash,
    removed: false,
  }
  const receipt = {
    transactionIndex: 1,
    status: 'success',
    transactionHash: hash,
    blockNumber,
    blockHash,
    logs: [
      {
        ...log,
        topics: encodeEventTopics({
          abi: pay.abi,
          eventName: 'RailFinalized',
          args: { railId },
        }),
        data: '0x',
      },
      {
        ...log,
        topics: encodeEventTopics({
          abi: pay.abi,
          eventName: 'RailSettled',
          args: { railId },
        }),
        data: encodeAbiParameters(
          [
            { type: 'uint256' },
            { type: 'uint256' },
            { type: 'uint256' },
            { type: 'uint256' },
            { type: 'uint256' },
          ],
          [0n, 0n, 0n, 0n, endEpoch],
        ),
      },
    ],
  }
  const block = {
    hash: blockHash,
    number: blockNumber,
    transactions: ['0x', hash],
  }
  const before = { endEpoch, settledUpTo: BigInt(report.settledUpTo) }
  const client = {
    async getTransactionReceipt({ hash: tx }: { hash: string }) {
      assert.equal(tx, hash)
      return receipt
    },
    async getBlock({ blockNumber: height }: { blockNumber: bigint }) {
      assert.equal(height, blockNumber)
      return block
    },
    async readContract(args: {
      functionName: string
      blockNumber: bigint
      args: bigint[]
    }) {
      assert.equal(args.functionName, 'getRail')
      assert.equal(args.blockNumber, blockNumber - 1n)
      assert.deepEqual(args.args, [railId])
      return before
    },
  } as unknown as HistoryClient
  return { receipt, block, before, client }
}

test('closing receipt and prior state prove the final epoch without an event range scan', async () => {
  const { client } = example()
  assert.deepEqual(await closingEvidence(client, hash, report, through), {
    amount: 0n,
    settled: endEpoch,
    finalization: closing,
  })
})
const changes: Record<string, (f: ReturnType<typeof example>) => void> = {
  'failed transaction': (f) => {
    f.receipt.status = 'reverted'
  },
  'unrelated receipt': (f) => {
    f.receipt.transactionHash = report.refs.commit
  },
  'removed event': (f) => {
    f.receipt.logs[1].removed = true
  },
  'foreign log': (f) => {
    f.receipt.logs[0].transactionHash = report.refs.deposit
  },
  'foreign contract': (f) => {
    f.receipt.logs[0].address = calibration.contracts.fwss.address
  },
  'missing settlement': (f) => {
    f.receipt.logs.pop()
  },
  'duplicate finalization': (f) => {
    f.receipt.logs.push(f.receipt.logs[0])
  },
  'different rail': (f) => {
    f.receipt.logs[0].topics = encodeEventTopics({
      abi: pay.abi,
      eventName: 'RailFinalized',
      args: { railId: railId + 1n },
    })
  },
  'different block': (f) => {
    f.block.hash = '0x'
  },
  'absent transaction': (f) => {
    f.block.transactions.pop()
  },
  'other settlement between snapshots': (f) => {
    f.before.settledUpTo++
  },
  'changed end epoch': (f) => {
    f.before.endEpoch++
  },
  'bad fee breakdown': (f) => {
    f.receipt.logs[1].data =
      '0x' + '1'.padStart(64, '0') + f.receipt.logs[1].data.slice(66)
  },
}
for (const [name, change] of Object.entries(changes))
  test('reject ' + name, async () => {
    const fixture = example()
    change(fixture)
    await assert.rejects(
      closingEvidence(fixture.client, hash, report, through),
      /transaction failed|provenance|expected exactly one|mismatch|intermediate/,
    )
  })
test('a closing transaction must be after the original snapshot and at or before the checkpoint', async () => {
  const { client } = example()
  await assert.rejects(
    closingEvidence(client, hash, report, blockNumber - 1n),
    /outside interval/,
  )
  await assert.rejects(
    closingEvidence(client, hash, { ...report, block: closing.block }, through),
    /outside interval/,
  )
})

test('default historical reads stop at the first available receipt or fail after Filfox', async (t) => {
  const previous = process.env.CALIBRATION_RPC_URL
  t.after(() => {
    if (previous === undefined) delete process.env.CALIBRATION_RPC_URL
    else process.env.CALIBRATION_RPC_URL = previous
  })
  delete process.env.CALIBRATION_RPC_URL
  const providers = [
    new URL(calibration.rpcUrls.drpc.http[0]).href,
    calibration.rpcUrls.default.http[0],
    'https://calibration.filfox.info/rpc/v1',
  ]
  const calls: string[] = []
  let available: string | undefined
  t.mock.method(globalThis, 'fetch', async (url: string, opts: RequestInit) => {
    const { id, method } = JSON.parse(String(opts.body))
    calls.push(url + ' ' + method)
    const receipt = String(url) === available
      ? { transactionHash: hash, status: '0x1', logs: [] }
      : null
    return Response.json({
      jsonrpc: '2.0',
      id,
      result: method === 'eth_chainId' ? '0x4cb2f' : receipt,
    })
  })
  for (const [index, provider] of [...providers, undefined].entries()) {
    available = provider
    calls.length = 0
    const attempt = withHistory((rpc) => rpc.getTransactionReceipt({ hash }))
    if (provider) assert.equal((await attempt).transactionHash, hash)
    else await assert.rejects(attempt, /No live result verified/)
    assert.deepEqual(
      calls,
      providers.slice(0, index + 1).flatMap((url) => [
        url + ' eth_chainId',
        url + ' eth_getTransactionReceipt',
      ]),
    )
  }
})

const urls = ['https://primary.invalid/', 'https://backup.invalid/']
test('missing historical receipts trigger a new chain check and a bounded retry', async (t) => {
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, opts: RequestInit) => {
    const { id, method } = JSON.parse(String(opts.body))
    calls.push(url + ' ' + method)
    return Response.json({
      jsonrpc: '2.0',
      id,
      result: method === 'eth_chainId' ? '0x4cb2f' : null,
    })
  })
  const attempt = () =>
    withHistory((rpc) => rpc.getTransactionReceipt({ hash }), urls)
  await assert.rejects(attempt(), /Calibration history unavailable/)
  assert.deepEqual(
    calls,
    urls.flatMap((url) => [
      url + ' eth_chainId',
      url + ' eth_getTransactionReceipt',
    ]),
  )
  calls.length = 0
  const result = await withHistory(async (rpc) => {
    if (calls.length === 1) await rpc.getTransactionReceipt({ hash })
    return 'verified on backup'
  }, urls)
  assert.equal(result, 'verified on backup')
  assert.equal(calls.length, 3)
})
test('wrong chain and inconsistent evidence never fall through to a second RPC', async (t) => {
  let chain = '0x1'
  const fetch = t.mock.method(
    globalThis,
    'fetch',
    async (_: string, opts: RequestInit) =>
      Response.json({
        jsonrpc: '2.0',
        id: JSON.parse(String(opts.body)).id,
        result: chain,
      }),
  )
  await assert.rejects(
    withHistory(async () => true, urls),
    /Calibration only/,
  )
  assert.equal(fetch.mock.callCount(), 1)
  chain = '0x4cb2f'
  await assert.rejects(
    withHistory(async () => {
      throw Error('bad evidence')
    }, urls),
    /bad evidence/,
  )
  assert.equal(fetch.mock.callCount(), 2)
})

test('an explicit archive endpoint is exclusive and stays out of errors', async (t) => {
  const previous = process.env.CALIBRATION_RPC_URL
  t.after(() => {
    if (previous === undefined) delete process.env.CALIBRATION_RPC_URL
    else process.env.CALIBRATION_RPC_URL = previous
  })
  const archive = 'https://archive.invalid/test-only-path'
  process.env.CALIBRATION_RPC_URL = archive
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, opts: RequestInit) => {
    calls.push(String(url))
    const { id, method } = JSON.parse(String(opts.body))
    return Response.json({
      jsonrpc: '2.0',
      id,
      result: method === 'eth_chainId' ? '0x4cb2f' : null,
    })
  })
  await assert.rejects(
    withHistory((rpc) => rpc.getTransactionReceipt({ hash })),
    (error: Error) => {
      assert.match(error.message, /Calibration history unavailable/)
      assert.doesNotMatch(error.message, /archive.invalid|test-only-path/)
      return true
    },
  )
  assert.deepEqual(calls, [archive, archive])
})
