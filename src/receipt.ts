// Direct executor subset of ucan-wg/receipt#2, c78f580. The command owns
// the result schema. Verifying an assertion does not authorize a payment.
import { randomBytes, type KeyObject } from 'node:crypto'
import { encode } from '@ipld/dag-cbor'
import { CID } from 'multiformats/cid'
import { z } from 'zod'
import { openNative, type Principal } from './native.ts'
import {
  INV,
  cid,
  did,
  open,
  seal,
  requireThat as check,
  type Request,
} from './tokens.ts'

export const receiptTag = 'ucan/inv@1.0.0-rc.1'
export const link = z.custom<CID>((v) => CID.asCID(v) !== null)
export function taskId({ sub, cmd, args, nonce }: Request) {
  return cid(encode({ sub, cmd, args, nonce }))
}
const timestamp = z.number().int().nonnegative()
const result = z.union([
  z.strictObject({ ok: z.unknown().refine((v) => v !== undefined) }),
  z.strictObject({ error: z.unknown().refine((v) => v !== undefined) }),
])
const schema = z.strictObject({
  iss: z.string(),
  sub: z.string(),
  cmd: z.literal('/ucan/assert/receipt'),
  prf: z.tuple([]),
  nonce: z.instanceof(Uint8Array).refine((n) => n.length === 16),
  iat: timestamp,
  exp: timestamp.nullable(),
  args: z.strictObject({ ran: link, out: result }),
})
type Statement = {
  ran: CID
  out: z.infer<typeof result>
  iat: number
  exp: number | null
}
export function signStatement(
  key: KeyObject,
  { ran, out, iat, exp }: Statement,
) {
  const iss = did(key)
  check(exp === null || exp > iat, 'invalid assertion window')
  const body = schema.parse({
    iss,
    sub: iss,
    cmd: '/ucan/assert/receipt',
    prf: [],
    nonce: randomBytes(16),
    iat,
    exp,
    args: { ran, out },
  })
  const bytes = seal(key, receiptTag, body)
  check(bytes.length <= 8192, 'oversize')
  return bytes
}
export function readStatement(
  bytes: Uint8Array,
  key: KeyObject,
  expectedTask: CID,
  at: number,
) {
  const r = open(bytes, receiptTag, key, schema)
  const issuer = did(key)
  check(r.iss === issuer && r.sub === issuer, 'receipt issuer')
  check(
    Number.isSafeInteger(at) && at >= r.iat && (r.exp === null || at < r.exp),
    'assertion window',
  )
  check(expectedTask.equals(r.args.ran), 'receipt binding')
  return r
}

// Local reservation results attest to the historical decision, never settlement.
const context = {
  invocation: link,
  delegation: link,
  settlement: z.literal('unsubmitted'),
}
const decision = z.union([
  z.strictObject({ ok: z.strictObject({ ...context, hold: link }) }),
  z.strictObject({
    error: z.strictObject({
      ...context,
      reason: z.enum(['budget', 'revoked']),
    }),
  }),
])
export function readDecision(
  bytes: Uint8Array,
  key: KeyObject,
  agent: Principal,
  signedRequest: Uint8Array,
  at: number,
) {
  const request = openNative(signedRequest, INV, agent)
  const r = readStatement(bytes, key, taskId(request), at)
  const out = decision.parse(r.args.out)
  const value = 'ok' in out ? out.ok : out.error
  check(
    request.aud === did(key) &&
      value.invocation.equals(cid(signedRequest)) &&
      value.delegation.equals(request.prf[0]),
    'receipt binding',
  )
  return out
}
