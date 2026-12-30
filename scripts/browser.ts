import { signVirtual } from '../src/virtual.ts'
import { strict as assert } from 'node:assert'
import { fixture } from '../tests/fixture.ts'
import { identity, walletPreview } from '../src/native.ts'
import { grantData, requestData, id } from '../src/tokens.ts'
import { service, quoteHash } from '../src/service.ts'

const f = await fixture()
const agent = { kind: 'evm' as const, address: f.wallet.address }
const { owner, proof, version } = await signVirtual((owner) =>
  grantData(identity(owner), identity(agent), f.scope),
)
const scope = f.scope
const p = walletPreview(
  agent,
  requestData(
    identity(agent),
    proof,
    identity(owner),
    {
      resource: scope.resource,
      executor: scope.executor,
      maxMicroUsdfc: 3000000,
      quoteHash: quoteHash(f.quote),
    },
    scope.end,
  ),
)
const request = p.finish(
  await f.wallet.signTypedData(p.domain, p.types, p.value),
)
const s = service(':memory:', { ...f.binding, mode: 'native', owner, agent })
try {
  const result = s.reserve({ proof, request })
  assert.equal(result.status, 'reserved')
  console.log({
    chrome: version,
    authenticator: 'virtual CTAP2',
    delegation: id(proof),
    invocation: id(request),
    result: result.status,
  })
} finally {
  s.close()
}
