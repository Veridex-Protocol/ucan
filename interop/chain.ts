import { createHash, createPublicKey } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { decode } from '@ipld/dag-cbor'
import { base58btc } from 'multiformats/bases/base58'
import { z } from 'zod'
import assert from 'node:assert/strict'
import { ACK, DLG, INV, cid, id, did, open } from '../src/tokens.ts'

export type Chain = {
  raw: Uint8Array
  tag: string
  at: number
  proofs: Uint8Array[]
}
const token = z.object({
  iss: z.string(),
  sub: z.string().nullable().optional(),
  aud: z.string().optional(),
  cmd: z.string().optional(),
  args: z.record(z.string(), z.unknown()).optional(),
  prf: z.array(z.any()).optional(),
  pol: z.array(z.tuple([z.string(), z.string(), z.unknown()])).optional(),
  exp: z.number().nullable().optional(),
  nbf: z.number().optional(),
})
function signed(raw: Uint8Array, tag: string) {
  const [, body] = decode(raw) as [unknown, Record<string, { iss: string }>]
  const iss = body[tag].iss
  const bytes = base58btc.decode(iss.slice('did:key:'.length))
  const key = createPublicKey({
    format: 'jwk',
    key: {
      kty: 'OKP',
      crv: 'Ed25519',
      x: Buffer.from(bytes.subarray(2)).toString('base64url'),
    },
  })
  assert.equal(did(key), iss)
  return open(raw, tag, key, token)
}
// Limited selector set for the pinned public examples.
export function verifyChain({ raw, tag, at, proofs }: Chain) {
  const p = signed(raw, tag)
  const active = (t: z.infer<typeof token>) =>
    assert((t.nbf ?? 0) <= at && (t.exp === null || at < t.exp!))
  if (tag === INV) {
    active(p)
    assert.equal(p.prf?.length, proofs.length)
    let next = p.sub
    for (const [n, proof] of proofs.entries()) {
      assert(p.prf![n].equals(cid(proof)))
      const d = signed(proof, DLG)
      active(d)
      assert.equal(d.iss, next)
      assert(d.sub === p.sub || (n > 0 && d.sub === null))
      next = d.aud
      assert(d.cmd === '/' || d.cmd === p.cmd || p.cmd!.startsWith(d.cmd + '/'))
      for (const [op, sel, target] of d.pol!) {
        assert(/^\.[A-Za-z]+$/.test(sel))
        const val = p.args![sel.slice(1)]
        if (op === '==') assert.equal(val, target)
        else
          assert(
            op === '<=' &&
              typeof val === 'number' &&
              typeof target === 'number' &&
              val <= target,
          )
      }
    }
    assert.equal(next, p.iss)
  }
  return { cid: id(raw) }
}
type Add = (name: string, b: Chain, expected: { cid: string } | null) => void
export function chains(add: Add, dir?: string) {
  const old = JSON.parse(readFileSync('fixtures/reservation.json', 'utf8'))
  const data = (field: string) => Buffer.from(old[field].dagCborHex, 'hex')
  for (const [field, tag] of [
    ['delegation', DLG],
    ['invocation', INV],
    ['reservation', ACK],
    ['secondInvocation', INV],
  ]) {
    add(
      'legacy/' + field,
      {
        raw: data(field),
        tag,
        at: old.clock,
        proofs: tag === INV ? [data('delegation')] : [],
      },
      { cid: old[field].cid },
    )
  }
  if (!dir) return
  const load = (name: string, hash: string) => {
    const bytes = readFileSync(dir + '/' + name + '.json')
    assert.equal(createHash('sha256').update(bytes).digest('hex'), hash)
    return JSON.parse(bytes.toString())
  }
  const d = load(
    'delegation',
    '79898411b4704a6d27a530487c0e7a82d03975c949a2938bf077db36e694b2d3',
  ).valid[0]
  const raw = Buffer.from(d.token, 'base64')
  assert.equal(cid(raw).toString(), d.cid)
  add('wg/delegation', { tag: DLG, raw, at: 0, proofs: [] }, { cid: id(raw) })
  const corpus = load(
    'invocation',
    'f4c66a9d8be5f6740da8e60dc9919b03f3e07891d4da44edb314b3e261f816b8',
  )
  const bytes = (v: { '/': { bytes: string } }) =>
    Buffer.from(v['/'].bytes, 'base64')
  for (const state of ['valid', 'invalid'])
    for (const example of corpus[state]) {
      const raw = bytes(example.invocation)
      add(
        'wg/' + state + '/' + example.name,
        { tag: INV, raw, at: example.time, proofs: example.proofs.map(bytes) },
        state === 'valid' ? { cid: id(raw) } : null,
      )
    }
}
