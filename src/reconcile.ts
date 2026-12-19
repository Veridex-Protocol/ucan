import { z } from 'zod'
import { calibration } from '@filoz/synapse-sdk'
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  getAddress,
  http,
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
const rpc = createPublicClient({
  chain: calibration,
  transport: http(calibration.rpcUrls.default.http[0]),
})
async function readTx(tx: Hex) {
  check(/^0x[0-9a-fA-F]{64}$/.test(tx), 'invalid hash')
  const receipt = await rpc.getTransactionReceipt({ hash: tx })
  check(
    receipt.status === 'success' && receipt.transactionHash === tx,
    'transaction failed',
  )
  const logs = (address: Hex) =>
    receipt.logs.filter((l) => isAddressEqual(l.address, address))
  return {
    hash: tx,
    block: receipt.blockNumber,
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
  check((await rpc.getChainId()) === 314159, 'Calibration only')
  const payer = getAddress(order.payer)
  const [deposit, commit, termination, settlement, revocation, piece] =
    await Promise.all([
      readTx(refs.deposit),
      readTx(refs.commit),
      readTx(refs.termination),
      refs.settlement ? readTx(refs.settlement) : null,
      readTx(refs.revocation),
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

// Both endpoints are inclusive. Stay below the Calibration RPC's 360-block limit.
export function* eventPages(first: bigint, last: bigint) {
  const size = 300n
  for (let start = first; start <= last; start += size) {
    const end = start + size - 1n
    yield { fromBlock: start, toBlock: end < last ? end : last }
  }
}

// Historical receipts are immutable. Follow the same rail through later settlements
// using a single block height for events, balances, operator and rail state.
export async function follow(order: Order, report: Report, atBlock?: bigint) {
  validateReport(report, order)
  check((await rpc.getChainId()) === 314159, 'Calibration only')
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
  if (!finalized) {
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
