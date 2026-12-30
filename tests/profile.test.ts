import { decode } from '@ipld/dag-cbor'
import { ACK } from '../src/tokens.ts'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPublicKey } from 'node:crypto'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { Worker } from 'node:worker_threads'
import { fixture, testKey } from './fixture.ts'
import {
  id,
  INV,
  invocation,
  open,
  seal,
  cid,
  did,
  grant,
} from '../src/tokens.ts'
import { service, verifyReceipt } from '../src/service.ts'

const temp = () => mkdtempSync(join(tmpdir(), 'ucan-'))
test('pinned vectors, dry run, independent verification and retries', async () => {
  const { input, binding, issuer, typed, issue } = await fixture()
  const v = JSON.parse(
    readFileSync(
      new URL('../fixtures/reservation.json', import.meta.url),
      'utf8',
    ),
  )
  const svc = service(':memory:', binding)
  try {
    assert.deepEqual(typed, v.typed)
    assert.equal(input.approval, v.approval)
    assert.equal(svc.dryRun(input).status, 'eligible')
    const r = svc.reserve(input)
    assert.equal(r.status, 'reserved')
    for (const [name, bytes] of Object.entries({
      delegation: input.proof,
      invocation: input.request,
      reservation: r.evidence,
      secondInvocation: issue(7),
    })) {
      assert.equal(id(bytes), v[name].cid)
      assert.equal(Buffer.from(bytes).toString('hex'), v[name].dagCborHex)
    }
    const pub = createPublicKey(issuer)
    const receipt = verifyReceipt(r.evidence, pub, input)
    assert.equal(receipt.settlement, 'unsubmitted')
    assert.equal(receipt.reservedMicroUsdfc, 3000000)
    assert.throws(
      () => verifyReceipt(r.evidence, binding.owner, input),
      /signature/,
    )
    assert.throws(
      () => verifyReceipt(r.evidence, pub, { ...input, request: issue(7) }),
      /receipt binding/,
    )
    const corrupt = r.evidence.slice()
    corrupt[5] ^= 1
    assert.throws(() => verifyReceipt(corrupt, pub, input), /signature/)
    assert.equal(svc.reserve(input).status, 'replay')
  } finally {
    svc.close()
  }
})

test('fresh service reads prior holds and both instances enforce local revocation', async () => {
  const dir = temp(),
    path = join(dir, 'ledger.db')
  const { binding, input, issue } = await fixture()
  const a = service(path, binding)
  const r = a.reserve(input)
  a.close()
  const b = service(path, binding),
    c = service(path, binding)
  try {
    const again = b.reserve(input)
    assert.equal(again.status, 'replay')
    assert.deepEqual(again.evidence, r.evidence)
    assert.throws(() => c.reserve({ ...input, request: issue(7) }), /budget/)
    b.revoke(input.proof)
    for (const s of [b, c])
      assert.throws(() => s.reserve({ ...input, request: issue(8) }), /revoked/)
  } finally {
    b.close()
    c.close()
    rmSync(dir, { recursive: true })
  }
})

for (const method of ['legacy', 'evm', 'passkey'])
  test(
    method +
      ' | two simultaneous writers cannot reserve 6 against a budget of 5',
    { timeout: 15000 },
    async () => {
      const dir = temp(),
        path = join(dir, 'race.db')
      const gate = new SharedArrayBuffer(4)
      const workers = [6, 7].map(
        (n) =>
          new Worker(new URL('./race.ts', import.meta.url), {
            workerData: { n, path, gate, method },
          }),
      )
      try {
        await Promise.all(workers.map((w) => once(w, 'message')))
        const results = Promise.all(workers.map((w) => once(w, 'message')))
        Atomics.store(new Int32Array(gate), 0, 1)
        Atomics.notify(new Int32Array(gate), 0)
        assert.deepEqual((await results).flat().sort(), ['budget', 'reserved'])
      } finally {
        await Promise.all(workers.map((w) => w.terminate()))
        rmSync(dir, { recursive: true })
      }
    },
  )

type F = Awaited<ReturnType<typeof fixture>>
const negatives: [string, (f: F) => void | Promise<void>, RegExp][] = [
  [
    'tampered delegation',
    (f) => {
      f.input.proof[5] ^= 1
    },
    /signature/,
  ],
  [
    'tampered invocation',
    (f) => {
      f.input.request[5] ^= 1
    },
    /signature/,
  ],
  [
    'wrong wallet',
    (f) => {
      f.binding.wallet = '0x' + '01'.repeat(20)
    },
    /wallet approval/,
  ],
  [
    'wrong chain',
    async (f) => {
      f.input.approval = await f.wallet.signTypedData(
        { ...f.typed.domain, chainId: 314 },
        f.typed.types,
        f.typed.value,
      )
    },
    /wallet approval/,
  ],
  [
    'new grant requires new approval',
    (f) => {
      f.input.proof = grant(f.owner, did(f.agent), {
        ...f.scope,
        budget: 9000000,
      })
    },
    /wallet approval/,
  ],
  [
    'before start',
    (f) => {
      f.binding.clock = () => f.scope.start - 1
    },
    /time/,
  ],
  [
    'expired',
    (f) => {
      f.binding.clock = () => f.scope.end
    },
    /time/,
  ],
  [
    'expired quote',
    (f) => {
      f.binding.clock = () => f.quote.expires
    },
    /quote/,
  ],
  [
    'stale terms',
    (f) => {
      f.quote.provider = 'other'
    },
    /quote/,
  ],
  [
    'wrong resource',
    (f) => {
      f.input.request = f.issue(7, {
        resource: 'urn:veridex:calibration:other',
      })
    },
    /resource/,
  ],
  [
    'wrong audience',
    (f) => {
      f.input.request = f.issue(7, { executor: did(testKey(8)) })
    },
    /audience/,
  ],
  [
    'above ceiling',
    (f) => {
      f.input.request = f.issue(7, { maxMicroUsdfc: 5000001 })
    },
    /scope/,
  ],
  [
    'omitted wind down',
    (f) => {
      f.input.request = f.issue(7, { maxMicroUsdfc: 2000000 })
    },
    /exposure/,
  ],
  [
    'wrong proof',
    (f) => {
      const req = open(f.input.request, INV, f.binding.agent, invocation)
      f.input.request = seal(f.agent, INV, {
        ...req,
        prf: [cid(f.input.request)],
      })
    },
    /proof link/,
  ],
  [
    'extra arguments',
    (f) => {
      const req = open(f.input.request, INV, f.binding.agent, invocation)
      f.input.request = seal(f.agent, INV, {
        ...req,
        args: { ...req.args, other: true },
      })
    },
    /unrecognized_keys/,
  ],
  [
    'oversize',
    (f) => {
      f.input.request = new Uint8Array(8193)
    },
    /oversize/,
  ],
]
for (const [title, change, reason] of negatives)
  test('reject ' + title, async () => {
    const f = await fixture()
    await change(f)
    const s = service(':memory:', f.binding)
    try {
      assert.throws(() => s.dryRun(f.input), reason)
      assert.throws(() => s.reserve(f.input), reason)
    } finally {
      s.close()
    }
  })

test('offline CLI pins invocation and service identity', async () => {
  const { input } = await fixture()
  const run = (expected: string) =>
    spawnSync(
      process.execPath,
      [
        'scripts/verify.ts',
        'fixtures/reservation.json',
        'fixtures/issuer.pub',
        expected,
      ],
      { encoding: 'utf8' },
    )
  const ok = run(id(input.request))
  assert.equal(ok.status, 0, ok.stderr)
  assert.equal(JSON.parse(ok.stdout).settlement, 'unsubmitted')
  assert.equal(run(id(input.proof)).status, 1)
})

test('even correctly signed evidence must describe the actual request', async () => {
  const { binding, input, issuer } = await fixture()
  const s = service(':memory:', binding)
  try {
    const result = s.reserve(input)
    assert.equal(result.status, 'reserved')
    const [, body] = decode(result.evidence) as unknown as [
      Uint8Array,
      Record<string, object>,
    ]
    const altered = seal(issuer, ACK, { ...body[ACK], reservedMicroUsdfc: 1 })
    assert.throws(
      () => verifyReceipt(altered, createPublicKey(issuer), input),
      /receipt terms/,
    )
  } finally {
    s.close()
  }
})
