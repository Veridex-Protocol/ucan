import { readFileSync } from 'node:fs'
import { createPublicKey } from 'node:crypto'
import { z } from 'zod'
import { verifyReceipt } from '../src/service.ts'
import { id, requireThat } from '../src/tokens.ts'

const [bundlePath, keyPath, expectedInvocation] = process.argv.slice(2)
if (!bundlePath || !keyPath || !expectedInvocation) {
  console.error(
    'Usage: node scripts/verify.ts bundle.json trusted-issuer.pub expected-invocation-cid',
  )
  process.exit(2)
}
const block = z.object({
  dagCborHex: z
    .string()
    .max(16384)
    .regex(/^(?:[0-9a-f]{2})+$/),
})
try {
  const issuer = createPublicKey(readFileSync(keyPath))
  const bundle = z
    .object({ delegation: block, invocation: block, reservation: block })
    .parse(JSON.parse(readFileSync(bundlePath, 'utf8')))
  const request = Buffer.from(bundle.invocation.dagCborHex, 'hex')
  requireThat(id(request) === expectedInvocation, 'unexpected invocation')
  const result = verifyReceipt(
    Buffer.from(bundle.reservation.dagCborHex, 'hex'),
    issuer,
    { proof: Buffer.from(bundle.delegation.dagCborHex, 'hex'), request },
  )
  console.log(JSON.stringify(result, null, 2))
} catch {
  console.error('Invalid reservation evidence or trust inputs')
  process.exitCode = 1
}
