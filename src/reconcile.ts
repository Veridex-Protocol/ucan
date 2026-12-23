import { z } from 'zod'
import { withHistory, type HistoryClient } from './history.ts'
import { calibration } from '@filoz/synapse-sdk'
import {
  BaseError,
  ContractFunctionRevertedError,
  getAddress,
  parseEventLogs,
  type Hex,
  isAddressEqual,
} from 'viem'
import { type Order, cap, rate, period, hash, sample } from './order.ts'
import { requireThat as check } from './tokens.ts'
import { calculate } from '@filoz/synapse-core/piece'

export type References = {
  deposit: Hex
  commit: Hex
  termination: Hex
  settlement: Hex | null
  revocation: Hex
}
const { filecoinPay: pay, fwss, usdfc } = calibration.contracts
async function readTx(rpc: HistoryClient, tx: Hex) {
  check(/^0x[0-9a-fA-F]{64}$/.test(tx), 'invalid hash')
  const receipt = await rpc.getTransactionReceipt({ hash: tx })
  check(
    receipt.status === 'success' && receipt.transactionHash === tx,
    'transaction failed',
  )
  check(
    receipt.logs.every(
      (l) =>
        !l.removed &&
        l.transactionHash === tx &&
        l.blockHash === receipt.blockHash &&
        l.blockNumber === receipt.blockNumber,
    ),
    'receipt log provenance',
  )
  const logs = (address: Hex) =>
    receipt.logs.filter((l) => isAddressEqual(l.address, address))
  return {
    hash: tx,
    block: receipt.blockNumber,
    blockHash: receipt.blockHash,
    index: receipt.transactionIndex,
    pay: parseEventLogs({ abi: pay.abi, logs: logs(pay.address) }),
    storage: parseEventLogs({ abi: fwss.abi, logs: logs(fwss.address) }),
  }
}
function one<T>(items: T[], label: string): T {
  check(items.length === 1, 'expected exactly one ' + label)
  return items[0]
}
export function reconcile(params: {
  fixed: bigint
  recurring: bigint
  locked: bigint
  funds: bigint
  settled: bigint
  end: bigint
  finalized: boolean
}) {
  const { fixed, recurring, locked, funds, settled, end, finalized } = params
  check(
    [fixed, recurring, locked, funds, settled, end].every((v) => v >= 0n) &&
      end > 0n &&
      settled <= end,
    'invalid balance or epoch',
  )
  const charged = fixed + recurring
  check(charged + funds === cap && locked <= funds, 'unexplained payer balance')
  check(
    !finalized || (settled === end && locked === 0n),
    'inconsistent finalization',
  )
  const settlement = finalized
    ? ('final' as const)
    : settled < end
      ? ('partial' as const)
      : ('terminated-pending' as const)
  return {
    settlement,
    fixed: fixed.toString(),
    recurring: recurring.toString(),
    charged: charged.toString(),
    locked: locked.toString(),
    available: (funds - locked).toString(),
    settledUpTo: settled.toString(),
    endEpoch: end.toString(),
    unsettledEpochs: (end - settled).toString(),
  }
}
export async function observe(
  order: Order,
  refs: References,
  acceptedAt: number,
) {
  return withHistory((rpc) => observeAt(rpc, order, refs, acceptedAt))
}
async function observeAt(
  rpc: HistoryClient,
  order: Order,
  refs: References,
  acceptedAt: number,
) {
  const payer = getAddress(order.payer)
  const [deposit, commit, termination, settlement, revocation, piece] =
    await Promise.all([
      readTx(rpc, refs.deposit),
      readTx(rpc, refs.commit),
      readTx(rpc, refs.termination),
      refs.settlement ? readTx(rpc, refs.settlement) : null,
      readTx(rpc, refs.revocation),
      calculate(sample(order.payer)),
    ])
  check(
    deposit.block <= commit.block &&
      commit.block <= termination.block &&
      termination.block <= revocation.block,
    'transaction order',
  )
  if (settlement)
    check(
      settlement.block >= termination.block &&
        settlement.block <= revocation.block,
      'settlement order',
    )
  const same = (x: Hex, y: string) =>
    check(isAddressEqual(x, getAddress(y)), 'unexpected participant')
  const dep = one(
    deposit.pay.filter((e) => e.eventName === 'DepositRecorded'),
    'deposit',
  ).args
  same(dep.to, payer)
  same(dep.token, usdfc.address)
  check(dep.amount === cap, 'deposit amount')
  for (const tx of [deposit, revocation]) {
    const ev = one(
      tx.pay.filter((e) => e.eventName === 'OperatorApprovalUpdated'),
      'approval',
    ).args
    same(ev.operator, fwss.address)
    same(ev.client, payer)
    same(ev.token, usdfc.address)
    check(ev.approved === (tx === deposit), 'approval flag')
    if (ev.approved)
      check(
        ev.rateAllowance === rate &&
          ev.lockupAllowance === cap &&
          ev.maxLockupPeriod === period,
        'allowance',
      )
  }
  const ds = one(
    commit.storage.filter((l) => l.eventName === 'DataSetCreated'),
    'data set',
  ).args
  const added = one(
    commit.storage.filter((l) => l.eventName === 'PieceAdded'),
    'piece',
  ).args
  const rail = one(
    commit.pay.filter((l) => l.eventName === 'RailCreated'),
    'rail',
  ).args
  const { railId } = rail
  same(ds.payer, payer)
  same(ds.serviceProvider, order.provider)
  same(ds.payee, order.payee)
  same(rail.payer, payer)
  same(rail.payee, order.payee)
  same(rail.operator, fwss.address)
  same(rail.token, usdfc.address)
  same(rail.validator, fwss.address)
  check(
    railId === ds.pdpRailId &&
      ds.providerId.toString() === order.providerId &&
      ds.dataSetId === added.dataSetId &&
      added.pieceId === 0n,
    'rail or piece link',
  )
  check(
    piece.toString() === order.pieceCid &&
      added.pieceCid.data === '0x' + Buffer.from(piece.bytes).toString('hex'),
    'piece CID',
  )
  const paymentRate = one(
    commit.pay
      .filter((l) => l.eventName === 'RailRateModified')
      .filter((l) => l.args.railId === railId && l.args.newRate > 0n),
    'rate',
  ).args.newRate
  check(paymentRate <= rate, 'excess rate')
  const stop = one(
    termination.pay.filter((l) => l.eventName === 'RailTerminated'),
    'termination',
  ).args
  check(
    stop.railId === railId && stop.endEpoch >= commit.block,
    'termination link',
  )
  const blockNumber = revocation.block
  const [account, approval, block, initial] = await Promise.all([
    rpc.readContract({
      address: pay.address,
      abi: pay.abi,
      functionName: 'accounts',
      args: [usdfc.address, payer],
      blockNumber,
    }),
    rpc.readContract({
      address: pay.address,
      abi: pay.abi,
      functionName: 'operatorApprovals',
      args: [usdfc.address, payer, fwss.address],
      blockNumber,
    }),
    rpc.getBlock({ blockNumber: commit.block }),
    rpc.readContract({
      address: pay.address,
      abi: pay.abi,
      functionName: 'getRail',
      args: [railId],
      blockNumber: commit.block,
    }),
  ])
  same(initial.from, payer)
  same(initial.to, order.payee)
  same(initial.operator, fwss.address)
  same(initial.token, usdfc.address)
  check(
    initial.paymentRate === paymentRate &&
      initial.lockupPeriod <= period &&
      initial.lockupFixed + paymentRate * initial.lockupPeriod <= cap,
    'initial rail terms',
  )
  check(!approval[0] && account[2] === 0n, 'active approval or ongoing lockup')
  check(
    BigInt(acceptedAt) <= block.timestamp + 60n,
    'commit predates authorization',
  )
  let fixed = 0n,
    recurring = 0n,
    settled = commit.block,
    finalized = false,
    operatorCommission = 0n,
    net = 0n,
    networkFee = 0n
  const settlementLogs = [...termination.pay, ...(settlement?.pay ?? [])]
  if (settlement)
    check(
      settlement.pay.some(
        (e) => e.eventName === 'RailSettled' && e.args.railId === railId,
      ),
      'missing settlement',
    )
  for (const ev of [...commit.pay, ...settlementLogs]) {
    if (ev.eventName === 'RailFinalized' && ev.args.railId === railId)
      finalized = true
    if (ev.eventName === 'RailOneTimePaymentProcessed') {
      const a = ev.args
      check(a.railId === railId, 'foreign fee')
      fixed += a.netPayeeAmount + a.operatorCommission + a.networkFee
      operatorCommission += a.operatorCommission
      net += a.netPayeeAmount
      networkFee += a.networkFee
    }
    if (ev.eventName === 'RailSettled') {
      const a = ev.args
      check(
        a.railId === railId && a.settledUpTo >= settled,
        'foreign or stale settlement',
      )
      recurring += a.totalSettledAmount
      settled = a.settledUpTo
      operatorCommission += a.operatorCommission
      net += a.totalNetPayeeAmount
      networkFee += a.networkFee
    }
  }
  check(
    net + networkFee + operatorCommission === fixed + recurring,
    'event sums',
  )
  if (!finalized) {
    const state = await rpc.readContract({
      address: pay.address,
      abi: pay.abi,
      functionName: 'getRail',
      args: [railId],
      blockNumber,
    })
    check(
      state.endEpoch === stop.endEpoch && state.settledUpTo === settled,
      'unreconciled epochs',
    )
  }
  return {
    ...reconcile({
      fixed,
      recurring,
      funds: account[0],
      locked: account[1],
      settled,
      end: stop.endEpoch,
      finalized,
    }),
    acceptedAt,
    refs,
    chain: 314159,
    block: blockNumber.toString(),
    commitBlock: commit.block.toString(),
    railId: railId.toString(),
    dataSetId: ds.dataSetId.toString(),
    pieceCid: piece.toString(),
    downloadSha256: hash(sample(order.payer)),
    paymentRate: paymentRate.toString(),
    net: net.toString(),
    networkFee: networkFee.toString(),
    operatorCommission: operatorCommission.toString(),
    operatorRevoked: true,
  }
}
export type Report = Awaited<ReturnType<typeof observe>>

// A signed observation is an issuer statement. Check its internal arithmetic even
// offline. Only observe() can corroborate the statement using chain history.
const unit = z.string().regex(/^(0|[1-9][0-9]{0,77})$/)
const tx = z.string().regex(/^0x[0-9a-f]{64}$/)
const reportSchema = z.strictObject({
  settlement: z.enum(['partial', 'final', 'terminated-pending']),
  fixed: unit,
  recurring: unit,
  charged: unit,
  locked: unit,
  available: unit,
  settledUpTo: unit,
  endEpoch: unit,
  unsettledEpochs: unit,
  acceptedAt: z.number().int().positive(),
  chain: z.literal(314159),
  operatorRevoked: z.literal(true),
  refs: z.strictObject({
    deposit: tx,
    commit: tx,
    termination: tx,
    settlement: tx.nullable(),
    revocation: tx,
  }),
  block: unit,
  commitBlock: unit,
  railId: unit,
  dataSetId: unit,
  pieceCid: z.string(),
  downloadSha256: z.string(),
  paymentRate: unit,
  net: unit,
  networkFee: unit,
  operatorCommission: unit,
})
export function validateReport(
  report: unknown,
  order: Order,
): asserts report is Report {
  const r = reportSchema.parse(report)
  check(new Set(Object.values(r.refs)).size === 5, 'repeated transaction')
  check(
    r.pieceCid === order.pieceCid &&
      r.downloadSha256 === hash(sample(order.payer)),
    'download evidence',
  )
  check(
    BigInt(r.commitBlock) <= BigInt(r.settledUpTo) &&
      BigInt(r.commitBlock) <= BigInt(r.block),
    'epoch order',
  )
  check(BigInt(r.paymentRate) > 0n && BigInt(r.paymentRate) <= rate, 'rate')
  check(
    BigInt(r.net) + BigInt(r.operatorCommission) + BigInt(r.networkFee) ===
      BigInt(r.charged),
    'amount breakdown',
  )
  const expected = reconcile({
    fixed: BigInt(r.fixed),
    recurring: BigInt(r.recurring),
    funds: BigInt(r.locked) + BigInt(r.available),
    locked: BigInt(r.locked),
    settled: BigInt(r.settledUpTo),
    end: BigInt(r.endEpoch),
    finalized: r.settlement === 'final',
  })
  for (const [key, v] of Object.entries(expected))
    check(r[key as keyof typeof expected] === v, 'settlement totals')
}

// Both endpoints are inclusive. Keep each range within 100 blocks.
export function* eventPages(first: bigint, last: bigint) {
  const size = 100n
  for (let start = first; start <= last; start += size) {
    const end = start + size - 1n
    yield { fromBlock: start, toBlock: end < last ? end : last }
  }
}

// Public transaction locators only. Never take amounts, epochs or status
// from the unsigned checkpoint report, even when regenerating that report.
const closings = new Map<string, Hex>([
  [
    '0x033f85117c4a7c7642be822e8fec3208689780587ac2b5095124a6a13992c841',
    '0x1c5d693e3fac13ef45ae10efdd35296e8d299b6ac16b4b91e2052f6917e4c555',
  ],
  [
    '0x0b9d27cb5e28be5d1249763df214440c69e543ef7e6cf365eee3396c6db76af0',
    '0x764cdf24bd7b500f6243fa56d0246f1d841970213ee328bcccf2e9ec75bb2324',
  ],
])

export async function closingEvidence(
  rpc: HistoryClient,
  hash: Hex,
  report: Report,
  through: bigint,
) {
  const tx = await readTx(rpc, hash)
  check(
    tx.block > BigInt(report.block) && tx.block <= through,
    'finalization outside interval',
  )
  const railId = BigInt(report.railId)
  const closed = one(
    tx.pay.filter((e) => e.eventName === 'RailFinalized'),
    'finalization',
  )
  const paid = one(
    tx.pay.filter((e) => e.eventName === 'RailSettled'),
    'closing settlement',
  )
  const a = paid.args
  check(
    closed.args.railId === railId && a.railId === railId,
    'closing rail mismatch',
  )
  check(
    a.settledUpTo === BigInt(report.endEpoch) &&
      a.totalNetPayeeAmount + a.operatorCommission + a.networkFee ===
        a.totalSettledAmount,
    'closing settlement mismatch',
  )
  const [block, before] = await Promise.all([
    rpc.getBlock({ blockNumber: tx.block }),
    rpc.readContract({
      address: pay.address,
      abi: pay.abi,
      functionName: 'getRail',
      args: [railId],
      blockNumber: tx.block - 1n,
    }),
  ])
  check(
    block.number === tx.block &&
      block.hash === tx.blockHash &&
      block.transactions[tx.index] === hash,
    'finalization block mismatch',
  )
  check(
    before.endEpoch === BigInt(report.endEpoch) &&
      before.settledUpTo === BigInt(report.settledUpTo),
    'unaccounted intermediate settlement',
  )
  return {
    amount: a.totalSettledAmount,
    settled: a.settledUpTo,
    finalization: { block: tx.block.toString(), transaction: hash },
  }
}

// Historical receipts are immutable. Follow the same rail through later settlements
// using a single block height for events, balances, operator and rail state.
export async function follow(order: Order, report: Report, atBlock?: bigint) {
  validateReport(report, order)
  return withHistory((rpc) => followAt(rpc, order, report, atBlock))
}
async function followAt(
  rpc: HistoryClient,
  order: Order,
  report: Report,
  atBlock?: bigint,
) {
  const fromBlock = BigInt(report.block) + 1n
  const blockNumber = atBlock ?? (await rpc.getBlockNumber({ cacheTime: 0 }))
  check(blockNumber >= fromBlock - 1n, 'RPC behind snapshot')
  const payer = getAddress(order.payer),
    railId = BigInt(report.railId)
  const [balance, approval] = await Promise.all([
    rpc.readContract({
      address: pay.address,
      abi: pay.abi,
      functionName: 'accounts',
      args: [usdfc.address, payer],
      blockNumber,
    }),
    rpc.readContract({
      address: pay.address,
      abi: pay.abi,
      functionName: 'operatorApprovals',
      args: [usdfc.address, payer, fwss.address],
      blockNumber,
    }),
  ])
  check(!approval[0] && balance[2] === 0n, 'payer no longer isolated')
  const end = BigInt(report.endEpoch)
  let settled = BigInt(report.settledUpTo),
    recurring = BigInt(report.recurring),
    finalized = report.settlement === 'final'
  const transactions = new Set<string>()
  let finalization: { block: string; transaction: Hex } | null = null
  const closing = closings.get(report.refs.commit)
  if (!finalized && closing) {
    const proof = await closingEvidence(rpc, closing, report, blockNumber)
    settled = proof.settled
    recurring += proof.amount
    finalization = proof.finalization
    transactions.add(closing)
    finalized = true
  } else if (!finalized) {
    // If no funds or epochs changed, a fresh rail read corroborates the snapshot.
    const current = await rpc
      .readContract({
        address: pay.address,
        abi: pay.abi,
        functionName: 'getRail',
        args: [railId],
        blockNumber,
      })
      .catch(() => null)
    if (
      !current ||
      current.endEpoch !== end ||
      current.settledUpTo !== settled ||
      balance[0] !== cap - BigInt(report.charged) ||
      balance[1] !== BigInt(report.locked)
    ) {
      check(
        blockNumber - fromBlock <= 100000n,
        'long interval requires an archival review',
      )
      for (const page of eventPages(fromBlock, blockNumber)) {
        const events = await rpc.getContractEvents({
          address: pay.address,
          abi: pay.abi,
          eventName: 'RailSettled',
          args: { railId },
          ...page,
          strict: true,
        })
        for (const e of events) {
          const a = e.args
          check(
            a.railId === railId &&
              a.settledUpTo >= settled &&
              a.totalNetPayeeAmount + a.operatorCommission + a.networkFee ===
                a.totalSettledAmount,
            'later settlement mismatch',
          )
          settled = a.settledUpTo
          recurring += a.totalSettledAmount
          transactions.add(e.transactionHash)
        }
        const finals = await rpc.getContractEvents({
          address: pay.address,
          abi: pay.abi,
          eventName: 'RailFinalized',
          args: { railId },
          ...page,
          strict: true,
        })
        for (const e of finals) {
          check(
            !finalized && e.args.railId === railId,
            'unexpected finalization',
          )
          finalized = true
          finalization = {
            block: e.blockNumber.toString(),
            transaction: e.transactionHash,
          }
          transactions.add(e.transactionHash)
        }
      }
    }
    if (!finalized)
      check(
        current && current.settledUpTo === settled && current.endEpoch === end,
        'latest rail disagreement',
      )
  }
  const totals = reconcile({
    fixed: BigInt(report.fixed),
    recurring,
    locked: balance[1],
    funds: balance[0],
    settled,
    end,
    finalized,
  })
  let preview = null
  if (!finalized && settled < end) {
    try {
      const { result } = await rpc.simulateContract({
        address: pay.address,
        abi: pay.abi,
        functionName: 'settleRail',
        args: [railId, end],
        blockNumber,
        account: payer,
      })
      preview = {
        amount: String(result[0]),
        through: String(result[4]),
        note: result[5],
      }
    } catch (e) {
      const reason =
        e instanceof BaseError
          ? e.walk((cause) => cause instanceof ContractFunctionRevertedError)
          : null
      if (
        !(reason instanceof ContractFunctionRevertedError) ||
        reason.data?.errorName !== 'NoProgressInSettlement' ||
        reason.data.args?.[0] !== railId ||
        reason.data.args?.[2] !== settled
      )
        throw e
      preview = {
        amount: '0',
        through: String(settled),
        note: 'NoProgressInSettlement',
      }
    }
  }
  return {
    ...totals,
    block: blockNumber.toString(),
    railId: report.railId,
    transactions: [...transactions],
    finalization,
    preview,
  }
}
