import { createHash, createPublicKey, verify } from 'node:crypto'
import { encode, decode } from '@ipld/dag-cbor'
import { base58btc } from 'multiformats/bases/base58'
import { p256 } from '@noble/curves/nist.js'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { getAddress, getBytes, hexlify, verifyTypedData } from 'ethers'
import { sharedTypedData, verifyShared } from './shared.ts'
import { z } from 'zod'
import {
  DLG,
  INV,
  delegation,
  invocation,
  unpack,
  requireThat,
  type Grant,
  type Request,
} from './tokens.ts'

// Local private-use encodings. Neither tag is an upstream assignment.
export const headers = Object.freeze({
  evm: '3401ec01e7011b8180c001',
  passkey: '3401ec018024128280c001',
} as const)
export type Account = {
  kind: 'evm'
  address: string
  profile?: 'ucan-712-draft'
}
export type Credential = {
  kind: 'passkey'
  spki: Uint8Array
  credentialId: Uint8Array
  rpId: string
  origin: string
}
export type Principal = Account | Credential
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest()
const publicKey = (key: Credential) =>
  createPublicKey({ key: Buffer.from(key.spki), format: 'der', type: 'spki' })
export function identity(key: Principal) {
  if (key.kind === 'evm')
    return 'did:pkh:eip155:314159:' + getAddress(key.address)
  const { crv, x, y } = publicKey(key).export({ format: 'jwk' })
  requireThat(crv === 'P-256' && x && y, 'ES256 key')
  const url = new URL(key.origin)
  requireThat(
    url.origin === key.origin &&
      (url.protocol === 'https:' ||
        (url.hostname === 'localhost' && url.protocol === 'http:')) &&
      url.hostname === key.rpId,
    'origin or RP',
  )
  requireThat(
    key.credentialId.length > 0 && key.credentialId.length <= 1023,
    'credential ID',
  )
  return (
    'did:key:' +
    base58btc.encode(
      Buffer.concat([
        Buffer.from([0x80, 0x24, 2 + (Buffer.from(y, 'base64url')[31] & 1)]),
        Buffer.from(x, 'base64url'),
      ]),
    )
  )
}
const fields = (type: string, ...names: string[]) =>
  names.map((name) => ({ name, type }))
const common = fields(
  'string',
  'issuer',
  'audience',
  'subject',
  'command',
  'resource',
  'executor',
)
const tail = [
  ...fields('uint256', 'expiresAt'),
  ...fields('bytes16', 'nonce'),
  ...fields('bytes32', 'bodySha256'),
]
export const schemas = {
  domain: {
    name: 'Veridex UCAN Calibration',
    version: '1-draft',
    chainId: 314159,
  },
  Delegation: [
    ...common,
    ...fields('uint256', 'budgetMicroUSDFC', 'validFrom'),
    ...tail,
  ],
  Invocation: [
    ...common,
    ...fields('uint256', 'maxMicroUSDFC'),
    ...fields('string', 'proofCid'),
    ...fields('bytes32', 'quoteHash'),
    ...tail,
  ],
}
// Protect the displayed primitive fields and schema used by the signing adapter.
function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child)
    Object.freeze(value)
  }
  return value
}
freeze(schemas)
function permission(key: Principal, data: Grant | Request) {
  const parsed = 'pol' in data ? delegation.parse(data) : invocation.parse(data)
  requireThat(parsed.iss === identity(key), 'signer')
  if ('pol' in parsed)
    requireThat(
      parsed.iss === parsed.sub && parsed.nbf < parsed.exp,
      'owner or window',
    )
  else requireThat(parsed.aud === parsed.args.executor, 'executor')
  const tag = 'pol' in parsed ? DLG : INV
  const display = {
    issuer: parsed.iss,
    audience: parsed.aud,
    subject: parsed.sub,
    command: parsed.cmd,
    ...('pol' in parsed
      ? {
          resource: parsed.pol[0][2],
          executor: parsed.pol[1][2],
          budgetMicroUSDFC: parsed.pol[2][2],
          validFrom: parsed.nbf,
        }
      : {
          resource: parsed.args.resource,
          executor: parsed.args.executor,
          maxMicroUSDFC: parsed.args.maxMicroUsdfc,
          proofCid: parsed.prf[0].toString(base58btc),
          quoteHash: '0x' + parsed.args.quoteHash,
        }),
    expiresAt: parsed.exp,
    nonce: hexlify(parsed.nonce),
  }
  return { parsed, tag, display } as const
}
function prepare(key: Principal, data: Grant | Request) {
  const { parsed, tag, display } = permission(key, data)
  const bytes = encode({
    h: Buffer.from(headers[key.kind], 'hex'),
    [tag]: parsed,
  })
  const value = { ...display, bodySha256: hexlify(sha(bytes)) }
  const primaryType = 'pol' in parsed ? 'Delegation' : 'Invocation'
  const typed = {
    domain: schemas.domain,
    types: { [primaryType]: schemas[primaryType] },
    value,
  }
  return { bytes, typed, tag } as const
}
function normalize(
  curve: typeof p256 | typeof secp256k1,
  raw: Uint8Array,
  format: 'der' | 'compact',
) {
  const sig = curve.Signature.fromBytes(raw, format)
  return {
    high: sig.hasHighS(),
    compact: new curve.Signature(
      sig.r,
      sig.hasHighS() ? curve.Point.Fn.ORDER - sig.s : sig.s,
    ).toBytes('compact'),
  }
}
export function walletPreview(key: Account, data: Grant | Request) {
  requireThat(key.profile === undefined, 'use sharedPreview')
  const { bytes, typed, tag } = prepare(key, data)
  return { ...freeze(typed), finish: finishWallet({ ...key }, bytes, tag) }
}

export type SharedAccount = Account & { profile: 'ucan-712-draft' }
// The readable application preview and typed commitment are derived from
// one strict payment payload. Only the latter goes to eth_signTypedData_v4.
export function sharedPreview(key: SharedAccount, data: Grant | Request) {
  requireThat(key.profile === 'ucan-712-draft', 'profile')
  const { parsed, display, tag } = permission(key, data)
  const { bytes, ...shared } = sharedTypedData(tag, parsed, { chainId: 314159 })
  return {
    ...freeze(shared),
    display: freeze(display),
    finish: finishWallet({ ...key }, bytes, tag),
  }
}

function finishWallet(
  key: Account,
  bytes: Uint8Array,
  tag: typeof DLG | typeof INV,
) {
  return (signature: string) => {
    const raw = getBytes(signature)
    requireThat(
      raw.length === 65 && [0, 1, 27, 28].includes(raw[64]),
      'recovery',
    )
    const { high, compact } = normalize(secp256k1, raw.slice(0, 64), 'compact')
    const v = 27 + ((raw[64] >= 27 ? raw[64] - 27 : raw[64]) ^ Number(high))
    const token = encode([
      Buffer.concat([compact, Buffer.from([v])]),
      decode(bytes),
    ])
    openNative(token, tag, key)
    return token
  }
}
function challenge(key: Credential, bytes: Uint8Array) {
  return sha(
    encode([
      'veridex/webauthn/1',
      key.credentialId,
      key.rpId,
      key.origin,
      bytes,
    ]),
  )
}
const assertion = z.strictObject({
  credentialId: z.instanceof(Uint8Array),
  authenticatorData: z.instanceof(Uint8Array),
  clientDataJSON: z.instanceof(Uint8Array),
  signature: z.instanceof(Uint8Array),
})
export type Assertion = Record<keyof z.infer<typeof assertion>, Uint8Array>
export function passkeyPreview(key: Credential, data: Grant | Request) {
  const { bytes, typed, tag } = prepare(key, data)
  return {
    value: freeze(typed.value),
    publicKey: {
      rpId: key.rpId,
      challenge: Uint8Array.from(challenge(key, bytes)),
      userVerification: 'required' as const,
      allowCredentials: [
        { id: Uint8Array.from(key.credentialId), type: 'public-key' as const },
      ],
    },
    finish(response: Assertion) {
      const signature = normalize(p256, response.signature, 'der').compact
      const token = encode([encode({ ...response, signature }), decode(bytes)])
      openNative(token, tag, key)
      return token
    },
  }
}
function checkAssertion(key: Credential, bytes: Uint8Array, sig: Uint8Array) {
  const a = assertion.parse(decode(sig))
  requireThat(
    Buffer.from(sig).equals(encode(a)) &&
      Buffer.from(key.credentialId).equals(a.credentialId),
    'credential binding',
  )
  const auth = Buffer.from(a.authenticatorData)
  requireThat(
    auth.length === 37 &&
      auth.subarray(0, 32).equals(sha(Buffer.from(key.rpId))),
    'RP binding or extensions',
  )
  const flags = auth[32]
  requireThat(
    (flags & 5) === 5 && !(flags & 0xe2) && (!(flags & 16) || flags & 8),
    'authenticator flags',
  )
  const json = new TextDecoder('utf8', { fatal: true }).decode(a.clientDataJSON)
  const client = JSON.parse(json)
  requireThat(
    client.type === 'webauthn.get' &&
      client.origin === key.origin &&
      (client.crossOrigin === false || client.crossOrigin === undefined) &&
      !('topOrigin' in client),
    'client binding',
  )
  requireThat(
    client.challenge === challenge(key, bytes).toString('base64url'),
    'challenge',
  )
  requireThat(
    !normalize(p256, a.signature, 'compact').high &&
      verify(
        'sha256',
        Buffer.concat([auth, sha(a.clientDataJSON)]),
        { key: publicKey(key), dsaEncoding: 'ieee-p1363' },
        a.signature,
      ),
    'assertion signature',
  )
}
export function openNative<T extends typeof DLG | typeof INV>(
  token: Uint8Array,
  tag: T,
  key: Principal,
): T extends typeof DLG ? Grant : Request {
  if (key.kind === 'evm' && key.profile !== undefined) {
    requireThat(key.profile === 'ucan-712-draft', 'profile')
    const { payload, typed } = verifyShared(token, tag, { chainId: 314159 })
    const data =
      tag === DLG ? delegation.parse(payload) : invocation.parse(payload)
    const { parsed } = permission(key, data)
    requireThat(
      Buffer.from(encode(parsed)).equals(encode(payload)) &&
        typed.value.iss === identity(key),
      'body drift',
    )
    return data as T extends typeof DLG ? Grant : Request
  }
  const [sig, body] = unpack(token, tag, Buffer.from(headers[key.kind], 'hex'))
  const data =
    tag === DLG ? delegation.parse(body[tag]) : invocation.parse(body[tag])
  const { bytes, typed } = prepare(key, data)
  requireThat(Buffer.from(bytes).equals(encode(body)), 'body drift')
  if (key.kind === 'evm') {
    requireThat(
      sig.length === 65 &&
        [27, 28].includes(sig[64]) &&
        !normalize(secp256k1, sig.slice(0, 64), 'compact').high,
      'noncanonical signature',
    )
    requireThat(
      verifyTypedData(typed.domain, typed.types, typed.value, hexlify(sig)) ===
        getAddress(key.address),
      'wallet signature',
    )
  } else checkAssertion(key, bytes, sig)
  return data as T extends typeof DLG ? Grant : Request
}
