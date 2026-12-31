# six-direction interoperability acceptance plan

[all guides](readme.md) · [project home](../readme.md)

Can a developer generate a signed request and its decision in Go, then verify both in Rust without calling the Go implementation? The reverse exchange needs its own test. A reader can accept a field that its writer would encode differently.

**This is a proposed test design.** No complete direction has been scored under this plan. The checks below describe how to evaluate an exchange. They leave existing deliverables and acceptance criteria unchanged.

## what the evidence covers today

| Published check | What it establishes | What remains open |
| --- | --- | --- |
| [Shared corpus](../interop/readme.md) | Each adapter matched 82 expected verdicts. The Rust and Go signers also reproduced four deterministic wallet envelopes byte for byte. | Passing each producer's actual outputs directly to both other readers, including the resulting decisions |
| [Library comparison](../interop/compatibility/readme.md) | The pinned stock Rust and Go decoders each accepted 0/4 wallet examples. Proposed hooks with Veridex verifiers matched 4/4 and rejected four modified signatures each. | Built-in library support and independent adoption |
| [Loop v0.2.1](shared.md#loop-v021) | Three readers agreed on 18 positive EIP-712 examples and eight clock cases, with four cases in both counts. | WebAuthn and cross-language production of decisions |
| [UCANtone exchange](review.md#receipt-exchange) | TypeScript and Go exchanged direct executor receipts in both directions. | The full linked wallet and receipt sequence for every pair |

## exchange matrix

Each row covers one producer and one independent reader. TypeScript runs on Node.js. Count each pair once per pinned profile and implementation configuration. A local round trip is a useful control and earns no row.

| Producer | Reader | Delegation | Invocation | Success receipt | Refusal receipt |
| --- | --- | --- | --- | --- | --- |
| TypeScript | Rust | Pending | Pending | Pending | Pending |
| TypeScript | Go | Pending | Pending | Pending | Pending |
| Rust | TypeScript | Pending | Pending | Pending | Pending |
| Rust | Go | Pending | Pending | Pending | Pending |
| Go | TypeScript | Pending | Pending | Pending | Pending |
| Go | Rust | Pending | Pending | Pending | Pending |

The four columns give **24 planned comparisons per configuration**. Each cell includes the relevant controls below. Keep separate tables for stock libraries, proposed hooks with named callbacks and standalone adapters. Report any mixed pairing explicitly.

## how to evaluate one direction

1. **Freeze the inputs.** Record both commit IDs, library versions, UCAN tags, signing profile revisions, fixed clock, public test identities, executor, resource, quote and expected decisions. Supply trusted keys and expected identities independently of the signed bytes. Use synthetic data only.
2. **Produce the exchange.** Start with unsigned fields. The producer constructs and signs its own canonical DAG-CBOR envelopes, links the proof and issues the two decisions below. Give the same output bytes to both readers. A harness may move bytes and compare results. Label a pre-signed input as replay and leave the producer check open.
3. **Verify independently.** The reader decodes the original bytes, recomputes content identifiers (CIDs) and signing inputs, verifies signatures and checks authority and result links. It must never call the producer to obtain a verdict, rewrite a tag or try alternate profiles until one verifies.
4. **Compare the evidence.** Match the reader's CIDs to the exact transmitted bytes and compare reconstructed digests or challenges with the producer's values. Check both against the pinned scenario. Require byte equality for deterministic examples. Fresh assertion nonces or signatures can change the envelope CID between runs. Verify each run against its own bytes and links.

### four checks for a local reservation

Start with an empty local ledger, a 5-unit grant and two distinct 3-unit requests. Submit them in order. Independently verify both invocations and derive the expected refusal from the first hold and the remaining 2 units. Start with the [test wallet profiles](../fixtures/profile-v1.json) and [direct executor receipts](receipts.md#what-the-verifier-checks). Run an EIP-712 owner with a software WebAuthn agent, then reverse the signing roles in a separate configuration. Pin any [draft EIP-712 mapping](shared.md) separately from the original wallet profile.

| Check | Expected observation | Control that must fail |
| --- | --- | --- |
| Delegation | Owner authorizes the expected agent, command, resource, executor and ceiling. | Wrong signer or changed signature |
| Invocation | Agent names the exact delegation CID and binds the expected executor, quote and amount. | Substitute another currently valid delegation |
| Success receipt | Pinned executor signs `out.ok` for the first request. Verify the task CID, invocation, delegation and signed hold. Settlement is `unsubmitted`. | Present the receipt for another [invocation with the same task](receipts.md#what-the-verifier-checks) |
| Refusal receipt | The second request has a distinct nonce. Verify `out.error` with reason `budget` and the second request's links. The signature passes and the purchase is refused. | Use a signed result with both branches or attribute the refusal to the first request |

Reconstruct the EIP-712 digest and check domain and issuer chain agreement. For WebAuthn check the challenge, enrolled key, origin, relying party ID hash and both user presence and user verification flags. Reject wrong domains, origins and unsupported profile revisions. Change one condition per control. Sign malformed semantic cases with a test key so an unrelated signature failure cannot satisfy the check.

Use the [Loop boundary cases](shared.md#loop-v021) only for that pinned clock interpretation. At zero skew, equality at expiry passes and one second later fails. Only delegations have a start bound. The [storage service](architecture.md#verification-rules) separately stops new work at invocation expiry.

## recording a verdict

Record the pair, configuration, case ID, input hash, expected and actual outcome, verification stage, first mismatch and commands to reproduce from a clean checkout. Include the toolchain versions and public test artifacts. Keep private wallet exports out of reports.

- **Pass** requires the expected result and every applicable rejection at the intended stage. Local error names may differ.
- **Fail** includes an unexpected acceptance, rejection, byte mismatch or wrong failure stage.
- **Unsupported** means the implementation lacks a required capability. **Pending** means evidence is missing. Neither earns a pass.

Report a direction as passing only when all four cells pass in the same configuration. Keep independent reruns identifiable by revision and reviewer. A verified refusal proves what the executor signed. Checking the underlying ledger, concurrent access and recovery requires [separate evidence](architecture.md#concurrency-and-recovery-limits).
