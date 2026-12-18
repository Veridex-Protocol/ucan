// Only a disposable Calibration payer, never a production wallet.
import { readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs'
import { realpathSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { Synapse, calibration } from '@filoz/synapse-sdk'
import { getAddress, http, type Hex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { getChainId, waitForTransactionReceipt } from 'viem/actions'
import { requireThat } from './src/tokens.ts'

const [action = 'status', directory] = process.argv.slice(2)
const payload = Buffer.alloc(
  4096,
  'Veridex public Calibration storage probe v1\n',
)
const cap = 10n ** 18n,
  rate = 2_000_000_000_000n,
  period = 86400n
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
  const packagePath = realpathSync(import.meta.dirname)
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
  if (action === 'fund' || action === 'upload') {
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
    write('upload-start', {
      costs,
      provider: ctx.serviceProvider,
      providerId: ctx.provider.id,
      payee: ctx.provider.payee,
    })
    const result = await ctx.upload(payload, {
      onPiecesAdded: (hash) => write('commit', { hash }),
    })
    requireThat(
      result.complete &&
        result.requestedCopies === 1 &&
        result.copies.length === 1 &&
        result.copies[0].isNewDataSet,
      'Incomplete or reused data set',
    )
    const { providerId, dataSetId, pieceId } = result.copies[0]
    return write('uploaded', {
      providerId,
      dataSetId,
      pieceId,
      pieceCid: result.pieceCid.toString(),
      size: result.size,
    })
  }
  const u = read('uploaded')
  requireThat(
    u.payer === payer && u.operator === operator,
    'Demo identity mismatch',
  )
  const dataSetId = BigInt(u.dataSetId)
  if (action === 'verify') {
    const block = await wait(read('commit').hash)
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
