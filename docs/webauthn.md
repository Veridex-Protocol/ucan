# webauthn for ucan delegation and invocation

[all guides](readme.md) · [browser signing](signing.md) · [EIP-712 comparison](shared.md)

**Result.** Bridge and Loop each verified both public Veridex assertions when supplied with the original challenge. Each rejected both when asked to check against its own challenge calculation. The difference arises before the P-256 signature check. Converting the signature format alone cannot make these UCANs interchangeable.

**Recommendation.** Keep the UCAN nonce tied to the work or grant. Use a fresh relying party (RP) challenge for each WebAuthn ceremony. [Review the freshness findings](#challenge-freshness) before testing a portable signature. The 34-byte multihash below is an interoperability experiment. Keep EIP-712 as a separate wallet profile.

This is a design note. The proposed profile has no assigned code, implementation or upstream approval. It changes no signed data, milestone or acceptance criterion. The [Loop v0.2.1 results](shared.md#loop-v021) concern EIP-712. Receipt validation and the [six-direction exchange plan](interop-acceptance.md) answer separate questions.

## three approaches

All three check ES256 over the original `authenticatorData || SHA-256(clientDataJSON)`. The browser receives raw challenge bytes and records their unpadded base64url representation in the client JSON. Let `B` be canonical DAG-CBOR of `{h, [tag]: payload}`, including the binary header and the exact versioned UCAN tag. UP means user presence and UV means user verification.

| Implementation | Challenge before base64url | Assertion and trust checks | Trade-off |
| --- | --- | --- | --- |
| [Veridex native](https://github.com/Veridex-Protocol/ucan/blob/e31bc872783458831550cc12d0d51f232d5daa35/src/native.ts#L216-L294) | 32 bytes, SHA-256 of DAG-CBOR of `["veridex/webauthn/1", credentialId, rpId, origin, B]`. Both the ID and B are byte strings. | Private header `3401ec018024128280c001`. Canonical map with credential ID, authenticator data, client JSON and low-S compact signature. Matches the configured key to the P-256 issuer DID. Exact RP host and origin, UP and UV, 37-byte authenticator data. | Explicit context binding. Every reader needs the same credential metadata. Publishing the ID exposes a stable identifier. |
| [brodewa369’s Bridge](https://github.com/brodewa369/ucan-varsig-bridge/blob/586bf8b40f6bfdabf07a0553d39b3bd1c8aac519/src/webauthn.js) | 34 bytes, `0x12 0x20 followed by SHA-256(B)`. The caller supplies the header and tag. | Standalone assertion helper takes a public key and DER signature. UP required. RP and origin comparisons depend on supplied expectations. UV is opt-in. [Outer framing remains open](https://github.com/brodewa369/ucan-varsig-bridge/blob/586bf8b40f6bfdabf07a0553d39b3bd1c8aac519/specs/webauthn-varsig.md). | Straightforward across languages and chains. The integrating verifier must select the header, derive the challenge, bind the issuer and enforce RP policy. |
| [Minik / Blockwave Labs’ Loop](https://github.com/minikwave/ucan-receipt-loop/blob/07d8716d5ad5b7205da9d7b18c11eb7d43706601/src/webauthn.ts) | 32-byte EIP-712 digest of the ten-field delegation or invocation using the expected domain. The typed message commits to B via Keccak-256. | [Envelope](https://github.com/minikwave/ucan-receipt-loop/blob/07d8716d5ad5b7205da9d7b18c11eb7d43706601/src/signer.ts) uses provisional header `3401ec018024129ace03`, P-256 issuer DID and DAG-CBOR `{a,c,s}`. Checks origin, RP and UP, reports UV and rejects high-S. | Reuses the wallet mapping and supports [mixed signer chains](https://github.com/minikwave/ucan-receipt-loop/blob/07d8716d5ad5b7205da9d7b18c11eb7d43706601/test/mixed-chain.test.ts). Every passkey reader must also agree on EIP-712 types, domain and hashing. |

The Bridge helper accepts the expected challenge separately. Loop’s assertion helper takes an expected 32-byte digest. Neither low-level success establishes where that value came from. A verifier must derive its expectation independently. Copying the challenge from an incoming assertion would skip the UCAN binding.

## what we reproduced

We used the [synthetic passkey pair](../fixtures/native-v1.json) and opened each envelope with [Veridex](../src/native.ts). We retained the authenticated bytes, converted the compact signature to DER and presented the same public key as PEM for Bridge and uncompressed SEC1 for Loop. No re-signing or private credentials were involved.

| Expected value passed to the assertion helper | Delegation | Invocation |
| --- | --- | --- |
| Original Veridex challenge, Bridge with UV required | accepted | accepted |
| Original Veridex challenge, Loop | accepted | accepted |
| Bridge multihash over the original B | `challenge_mismatch` | `challenge_mismatch` |
| Loop digest using its P-256 header and [VW-001 domain](https://github.com/minikwave/ucan-receipt-loop/blob/07d8716d5ad5b7205da9d7b18c11eb7d43706601/vectors/webauthn/VW-001.json) | `payload_mismatch` | `payload_mismatch` |

The first two rows are controls using the published fixture expectation. The last two isolate challenge validation. Holding the Veridex header fixed in Loop’s typed-data calculation also yielded different bytes for both inputs. That extra calculation is diagnostic only. Loop does not recognize the Veridex header. We did not exchange complete envelopes between products or exercise a live authenticator.

## challenge freshness

**A fresh passkey prompt needs a fresh challenge. A retry of the same purchase needs the same order identity.** We [withdrew the suggestion to rotate the UCAN nonce on every prompt](https://github.com/ChainAgnostic/varsig/pull/11#issuecomment-8264552635). The two lifetimes can differ.

Consider a storage order for 3 units against a grant of 5. The connection drops after the service reserves the funds. The agent should recover the outcome of that order. Changing the invocation nonce creates a different [UCAN Task](https://github.com/ucan-wg/invocation/blob/0f4c11325af6aca298b565cc19e90009d10e0197/README.md#task) because the Task ID is the CID of `{sub, cmd, args, nonce}`. Changing the delegation nonce also changes the [native budget and revocation key](../src/service.ts#L128-L186). Neither change tells the service whether the first order succeeded.

| Decision | Rule and evidence |
| --- | --- |
| What supplies freshness? | [WebAuthn §13.4.3](https://www.w3.org/TR/webauthn-3/#sctn-cryptographic-challenges) requires the RP to generate challenges randomly in a trusted environment, make guessing infeasible and check the returned challenge for an exact match. At least 16 bytes is a recommendation. The proposed 34 bytes include two fixed prefix bytes. Hashing a previously issued UCAN again adds no randomness. |
| Where could a new value go? | [UCAN Core](https://github.com/ucan-wg/spec/blob/8072f3f23f451eaa1271269fe763aebcf294f4db/README.md#nonce) discourages using the protocol nonce for signature challenges. [Metadata](https://github.com/ucan-wg/spec/blob/8072f3f23f451eaa1271269fe763aebcf294f4db/README.md#metadata) can carry server challenges and must be externally verifiable. Signing a value commits to its bytes. Proving who issued it and when still requires evidence. |
| What counts as one use? | The RP should retain the expected challenge temporarily and enforce its own deadline. The [browser timeout](https://www.w3.org/TR/webauthn-3/#sctn-timeout-recommended-range) is a hint. Our proposed policy allows at most one acceptance across all workers. A signature alone cannot establish single use, current authorization or payment settlement. |

**What we checked.** In the [reproduction below](#reproduce-the-comparison), changing one nonce bit changed the native ledger key for each example and the Task ID for the invocation. Varying only a synthetic metadata value changed the Bridge and Loop challenge calculations while preserving those keys and the Task ID. These are unsigned calculations. Both [native schemas](../src/tokens.ts#L51-L81) reject the extra field. Once signed, a changed payload has a different envelope CID. Preserve the original proof links and [receipt attribution](../src/receipt.ts) even when two invocations describe the same Task.

**What remains open.** A [WebAuthn working group discussion](https://github.com/w3c/webauthn/issues/1856#issuecomment-1438575614) considers including randomness in structured data. The UCAN construction still needs independent review for challenge generation, metadata provenance and library support. For example, [SimpleWebAuthn](https://simplewebauthn.dev/docs/advanced/server/custom-challenges) exposes custom challenges, while [Go WebAuthn v0.18.2](https://pkg.go.dev/github.com/go-webauthn/webauthn@v0.18.2/webauthn#WithChallenge) specifies 32 random bytes for an override. Check the RP library’s issuance API separately from its ability to read a fixture.

## proposed common profile

[Varsig PR #11](https://github.com/ChainAgnostic/varsig/pull/11) leaves the WebAuthn header open. This proposal follows Bridge’s UCAN binding, [Gozala’s request for flat framing](https://github.com/ChainAgnostic/varsig/pull/11#discussion_r2766471176) and [NiKrause’s inline layout](https://github.com/ChainAgnostic/varsig/pull/11#discussion_r3787735420). It draws the issuer and compact signature rules from Loop and Veridex. The payment-specific requirements below belong in a versioned UCAN profile.

### 1. select one encoding

Select a profile revision, exact header and tag from a local allowlist before verification. The initial scope is ES256, P-256 `did:key` issuers, DAG-CBOR and either `ucan/dlg@1.0.0` or `ucan/inv@1.0.0`. Reject unsupported combinations, noncanonical encodings and extra fields in the signing map. Never retry with another header or algorithm.

~~~text
B                 = DAG-CBOR({h: headerBytes, [tag]: payload})
challengeBytes    = 0x12 || 0x20 || SHA-256(B)
clientChallenge   = base64url-unpadded(challengeBytes)
signedBytes       = authenticatorData || SHA-256(originalClientDataJSON)
~~~

The two prefix bytes identify SHA-256 and its 32-byte output. Hash the full map once, preserving byte strings, ordered proof links and every payload field. A CID, the inner payload alone, a JSON serialization and an EIP-712 digest all give different inputs. A single hash recipe avoids a chain-specific typed-data dependency. Payment policies still need to commit to and check the intended network, asset, amount and executor.

### 2. issue a fresh challenge

- **Registration, sign-in or approval of an existing order.** Use the RP library's fresh random challenge and follow the [registration](https://www.w3.org/TR/webauthn-3/#sctn-registering-a-new-credential) or [assertion](https://www.w3.org/TR/webauthn-3/#sctn-verifying-assertion) procedure. For an approval, bind it to the exact existing request in trusted server state. An offline reviewer needs that mapping to connect the assertion to the order.
- **Transport retry.** Keep the original signed bytes and order key. Check the principal, executor and terms before returning the recorded outcome. If another prompt is required, issue a new challenge against the same order. Keep a separate execution ledger to prevent duplicate purchases. For new work follow the [command's nonce rules](https://github.com/ucan-wg/invocation/blob/0f4c11325af6aca298b565cc19e90009d10e0197/README.md#nonce).
- **New portable UCAN, experiment only.** Test separate RP-generated randomness in signed `meta` before constructing B. Metadata grants no permissions. The RP must generate the value with a cryptographically secure random source and verify its provenance against the issuance record. Freeze the request, derive the entire 34-byte challenge itself and supply those raw bytes to the browser. Never modify an existing signed token. The metadata key, encoding and proof of issuance still need agreement.

For every live ceremony, retain the expected bytes with the account, credential policy, purpose, RP, origin, session and deadline. Check the returned value against that record. Reject missing, expired, mismatched or consumed sessions. Make acceptance atomic across workers. Keep grant validity and the order's execution state separate from the ceremony deadline.

The [local signing demo](../scripts/signing.ts) uses a single process and the native 32-byte challenge. With a synthetic authenticator, the first submission produced a local reservation, a repeat was refused and a separate session failed at its ten-minute deadline. The [browser](../signing/app.js) requests a two-minute prompt timeout and handles demo registration locally. This exercise covers neither production account enrollment nor distributed replay protection.

### 3. verify identity and user intent

- At issuance, resolve the credential ID through trusted registration state and check the account, algorithm and public key against the issuer. Keep raw credential IDs local. A downstream verifier needs independently trusted issuer, RP and origin policy. A self-declared key or origin alone supplies no authorization. Moving the credential ID out of the challenge loses Veridex’s explicit ID commitment and requires the RP to enforce that binding.
- Require exact allowed HTTPS origin, expected RP ID hash (`SHA-256(UTF-8(rpId))`), `webauthn.get`, matching challenge and UP plus UV. Accept `crossOrigin` only when absent or false. Reject `topOrigin`, duplicate JSON keys, invalid UTF-8 and inconsistent backup flags. For this narrow first profile require 37 bytes, no attested data, extensions or reserved bits. This excludes some authenticators and embedded flows. Broader support needs explicit rules. Use signature counters as risk signals, never as the sole replay defense.
- Follow the [W3C assertion checks](https://www.w3.org/TR/webauthn-3/#sctn-verifying-assertion). Preserve the exact client JSON and authenticator bytes. Parse the browser’s ES256 DER signature strictly. For transport normalize once to low-S, fixed-width big-endian `r || s` (32 bytes each). Reject noncanonical wire signatures. Verify ES256 over `signedBytes` with exactly one SHA-256 at the signature layer.
- Show the user the agent, executor, command, network, asset, limit and expiry derived from the same validated payload before approval. A passkey prompt alone cannot establish what the user saw. After verification, check proof chains, scope, time, revocation and remaining budget separately. [A reservation and a settlement](architecture.md) are distinct events.

### 4. agree on transport before assigning bytes

Use one flat assertion frame. In the UCAN envelope keep the fixed profile header in `h` and carry the variable assertion in the signature slot. Frame the original client JSON and authenticator data in that order with minimal unsigned varint byte lengths, followed by fixed ES256/SHA-256 and DAG-CBOR identifiers and the 64-byte signature. Require identifiers to agree with the selected header. Bound lengths before allocation and reject truncation, nesting and trailing bytes.

This adapts the PR discussion to UCAN’s split envelope. The registry value, exact placement of algorithm identifiers and input size limits still need agreement. Neither existing experimental header is an assignment. Preserve old CIDs and signatures under their original profiles. Migration requires a fresh assertion and new dependent proof links. A migration must preserve the original spending limit and revocation state.

### shared experiment

On [varsig #20](https://github.com/ChainAgnostic/varsig/issues/20#issuecomment-8264556466) we proposed reusing contributors’ public fixtures for six cases. Compare a delegation and an invocation, then check four refusals for a changed payload, wrong origin, wrong RP ID and a presence-only assertion under a UV-required policy. Report the first differing bytes or check, the verdict and any unsupported step. The last refusal tests policy. The experiment is pending. Fixed vectors cannot demonstrate live challenge issuance or consumption.

## reproduce the comparison

Node 26.3.0, public fixtures only. Use an empty directory and review the pinned dependencies and source before running. The comparison reads the local checkouts. No wallet, RPC or signing export is needed.

~~~sh
git clone https://github.com/Veridex-Protocol/ucan.git veridex
git clone https://github.com/brodewa369/ucan-varsig-bridge.git bridge
git clone https://github.com/minikwave/ucan-receipt-loop.git loop
git -C veridex checkout --detach e31bc872783458831550cc12d0d51f232d5daa35
git -C bridge checkout --detach 586bf8b40f6bfdabf07a0553d39b3bd1c8aac519
git -C loop checkout --detach 07d8716d5ad5b7205da9d7b18c11eb7d43706601
for repo in veridex bridge loop; do
  (cd "$repo" && npm ci --ignore-scripts --workspaces=false) || exit 1
done
cd veridex
~~~

<details>
<summary>Run the two assertion controls and the challenge and retry comparisons from veridex/</summary>

~~~sh
node --input-type=module <<'NODE'
import assert from 'node:assert/strict'
import { createPublicKey } from 'node:crypto'
import { taskId } from './src/receipt.ts'
import { id, INV, invocation, delegation } from './src/tokens.ts'
import { decode, encode } from '@ipld/dag-cbor'
import { p256 } from '@noble/curves/nist.js'
import { openNative } from './src/native.ts'
import fixture from './fixtures/native-v1.json' with { type: 'json' }
import * as bridge from '../bridge/src/webauthn.js'
import * as loop from '../loop/src/webauthn.ts'
import { VARSIG_WEBAUTHN_P256 as header } from '../loop/src/signer.ts'
import { toTypedData } from '../loop/src/delegation.ts'
import { invocationTypedData } from '../loop/src/invocation.ts'
import vw from '../loop/vectors/webauthn/VW-001.json' with { type: 'json' }

const v = fixture.passkey
for (const [name, who, project] of [
  ['delegation', v.owner, toTypedData],
  ['invocation', v.agent, invocationTypedData]
]) {
  const spki = Buffer.from(who.spki, 'base64url')
  const credentialId = Buffer.from(who.credentialId, 'base64url')
  const token = Buffer.from(v[name].envelopeHex, 'hex')
  const [sig, body] = decode(token)
  const tag = Object.keys(body).find(k => k !== 'h')
  openNative(token, tag, { ...who, spki, credentialId })
  const a = decode(sig)
  const challenge = v[name].challenge
  assert.equal(JSON.parse(Buffer.from(a.clientDataJSON).toString()).challenge, challenge)
  const b = bridge.webauthnChallengeForSigPayload(body.h, body[tag], tag)
  const td = project(body[tag], vw.context.expectedDomain, header)
  const l = loop.base64url(loop.webauthnChallenge(td))
  const fixed = loop.base64url(loop.webauthnChallenge(project(body[tag], vw.context.expectedDomain, body.h)))
  assert.notEqual(fixed, challenge)
  assert.notEqual(fixed, l)
  const key = createPublicKey({ key: spki, type: 'spki', format: 'der' })
  const publicKey = key.export({ type: 'spki', format: 'pem' })
  const {x, y} = key.export({format: 'jwk'})
  const sec1 = Buffer.concat([Buffer.of(4), Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')])
  const assertion = { ...a, signature: p256.Signature.fromBytes(a.signature, 'compact').toBytes('der') }
  const checkB = challenge => bridge.verifyWebAuthnAssertion({
    assertion, challenge, publicKey, expectedRpId: who.rpId,
    expectedOrigin: who.origin, requireUserVerification: true
  })
  const checkL = challenge => loop.verifyWebAuthnAssertion({
    ...assertion, publicKey: sec1
  }, { rpId: who.rpId, origin: who.origin,
       digest: '0x' + Buffer.from(challenge, 'base64url').toString('hex') })
  assert.equal(checkB(challenge).valid, true)
  assert.equal(checkL(challenge).state, 'valid')
  assert.throws(() => checkB(b), { code: 'challenge_mismatch' })
  assert.equal(checkL(l).state, 'payload_mismatch')

  // Unsigned calculations only. Fixed bytes make the examples repeatable.
  const p = body[tag]
  const nonce = Uint8Array.from(p.nonce)
  nonce[0] ^= 1
  const changed = { ...p, nonce }
  const sample = n => ({ ...p, meta: { challenges: { 'lab.example': new Uint8Array(32).fill(n) } } })
  const first = sample(1), second = sample(2)
  const schema = tag === INV ? invocation : delegation
  assert(schema.safeParse(p).success)
  assert(!schema.safeParse(first).success)
  assert(!schema.safeParse(second).success)
  const ledgerKey = x => id(encode([tag, x.iss, x.nonce]))
  assert.notEqual(ledgerKey(p), ledgerKey(changed))
  assert.equal(ledgerKey(first), ledgerKey(second))
  if (tag === INV) {
    assert(!taskId(p).equals(taskId(changed)))
    assert(taskId(p).equals(taskId(first)))
    assert(taskId(first).equals(taskId(second)))
  }
  for (const derive of [
    x => bridge.webauthnChallengeForSigPayload(body.h, x, tag),
    x => loop.webauthnChallenge(project(x, vw.context.expectedDomain, header))
  ]) {
    assert.deepEqual(derive(p), derive(p))
    assert.notDeepEqual(derive(p), derive(changed))
    assert.notDeepEqual(derive(first), derive(second))
  }
  assert.equal(Buffer.from(b, 'base64url').length, 34)
  console.log(name, challenge, b, l, fixed)
}
NODE
~~~

Columns are case, Veridex, Bridge, Loop and Loop with the Veridex header held fixed. The last column is a diagnostic. The nonce and metadata checks run as assertions and print no extra columns.

~~~text
delegation FA_uEaU9ZrqecfZgBsq8aLY1LcDIRoZPVMiOetLTeV8 EiAZnS4-eOQSCalYJ_GrxjOx9Px5BRZanUStCQ0bmGzldA 5wKh5bf3-0-KlaZh20HUQu3E4y4NtyDpiuTSbdm8QyY NkAbY4yAy4RIRVR76cZ2xdbf1SsbdZ31cCUSqjKXce8
invocation azeUdOvOqEuYix9hgKpJ0vkR9-VCGYFKZPh0LL1yMEs EiAIKMsaNxqouSzaTMUFOV16yV-hQUjVwEwwRfqJjMVHeg l-dzi1ET5mZltbcHvlBTFXxSolFOaKsRByyFTRu8SKw i30qZMqSpfBlPy8fSh2ZervoTa3CNAypFnN8enXvMe0
~~~

</details>

### existing checks

| Run from | Command | Observed |
| --- | --- | --- |
| Veridex | `node --test tests/native.test.ts tests/permissions.test.ts` | 12/12, including [ceremony and replay controls](../tests/native.test.ts) |
| Veridex | `npm test` | 91/91 including the focused checks |
| Veridex | `sh interop/check.sh` | 82/82 per adapter across the [mixed corpus](../interop/readme.md). We supplied the cached pinned Working Group files as the optional directory argument. |
| Bridge | `node --test --test-isolation=none test/webauthn.test.mjs` | [6/6](https://github.com/brodewa369/ucan-varsig-bridge/blob/586bf8b40f6bfdabf07a0553d39b3bd1c8aac519/test/webauthn.test.mjs) |
| Loop | `node --test --test-isolation=none test/webauthn.test.ts test/mixed-chain.test.ts` | [33/33](https://github.com/minikwave/ucan-receipt-loop/blob/07d8716d5ad5b7205da9d7b18c11eb7d43706601/test/webauthn.test.ts) including the mixed-chain suite |

The [TypeScript verifier](../src/native.ts), [Go adapter](../interop/go/codec.go) and [Rust adapter](../interop/rust/src/codec.rs) already check the Veridex tuple, issuer binding, UP and UV, original client bytes and compact signatures. Go and Rust use fixture RP policies. These tests cover current implementations. The comparison above runs in Node only. No test here establishes support for the proposed common profile.
