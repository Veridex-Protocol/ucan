import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { createPublicKey } from 'node:crypto'
import { encode, decode } from '@ipld/dag-cbor'
import { verifyTypedData } from 'viem'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { DLG, INV } from '../src/tokens.ts'
import {
  walletPreview,
  passkeyPreview,
  openNative,
  schemas,
  headers,
} from '../src/native.ts'
import { service, verifyReceipt } from '../src/service.ts'
import { authenticator, ethereum, flow, vectors } from './signing.ts'

test('published profile and both deterministic pairs reproduce byte for byte', async () => {
  const read = (name: string) =>
    JSON.parse(
      readFileSync(
        new URL('../fixtures/' + name + '.json', import.meta.url),
        'utf8',
      ),
    )
  assert.deepEqual(await vectors(), read('native-v1'))
  assert.deepEqual({ headers, ...schemas }, read('profile-v1'))
})
for (const owner of [ethereum(7), authenticator(7)])
  for (const agent of [ethereum(8), authenticator(8)]) {
    test(
      owner.key.kind +
        ' to ' +
        agent.key.kind +
        ' native reservation, replay, revoke',
      async () => {
        const f = await flow(owner, agent)
        const s = service(':memory:', f.binding)
        try {
          assert.equal(s.dryRun(f.input).status, 'eligible')
          const result = s.reserve(f.input)
          assert.equal(result.status, 'reserved')
          assert.equal(
            verifyReceipt(
              result.evidence,
              createPublicKey(f.binding.service),
              f.input,
            ).settlement,
            'unsubmitted',
          )
          assert.equal(s.reserve(f.input).status, 'replay')
          s.revoke(f.input.proof)
          assert.throws(() => s.reserve(f.input), /revoked/)
        } finally {
          s.close()
        }
      },
    )
  }
test('second implementation recovers both EIP-712 issuers', async () => {
  const f = await flow()
  for (const [key, data, envelope] of [
    [ethereum(7).key, f.data, f.input.proof],
    [ethereum(8).key, f.request, f.input.request],
  ] as const) {
    const p = walletPreview(key, data)
    const raw = decode(Uint8Array.from(envelope))
    assert(Array.isArray(raw))
    assert(
      await verifyTypedData({
        address: key.address as `0x${string}`,
        domain: p.domain,
        types: p.types,
        primaryType: Object.keys(p.types)[0],
        message: p.value,
        signature: raw[0],
      }),
    )
  }
})
test('different network, wallet or edited preview cannot sign the snapshot', async () => {
  const { wallet, key } = ethereum(7)
  const f = await flow()
  const p = walletPreview(key, f.data)
  f.data.pol[2][2]++
  const sign = (domain = p.domain) =>
    wallet.signTypedData(domain, p.types, p.value)
  assert.throws(() => openNative(f.input.proof, DLG, ethereum(9).key), /signer/)
  const wrong = await sign({ ...p.domain, chainId: 1 })
  assert.throws(() => p.finish(wrong), /wallet signature/)
  const original = await sign()
  assert.equal(openNative(p.finish(original), DLG, key).pol[2][2], 5000000)
  const changed = walletPreview(key, f.data)
  assert.throws(() => changed.finish(original), /wallet signature/)
  assert.throws(() => {
    p.value.resource += 'x'
  }, TypeError)
  const edited = await wallet.signTypedData(p.domain, p.types, {
    ...p.value,
    resource: p.value.resource + 'x',
  })
  assert.throws(() => p.finish(edited), /wallet signature/)
})
test('reject changed invocation, header, recovery byte and high-S twin', async () => {
  const f = await flow()
  for (const change of ['nonce', 'quote', 'scope', 'header', 'v', 'high']) {
    const env = decode(Uint8Array.from(f.input.request))
    assert(Array.isArray(env))
    const [sig, b] = env
    if (change === 'nonce') b[INV].nonce[0] ^= 1
    if (change === 'quote') b[INV].args.quoteHash = 'a'.repeat(64)
    if (change === 'scope') b[INV].args.maxMicroUsdfc++
    if (change === 'header') b.h[7] ^= 1
    if (change === 'v') sig[64] -= 27
    if (change === 'high') {
      const sig0 = secp256k1.Signature.fromBytes(sig.slice(0, 64), 'compact')
      sig.set(
        new secp256k1.Signature(
          sig0.r,
          secp256k1.Point.Fn.ORDER - sig0.s,
        ).toBytes('compact'),
      )
      sig[64] = 55 - sig[64]
    }
    assert.throws(
      () => openNative(encode(env), INV, f.agent.key),
      /signature|header/,
    )
  }
})
test('passkey rejects valid ES256 assertions with the wrong ceremony, RP, flags or origin', async () => {
  const owner = authenticator(7),
    f = await flow(owner)
  const p = passkeyPreview(owner.key, f.data),
    c = p.publicKey.challenge
  for (const v of [
    { type: 'webauthn.create' },
    { crossOrigin: true },
    { topOrigin: owner.key.origin },
    { origin: 'https://elsewhere.example' },
    { challenge: 'wrong' },
  ])
    assert.throws(() => p.finish(owner.assert(c, 5, v)), /binding|challenge/)
  for (const flags of [0, 1, 4, 21, 69, 133])
    assert.throws(() => p.finish(owner.assert(c, flags)), /flags/)
  assert.throws(() => p.finish(owner.assert(c, 5, {}, 1, 'evil.example')), /RP/)
  const bad = owner.assert(c)
  bad.authenticatorData[36]++
  assert.throws(() => p.finish(bad), /signature/)
  const other = authenticator(9)
  assert.throws(
    () =>
      p.finish({ ...owner.assert(c), credentialId: other.key.credentialId }),
    /credential/,
  )
  assert.throws(() => openNative(f.input.proof, DLG, other.key), /signer/)
  f.data.exp++
  const fresh = passkeyPreview(owner.key, f.data)
  assert.throws(() => fresh.finish(owner.assert(c)), /challenge/)
})
test('fresh assertions cannot refresh a budget or evade revocation or replay checks', async () => {
  const owner = authenticator(7),
    agent = authenticator(8)
  const f = await flow(owner, agent)
  const s = service(':memory:', f.binding)
  try {
    s.reserve(f.input)
    const request = (await agent.sign(f.request, 2)).token
    assert.throws(() => s.reserve({ ...f.input, request }), /receipt binding/)
    const proof = (await owner.sign(f.data, 2)).token
    const next = {
      proof,
      request: (await agent.sign(f.invoke(proof, 13))).token,
    }
    assert.throws(() => s.reserve(next), /budget/)
    s.revoke(proof)
    assert.throws(() => s.reserve(f.input), /revoked/)
  } finally {
    s.close()
  }
})
