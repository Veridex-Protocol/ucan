import {
  createHash,
  createPublicKey,
  randomBytes,
  sign,
  verify,
  type KeyObject,
} from 'node:crypto'
import * as cbor from '@ipld/dag-cbor'
import { CID } from 'multiformats/cid'
import { base58btc } from 'multiformats/bases/base58'
import { create } from 'multiformats/hashes/digest'
import { z } from 'zod'

export const DLG = 'ucan/dlg@1.0.0'
export const INV = 'ucan/inv@1.0.0'
// Service-local evidence only. No UCAN Receipt tag has been assigned here.
export const ACK = 'veridex/reservation@0.1.0'
export const command = '/filecoin/storage/reserve'
export const purchase = '/filecoin/storage/purchase'
const header = Buffer.from('3401ed01ed011371', 'hex')
const maxLength = 8192
export function requireThat(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(reason)
}
export function cid(bytes: Uint8Array) {
  return CID.createV1(
    cbor.code,
    create(0x12, createHash('sha256').update(bytes).digest()),
  )
}
export const id = (bytes: Uint8Array) => cid(bytes).toString(base58btc)
export function did(key: KeyObject) {
  const pub = key.type === 'private' ? createPublicKey(key) : key
  const { x, crv } = pub.export({ format: 'jwk' })
  requireThat(x && crv === 'Ed25519', 'Ed25519 required')
  return (
    'did:key:' +
    base58btc.encode(
      Buffer.concat([Buffer.from([0xed, 1]), Buffer.from(x, 'base64url')]),
    )
  )
}
const principal = z.union([
  z.string().regex(/^did:key:z6Mk[1-9A-HJ-NP-Za-km-z]{44}$/),
  z.string().regex(/^did:key:zDn[a-km-zA-HJ-NP-Z1-9]{46}$/),
  z.string().regex(/^did:pkh:eip155:314159:0x[0-9a-fA-F]{40}$/),
])
const amount = z.number().int().positive()
const time = z.number().int().nonnegative()
const nonce = z.instanceof(Uint8Array).refine((n) => n.length === 16)
const resource = z.string().regex(/^urn:veridex:calibration:[a-z0-9-]{1,64}$/)
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const base = {
  iss: principal,
  aud: principal,
  sub: principal,
  cmd: z.enum([command, purchase]),
  nonce,
  exp: time,
}
const eq = <T extends string, S extends z.ZodType>(path: T, value: S) =>
  z.tuple([z.literal('=='), z.literal(path), value])
export const delegation = z.strictObject({
  ...base,
  nbf: time,
  pol: z.tuple([
    eq('.resource', resource),
    eq('.executor', principal),
    z.tuple([z.literal('<='), z.literal('.maxMicroUsdfc'), amount]),
  ]),
})
export const invocation = z.strictObject({
  ...base,
  prf: z.tuple([z.custom<CID>((v) => CID.asCID(v) !== null)]),
  args: z.strictObject({
    resource,
    executor: principal,
    maxMicroUsdfc: amount,
    quoteHash: digest,
  }),
})
export type Grant = z.infer<typeof delegation>
export type Request = z.infer<typeof invocation>
export function grant(
  owner: KeyObject,
  agent: string,
  scope: {
    resource: string
    executor: string
    budget: number
    start: number
    end: number
  },
  salt: Uint8Array = randomBytes(16),
) {
  return seal(owner, DLG, grantData(did(owner), agent, scope, salt))
}
export function grantData(
  iss: string,
  agent: string,
  scope: Parameters<typeof grant>[2],
  salt: Uint8Array = randomBytes(16),
) {
  return delegation.parse({
    iss,
    aud: agent,
    sub: iss,
    cmd: command,
    nonce: salt,
    nbf: scope.start,
    exp: scope.end,
    pol: [
      ['==', '.resource', scope.resource],
      ['==', '.executor', scope.executor],
      ['<=', '.maxMicroUsdfc', scope.budget],
    ],
  })
}
export function invoke(
  agent: KeyObject,
  proof: Uint8Array,
  owner: string,
  args: Request['args'],
  exp: number,
  salt: Uint8Array = randomBytes(16),
) {
  return seal(
    agent,
    INV,
    requestData(did(agent), proof, owner, args, exp, salt),
  )
}
export function requestData(
  iss: string,
  proof: Uint8Array,
  owner: string,
  args: Request['args'],
  exp: number,
  salt: Uint8Array = randomBytes(16),
) {
  return invocation.parse({
    iss,
    sub: owner,
    aud: args.executor,
    cmd: command,
    args,
    prf: [cid(proof)],
    nonce: salt,
    exp,
  })
}
export function seal(key: KeyObject, tag: string, data: unknown) {
  const body = { h: header, [tag]: data }
  return cbor.encode([sign(null, cbor.encode(body), key), body])
}
// Never resolve the verification key from an untrusted token.
export function open<T>(
  bytes: Uint8Array,
  tag: string,
  key: KeyObject,
  schema: z.ZodType<T>,
): T {
  const [sig, body] = unpack(bytes, tag, header)
  requireThat(
    sig.length === 64 && verify(null, cbor.encode(body), key, sig),
    'signature',
  )
  return schema.parse(body[tag])
}
export function unpack(bytes: Uint8Array, tag: string, header: Buffer) {
  requireThat(bytes.length <= maxLength, 'oversize')
  const envelope = cbor.decode(bytes)
  requireThat(
    Array.isArray(envelope) &&
      envelope.length === 2 &&
      Buffer.from(bytes).equals(cbor.encode(envelope)),
    'noncanonical envelope',
  )
  const [sig, body] = envelope
  requireThat(
    body &&
      Object.keys(body).length === 2 &&
      Object.hasOwn(body, tag) &&
      body.h instanceof Uint8Array &&
      header.equals(body.h),
    'header or tag',
  )
  requireThat(sig instanceof Uint8Array, 'signature bytes')
  return [sig, body] as const
}
