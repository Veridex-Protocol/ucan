// Compare signatures only. Read the upstream JSON as data, never execute its code.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { encode } from '@ipld/dag-cbor'
import { getBytes, TypedDataEncoder, ZeroAddress } from 'ethers'
import { DLG, INV, cid } from '../src/tokens.ts'
import { verifyShared } from '../src/shared.ts'

const root = dirname(import.meta.dirname)
const revision = 'fd182b3b7c1dae86a6fc8038fa76c023d1248cac'
const source = 'https://github.com/minikwave/ucan-receipt-loop.git'
const groups = [
  ['eip712', 'VE', [1, 2, 8, 16]],
  ['invocation', 'VN', [1, 2, 3, 17, 18, 22, 24, 27, 29]],
  ['interop', 'VI', [1, 2, 3]],
]

function readVectors(dir) {
  const git = (...args) =>
    execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' })
  assert.equal(git('rev-parse', 'v0.2.0^{commit}').trim(), revision)
  return groups.flatMap(([folder, prefix, numbers]) =>
    numbers.map((n) => {
      const id = prefix + '-' + String(n).padStart(3, '0')
      const file = 'vectors/' + folder + '/' + id + '.json'
      const v = JSON.parse(git('show', revision + ':' + file))
      assert.equal(v.vectorId, id)
      return { ...v, tag: folder === 'invocation' ? INV : DLG }
    }),
  )
}

function load() {
  if (process.argv[2]) return readVectors(resolve(process.argv[2]))
  const dir = mkdtempSync(join(tmpdir(), 'ucan-loop-'))
  try {
    execFileSync('git', [
      'clone',
      '-q',
      '--no-checkout',
      '--depth=1',
      '--branch',
      'v0.2.0',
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
function check(v, at = v.context.now, id = v.vectorId, rejection) {
  const raw = getBytes(v.input.envelope)
  const { tag } = v
  const pin = v.context.expectedDomain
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
  const { typed, signer } = verify()
  const published = v.input.typedData
  const { EIP712Domain, ...types } = published.types
  assert.deepEqual(typed.types, types, id)
  assert.deepEqual(typed.domain, published.domain, id)
  assert.deepEqual(typed.value, published.message, id)
  const digest = TypedDataEncoder.hash(typed.domain, typed.types, typed.value)
  const result = { digest, signer, sigPayloadHash: typed.value.sigPayloadHash }
  expected.push({ id, result })
  if (v.expected.state === 'valid') {
    assert.equal(digest, v.expected.digest, id)
    assert.equal(
      signer.toLowerCase(),
      v.expected.recoveredAddress.toLowerCase(),
      id,
    )
    assert.equal(cid(raw).toString(), v.expected.cid, id)
    matches.push({ id, ...result })
  }
}

for (const v of load()) {
  if (v.vectorId === 'VE-008') {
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
assert.equal(matches.length, 14)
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
      scope:
        'EIP-712 signature comparison only. No WebAuthn, proof chain or spending decision.',
      languages: ['typescript', 'go', 'rust'],
      validMatches: matches.length,
      matches,
      controls: {
        'VE-016': {
          loop: 'domain_mismatch',
          typescript: 'chain',
          go: 'signer_mismatch',
          rust: 'signer_mismatch',
        },
        'VE-008': {
          loopAtExpiry: 'expired',
          draftClock: { before: 'accepted', at: 'accepted', after: 'expired' },
        },
      },
    },
    null,
    2,
  ),
)
