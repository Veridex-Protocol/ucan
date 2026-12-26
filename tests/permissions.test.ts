import test from 'node:test'
import assert from 'node:assert/strict'
import { decode, encode } from '@ipld/dag-cbor'
import { DLG, INV, id, did } from '../src/tokens.ts'
import { openNative, schemas } from '../src/native.ts'
import { service } from '../src/service.ts'
import { ethereum, authenticator, flow } from './signing.ts'
import { testKey } from './fixture.ts'

for (const signer of [ethereum, authenticator]) {
  const owner = signer(7)
  test(
    owner.key.kind +
      ' | compare preview, signed permission and service exposure',
    async (t) => {
      const f = await flow(owner, signer(8))
      const d = openNative(f.input.proof, DLG, owner.key)
      const i = openNative(f.input.request, INV, f.agent.key)
      const grant = f.delegation.display,
        request = f.invocation.display
      assert.ok('budgetMicroUSDFC' in grant && 'maxMicroUSDFC' in request)
      assert.equal(grant.budgetMicroUSDFC, 5000000)
      assert.equal(grant.budgetMicroUSDFC, d.pol[2][2])
      assert.equal(request.maxMicroUSDFC, 3000000)
      assert.equal(request.maxMicroUSDFC, i.args.maxMicroUsdfc)
      assert.equal(grant.validFrom, d.nbf)
      assert.equal(grant.expiresAt, d.exp)
      assert.equal(request.expiresAt, i.exp)
      assert.equal(request.quoteHash, '0x' + i.args.quoteHash)
      assert.equal(request.proofCid, id(f.input.proof))
      for (const p of [grant, request]) {
        assert.equal(p.executor, did(f.binding.service))
        assert.equal(p.resource, f.binding.resource)
        assert.equal(p.command, i.cmd)
      }
      assert.equal(schemas.domain.chainId, 314159)
      if ('typedData' in f.delegation)
        assert.equal(Number(f.delegation.typedData.domain.chainId), 314159)
      const s = service(':memory:', f.binding)
      t.after(() => s.close())
      assert.deepEqual(s.dryRun(f.input), {
        status: 'eligible',
        exposure: request.maxMicroUSDFC,
      })
      const other = did(testKey(6))
      const changes = {
        budgetMicroUSDFC: {
          pol: [d.pol[0], d.pol[1], ['<=', '.maxMicroUsdfc', 4999999]],
        },
        resource: {
          pol: [
            ['==', '.resource', 'urn:veridex:calibration:alt'],
            d.pol[1],
            d.pol[2],
          ],
        },
        executor: { pol: [d.pol[0], ['==', '.executor', other], d.pol[2]] },
        audience: { aud: other },
        expiresAt: { exp: d.exp - 1 },
        validFrom: { nbf: d.nbf + 1 },
      }
      for (const [field, delta] of Object.entries(changes)) {
        const changed = { ...d, ...delta } as typeof d
        const signed = await owner.sign(changed)
        assert.notEqual(
          Reflect.get(signed.display, field),
          Reflect.get(grant, field),
        )
        const [sig, body] = decode(Uint8Array.from(f.input.proof)) as [
          Uint8Array,
          Record<string, unknown>,
        ]
        assert.throws(() =>
          openNative(
            encode([sig, { ...body, [DLG]: changed }]),
            DLG,
            owner.key,
          ),
        )
      }
      for (const [field, delta] of Object.entries({
        maxMicroUSDFC: { maxMicroUsdfc: 2999999 },
        quoteHash: { quoteHash: '12'.repeat(32) },
      })) {
        const changed = { ...i, args: { ...i.args, ...delta } }
        const signed = await f.agent.sign(changed)
        assert.notEqual(
          Reflect.get(signed.display, field),
          Reflect.get(request, field),
        )
        const [sig, body] = decode(Uint8Array.from(f.input.request)) as [
          Uint8Array,
          Record<string, unknown>,
        ]
        assert.throws(() =>
          openNative(
            encode([sig, { ...body, [INV]: changed }]),
            INV,
            f.agent.key,
          ),
        )
        assert.throws(
          () => s.dryRun({ ...f.input, request: signed.token }),
          /exposure|quote/,
        )
      }
    },
  )
}
