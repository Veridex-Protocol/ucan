// Interoperability draft pinned to brodewa369/ucan-varsig-bridge@586bf8b.
// This layer authenticates a message. Only the application can authorize work.
import { encode } from '@ipld/dag-cbor'
import { CID } from 'multiformats/cid'
import {
  getAddress,
  hexlify,
  keccak256,
  verifyTypedData,
  ZeroAddress,
  ZeroHash,
} from 'ethers'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { z } from 'zod'
import { DLG, INV, requireThat, unpack } from './tokens.ts'

export const sharedHeader = '3401ec01e7011b92ce03'
type Tag = typeof DLG | typeof INV
export type DomainPin = { chainId: number; verifyingContract?: string }
const time = z.number().int().nonnegative()
const base = {
  iss: z.string().regex(/^did:pkh:eip155:(0|[1-9][0-9]*):0x[0-9a-fA-F]{40}$/),
  cmd: z.string().min(1),
  nonce: z.instanceof(Uint8Array),
  exp: time.nullable(),
}
const link = z.custom<CID>((v) => CID.asCID(v) != null)
const delegation = z.looseObject({
  ...base,
  aud: z.string(),
  sub: z.string().nullable(),
  nbf: time.nullish(),
  pol: z.array(z.unknown()),
})
const invocation = z.looseObject({
  ...base,
  sub: z.string(),
  aud: z.string().optional(),
  iat: time.nullish(),
  args: z.record(z.string(), z.unknown()),
  prf: z.array(link),
  cause: link.optional(),
})
const fields = (pairs: string) =>
  pairs.split(',').map((pair) => {
    const [type, name] = pair.split(' ')
    return { type, name }
  })
const hash = (v: unknown) => keccak256(encode(v))

export function sharedTypedData(tag: Tag, payload: unknown, pin: DomainPin) {
  requireThat(tag === DLG || tag === INV, 'tag')
  const { iss: p } = z.object({ iss: base.iss }).parse(payload)
  const chainId = Number(p.split(':')[3])
  requireThat(Number.isSafeInteger(chainId) && chainId === pin.chainId, 'chain')
  if (pin.verifyingContract !== undefined)
    requireThat(/^0x[0-9a-fA-F]{40}$/.test(pin.verifyingContract), 'contract')
  const domain = {
    name: 'UCAN',
    version: '1',
    chainId,
    verifyingContract: getAddress(
      pin.verifyingContract ?? ZeroAddress,
    ) as `0x${string}`,
  }
  const bytes = encode({ h: Buffer.from(sharedHeader, 'hex'), [tag]: payload })
  const sigPayloadHash = keccak256(bytes)
  if (tag === DLG) {
    const { iss, aud, sub, cmd, nonce, nbf, exp, pol, meta } =
      delegation.parse(payload)
    return {
      bytes,
      domain,
      types: {
        UcanDelegation: fields(
          'bytes32 sigPayloadHash,string iss,string aud,string sub,string cmd,bytes nonce,uint64 nbf,uint64 exp,bytes32 policyHash,bytes32 metaHash',
        ),
      } as Record<string, ReturnType<typeof fields>>,
      value: {
        sigPayloadHash,
        iss,
        aud,
        sub: sub ?? '',
        cmd,
        nonce: hexlify(nonce),
        nbf: nbf ?? 0,
        exp: exp ?? 0,
        policyHash: hash(pol),
        metaHash: meta === undefined ? ZeroHash : hash(meta),
      },
    }
  }
  const { iss, sub, aud, cmd, nonce, exp, iat, args, prf } =
    invocation.parse(payload)
  return {
    bytes,
    domain,
    types: {
      UcanInvocation: fields(
        'bytes32 sigPayloadHash,string iss,string sub,string aud,string cmd,bytes nonce,uint64 exp,uint64 iat,bytes32 argsHash,bytes32 prfHash',
      ),
    } as Record<string, ReturnType<typeof fields>>,
    value: {
      sigPayloadHash,
      iss,
      sub,
      aud: aud ?? '',
      cmd,
      nonce: hexlify(nonce),
      exp: exp ?? 0,
      iat: iat ?? 0,
      argsHash: hash(args),
      prfHash: hash(prf),
    },
  }
}

// No trial recovery with alternate profiles or domains. An optional clock
// reproduces draft §5. Service authorization applies its own exclusive expiry.
export function verifyShared(
  token: Uint8Array,
  tag: Tag,
  pin: DomainPin,
  now?: number,
) {
  const [sig, body] = unpack(token, tag, Buffer.from(sharedHeader, 'hex'))
  const payload = body[tag]
  const t = sharedTypedData(tag, payload, pin)
  requireThat(Buffer.from(t.bytes).equals(encode(body)), 'body drift')
  requireThat(
    sig.length === 65 &&
      [27, 28].includes(sig[64]) &&
      !secp256k1.Signature.fromBytes(sig.slice(0, 64), 'compact').hasHighS(),
    'noncanonical signature',
  )
  const signer = verifyTypedData(t.domain, t.types, t.value, hexlify(sig))
  requireThat(
    signer.toLowerCase() === t.value.iss.split(':')[4].toLowerCase(),
    'signer_mismatch',
  )
  if (now !== undefined && tag === DLG) {
    const d = delegation.parse(payload)
    time.parse(now)
    requireThat(d.nbf == null || now >= d.nbf, 'not_yet_valid')
    requireThat(d.exp === null || now <= d.exp, 'expired')
  }
  return { signer, payload, typed: t }
}
