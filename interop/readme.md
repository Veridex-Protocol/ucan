# veridex ucan cross-language checks

[all guides](../docs/readme.md)

The TypeScript, Rust and Go runners consume the same signed bytes. The Rust and Go implementations reconstruct the signing input, check the signature and evaluate the proof in their own process. They also sign four unsigned test bodies independently and must reproduce every byte of the published envelopes.

See the [six-direction acceptance plan](../docs/interop-acceptance.md) for proposed exchanges between each producer and both other readers, including signed success and refusal receipts.

## run from the package root

Use Node 24.12+, Rust stable with Cargo and Go 1.25+. Local checks used Node 26.3, Rust 1.96 and Go 1.27. Dependency installation requires registry and GitHub access the first time. The programs use only public fixture data. No wallet, RPC, browser or payment is required.

```sh
npm ci --workspaces=false --ignore-scripts
node scripts/interop.ts all > ../local.json
sh interop/check.sh > ../report.json
```

The first command after installation runs 61 local cases. The second runs the full 82, fetching two [Working Group fixture files](https://github.com/ucan-wg/spec/tree/8072f3f23f451eaa1271269fe763aebcf294f4db/fixtures/1.0.0) at a fixed revision and verifying both SHA-256 digests. To use a local copy, pass the absolute path of the directory containing delegation.json and invocation.json to the shell script. Run a single language with `node scripts/interop.ts rust`, `node scripts/interop.ts go` or `node scripts/interop.ts ts`. Each accepts that directory as the next argument.

### standalone checks without node

```sh
cargo test --locked --manifest-path interop/rust/Cargo.toml
(cd interop/go && go test -mod=readonly ./...)
```

These tests load the original fixtures directly. Each language signs the four deterministic native examples, verifies the two Calibration receipts and rejects a changed settlement. For direct access to the batch interface, export the shared inputs once and feed them to either program.

```sh
node scripts/interop.ts export > inputs.json
cargo run -q --locked --manifest-path interop/rust/Cargo.toml < inputs.json > rust.json
(cd interop/go && go run -mod=readonly .) < inputs.json > go.json
```

The batch interface reads a JSON array containing IDs, kinds and hex-encoded DAG-CBOR inputs. Receipt cases also supply the trusted enrollment and invocation CIDs separately. Expected verdicts and signatures for the signing tasks stay in the comparison harness. The batch programs return a result or error per ID. The comparison harness exits nonzero for a missing runner, missing case, changed ID, unexpected rejection, unexpected acceptance or wrong output. Compare input hashes across runs. The individual error strings can differ by language. The report records the expected outcome and each runner's actual output.

## what passed locally

[Download the v0.3.0-alpha JSON report](https://github.com/Veridex-Protocol/ucan/releases/download/v0.3.0-alpha/ucan-interop-results.json) for the expected and observed results, inputs by hash, pinned revisions and stock decoder diagnostics.

| Cases | Accept | Reject | Evidence |
|---|---:|---:|---|
| Native wallet and software passkey | 6 | 35 | EIP-712 digests, challenge bytes, exact signature reproduction, CIDs, time, authority, scope, proof and binding checks |
| Calibration bundles | 2 | 14 | Enrollment, owner and agent signatures, signed hold, task, receipt, linked observation, fee totals and residual obligations |
| Earlier reservation examples | 4 | 0 | Ed25519 envelopes and CIDs, including both invocations validated separately |
| UCAN Working Group | 8 | 13 | Delegation, self-signed invocation, ordered proof chains, time windows, subjects, powerlines, policies and invalid signatures |
| **Per language** | **20** | **62** | **82 mandatory verdicts** |

The [EIP-712](../fixtures/flows/evm.json) and [WebAuthn](../fixtures/flows/passkey.json) snapshots both remain partial. All three runners check that historical evidence and its arithmetic offline. Both rails [later finalized](../docs/flow.md#later-chain-evidence). The separate TypeScript command `node scripts/check-flows.ts --final` replays finalization against Calibration outside the 82 cases. Use [the original TypeScript audit](../docs/flow.md) to independently query Calibration. The old reservation corpus checks signatures and links here. Its detached wallet approval, replay handling and cumulative budget remain covered by the TypeScript application tests.

## upstream compatibility

| Pinned source | Used by the adapter | Direct decoder observation |
|---|---|---|
| [rs-ucan 59ff9b9](https://github.com/ucan-wg/rs-ucan/tree/59ff9b9c8479b41072688d36709eb762ac9d8ecd) | Command parsing, predicate execution, DAG-CBOR CIDs | Delegation and Invocation with the upstream Ed25519 DID type reported invalid signature bytes on all four native examples. |
| [go-ucan 46ec5c6](https://github.com/ucan-wg/go-ucan/tree/46ec5c698dec427af6823ee9337b203163538299) and [go-varsig v1.0.0](https://github.com/ucan-wg/go-varsig/tree/v1.0.0) | Token tag extraction, command coverage, IPLD policy evaluation and Ed25519 header decoding | FromSealed reported unknown 1.0.0 tags on all four examples. |

The direct probes run separately under `upstreamProbes`. They are diagnostics outside the 82 adapter checks. Both pinned libraries use rc.1 tags. The reference signs 1.0.0 bodies with provisional varsig headers. Rewriting a tag changes the signed message. The adapters retain the original bytes and implement the experimental profiles locally. The local receipt assertion also uses a draft profile.

The next upstream discussion should cover tag dispatch, typed-data projection, WebAuthn credential binding and an agreed receipt profile. The [separate compatibility report](compatibility/readme.md) compares this baseline with two proposed verification hooks and links both proposed changes.

## boundaries

This is a fixture harness. The deterministic signers only use the published software test identities. Never use them for funds. The WebAuthn fixtures cover lab.example and the localhost virtual authenticator. The native authorization path checks a direct proof and the three fixed predicates. The Working Group adapter covers the ordered Ed25519 chains and selectors in the pinned examples. These checks do not establish general protocol conformance, hardware passkey support, third-party review or support for arbitrary untrusted inputs.
