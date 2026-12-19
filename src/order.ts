import { createHash, createPublicKey, generateKeyPairSync } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { encode, decode } from '@ipld/dag-cbor'
import { Wallet } from 'ethers'
import { calculate } from '@filoz/synapse-core/piece'
import { calibration } from '@filoz/synapse-sdk'
import { identity, walletPreview, type Principal } from './native.ts'
import {
  grantData,
  requestData,
  did,
  id,
  purchase,
  requireThat,
  type Grant,
} from './tokens.ts'
import { service, quoteHash } from './service.ts'
import { strict as assert } from 'node:assert'

export const cap = 10n ** 18n,
  rate = 2_000_000_000_000n,
  period = 86400n
export const budget = 1_000_000
export const clock = () => Math.floor(Date.now() / 1000)
export const hash = (data: Uint8Array) =>
  createHash('sha256').update(data).digest('hex')
export const sample = (payer: string) =>
  Buffer.alloc(
    4096,
    'Veridex Calibration public UCAN purchase v1 ' + payer + '\n',
  )
export async function terms(payer: string, provider: string, payee: string) {
  const { fwss, filecoinPay, usdfc } = calibration.contracts
  return {
    chain: 314159,
    payer,
    provider,
    providerId: '2',
    payee,
    operator: fwss.address,
    pay: filecoinPay.address,
    token: usdfc.address,
    pieceCid: (await calculate(sample(payer))).toString(),
    copies: 1,
    cdn: false,
    maxRate: rate.toString(),
    maxLockup: cap.toString(),
    maxPeriod: period.toString(),
  }
}
export type Order = Awaited<ReturnType<typeof terms>>
export function quoteFor(order: Order, expires: number) {
  // Reserve the full isolated funded balance including setup, accrual and possible wind-down.
  return {
    resource: 'urn:veridex:calibration:' + hash(encode(order)),
    provider: order.provider,
    expires,
    setup: 0,
    accrual: 0,
    windDown: budget,
  }
}
export async function authorize(
  dir: string,
  method: 'evm' | 'passkey',
  order: Order,
) {
  const keys = generateKeyPairSync('ed25519')
  const executor = did(keys.publicKey)
  const agentWallet = Wallet.createRandom()
  const agent = { kind: 'evm' as const, address: agentWallet.address }
  const start = clock(),
    end = start + 604800
  const quote = quoteFor(order, start + 1800)
  const scope = { executor, budget, resource: quote.resource, start, end }
  const build = (owner: Principal): Grant => ({
    ...grantData(identity(owner), identity(agent), scope),
    cmd: purchase,
  })
  let owner: Principal, proof: Uint8Array
  if (method === 'evm') {
    const wallet = Wallet.createRandom()
    owner = { kind: 'evm', address: wallet.address }
    const p = walletPreview(owner, build(owner))
    proof = p.finish(await wallet.signTypedData(p.domain, p.types, p.value))
  } else {
    const { signVirtual } = await import('./virtual.ts')
    const signed = await signVirtual(build)
    owner = signed.owner
    proof = signed.proof
  }
  async function invoke() {
    const req = requestData(
      identity(agent),
      proof,
      identity(owner),
      {
        executor,
        resource: quote.resource,
        maxMicroUsdfc: budget,
        quoteHash: quoteHash(quote),
      },
      quote.expires,
    )
    const p = walletPreview(agent, { ...req, cmd: purchase })
    return p.finish(await agentWallet.signTypedData(p.domain, p.types, p.value))
  }
  const request = await invoke(),
    input = { proof, request }
  // Provision one trusted enrollment per disposable payer. No caller-supplied account selection.
  const root = {
    executor,
    owner,
    agent,
    order,
    publicKey: keys.publicKey.export({ type: 'spki', format: 'der' }),
  }
  const pin = id(encode(root))
  const binding = {
    mode: 'native' as const,
    action: purchase,
    owner,
    agent,
    service: keys.privateKey,
    resource: scope.resource,
    clock,
    currentQuote: () => quote,
  } as const
  const db = dir + '/ledger.sqlite'
  const s = service(db, binding)
  try {
    assert.equal(s.dryRun(input).status, 'eligible')
    const result = s.reserve(input)
    assert.equal(result.status, 'reserved')
    assert.equal(s.reserve(input).status, 'replay')
    const competing = { proof, request: await invoke() }
    assert.throws(() => s.reserve(competing), /budget/)
    const auth = { root, proof, request, quote, hold: result.evidence }
    writeFileSync(
      dir + '/executor.pem',
      keys.privateKey.export({ format: 'pem', type: 'pkcs8' }),
      { mode: 0o600, flag: 'wx' },
    )
    writeFileSync(dir + '/auth.cbor', encode(auth), { flag: 'wx' })
    writeFileSync(dir + '/trust.txt', pin, { flag: 'wx' })
    console.log('Trusted enrollment', pin, 'Invocation', id(request))
    return {
      auth,
      claim() {
        const claimed = s.claim(input)
        assert.equal(claimed.status, 'claimed')
        assert.throws(() => s.claim(input), /already claimed/)
      },
      submitted(tx: string) {
        s.submitted(request, tx, proof)
        const peer = service(db, binding)
        try {
          for (const svc of [s, peer])
            assert.throws(() => svc.reserve(competing), /revoked/)
        } finally {
          peer.close()
        }
        console.log(
          'Recorded transaction and rejected new work on both service connections',
        )
      },
      close: () => s.close(),
    }
  } catch (e) {
    s.close()
    throw e
  }
}
export type Authorization = Awaited<ReturnType<typeof authorize>>['auth']
export function loadAuth(dir: string) {
  const a = decode(readFileSync(dir + '/auth.cbor')) as Authorization
  requireThat(
    id(encode(a.root)) === readFileSync(dir + '/trust.txt', 'utf8'),
    'enrollment',
  )
  requireThat(
    did(
      createPublicKey({
        format: 'der',
        type: 'spki',
        key: Buffer.from(a.root.publicKey),
      }),
    ) === a.root.executor,
    'executor',
  )
  return a
}
