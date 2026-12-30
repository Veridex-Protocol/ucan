// Only a disposable Calibration payer, never a production wallet.
import { readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs'
import { realpathSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { Synapse, calibration } from '@filoz/synapse-sdk'
import { getTransactionReceipt } from 'viem/actions'
import {
  authorize,
  loadAuth,
  terms,
  cap,
  rate,
  period,
  sample,
} from '../src/order.ts'
import { existsSync } from 'node:fs'
import {
  getAddress,
  http,
  parseEventLogs,
  isAddressEqual,
  type Hex,
} from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { getChainId, waitForTransactionReceipt } from 'viem/actions'
import { DatabaseSync } from 'node:sqlite'
import { validateOrder } from '../src/execution.ts'
import { id, requireThat } from '../src/tokens.ts'

const [action = 'status', directory] = process.argv.slice(2)
const format = (x: unknown) =>
  JSON.stringify(x, (_, v) => (typeof v === 'bigint' ? String(v) : v), 2)
async function main() {
  requireThat(
    directory?.startsWith('/'),
    'Use an absolute disposable directory outside the repository',
  )
  const parent = realpathSync(
    directory.substring(0, directory.lastIndexOf('/')) || '/',
  )
  const packagePath = realpathSync(new URL('..', import.meta.url))
  requireThat(
    !parent.startsWith(packagePath) && !directory.includes('/../'),
    'Use a separate test directory',
  )
  const keyFile = directory + '/key'
  if (action === 'init') {
    mkdirSync(directory, { mode: 0o700 })
    writeFileSync(keyFile, generatePrivateKey(), { mode: 0o600, flag: 'wx' })
  }
  requireThat(
    (statSync(keyFile).mode & 0o077) === 0,
    'Require private key file mode 0600',
  )
  const account = privateKeyToAccount(
    readFileSync(keyFile, 'utf8').trim() as Hex,
  )
  const payer = account.address
  const marker = directory + '/calibration-payer.txt'
  if (action === 'init') {
    writeFileSync(marker, payer, { flag: 'wx' })
    return console.log(payer)
  }
  requireThat(
    readFileSync(marker, 'utf8') === payer,
    'Use only a disposable demo payer',
  )
  const payload = sample(payer)
  const s = Synapse.create({
    chain: calibration,
    source: 'veridex-ucan',
    account,
    transport: http(calibration.rpcUrls.default.http[0]),
  })
  requireThat(
    calibration.id === 314159 && (await getChainId(s.readClient)) === 314159,
    'Calibration only',
  )
  const operator = calibration.contracts.fwss.address
  const token = calibration.contracts.usdfc.address
  const pay = calibration.contracts.filecoinPay.address
  const write = (stage: string, data: object) => {
    const out = format({
      stage,
      chain: 314159,
      payer,
      operator,
      token,
      pay,
      ...data,
    })
    writeFileSync(directory + '/' + stage + '.json', out + '\n', { flag: 'wx' })
    console.log(out)
  }
  const read = (stage: string) =>
    JSON.parse(readFileSync(directory + '/' + stage + '.json', 'utf8'))
  const wait = async (hash: Hex) => {
    const tx = await waitForTransactionReceipt(s.readClient, {
      hash,
      timeout: 240000,
    })
    requireThat(tx.status === 'success', 'Transaction reverted')
    return tx.blockNumber
  }
  const balances = async () => ({
    fil: await s.payments.walletBalance(),
    usdfc: await s.payments.walletBalance({ token: 'USDFC' }),
    filecoinPay: await s.payments.accountInfo(),
    approval: await s.payments.serviceApproval(),
    rails: await s.payments.getRailsAsPayer(),
  })
  const b = await balances()
  if (action === 'status')
    return console.log(format({ payer, operator, token, pay, ...b }))
  if (action === 'fund' || action === 'buy-evm' || action === 'buy-passkey') {
    requireThat(!b.rails.length, 'Use a fresh payer')
    const ctx = await s.storage.createContext({
      providerId: 2n,
      withCDN: false,
    })
    requireThat(ctx.dataSetId == null, 'Only new data sets')
    const { costs } = await s.storage.prepare({
      context: ctx,
      pieceSizes: [BigInt(payload.length)],
    })
    const { pricing } = await s.storage.getStorageInfo()
    requireThat(
      pricing.priceList.lockups.defaultLockupPeriod <= period &&
        costs.rates.perEpoch < rate &&
        costs.lockups.total + costs.fees.total <= cap,
      'Cost above demo cap',
    )
    if (action === 'fund') {
      requireThat(
        !b.filecoinPay.funds && b.usdfc >= cap && !b.approval.isApproved,
        'Require unused payer with 1 tUSDFC',
      )
      write('fund-start', { costs })
      const hash = await s.payments.depositWithPermitAndApproveOperator({
        amount: cap,
        operator,
        rateAllowance: rate,
        lockupAllowance: cap,
        maxLockupPeriod: period,
      })
      write('deposit', { hash })
      return write('funded', { block: await wait(hash), ...(await balances()) })
    }
    requireThat(
      read('funded').payer === payer &&
        b.approval.isApproved &&
        b.approval.rateAllowance === rate &&
        b.approval.lockupAllowance === cap &&
        b.approval.maxLockupPeriod === period &&
        !costs.depositNeeded,
      'Check operator caps and deposit',
    )
    requireThat(
      b.filecoinPay.funds === cap &&
        b.filecoinPay.availableFunds === cap &&
        ctx.provider.id === 2n,
      'isolated payer',
    )
    write('upload-start', {
      costs,
      provider: ctx.serviceProvider,
      providerId: ctx.provider.id,
      payee: ctx.provider.payee,
    })
    const order = await terms(payer, ctx.serviceProvider, ctx.provider.payee)
    const op = await authorize(
      directory,
      action === 'buy-evm' ? 'evm' : 'passkey',
      order,
    )
    try {
      const stored = await ctx.store(payload)
      requireThat(
        stored.pieceCid.toString() === order.pieceCid &&
          stored.size === payload.length,
        'wrong piece',
      )
      op.claim()
      const committed = await ctx.commit({
        pieces: [{ pieceCid: stored.pieceCid }],
        onSubmitted(hash) {
          op.submitted(hash)
          write('commit', { hash })
          if (process.argv.includes('--stop-after-submit'))
            throw Error('simulated disconnect')
        },
      })
      requireThat(
        committed.isNewDataSet && committed.pieceIds.length === 1,
        'incomplete',
      )
      if (
        committed.confirmedTxHash &&
        committed.confirmedTxHash !== committed.txHash
      )
        write('replacement', { hash: committed.confirmedTxHash })
    } catch (e) {
      if (
        !process.argv.includes('--stop-after-submit') ||
        !existsSync(directory + '/commit.json')
      )
        throw e
      console.log(
        'Interrupted after broadcast. Run recover to verify chain state.',
      )
      return
    } finally {
      op.close()
    }
  }
  const commitHash = () =>
    read(existsSync(directory + '/replacement.json') ? 'replacement' : 'commit')
      .hash as Hex
  if (
    action === 'recover' ||
    action === 'buy-evm' ||
    action === 'buy-passkey'
  ) {
    const a = loadAuth(directory)
    const order = a.root.order
    requireThat(
      order.payer === payer && order.operator === operator,
      'payee binding',
    )
    const db = new DatabaseSync(directory + '/ledger.sqlite', {
      readOnly: true,
    })
    const row = db
      .prepare('SELECT tx,accepted_at FROM submissions WHERE invocation=?')
      .get(id(a.request))
    db.close()
    requireThat(
      row && typeof row.accepted_at === 'number' && typeof row.tx === 'string',
      'Unknown broadcast. Reconcile manually before taking any action.',
    )
    await validateOrder(
      a,
      readFileSync(directory + '/trust.txt', 'utf8'),
      row.accepted_at,
    )
    if (!existsSync(directory + '/commit.json'))
      write('commit', { hash: row.tx })
    requireThat(read('commit').hash === row.tx, 'unexpected submission')
    const hash = commitHash()
    await wait(hash)
    const tx = await getTransactionReceipt(s.readClient, { hash })
    const fwss = calibration.contracts.fwss
    const events = parseEventLogs({
      abi: fwss.abi,
      logs: tx.logs.filter((l) => isAddressEqual(l.address, fwss.address)),
    })
    const created = events.filter((l) => l.eventName === 'DataSetCreated')
    const pieces = events.filter((l) => l.eventName === 'PieceAdded')
    requireThat(
      created.length === 1 && pieces.length === 1,
      'expected one data set and piece',
    )
    const d = created[0].args,
      p = pieces[0].args
    const { calculate } = await import('@filoz/synapse-core/piece')
    const piece = await calculate(payload)
    requireThat(
      isAddressEqual(d.payer, payer) &&
        d.providerId === 2n &&
        isAddressEqual(d.serviceProvider, getAddress(order.provider)) &&
        isAddressEqual(d.payee, getAddress(order.payee)) &&
        d.dataSetId === p.dataSetId &&
        p.pieceCid.data === '0x' + Buffer.from(piece.bytes).toString('hex') &&
        order.pieceCid === piece.toString(),
      'commit evidence',
    )
    if (existsSync(directory + '/uploaded.json'))
      return console.log('Already recovered', d.dataSetId)
    return write('uploaded', {
      dataSetId: d.dataSetId,
      providerId: d.providerId,
      pieceId: p.pieceId,
      pieceCid: piece.toString(),
      size: payload.length,
      railId: d.pdpRailId,
    })
  }
  const u = read('uploaded')
  requireThat(
    u.payer === payer && u.operator === operator,
    'Demo identity mismatch',
  )
  const dataSetId = BigInt(u.dataSetId)
  if (action === 'verify') {
    const block = await wait(commitHash())
    const ctx = await s.storage.createContext({ dataSetId })
    const provider = read('upload-start')
    requireThat(
      ctx.provider.id === BigInt(u.providerId) &&
        ctx.serviceProvider === provider.provider,
      'Provider mismatch',
    )
    const bytes = await ctx.download({ pieceCid: u.pieceCid })
    requireThat(payload.equals(bytes), 'Download mismatch')
    requireThat(b.rails.length === 1, 'Expected one storage rail')
    const railId = b.rails[0].railId
    requireThat(railId === BigInt(u.railId), 'rail link')
    const rail = await s.payments.getRail({ railId })
    requireThat(
      getAddress(rail.from) === payer &&
        getAddress(rail.operator) === getAddress(operator) &&
        getAddress(rail.token) === getAddress(token) &&
        getAddress(rail.to) === getAddress(provider.payee) &&
        rail.paymentRate > 0n &&
        rail.paymentRate <= rate &&
        rail.lockupPeriod <= period &&
        rail.lockupFixed + rail.paymentRate * rail.lockupPeriod <= cap,
      'Rail mismatch',
    )
    return write('verified', {
      block,
      dataSetId,
      railId,
      rail,
      downloadSha256: createHash('sha256').update(bytes).digest('hex'),
    })
  }
  if (action === 'terminate') {
    const v = read('verified')
    requireThat(
      v.payer === payer &&
        v.dataSetId === u.dataSetId &&
        b.rails.length === 1 &&
        b.rails[0].railId === BigInt(v.railId) &&
        !b.rails[0].isTerminated,
      'Only verified demo rail',
    )
    write('termination-start', { dataSetId })
    const result = await s.storage.terminateService({
      dataSetId,
      onSubmitted: (hash) => write('termination-submission', { hash }),
    })
    write('termination', result)
    return write('after-termination', await balances())
  }
  if (action === 'settle') {
    const terminated = read('termination')
    const railId = BigInt(read('verified').railId)
    const untilEpoch = BigInt(terminated.endEpoch)
    requireThat(
      terminated.dataSetId === u.dataSetId &&
        b.rails.length === 1 &&
        b.rails[0].railId === railId &&
        b.rails[0].isTerminated &&
        b.rails[0].endEpoch === untilEpoch,
      'Check terminated rail',
    )
    const amounts = await s.payments.getSettlementAmounts({
      railId,
      untilEpoch,
    })
    write('settle-start', { railId, untilEpoch, amounts })
    const hash = await s.payments.settle({ railId, untilEpoch })
    write('settlement', { hash })
    return write('after-settlement', {
      block: await wait(hash),
      ...(await balances()),
    })
  }
  if (action === 'revoke') {
    requireThat(
      read('termination').dataSetId === u.dataSetId &&
        b.rails.every((r) => r.isTerminated) &&
        b.approval.isApproved,
      'Check termination',
    )
    write('revoke-start', { dataSetId })
    const hash = await s.payments.revokeService({ service: operator })
    write('revocation', { hash })
    const block = await wait(hash)
    const final = await balances()
    requireThat(
      !final.approval.isApproved && final.filecoinPay.lockupRate === 0n,
      'Check revocation and lockup rate',
    )
    return write('closed', { block, ...final })
  }
  throw Error('Unknown stage')
}
main().catch((e) => {
  // Do not serialize SDK request objects or permit signatures.
  console.error(String(e.message).split('\n')[0].slice(0, 180))
  process.exitCode = 1
})
