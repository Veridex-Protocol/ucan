import { Wallet } from 'ethers'
import { generateKeyPairSync } from 'node:crypto'
import { grantData, requestData, did, id } from '../src/tokens.ts'
import { walletPreview, identity, type Account } from '../src/native.ts'
import { service, quoteHash, verifyReceipt } from '../src/service.ts'
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts'

// Fresh, unfunded wallets. No test payer or RPC required.
const ownerWallet = Wallet.createRandom()
const agentWallet = privateKeyToAccount(generatePrivateKey())
const owner: Account = { kind: 'evm', address: ownerWallet.address }
const agent: Account = { kind: 'evm', address: agentWallet.address }
const issuer = generateKeyPairSync('ed25519')
const resource = 'urn:veridex:calibration:reports'
const start = Math.floor(Date.now() / 1000),
  end = start + 604800
const executor = did(issuer.publicKey)
const quote = {
  resource,
  provider: 'local-only',
  setup: 500000,
  accrual: 1500000,
  windDown: 1000000,
  expires: start + 900,
}
const terms = grantData(identity(owner), identity(agent), {
  resource,
  executor,
  start,
  end,
  budget: 5000000,
})
const approval = walletPreview(owner, terms)
console.log('Owner preview', approval.value)
const proof = approval.finish(
  await ownerWallet.signTypedData(
    approval.domain,
    approval.types,
    approval.value,
  ),
)
const call = requestData(
  identity(agent),
  proof,
  identity(owner),
  { resource, executor, maxMicroUsdfc: 3000000, quoteHash: quoteHash(quote) },
  end,
)
const invocation = walletPreview(agent, call)
console.log('Agent preview', invocation.value)
const request = invocation.finish(
  await agentWallet.signTypedData({
    domain: invocation.domain,
    types: invocation.types,
    primaryType: 'Invocation',
    message: invocation.value,
  }),
)
const s = service(':memory:', {
  mode: 'native',
  owner,
  agent,
  service: issuer.privateKey,
  resource,
  clock: () => Math.floor(Date.now() / 1000),
  currentQuote: () => quote,
})
try {
  const result = s.reserve({ proof, request })
  if (result.status !== 'reserved') throw Error('Reservation failed')
  console.log(
    'Verified local evidence',
    id(result.evidence),
    verifyReceipt(result.evidence, issuer.publicKey, { proof, request }),
  )
} finally {
  s.close()
}
