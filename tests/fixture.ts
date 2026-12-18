import { createPrivateKey, createPublicKey } from 'node:crypto'
import { Wallet } from 'ethers'
import { did, grant, invoke } from '../src/tokens.ts'
import { preview } from '../src/wallet.ts'
import { quoteHash } from '../src/service.ts'

// Public predictable fixtures. Never use these identities with funds.
export const testKey = (n: number) =>
  createPrivateKey({
    format: 'der',
    type: 'pkcs8',
    key: Buffer.concat([
      Buffer.from('302e020100300506032b657004220420', 'hex'),
      Buffer.alloc(32, n),
    ]),
  })
export async function fixture() {
  const owner = testKey(1),
    agent = testKey(2),
    issuer = testKey(3)
  const wallet = new Wallet('0x' + '04'.repeat(32))
  const start = 1800000000,
    end = start + 604800
  const resource = 'urn:veridex:calibration:reports'
  const scope = { resource, executor: did(issuer), budget: 5000000, start, end }
  const quote = {
    resource,
    provider: 'fixture-provider',
    expires: start + 900,
    setup: 500000,
    accrual: 1500000,
    windDown: 1000000,
  }
  const proof = grant(owner, did(agent), scope, Buffer.alloc(16, 5))
  const typed = preview(proof, createPublicKey(owner))
  const approval = await wallet.signTypedData(
    typed.domain,
    typed.types,
    typed.value,
  )
  const binding = {
    owner: createPublicKey(owner),
    agent: createPublicKey(agent),
    service: issuer,
    wallet: wallet.address,
    resource,
    clock: () => start,
    currentQuote: () => quote,
  }
  const args = {
    resource,
    executor: scope.executor,
    maxMicroUsdfc: 3000000,
    quoteHash: quoteHash(quote),
  }
  const issue = (n: number, change: Partial<typeof args> = {}, expiry = end) =>
    invoke(
      agent,
      proof,
      did(owner),
      { ...args, ...change },
      expiry,
      Buffer.alloc(16, n),
    )
  const input = { proof, request: issue(6), approval }
  return {
    input,
    issue,
    owner,
    agent,
    issuer,
    scope,
    binding,
    typed,
    quote,
    wallet,
  }
}
