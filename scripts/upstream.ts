// Test data only. Never use a DID from untrusted input as an authority anchor.
import { createHash, createPublicKey } from 'node:crypto'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { base58btc } from 'multiformats/bases/base58'
import { decode } from '@ipld/dag-cbor'
import { z } from 'zod'
import { DLG, INV, open, cid, did } from '../src/tokens.ts'

const cases = [
  [
    'delegation',
    '79898411b4704a6d27a530487c0e7a82d03975c949a2938bf077db36e694b2d3',
    DLG,
  ],
  [
    'invocation',
    'f4c66a9d8be5f6740da8e60dc9919b03f3e07891d4da44edb314b3e261f816b8',
    INV,
  ],
] as const
for (const [name, hash, tag] of cases) {
  const file = readFileSync(process.argv[2] + '/' + name + '.json')
  assert.equal(createHash('sha256').update(file).digest('hex'), hash)
  const { valid } = JSON.parse(file.toString())
  for (const example of valid) {
    const bytes = Buffer.from(
      example.token ?? example.invocation['/'].bytes,
      'base64',
    )
    const [, body] = decode(bytes) as [unknown, Record<string, { iss: string }>]
    const issuer = body[tag].iss
    const raw = base58btc.decode(issuer.slice('did:key:'.length))
    assert.equal(raw.length, 34)
    const key = createPublicKey({
      format: 'jwk',
      key: {
        kty: 'OKP',
        crv: 'Ed25519',
        x: Buffer.from(raw.slice(2)).toString('base64url'),
      },
    })
    assert.equal(did(key), issuer)
    open(bytes, tag, key, z.object({ iss: z.literal(issuer) }))
    if (example.cid) assert.equal(cid(bytes).toString(), example.cid)
  }
  console.log(name, valid.length, 'valid envelope signatures verified')
}
