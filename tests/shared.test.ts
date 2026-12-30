import test from 'node:test'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { encode, decode } from '@ipld/dag-cbor'
import { getBytes, TypedDataEncoder, ZeroAddress } from 'ethers'
import {
  openNative,
  sharedPreview,
  walletPreview,
  type SharedAccount,
} from '../src/native.ts'
import { DLG, INV, cid } from '../src/tokens.ts'
import { service } from '../src/service.ts'
import { sharedTypedData, verifyShared } from '../src/shared.ts'
import { ethereum, flow, authenticator } from './signing.ts'

const pin = { chainId: 314159 }
test('opt-in wallet signs only the frozen draft, service enforces projected bounds', async (t) => {
  const f = await flow()
  const owner: SharedAccount = { ...ethereum(7).key, profile: 'ucan-712-draft' }
  const agent: SharedAccount = { ...ethereum(8).key, profile: 'ucan-712-draft' }
  const p = sharedPreview(owner, f.data)
  const sign = (domain = p.domain) =>
    ethereum(7).wallet.signTypedData(domain, p.types, p.value)
  assert.equal(p.domain.verifyingContract, ZeroAddress)
  assert('budgetMicroUSDFC' in p.display)
  assert.equal(p.display.budgetMicroUSDFC, 5000000)
  assert.equal(p.display.executor, f.data.pol[1][2])
  assert(!('budgetMicroUSDFC' in p.value))
  assert(Object.isFrozen(p.display) && Object.isFrozen(p.value))
  assert.throws(() => walletPreview(owner, f.data))
  assert.throws(() => openNative(f.input.proof, DLG, owner))
  const signature = await sign()
  const proof = p.finish(signature)
  assert.throws(() => openNative(proof, DLG, ethereum(7).key))
  assert.throws(() => openNative(proof, DLG, agent))
  assert.throws(() => openNative(proof, INV, owner))
  const wrong = await sign({ ...p.domain, chainId: 1 })
  assert.throws(() => p.finish(wrong))
  assert.throws(() => verifyShared(proof, DLG, { chainId: 1 }))
  assert.throws(() =>
    verifyShared(proof, DLG, { ...pin, verifyingContract: agent.address }),
  )
  f.data.pol[2][2]--
  const changed = sharedPreview(owner, f.data)
  assert.notEqual(changed.value.sigPayloadHash, p.value.sigPayloadHash)
  assert.throws(() => changed.finish(signature))
  assert.equal(openNative(p.finish(signature), DLG, owner).pol[2][2], 5000000)
  const req = f.invoke(proof)
  const a = sharedPreview(agent, req)
  assert('maxMicroUSDFC' in a.display)
  assert.equal(a.display.maxMicroUSDFC, 3000000)
  const request = a.finish(
    await ethereum(8).wallet.signTypedData(a.domain, a.types, a.value),
  )
  const input = { proof, request }
  let at = f.binding.clock()
  const s = service(':memory:', { ...f.binding, owner, agent, clock: () => at })
  t.after(() => s.close())
  assert.deepEqual(s.dryRun(input), {
    status: 'eligible',
    exposure: a.display.maxMicroUSDFC,
  })
  const other = service(':memory:', {
    ...f.binding,
    owner,
    agent,
    resource: 'urn:veridex:calibration:other',
  })
  t.after(() => other.close())
  assert.throws(() => other.dryRun(input), /resource/)
  assert.equal(s.reserve(input).status, 'reserved')
  assert.equal(s.reserve(input).status, 'replay')
  at = req.exp
  verifyShared(proof, DLG, pin, at)
  assert.throws(() => s.dryRun(input), /time/)
  assert.throws(() => verifyShared(proof, DLG, pin, at + 1), /expired/)
})

test('shared proof links, optional values and domain are deterministic', async () => {
  const f = await flow()
  const data = {
    ...f.data,
    sub: null,
    exp: null,
    meta: { amount: '1000000000000000000' },
  }
  const contract = { ...pin, verifyingContract: ethereum(8).key.address }
  const d = sharedTypedData(DLG, data, contract)
  const sig = await ethereum(7).wallet.signTypedData(d.domain, d.types, d.value)
  const signed = (s: string) => encode([getBytes(s), decode(d.bytes)])
  verifyShared(signed(sig), DLG, contract, f.data.nbf)
  assert.throws(() => verifyShared(signed(sig), DLG, pin))
  assert.throws(() =>
    verifyShared(signed(sig.slice(0, -2) + '00'), DLG, contract),
  )
  assert.throws(() => verifyShared(signed(sig), DLG, contract, f.data.nbf - 1))
  assert.throws(() => sharedTypedData(DLG, { ...data, nbf: 2 ** 53 }, pin))
  const req = { ...f.request, prf: [cid(f.input.proof), cid(signed(sig))] }
  const hash = (payload: unknown) => {
    const t = sharedTypedData(INV, payload, pin)
    return TypedDataEncoder.hash(t.domain, t.types, t.value)
  }
  assert.notEqual(hash(req), hash({ ...req, prf: [...req.prf].reverse() }))
  assert.notEqual(hash(req), hash({ ...req, cause: cid(f.input.request) }))
  assert.throws(() => hash({ ...req, prf: req.prf.map(String) }))
})

test('passkey owner can authorize a shared EVM agent locally', async (t) => {
  const f = await flow(authenticator(7), ethereum(8))
  const agent: SharedAccount = { ...ethereum(8).key, profile: 'ucan-712-draft' }
  const a = sharedPreview(agent, f.request)
  const request = a.finish(
    await ethereum(8).wallet.signTypedData(a.domain, a.types, a.value),
  )
  const s = service(':memory:', { ...f.binding, agent })
  t.after(() => s.close())
  assert.equal(s.dryRun({ ...f.input, request }).status, 'eligible')
})

test('replay portable draft fixtures offline, without wallet state', () => {
  const rows = JSON.parse(
    readFileSync(
      new URL('../fixtures/shared/storage.json', import.meta.url),
      'utf8',
    ),
  )
  assert.equal(rows.length, 11)
  for (const row of rows) {
    const check = () =>
      verifyShared(
        getBytes(row.envelope),
        row.tag,
        { chainId: row.chain, verifyingContract: row.contract },
        row.at,
      )
    if (row.expect.error)
      assert.throws(check, { message: row.expect.error }, row.id)
    else {
      const { signer, typed } = check()
      assert.deepEqual(
        {
          signer,
          digest: TypedDataEncoder.hash(typed.domain, typed.types, typed.value),
          sigPayloadHash: typed.value.sigPayloadHash,
        },
        row.expect,
        row.id,
      )
    }
  }
})
