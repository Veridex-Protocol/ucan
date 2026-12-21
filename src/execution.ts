import { createPublicKey, type KeyObject } from 'node:crypto'
import { encode, decode } from '@ipld/dag-cbor'
import { readStatement, signStatement, taskId } from './receipt.ts'
import { openNative, identity } from './native.ts'
import {
  DLG,
  INV,
  purchase,
  id,
  cid,
  did,
  requireThat as check,
} from './tokens.ts'
import { type Authorization, clock, terms, quoteFor, budget } from './order.ts'
import { validateReport, type Report } from './reconcile.ts'
import { verifyReceipt, quoteHash } from './service.ts'

export type Observation = {
  settlement: 'partial' | 'final' | 'terminated-pending'
  acceptedAt: number
}
export async function validateOrder(
  a: Authorization,
  pin: string,
  acceptedAt: number,
) {
  const { root, proof, request, hold, quote } = a
  check(id(encode(root)) === pin, 'untrusted enrollment')
  const { owner, agent, order, executor } = root
  const key = createPublicKey({
    key: Buffer.from(root.publicKey),
    format: 'der',
    type: 'spki',
  })
  check(did(key) === executor, 'executor')
  check(
    id(encode(order)) ===
      id(encode(await terms(order.payer, order.provider, order.payee))),
    'order',
  )
  const d = openNative(proof, DLG, owner),
    i = openNative(request, INV, agent)
  const h = verifyReceipt(hold, key, { proof, request })
  check(
    d.cmd === purchase &&
      i.cmd === purchase &&
      d.iss === identity(owner) &&
      d.aud === identity(agent) &&
      i.iss === d.aud &&
      i.sub === d.iss,
    'authority',
  )
  check(
    d.pol[1][2] === executor &&
      d.pol[0][2] === quote.resource &&
      quote.resource === i.args.resource,
    'scope',
  )
  check(
    d.pol[2][2] === budget &&
      i.args.maxMicroUsdfc === budget &&
      quoteHash(quote) === quoteHash(quoteFor(order, quote.expires)) &&
      i.args.quoteHash === quoteHash(quote),
    'budget or quote',
  )
  check(
    Number.isSafeInteger(acceptedAt) &&
      d.nbf <= h.at &&
      h.at <= acceptedAt &&
      acceptedAt < i.exp &&
      i.exp <= d.exp &&
      acceptedAt < quote.expires,
    'authorization window',
  )
  return { key, ran: taskId(i), executor }
}
function output(a: Authorization, o: Observation) {
  return {
    invocation: cid(a.request),
    delegation: cid(a.proof),
    hold: cid(a.hold),
    observation: cid(encode(o)),
    result: 'stored-and-retrieved' as const,
    settlement: o.settlement,
  }
}
export async function issue(
  a: Authorization,
  pin: string,
  o: Report,
  signer: KeyObject,
) {
  const { executor, ran } = await validateOrder(a, pin, o.acceptedAt)
  validateReport(o, a.root.order)
  check(did(signer) === executor, 'issuer')
  return signStatement(signer, {
    ran,
    out: { ok: output(a, o) },
    iat: clock(),
    exp: null,
  })
}
export async function verifyExecution(
  bytes: Uint8Array,
  pin: string,
  expectedInvocation: string,
) {
  check(bytes.length <= 65536, 'oversized bundle')
  const bundle = decode(bytes) as {
    auth: Authorization
    observation: Report
    receipt: Uint8Array
  }
  check(Buffer.from(bytes).equals(encode(bundle)), 'canonical bundle')
  check(
    Object.keys(bundle).sort().join(',') === 'auth,observation,receipt' &&
      Object.keys(bundle.auth).sort().join(',') ===
        'hold,proof,quote,request,root',
    'unexpected bundle fields',
  )
  const { auth, observation, receipt } = bundle
  check(id(auth.request) === expectedInvocation, 'unexpected invocation')
  const { key, ran, executor } = await validateOrder(
    auth,
    pin,
    observation.acceptedAt,
  )
  const r = readStatement(receipt, key, ran, clock())
  check(
    r.iss === executor &&
      r.sub === executor &&
      r.iat >= observation.acceptedAt &&
      r.exp === null,
    'receipt issuer or time',
  )
  check(
    'ok' in r.args.out &&
      id(encode(r.args.out.ok)) === id(encode(output(auth, observation))),
    'receipt binding',
  )
  validateReport(observation, auth.root.order)
  return { auth, observation, receiptId: id(receipt), task: ran.toString() }
}
