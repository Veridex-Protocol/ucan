// Reissue the public reservation scenario for Dialog's rc.1 profile.
// This uses deterministic, public Ed25519 test keys only.
import { fixture } from '../tests/fixture.ts'
import { grantData, requestData, seal, did, DLG, INV } from '../src/tokens.ts'
import { quoteHash } from '../src/service.ts'

const { owner, agent, scope, quote } = await fixture()
const salt = (byte: number) => Buffer.alloc(16, byte)
const proof = seal(
  owner,
  DLG + '-rc.1',
  grantData(did(owner), did(agent), scope, salt(5)),
)
function invocation(maxMicroUsdfc: number) {
  const args = {
    resource: scope.resource,
    executor: scope.executor,
    maxMicroUsdfc,
    quoteHash: quoteHash(quote),
  }
  return seal(
    agent,
    INV + '-rc.1',
    requestData(did(agent), proof, did(owner), args, scope.end, salt(6)),
  )
}
const bytes = (value: Uint8Array) => ({
  '/': { bytes: Buffer.from(value).toString('base64').replace(/=+$/, '') },
})
console.log(
  JSON.stringify(
    {
      time: scope.start,
      proofs: [bytes(proof)],
      invocation: bytes(invocation(scope.budget)),
      over: bytes(invocation(scope.budget + 1)),
    },
    null,
    2,
  ),
)
