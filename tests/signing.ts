import { createHash } from 'node:crypto'
import { Wallet, TypedDataEncoder } from 'ethers'
import { p256 } from '@noble/curves/nist.js'
import { fixture } from './fixture.ts'
import {
  grantData,
  requestData,
  id,
  type Grant,
  type Request,
} from '../src/tokens.ts'
import { quoteHash } from '../src/service.ts'
import {
  identity,
  walletPreview,
  passkeyPreview,
  type Credential,
  type Account,
} from '../src/native.ts'

// Deterministic software authenticators for conformance only.
const hash = (b: Uint8Array | string) => createHash('sha256').update(b).digest()
export function authenticator(n: number) {
  const secret = Buffer.alloc(32, n)
  const key: Credential = {
    kind: 'passkey',
    credentialId: hash(secret),
    origin: 'https://lab.example',
    rpId: 'lab.example',
    spki: Buffer.concat([
      Buffer.from(
        '3059301306072a8648ce3d020106082a8648ce3d030107034200',
        'hex',
      ),
      p256.getPublicKey(secret, false),
    ]),
  }
  function assert(
    challenge: Uint8Array,
    flags = 5,
    changes: Record<string, unknown> = {},
    counter = 1,
    rp = key.rpId,
  ) {
    const clientDataJSON = Buffer.from(
      JSON.stringify({
        type: 'webauthn.get',
        challenge: Buffer.from(challenge).toString('base64url'),
        origin: key.origin,
        crossOrigin: false,
        ...changes,
      }),
    )
    const authenticatorData = Buffer.concat([
      hash(rp),
      Buffer.from([flags, 0, 0, 0, counter]),
    ])
    const signature = p256.sign(
      Buffer.concat([authenticatorData, hash(clientDataJSON)]),
      secret,
      { format: 'der' },
    )
    return {
      clientDataJSON,
      authenticatorData,
      credentialId: key.credentialId,
      signature,
    }
  }
  async function sign(data: Grant | Request, counter = 1) {
    const p = passkeyPreview(key, data)
    const token = p.finish(assert(p.publicKey.challenge, 5, {}, counter))
    return {
      token,
      display: p.value,
      challenge: Buffer.from(p.publicKey.challenge).toString('base64url'),
    }
  }
  return { key, assert, sign }
}
export function ethereum(n: number) {
  const wallet = new Wallet('0x' + Buffer.alloc(32, n).toString('hex'))
  const key: Account = { kind: 'evm', address: wallet.address }
  async function sign(data: Grant | Request) {
    const p = walletPreview(key, data)
    const { domain, types, value } = p
    const token = p.finish(await wallet.signTypedData(domain, types, value))
    return {
      token,
      display: value,
      typedData: TypedDataEncoder.getPayload(domain, types, value),
      digest: TypedDataEncoder.hash(domain, types, value),
    }
  }
  return { key, wallet, sign }
}
export async function flow(
  owner = ethereum(7) as ReturnType<typeof ethereum | typeof authenticator>,
  agent = ethereum(8) as ReturnType<typeof ethereum | typeof authenticator>,
) {
  const f = await fixture()
  const issuer = identity(owner.key),
    audience = identity(agent.key)
  const data = grantData(issuer, audience, f.scope, Buffer.alloc(16, 11))
  const delegation = await owner.sign(data)
  const invoke = (proof: Uint8Array, n = 12) =>
    requestData(
      audience,
      proof,
      issuer,
      {
        executor: f.scope.executor,
        resource: f.scope.resource,
        maxMicroUsdfc: 3000000,
        quoteHash: quoteHash(f.quote),
      },
      f.scope.end,
      Buffer.alloc(16, n),
    )
  const request = invoke(delegation.token)
  const invocation = await agent.sign(request)
  const input = { proof: delegation.token, request: invocation.token }
  const binding = {
    mode: 'native' as const,
    owner: owner.key,
    agent: agent.key,
    service: f.issuer,
    resource: f.scope.resource,
    clock: f.binding.clock,
    currentQuote: f.binding.currentQuote,
  }
  return {
    binding,
    input,
    data,
    request,
    invoke,
    delegation,
    invocation,
    owner,
    agent,
  }
}
export async function vectors() {
  const pair = async (f: Awaited<ReturnType<typeof flow>>) => {
    const encode = ({ token, ...rest }: typeof f.delegation) => ({
      ...rest,
      cid: id(token),
      envelopeHex: Buffer.from(token).toString('hex'),
    })
    const describe = (key: Account | Credential) =>
      key.kind === 'evm'
        ? key
        : {
            ...key,
            spki: Buffer.from(key.spki).toString('base64url'),
            credentialId: Buffer.from(key.credentialId).toString('base64url'),
          }
    return {
      owner: describe(f.owner.key),
      agent: describe(f.agent.key),
      delegation: encode(f.delegation),
      invocation: encode(f.invocation),
    }
  }
  return {
    evm: await pair(await flow()),
    passkey: await pair(await flow(authenticator(7), authenticator(8))),
  }
}
