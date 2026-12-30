import { createPublicKey } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { id } from '../src/tokens.ts'
import { service, verifyReceipt } from '../src/service.ts'
import { fixture } from '../tests/fixture.ts'

const { input, binding, issue, issuer, typed } = await fixture()
const svc = service(':memory:', binding)
try {
  const dryRun = svc.dryRun(input)
  const result = svc.reserve(input)
  assert.equal(result.status, 'reserved')
  const verified = verifyReceipt(
    result.evidence,
    createPublicKey(issuer),
    input,
  )
  const replay = svc.reserve(input)
  assert.equal(replay.status, 'replay')
  const denied = issue(7)
  assert.throws(() => svc.reserve({ ...input, request: denied }), /budget/)
  svc.revoke(input.proof)
  assert.throws(() => svc.reserve({ ...input, request: issue(8) }), /revoked/)
  console.log({
    mode: 'offline fixtures',
    budgetMicroUsdfc: typed.value.budgetMicroUSDFC,
    dryRun,
    verified,
    retry: replay.status,
    secondPurchase: 'denied: budget',
    afterRevocation: 'denied: revoked',
  })
  if (process.argv.includes('--fixtures')) {
    const record = (bytes: Uint8Array) => ({
      cid: id(bytes),
      dagCborHex: Buffer.from(bytes).toString('hex'),
    })
    writeFileSync(
      new URL('../fixtures/issuer.pub', import.meta.url),
      createPublicKey(issuer).export({ format: 'pem', type: 'spki' }),
    )
    const vector = {
      version: 1,
      clock: binding.clock(),
      quote: binding.currentQuote(),
      wallet: binding.wallet,
      approval: input.approval,
      typed,
      delegation: record(input.proof),
      invocation: record(input.request),
      reservation: record(result.evidence),
      secondInvocation: record(denied),
      expected: ['eligible', 'reserved', 'replay', 'budget'],
    }
    writeFileSync(
      new URL('../fixtures/reservation.json', import.meta.url),
      JSON.stringify(vector, null, 2) + '\n',
    )
  }
} finally {
  svc.close()
}
