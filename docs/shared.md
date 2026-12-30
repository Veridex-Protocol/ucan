# testing the proposed ucan eip-712 profile

[all guides](readme.md) · [project home](../readme.md)

This experiment follows [brodewa369's draft §§1–5](https://github.com/brodewa369/ucan-varsig-bridge/blob/586bf8b40f6bfdabf07a0553d39b3bd1c8aac519/specs/eip712-varsig.md) and [minikwave's field-by-field comparison](https://github.com/ChainAgnostic/varsig/issues/27#issuecomment-8181129629). The [agreement](https://github.com/ChainAgnostic/varsig/issues/27#issuecomment-8191149832) gives us a concrete interoperability target. The encoding value 0xE712 is provisional.

## reproduce

Use Node 24.12+, npm, curl, Go and Rust with Cargo. Tested with Node 26.3, Go 1.27 and rustc 1.96. No funded account, RPC, passkey or wallet extension is needed.

~~~sh
npm ci --workspaces=false --ignore-scripts
node --test tests/shared.test.ts
npm run test:shared
~~~

The first test command works offline after npm installation. It includes the service checks and replays [11 synthetic envelope cases](../fixtures/shared/storage.json). To port these to another language, hex-decode envelope, decode the canonical DAG-CBOR pair, select tag and trusted chain and contract from the test harness and use at as Unix seconds. Compare the recovered address, EIP-712 digest and SigPayload hash or expected rejection. The envelope contains the raw signature and CID links. The test harness supplies the domain context separately. Never fund these test identities.

The [comparison](../scripts/shared.mjs) fetches three bridge modules and public vector files from pinned revisions. It checks each SHA-256 before use and runs the bridge modules locally with this repository's locked dependencies. Review the script before running external code. For offline reproduction after caching dependencies, run `node scripts/shared.mjs /path/to/parent` with sibling checkouts named `ucan-varsig-bridge` and `ucan-receipt-loop` under that parent. Revisions are in the [expected report](../fixtures/shared/report.json). The command compares the regenerated data to both checked-in JSON files.

## loop v0.2.0

After installation, compare the [14 valid EIP-712 examples and two controls](../reports/loop-v0.2.0.json) from [Minik’s tagged fixtures](https://github.com/minikwave/ucan-receipt-loop/tree/fd182b3b7c1dae86a6fc8038fa76c023d1248cac/vectors). This is separate from the 23 checks below. The [runner](../scripts/loop.mjs) checks the tag against the pinned commit and reads JSON directly from Git. It runs only Veridex code and its dependencies. Supply a local clone with the tag as an optional argument for offline use.

~~~sh
npm run --silent test:loop > ../loop.json && cmp reports/loop-v0.2.0.json ../loop.json
~~~

TypeScript matches the published typed fields, domain, envelope CID, digest and signer. The Go and Rust fixture readers recompute the digest, SigPayload hash and signer from the same bytes and domain pins. All three match on two delegations, nine invocations and three ethers examples. This tests signatures only. Proof evaluation, authorization, WebAuthn, payment execution and upstream library adoption are outside this comparison.

- **VN-022** contains a fee of `2.5`. Our Go reader previously shortened the [DAG-CBOR](https://ipld.io/specs/codecs/dag-cbor/spec/) float from `fb4004000000000000` to `f94100` on re-encoding. The envelope shrank from 447 to 441 bytes and failed the byte comparison before signature recovery. The [regression tests](../interop/go/float_test.go) require 64-bit floats and preserve integers. Keep payment amounts in integer minor units.
- **VE-016** uses a domain chain that disagrees with the issuer DID. All three reject it. The [report](../reports/loop-v0.2.0.json) retains each reader’s error label.
- **VE-008** shows a timing difference. At `now == exp`, Loop reports expired. Our draft delegation clock accepts equality and rejects one second later. The [storage service test](../tests/shared.test.ts) separately rejects new work at expiry. The runner checks one second before, at and one second after expiry. These are controls, excluded from the 14 matches.

## what the 23 checks cover

| Inputs | Count | Observation |
|---|---:|---|
| [Bridge vectors](https://github.com/brodewa369/ucan-varsig-bridge/blob/586bf8b40f6bfdabf07a0553d39b3bd1c8aac519/vectors/eip712-vectors.json) | 8 | Three accepts and five expected rejections. Decode the JSON nonce as bytes. The published invocation uses an empty proof list. |
| Contract control | 1 | Reuse VD-007 unchanged with the expected contract ending in bEEF. It now verifies. |
| [Loop v0.1.0](https://github.com/minikwave/ucan-receipt-loop/tree/f5cb2d5895c09d62e48565731c801268713ba5c1/vectors/interop) | 3 | Original typed data reproduces all three digests and issuer addresses in ethers. Under the new type definitions the same envelopes yield signer mismatch. This is expected migration behavior. |
| Veridex synthetic cases | 11 | Additional chain ID, storage pair, three time boundaries, amount change, ordered links, reordered links, changed cause and metadata with null expiry. |

The bridge verifier accepts both envelopes produced by our storage signer. For the ordered-links invocation and metadata delegation, the bridge signer and ethers also produce identical test signatures. Signature identity is a diagnostic for these deterministic keys. Compare digests and signers across wallets.

The [Rust](../interop/rust/src/codec/shared.rs) and [Go](../interop/go/shared.go) offline adapters receive envelope bytes, tag, time and domain pins. They rebuild the typed digest and recover the signer independently. They compare all successful outputs and rejection reasons, mapping header errors to a common category. They are fixture readers for these bounded inputs. Do not expose them to arbitrary requests. These runs do not establish upstream library support, an independent third-party reproduction.

## integrate without changing prior signatures

The caller selects the draft in trusted enrollment for each EVM principal. The existing browser demo and historic Calibration evidence use the earlier profile. Keep their existing verification path. A changed profile requires a fresh approval and new proof links.

~~~ts
const key = { kind: 'evm', address: wallet.address, profile: 'ucan-712-draft' } as const
const view = sharedPreview(key, grant)
await showAndRequireApproval(view.display)
const proof = view.finish(await wallet.signTypedData(view.domain, view.types, view.value))
const verifiedGrant = openNative(proof, DLG, key)
~~~

See the [runnable example](../tests/shared.test.ts). The approval function above belongs to the application. The payment path pins Calibration, the zero contract, the enrolled issuer spelling, a 16-byte nonce, a strict policy and one proof. The lower-level [verifyShared](../src/shared.ts) checks the draft signature and optional delegation clock. It allows other pinned chain IDs within the safe integer range and configured contracts. It authenticates the declared issuer. Callers must still establish trust, validate UCAN semantics and authorize the operation.

## working group discussions

Our comments link the concrete cases behind each recommendation. See [domain selection](https://github.com/ChainAgnostic/varsig/issues/25#issuecomment-8225778332), [contract binding](https://github.com/ChainAgnostic/varsig/issues/26#issuecomment-8225779105), [schema selection](https://github.com/ChainAgnostic/varsig/issues/27#issuecomment-8225777504) and [header commitments](https://github.com/ChainAgnostic/varsig/issues/28#issuecomment-8225780062).

## recommendations for the draft

1. **Keep one base type per tag.** The header identifies the encoding. The Loop control shows why it cannot identify every possible field list. Pin one revision, domain rule and ordered type list before signing and verification. For incompatible future schemas, require explicit version selection and domain separation. Trying several schemas or contract addresses creates ambiguous acceptance and more recovery work.
2. **Keep payment display deterministic.** For supported commands, derive amount, units, resource, executor and expiry from the exact policy and arguments used by enforcement. A 5 tUSDFC ceiling and 3 tUSDFC maximum request have different meanings. The generic wallet struct shows hashes for nested data. A separate app preview relies on that app. A wallet that needs independent human-readable consent should reconstruct and check the projection from the canonical payload or decline that approval. Never accept a separate unverified summary as authority.
3. **Keep verification stages observable.** Emit separate results for signature, time, authorization, reservation and settlement. At equality the draft delegation check passes. The storage service requires the invocation to remain unexpired, so new work stops. An invocation can authenticate without having any usable authority. A zero contract cannot identify a service. Check the agent, executor, resource, proof, revocation and budget separately.
4. **Keep verification bounded.** Hashing the full canonical body and selected nested values costs extra work proportional to their encoded size. Bound bytes, nesting and proof count before expensive work. Cache immutable type hashes and domain separators by the complete profile and domain tuple. Never cache a spending decision on a digest alone. Our envelope cap is 8 KiB. This exercise measures agreement, not throughput.

The ordered-links and cause examples test signing only. They do not claim to form an authorized proof chain. The passkey test uses a software authenticator with the existing Veridex WebAuthn format. No new on-chain operation was submitted.
