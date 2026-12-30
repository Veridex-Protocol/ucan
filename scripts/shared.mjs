// Synthetic, pinned differential test. Run with "npm run test:shared"
// or supply a parent of both pinned checkouts for an offline run.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync, execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { encode, decode } from '@ipld/dag-cbor'
import {
  getBytes,
  hexlify,
  TypedDataEncoder,
  verifyTypedData,
  keccak256,
} from 'ethers'
import { DLG, INV, cid } from '../src/tokens.ts'
import { verifyShared, sharedTypedData } from '../src/shared.ts'
import { sharedPreview } from '../src/native.ts'
import { flow, ethereum } from '../tests/signing.ts'

process.chdir(dirname(import.meta.dirname))
const bridgeRev = '586bf8b40f6bfdabf07a0553d39b3bd1c8aac519'
const loopRev = 'f5cb2d5895c09d62e48565731c801268713ba5c1'
function source(repo, rev, file, sha) {
  const bytes = process.argv[2]
    ? readFileSync(join(process.argv[2], repo.split('/')[1], file))
    : execFileSync('curl', [
        '-fsS',
        '--max-time',
        '45',
        '--retry',
        '2',
        'https://raw.githubusercontent.com/' + repo + '/' + rev + '/' + file,
      ])
  assert.equal(createHash('sha256').update(bytes).digest('hex'), sha, file)
  return bytes
}
const fromBridge = (name, sha) =>
  source('brodewa369/ucan-varsig-bridge', bridgeRev, name, sha)
const dir = mkdtempSync(join(import.meta.dirname, '.shared-'))
try {
  // Only these three reviewed modules execute, using our locked dependencies.
  for (const [file, hash] of Object.entries({
    'did.js':
      '61f3197908c567357667418b0fd985e1012034bd537467f5a43c308ec90c994b',
    'varsig.js':
      'c5f77d5c437a8f0d9e5d1681e20e9663477cccc80a9d19f91b422da546612dc0',
    'eip712.js':
      'cd967d820edeef06f4c75eeee381a42f7926033701c7e42b31ccc6b79f6e0d15',
  }))
    writeFileSync(join(dir, file), fromBridge('src/' + file, hash))
  const bridge = await import(pathToFileURL(join(dir, 'eip712.js')))
  const { vectors } = JSON.parse(
    fromBridge(
      'vectors/eip712-vectors.json',
      'e8cf686992634f488871e92c5f50381e6a29500697571cc80791870bfa0e2871',
    ),
  )
  assert.equal(vectors.length, 8)
  const input = [],
    expected = []
  const pin = { chainId: 314159 }
  async function check(id, tag, raw, at, error, domain = pin) {
    const [sig, body] = decode(raw)
    const signature = hexlify(sig)
    const checkBridge =
      tag === DLG
        ? bridge.verifyDelegationEnvelope
        : bridge.verifyInvocationEnvelope
    const remote = () =>
      checkBridge(
        { signature, sigPayload: body },
        { now: at, verifyingContract: domain.verifyingContract },
      )
    const local = () => verifyShared(raw, tag, domain, at)
    input.push({
      id,
      kind: 'shared',
      data: Buffer.from(
        encode({
          raw,
          at,
          tag,
          chain: domain.chainId,
          contract: getBytes(
            domain.verifyingContract ?? '0x' + '00'.repeat(20),
          ),
        }),
      ).toString('hex'),
    })
    if (error) {
      assert.throws(
        local,
        (e) =>
          e.message ===
          (error === 'unsupported_varsig' ? 'header or tag' : error),
        id,
      )
      await assert.rejects(remote, (e) => e.code === error, id)
      expected.push({ id, error })
      return
    }
    const { typed: t, signer } = local()
    const peer = await remote()
    assert.equal(peer.valid, true)
    assert.equal(signer, peer.signer)
    const digest = TypedDataEncoder.hash(t.domain, t.types, t.value)
    expected.push({
      id,
      result: { digest, signer, sigPayloadHash: t.value.sigPayloadHash },
    })
    return t
  }
  for (const v of vectors) {
    const tag = v.kind === 'delegation' ? DLG : INV
    const body = {
      h: getBytes(v.varsigHeader),
      [tag]: { ...v.payload, nonce: getBytes(v.payload.nonce) },
    }
    if (v.sigPayloadCbor) assert.equal(hexlify(encode(body)), v.sigPayloadCbor)
    const t = await check(
      v.id,
      tag,
      encode([getBytes(v.signature), body]),
      1790000000,
      v.expect.code,
    )
    assert.equal(Boolean(t), v.expect.valid)
    if (v.id === 'VD-007') {
      const pinned = {
        ...pin,
        verifyingContract: '0x' + '0'.repeat(36) + 'beef',
      }
      await check(
        'pinned-contract',
        tag,
        encode([getBytes(v.signature), body]),
        1790000000,
        undefined,
        pinned,
      )
    }
    if (t) {
      assert.equal(expected.at(-1).result.signer, v.expect.signer)
      if (v.sigPayloadHash)
        assert.equal(t.value.sigPayloadHash, v.sigPayloadHash)
      assert.deepEqual(t.value, v.typedData.message)
      assert.deepEqual(t.domain, v.typedData.domain)
      const { EIP712Domain, ...types } = v.typedData.types
      assert.deepEqual(t.types, types)
    }
  }
  // A migration control. First verify the original typed signature with its
  // published schema and signer. Then change only the expected profile.
  for (const [index, sha] of [
    '8d741522b3ecf48dbdead20cd3264e5bcf37e19303d3946c46870547eaa59396',
    'f3fecfffbd8b1e7c0d3cca3bb36c5a548387120f605009e0863901ec795fa3c4',
    'ad8a63f9fe473cf53f7a60bfbe9e67d7c308273c32fb30592596625356f8a3c6',
  ].entries()) {
    const v = JSON.parse(
      source(
        'minikwave/ucan-receipt-loop',
        loopRev,
        'vectors/interop/VI-00' + (index + 1) + '.json',
        sha,
      ),
    )
    const raw = getBytes(v.input.envelope)
    const [sig, body] = decode(raw)
    const {
      domain,
      types: { EIP712Domain, ...types },
      message,
    } = v.input.typedData
    assert.equal(
      TypedDataEncoder.hash(domain, types, message),
      v.expected.digest,
    )
    const signer = verifyTypedData(
      domain,
      types,
      message,
      hexlify(sig),
    ).toLowerCase()
    assert.equal(signer, v.expected.recoveredAddress.toLowerCase())
    assert.equal(body[DLG].iss.split(':').at(-1), signer)
    await check(
      'loop-v0.1/' + v.vectorId,
      DLG,
      raw,
      v.context.now,
      'signer_mismatch',
    )
  }
  const f = await flow()
  const at = f.data.nbf
  const sign = async (n, data) => {
    const { key, wallet } = ethereum(n)
    const p = sharedPreview({ ...key, profile: 'ucan-712-draft' }, data)
    return p.finish(await wallet.signTypedData(p.domain, p.types, p.value))
  }
  const mainnet = {
    ...f.data,
    iss: f.data.iss.replace(':314159:', ':1:'),
    sub: f.data.sub.replace(':314159:', ':1:'),
  }
  const alt = sharedTypedData(DLG, mainnet, { chainId: 1 })
  const altSig = await ethereum(7).wallet.signTypedData(
    alt.domain,
    alt.types,
    alt.value,
  )
  const altRaw = encode([getBytes(altSig), decode(alt.bytes)])
  await check('other-chain', DLG, altRaw, at, undefined, { chainId: 1 })
  assert.throws(() => verifyShared(altRaw, DLG, pin), /chain/)
  const proof = await sign(7, f.data)
  const request = f.invoke(proof)
  const invocation = await sign(8, request)
  await check('storage-grant', DLG, proof, at)
  await check('storage-invocation', INV, invocation, at)
  await check('before-window', DLG, proof, at - 1, 'not_yet_valid')
  await check('expiry-equality', DLG, proof, f.data.exp)
  await check('past-expiry', DLG, proof, f.data.exp + 1, 'expired')
  // Isolate the commitment from the decoder's exact-header check.
  const [sig, body] = decode(invocation)
  const old = sharedTypedData(INV, request, pin)
  const changed = keccak256(
    encode({ ...body, h: getBytes('0x3401ec01e7011b71') }),
  )
  assert.notEqual(old.value.sigPayloadHash, changed)
  assert.notEqual(
    verifyTypedData(
      old.domain,
      old.types,
      { ...old.value, sigPayloadHash: changed },
      hexlify(sig),
    ),
    ethereum(8).key.address,
  )
  await check(
    'changed-amount',
    INV,
    encode([
      sig,
      {
        ...body,
        [INV]: {
          ...request,
          args: { ...request.args, maxMicroUsdfc: 2999999 },
        },
      },
    ]),
    at,
    'signer_mismatch',
  )
  // Profile-only synthetic data. The service accepts exactly one proof.
  const multi = {
    ...request,
    prf: [cid(proof), cid(f.input.proof)],
    cause: cid(invocation),
  }
  const withMeta = { ...f.data, meta: { test: true }, exp: null }
  for (const [id, tag, data, n] of [
    ['ordered-links', INV, multi, 8],
    ['metadata', DLG, withMeta, 7],
  ]) {
    const t = sharedTypedData(tag, data, pin)
    const typed = (
      tag === DLG
        ? bridge.buildDelegationTypedData
        : bridge.buildInvocationTypedData
    )({ payload: data })
    const peerSig = await bridge.signTypedDataWithKey({
      typedData: typed,
      privateKey: ethereum(n).wallet.privateKey,
    })
    assert.equal(
      await ethereum(n).wallet.signTypedData(t.domain, t.types, t.value),
      peerSig,
    )
    const signed = getBytes(peerSig)
    await check(id, tag, encode([signed, decode(t.bytes)]), at)
    if (tag === INV) {
      assert.equal(t.value.prfHash, keccak256(encode(multi.prf)))
      for (const [name, delta] of [
        ['reordered', { prf: [...multi.prf].reverse() }],
        ['changed-cause', { cause: cid(proof) }],
      ]) {
        await check(
          name,
          tag,
          encode([
            signed,
            { ...decode(t.bytes), [INV]: { ...multi, ...delta } },
          ]),
          at,
          'signer_mismatch',
        )
      }
    }
  }
  assert.equal(input.length, 23)
  assert.equal(new Set(input.map((v) => v.id)).size, input.length)
  for (const [lang, exe, args] of [
    ['go', 'go', ['run', '-mod=readonly', '.']],
    ['rust', 'cargo', ['run', '-q', '--locked']],
  ]) {
    const proc = spawnSync(exe, args, {
      cwd: 'interop/' + lang,
      input: JSON.stringify(input),
      encoding: 'utf8',
    })
    assert.equal(proc.status, 0, proc.stderr || proc.error?.message)
    const rows = JSON.parse(proc.stdout)
    assert.equal(rows.length, expected.length)
    for (const [i, row] of rows.entries()) {
      const e = expected[i]
      if (e.error === 'unsupported_varsig') {
        assert.equal(row.id, e.id)
        assert.equal(row.error, lang === 'go' ? 'field mismatch' : 'header')
      } else assert.deepEqual(row, e, lang + ' ' + e.id)
    }
  }
  {
    // Export only our synthetic cases. Upstream fixtures stay in their repositories.
    const own = input.flatMap((v, i) => {
      if (/^(VD-|VI-|loop-|pinned-contract)/.test(v.id)) return []
      const { raw, tag, chain, contract, at } = decode(getBytes('0x' + v.data))
      return [
        {
          id: v.id,
          tag,
          chain,
          contract: hexlify(contract),
          at,
          envelope: hexlify(raw),
          expect: expected[i].result ?? { error: expected[i].error },
        },
      ]
    })
    assert.deepEqual(
      own,
      JSON.parse(readFileSync('fixtures/shared/storage.json', 'utf8')),
    )
    const report = {
      bridgeRev,
      loopRev,
      scope: 'signature and draft delegation time only',
      languages: ['typescript', 'go', 'rust'],
      cases: expected.length,
      results: expected,
    }
    assert.deepEqual(
      report,
      JSON.parse(readFileSync('fixtures/shared/report.json', 'utf8')),
    )
    console.log(JSON.stringify(report, null, 2))
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
