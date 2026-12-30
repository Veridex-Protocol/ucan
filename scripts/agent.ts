// Offline acceptance scenario. Only public test identities, no payer or RPC.
import { createPublicKey } from 'node:crypto'
import assert from 'node:assert/strict'
import { flow, authenticator, ethereum } from '../tests/signing.ts'
import { decisionService } from '../src/decide.ts'
import { readDecision } from '../src/receipt.ts'
import { cid } from '../src/tokens.ts'
import { verifyReceipt } from '../src/service.ts'

const method = process.argv[2] ?? 'evm'
if (!['evm', 'passkey'].includes(method) || process.argv.length > 3)
  throw Error('Usage: node scripts/agent.ts [evm|passkey]')
const f = await flow(
  method === 'evm' ? ethereum(7) : authenticator(7),
  ethereum(8),
)
const svc = decisionService(':memory:', f.binding)
const key = createPublicKey(f.binding.service)
const proof = f.input.proof
async function order(n: number, expected: string) {
  const { token: request } = await f.agent.sign(f.invoke(proof, n))
  const result = svc.decide({ proof, request })
  const out = readDecision(
    result.receipt,
    key,
    f.agent.key,
    request,
    f.binding.clock(),
  )
  assert.equal(result.status, expected)
  if ('ok' in out) {
    assert(result.evidence && out.ok.hold.equals(cid(result.evidence)))
    verifyReceipt(result.evidence, key, { proof, request })
  } else assert.equal(out.error.reason, expected)
  return {
    status: result.status,
    verified: true,
    hold: 'ok' in out ? out.ok.hold.toString() : null,
  }
}
try {
  const first = await order(12, 'reserved'),
    retry = await order(12, 'replay')
  assert.equal(first.hold, retry.hold)
  const second = await order(13, 'budget')
  svc.revoke(proof)
  const revoked = await order(14, 'revoked')
  console.log(
    JSON.stringify(
      {
        mode: 'offline test signers',
        method,
        settlement: 'unsubmitted',
        first,
        retry,
        second,
        revoked,
      },
      null,
      2,
    ),
  )
} finally {
  svc.close()
}
