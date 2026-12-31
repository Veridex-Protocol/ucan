// Compare signatures and explicit clock fixtures. Read the upstream JSON as data, never execute its code.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { encode } from '@ipld/dag-cbor'
import { getBytes, TypedDataEncoder, ZeroAddress } from 'ethers'
import { DLG, INV, cid } from '../src/tokens.ts'
import { verifyShared } from '../src/shared.ts'
import { loopClock } from './loop-clock.ts'
import boundaries from '../fixtures/shared/loop-boundaries.json' with { type: 'json' }

const root = dirname(import.meta.dirname)
const loop021 = process.argv[2] === '--v0.2.1'
const checkout = process.argv[loop021 ? 3 : 2]
const release = loop021 ? 'v0.2.1' : 'v0.2.0'
const revision = loop021
  ? '07d8716d5ad5b7205da9d7b18c11eb7d43706601'
  : 'fd182b3b7c1dae86a6fc8038fa76c023d1248cac'
const source = 'https://github.com/minikwave/ucan-receipt-loop.git'
const groups = [
  ['eip712', 'VE', loop021 ? [1, 2, 8, 9, 16, 17, 18] : [1, 2, 8, 16]],
  [
    'invocation',
    'VN',
    [1, 2, 3, 17, 18, 22, 24, 27, 29, ...(loop021 ? [33, 34, 35, 36] : [])],
  ],
  ['interop', 'VI', [1, 2, 3]],
]

function readVectors(dir) {
  const git = (...args) =>
    execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' })
  assert.equal(git('rev-parse', release + '^{commit}').trim(), revision)
  return groups.flatMap(([folder, prefix, numbers]) =>
    numbers.map((n) => {
      const id = prefix + '-' + String(n).padStart(3, '0')
      const file = 'vectors/' + folder + '/' + id + '.json'
      const v = JSON.parse(git('show', revision + ':' + file))
      assert.equal(v.vectorId, id)
      if (loop021) {
        const kind = folder === 'invocation' ? folder : 'eip712'
        assert.equal(v.schemaVersion, 'm1-' + kind + '-0.2.1')
        assert.equal(v.synthetic, true)
        assert.equal(cid(getBytes(v.input.envelope)).toString(), v.expected.cid)
      }
      return { ...v, tag: folder === 'invocation' ? INV : DLG }
    }),
  )
}

function load() {
  if (checkout) return readVectors(resolve(checkout))
  const dir = mkdtempSync(join(tmpdir(), 'ucan-loop-'))
  try {
    execFileSync('git', [
      'clone',
      '-q',
      '--no-checkout',
      '--depth=1',
      '--branch',
      release,
      source,
      dir,
    ])
    return readVectors(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const inputs = []
const matches = []
const expected = []
function compare(id, raw, tag, pin, at, rejection) {
  assert.equal(pin.name, 'UCAN')
  assert.equal(pin.version, '1')
  assert.equal(pin.verifyingContract, ZeroAddress)
  const data = encode({
    raw,
    tag,
    at,
    chain: pin.chainId,
    contract: getBytes(pin.verifyingContract),
  })
  inputs.push({ id, kind: 'shared', data: Buffer.from(data).toString('hex') })
  const verify = () => verifyShared(raw, tag, pin, at)
  if (rejection) {
    assert.throws(verify, { message: rejection }, id)
    // Both offline adapters combine the issuer chain and account check.
    expected.push({
      id,
      error: rejection === 'chain' ? 'signer_mismatch' : rejection,
    })
    return
  }
  const { typed, signer, payload } = verify()
  const digest = TypedDataEncoder.hash(typed.domain, typed.types, typed.value)
  const result = { digest, signer, sigPayloadHash: typed.value.sigPayloadHash }
  expected.push({ id, result })
  return { typed, payload, result }
}

function check(v, at = v.context.now, id = v.vectorId, rejection) {
  const raw = getBytes(v.input.envelope)
  const verified = compare(
    id,
    raw,
    v.tag,
    v.context.expectedDomain,
    at,
    rejection,
  )
  if (rejection) return
  const { typed, result } = verified
  const { digest, signer } = result
  const published = v.input.typedData
  const { EIP712Domain, ...types } = published.types
  assert.deepEqual(typed.types, types, id)
  assert.deepEqual(typed.domain, published.domain, id)
  assert.deepEqual(typed.value, published.message, id)
  if (loop021 || v.expected.state === 'valid') {
    assert.equal(digest, v.expected.digest, id)
    assert.equal(
      signer.toLowerCase(),
      v.expected.recoveredAddress.toLowerCase(),
      id,
    )
    assert.equal(cid(raw).toString(), v.expected.cid, id)
    if (v.expected.state === 'valid') matches.push({ id, ...result })
  }
  return verified
}

const clocks = []
const vectors = load()
const invocationCases = new Map()
for (const v of vectors) {
  const id = v.vectorId
  const boundary = loop021 && boundaries.find((b) => b.id === id)
  if (boundary) {
    const { bound, offset, state } = boundary
    const { now, expectedDomain } = v.context
    assert.equal(v.expected.state, state, id)
    let limit = v.input.typedData.message[bound]
    let proofCid
    if (v.tag === DLG) {
      check(v, now, id, state === 'valid' ? undefined : state)
    } else {
      // Even an expired invocation can carry an authentic signature.
      const { payload } = check(v)
      const raw = getBytes(v.input.envelope)
      const links = Object.keys(v.input.proofs)
      assert.equal(links.length, 1)
      const proof = getBytes(v.input.proofs[links[0]])
      proofCid = cid(proof).toString()
      assert.equal(proofCid, links[0])
      const grant = verifyShared(proof, DLG, expectedDomain).payload
      compare(
        id + '/proof',
        proof,
        DLG,
        expectedDomain,
        now,
        state === 'proof_expired' ? 'expired' : undefined,
      )
      if (bound === 'proof.exp') limit = grant.exp
      assert.equal(loopClock(payload, grant, proof, now), state, id)
      invocationCases.set(id, { raw, proof, now, payload, expectedDomain })
      clockRow(id + '/clock', raw, proof, now, state)
    }
    assert.ok(Number.isSafeInteger(limit))
    assert.equal(now, limit + offset, id)
    clocks.push({ ...boundary, now, limit, cid: v.expected.cid, proofCid })
  } else if (id === 'VE-008') {
    assert.equal(v.expected.state, 'expired')
    const exp = v.context.now
    assert.equal(v.input.typedData.message.exp, exp)
    check(v, exp - 1, 'VE-008/before')
    check(v)
    check(v, exp + 1, 'VE-008/after', 'expired')
  } else if (v.vectorId === 'VE-016') {
    assert.equal(v.expected.state, 'domain_mismatch')
    check(v, v.context.now, v.vectorId, 'chain')
  } else {
    assert.equal(v.expected.state, 'valid')
    check(v)
  }
}
function clockRow(id, raw, proof, at, state) {
  const data = Buffer.from(encode({ raw, proof, at })).toString('hex')
  inputs.push({ id, kind: 'loop-clock', data })
  expected.push(
    state === 'valid' ? { id, result: { clock: state } } : { id, error: state },
  )
}

if (loop021) {
  assert.equal(clocks.length, 8)
  assert.equal(boundaries.length, clocks.length)
  assert.equal(vectors.length, 23)
  for (const pair of [
    ['VE-009', 'VE-018'],
    ['VE-008', 'VE-017'],
    ['VN-033', 'VN-034'],
    ['VN-035', 'VN-036'],
  ]) {
    const [a, b] = pair.map((id) => clocks.find((c) => c.id === id))
    assert.equal(a.cid, b.cid)
    assert.equal(a.proofCid, b.proofCid)
    assert.equal(a.now + 1, b.now)
  }
  // A different, valid proof must fail even when both clocks pass.
  const { raw, now, payload, expectedDomain } = invocationCases.get('VN-035')
  const { proof } = invocationCases.get('VN-033')
  const other = verifyShared(proof, DLG, expectedDomain, now).payload
  assert.equal(loopClock(payload, other, proof, now), 'proof_mismatch')
  clockRow('VN-035/swapped', raw, proof, now, 'proof_mismatch')
  assert.equal(inputs.length, 32)
}
assert.equal(matches.length, loop021 ? 18 : 14)
for (const [lang, exe, args] of [
  ['go', 'go', ['run', '-mod=readonly', '.']],
  ['rust', 'cargo', ['run', '-q', '--locked']],
]) {
  const output = execFileSync(exe, args, {
    cwd: join(root, 'interop', lang),
    input: JSON.stringify(inputs),
    encoding: 'utf8',
  })
  assert.deepEqual(
    JSON.parse(output),
    expected,
    lang + ' disagrees with TypeScript',
  )
}

console.log(
  JSON.stringify(
    {
      source,
      revision,
      scope: loop021
        ? 'EIP-712 signatures and exact clocks for selected fixtures. No policy evaluation, full proof-chain authorization, WebAuthn or spending decision.'
        : 'EIP-712 signature comparison only. No WebAuthn, proof chain or spending decision.',
      languages: ['typescript', 'go', 'rust'],
      ...(loop021 && {
        release,
        upstreamVectors: vectors.length,
        comparisonsPerReader: inputs.length,
        boundaries: clocks,
      }),
      validMatches: matches.length,
      matches,
      controls: {
        'VE-016': {
          loop: 'domain_mismatch',
          typescript: 'chain',
          go: 'signer_mismatch',
          rust: 'signer_mismatch',
        },
        ...(loop021
          ? {
              'VN-035/swapped': {
                substitute: 'VN-033',
                result: 'proof_mismatch',
              },
            }
          : {
              'VE-008': {
                loopAtExpiry: 'expired',
                draftClock: {
                  before: 'accepted',
                  at: 'accepted',
                  after: 'expired',
                },
              },
            }),
      },
    },
    null,
    2,
  ),
)
