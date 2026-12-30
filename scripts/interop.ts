import { dirname } from 'node:path'
import { createHash } from 'node:crypto'
import { chains, verifyChain, type Chain } from '../interop/chain.ts'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { encode, decode } from '@ipld/dag-cbor'
import { p256 } from '@noble/curves/nist.js'
import { TypedDataEncoder, getBytes } from 'ethers'
import {
  openNative,
  passkeyPreview,
  walletPreview,
  type Principal,
} from '../src/native.ts'
import { DLG, INV, command, id, cid } from '../src/tokens.ts'
import { verifyExecution } from '../src/execution.ts'
import { flow, ethereum, authenticator } from '../tests/signing.ts'

process.chdir(dirname(import.meta.dirname))
const file = (p: string) => readFileSync('fixtures/' + p)
const read = (p: string) => JSON.parse(file(p).toString())
const fixtures = read('native-v1.json'),
  pins = read('flows/pins.json')
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex')
type Pair = {
  owner: Principal
  agent: Principal
  proof: Uint8Array
  request: Uint8Array
  executor: string
  resource: string
  quoteHash: string
  at: number
}
type Vector = {
  id: string
  kind: 'pair' | 'flow' | 'chain' | 'sign'
  data: string
  pin?: string
  invocation?: string
}
type Output = Record<string, string>
type Row = { id: string; result?: Output; error?: string }
const probes: { id: string; kind: string; data: string }[] = []
const cases: { input: Vector; expected: Output | null }[] = []
function principal(key: Principal): Principal {
  if (key.kind === 'evm') return key
  return {
    ...key,
    credentialId: Buffer.from(String(key.credentialId), 'base64url'),
    spki: Buffer.from(String(key.spki), 'base64url'),
  }
}
function pair(name: string, b: Pair, expected: Output | null = null) {
  cases.push({
    input: { id: name, kind: 'pair', data: hex(encode(b)) },
    expected,
  })
}
function verifyPair(b: Pair) {
  const d = openNative(b.proof, DLG, b.owner),
    i = openNative(b.request, INV, b.agent)
  assert(
    d.cmd === command &&
      i.cmd === command &&
      d.aud === i.iss &&
      i.sub === d.iss &&
      i.aud === b.executor &&
      i.sub !== i.aud,
  )
  assert(
    i.prf[0].equals(cid(b.proof)) &&
      d.nbf <= b.at &&
      b.at < i.exp &&
      i.exp <= d.exp,
  )
  assert(
    i.args.resource === b.resource &&
      i.args.executor === b.executor &&
      i.args.quoteHash === b.quoteHash,
  )
  assert(
    d.pol[0][2] === i.args.resource &&
      d.pol[1][2] === i.args.executor &&
      i.args.maxMicroUsdfc <= d.pol[2][2],
  )
  function signingInput(key: Principal, data: typeof d | typeof i) {
    if (key.kind === 'passkey')
      return Buffer.from(
        passkeyPreview(key, data).publicKey.challenge,
      ).toString('base64url')
    const p = walletPreview(key, data)
    return TypedDataEncoder.hash(p.domain, p.types, p.value)
  }
  return {
    delegation: id(b.proof),
    invocation: id(b.request),
    ownerInput: signingInput(b.owner, d),
    agentInput: signingInput(b.agent, i),
  }
}
async function ts(v: Vector): Promise<Output> {
  const bytes = Buffer.from(v.data, 'hex')
  if (v.kind === 'sign') {
    const { body, tag } = decode(bytes) as {
      body: Record<
        string,
        Parameters<ReturnType<typeof ethereum>['sign']>[0] & { iss: string }
      >
      tag: string
    }
    const seed = tag === DLG ? 7 : 8
    const signer = body[tag].iss.startsWith('did:pkh:')
      ? ethereum(seed)
      : authenticator(seed)
    return { envelopeHex: hex((await signer.sign(body[tag])).token) }
  }
  if (v.kind === 'chain') return verifyChain(decode(bytes) as Chain)
  if (v.kind === 'pair') return verifyPair(decode(bytes) as Pair)
  const {
    receiptId,
    task,
    observation: o,
  } = await verifyExecution(bytes, v.pin!, v.invocation!)
  return {
    receiptId,
    task,
    settlement: o.settlement,
    charged: o.charged,
    locked: o.locked,
  }
}
function corrupt(raw: Uint8Array) {
  const [sig, body] = decode(raw) as [Uint8Array, unknown]
  sig[sig.length - 2] ^= 1
  return encode([sig, body])
}
for (const method of ['evm', 'passkey']) {
  const f = fixtures[method],
    d = f.delegation,
    i = f.invocation
  const b: Pair = {
    owner: principal(f.owner),
    agent: principal(f.agent),
    proof: Buffer.from(d.envelopeHex, 'hex'),
    request: Buffer.from(i.envelopeHex, 'hex'),
    resource: d.display.resource,
    executor: d.display.executor,
    quoteHash: i.display.quoteHash.slice(2),
    at: d.display.validFrom,
  }
  pair(method + '/valid', b, {
    delegation: d.cid,
    invocation: i.cid,
    ownerInput: d.digest ?? d.challenge,
    agentInput: i.digest ?? i.challenge,
  })
  for (const [tag, raw] of [
    [DLG, b.proof],
    [INV, b.request],
  ] as const) {
    probes.push({
      id: method + '/' + tag,
      kind: 'probe',
      data: hex(encode({ tag, raw })),
    })
    const [, body] = decode(raw) as [unknown, unknown]
    cases.push({
      input: {
        id: method + '/sign/' + tag,
        kind: 'sign',
        data: hex(encode({ body, tag })),
      },
      expected: { envelopeHex: hex(raw) },
    })
  }
  pair(method + '/expired', { ...b, at: i.display.expiresAt })
  pair(method + '/too-early', { ...b, at: b.at - 1 })
  pair(method + '/wrong-owner', { ...b, owner: b.agent })
  pair(method + '/wrong-audience', { ...b, executor: d.display.issuer })
  pair(method + '/bad-delegation', { ...b, proof: corrupt(b.proof) })
  pair(method + '/bad-invocation', { ...b, request: corrupt(b.request) })
  pair(method + '/trailing-bytes', {
    ...b,
    proof: Buffer.concat([b.proof, Buffer.of(0)]),
  })
  pair(method + '/wrong-quote', { ...b, quoteHash: '00'.repeat(32) })
  const sign = method === 'evm' ? ethereum : authenticator
  const f2 = await flow(sign(7), sign(8))
  assert.equal(hex(f2.input.proof), d.envelopeHex)
  const req = f2.request
  for (const [label, args] of Object.entries({
    overbudget: { maxMicroUsdfc: 5000001 },
    resource: { resource: 'urn:veridex:calibration:other' },
  })) {
    const { token } = await f2.agent.sign({
      ...req,
      args: { ...req.args, ...args },
    })
    pair(method + '/signed-' + label, {
      ...b,
      request: token,
      ...(args.resource ? { resource: args.resource } : {}),
    })
  }
  const wrongProof = await f2.agent.sign({ ...req, prf: [cid(b.request)] })
  pair(method + '/wrong-proof', { ...b, request: wrongProof.token })
  const longer = await f2.agent.sign({ ...req, exp: req.exp + 1 })
  pair(method + '/longer-than-grant', { ...b, request: longer.token })
  // Sign invalid assertions over the actual invocation, so no unrelated proof mismatch can reject them.
  const [, body] = decode(b.request) as [Uint8Array, unknown]
  if (b.agent.kind === 'evm') {
    const view = walletPreview(b.agent, req)
    const wrongDomain = getBytes(
      await ethereum(8).wallet.signTypedData(
        { ...view.domain, chainId: 1 },
        view.types,
        view.value,
      ),
    )
    pair('evm/wrong-domain', { ...b, request: encode([wrongDomain, body]) })
    const [sig] = decode(b.request) as [Uint8Array]
    sig[64] = 0
    pair('evm/noncanonical-recovery', { ...b, request: encode([sig, body]) })
  } else {
    const key = authenticator(8)
    const challenge = passkeyPreview(key.key, req).publicKey.challenge
    for (const [name, flags, changes, rp] of [
      ['wrong-challenge', 5, { challenge: 'other' }, key.key.rpId],
      ['wrong-origin', 5, { origin: 'https://other.example' }, key.key.rpId],
      ['cross-origin', 5, { crossOrigin: true }, key.key.rpId],
      ['wrong-rp-hash', 5, {}, 'other.example'],
      ['no-user-verification', 1, {}, key.key.rpId],
      ['no-user-presence', 4, {}, key.key.rpId],
    ] as const) {
      const response = key.assert(challenge, flags, changes, 1, rp)
      const signature = p256.Signature.fromBytes(
        response.signature,
        'der',
      ).toBytes('compact')
      pair('passkey/signed-' + name, {
        ...b,
        request: encode([encode({ ...response, signature }), body]),
      })
    }
  }
  if (b.owner.kind === 'passkey') {
    for (const [name, change] of Object.entries({
      origin: { origin: 'https://other.example' },
      rp: { rpId: 'other.example' },
      credential: { credentialId: Buffer.of(9) },
    })) {
      pair('passkey/' + name, { ...b, owner: { ...b.owner, ...change } })
    }
  }
  const raw = file('flows/' + method + '.cbor'),
    report = read('flows/' + method + '.json')
  const bundle = decode(raw) as Awaited<ReturnType<typeof verifyExecution>> & {
    receipt: Uint8Array
  }
  const flowCase = (
    label: string,
    data: Uint8Array,
    expected: Output | null = null,
    trust = pins[method],
  ) =>
    cases.push({
      input: {
        id: method + '/flow/' + label,
        kind: 'flow',
        data: hex(data),
        ...trust,
      },
      expected,
    })
  const { settlement, charged, locked } = report.observation
  flowCase('valid', raw, {
    task: report.task,
    receiptId: report.receiptId,
    settlement,
    charged,
    locked,
  })
  flowCase('wrong-enrollment', raw, null, {
    ...pins[method],
    pin: pins[method === 'evm' ? 'passkey' : 'evm'].pin,
  })
  flowCase('wrong-invocation', raw, null, {
    ...pins[method],
    invocation: d.cid,
  })
  flowCase(
    'bad-receipt',
    encode({ ...bundle, receipt: corrupt(bundle.receipt) }),
  )
  flowCase(
    'bad-hold',
    encode({
      ...bundle,
      auth: { ...bundle.auth, hold: corrupt(bundle.auth.hold) },
    }),
  )
  for (const change of [
    { settlement: 'final' },
    { locked: '0' },
    {
      refs: {
        ...bundle.observation.refs,
        commit: bundle.observation.refs.deposit,
      },
    },
  ]) {
    flowCase(
      'altered-' + Object.keys(change)[0],
      encode({ ...bundle, observation: { ...bundle.observation, ...change } }),
    )
  }
}
chains(
  (name, b, expected) =>
    cases.push({
      input: { id: name, kind: 'chain', data: hex(encode(b)) },
      expected,
    }),
  process.argv[3],
)
const inputs = cases.map((c) => c.input)
assert.equal(new Set(inputs.map((v) => v.id)).size, inputs.length)
assert.equal(
  inputs.length,
  process.argv[3] ? 82 : 61,
  'missing mandatory vector',
)
const wire = JSON.stringify(inputs)
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')
const diagnostics: Record<string, Row[]> = {}
const runners: Record<string, Row[]> = {}
const selected = process.argv[2] ?? 'all'
if (selected === 'export') {
  process.stdout.write(wire)
  process.exitCode = 0
} else {
  assert(
    ['all', 'go', 'rust', 'ts'].includes(selected),
    'choose all, go, rust or ts',
  )
  if (selected === 'all' || selected === 'ts') {
    runners.ts = await Promise.all(
      inputs.map(async (v) => {
        try {
          return { id: v.id, result: await ts(v) }
        } catch (e) {
          return { id: v.id, error: String(e).slice(0, 120) }
        }
      }),
    )
  }
  for (const [lang, exe, args] of [
    ['rust', 'cargo', ['run', '-q', '--locked']],
    ['go', 'go', ['run', '-mod=readonly', '.']],
  ] as const) {
    if (selected !== 'all' && selected !== lang) continue
    const proc = spawnSync(exe, args, {
      cwd: 'interop/' + lang,
      input: JSON.stringify([...inputs, ...probes]),
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
    })
    if (proc.status !== 0)
      throw Error(proc.stderr || proc.error?.message || 'runner failed')
    const rows: Row[] = JSON.parse(proc.stdout)
    assert.equal(rows.length, inputs.length + probes.length)
    runners[lang] = rows.slice(0, inputs.length)
    diagnostics[lang] = rows.slice(inputs.length)
  }
  let failed = false
  for (const [language, rows] of Object.entries(runners)) {
    assert.equal(rows.length, cases.length)
    let passed = 0
    for (const [n, row] of rows.entries()) {
      const { input, expected } = cases[n]
      try {
        assert.equal(row.id, input.id)
        if (expected) {
          assert(!row.error)
          assert.deepEqual(row.result, expected)
        } else assert(row.error && !row.result)
        passed++
      } catch {
        failed = true
        console.error(language, input.id, row)
      }
    }
    console.error(language, passed + '/' + rows.length, 'checks passed')
  }
  console.log(
    JSON.stringify(
      {
        profile: 'veridex-ucan-v1',
        inputSha256: sha256(wire),
        summary: {
          total: cases.length,
          accept: cases.filter((c) => c.expected).length,
          reject: cases.filter((c) => !c.expected).length,
        },
        upstreamProbes: diagnostics,
        revisions: {
          go: '46ec5c698dec427af6823ee9337b203163538299',
          rust: '59ff9b9c8479b41072688d36709eb762ac9d8ecd',
          spec: process.argv[3]
            ? '8072f3f23f451eaa1271269fe763aebcf294f4db'
            : null,
        },
        cases: cases.map(({ input, expected }) => ({
          id: input.id,
          expected: expected ?? 'reject',
          inputSha256: sha256(JSON.stringify(input)),
        })),
        runners,
        passed: !failed,
      },
      null,
      2,
    ),
  )
  if (failed) process.exitCode = 1
}
