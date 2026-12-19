# Veridex UCAN

**Delegated Filecoin storage budgets with a TypeScript reference and Rust and Go conformance runners**

[Cross-language checks](interop/README.md) cover the signed wallet and passkey bytes, both Calibration receipts and pinned UCAN Working Group examples. Run `sh interop/check.sh > report.json` after installing dependencies.

[Verify the two end-to-end Calibration purchases](FLOW.md) with `node check-flows.ts --online`. The EIP-712 owner authorized dataset 64007. A Chrome virtual WebAuthn authenticator authorized dataset 64008. Both purchases passed byte-for-byte retrieval checks. Each incurred 0.042 tUSDFC in one-time fees. Both terminated rails have outstanding epochs and a residual lockup.

The local reservation demo uses a separate seven-day 5 USDFC allowance and a 3 USDFC request. A retry returns the same evidence. A second 3 USDFC request exceeds the remaining budget and fails.

[Signing schemas](fixtures/profile-v1.json) · [Test vectors](fixtures/native-v1.json) · [Earlier standalone Calibration experiment](fixtures/calibration.json) · [Roadmap](#roadmap) · [MIT license](LICENSE)

> This alpha uses provisional encoding identifiers. Reservation evidence proves only a hold. Execution receipts record storage outcomes and settlement status separately. Never fund the fixture identities.

## Architecture

```mermaid
flowchart LR
  E[EIP-712 wallet] --> N[UCAN signer and verifier]
  W[WebAuthn passkey] --> N
  N --> S[Reservation service]
  Q[Trusted quote] --> S
  S --> L[(Shared SQLite ledger)]
  S --> R[Signed reservation evidence]
  L -->|Claim live purchase| P
  subgraph Calibration purchase
    P[Disposable payer] --> A[Synapse SDK]
    A --> C[Calibration storage and Filecoin Pay]
    C --> T[Reconciliation and signed receipt]
  end
```

## Reservation flow

```mermaid
sequenceDiagram
  participant O as Owner
  participant A as Agent
  participant S as Service
  participant L as Ledger
  O->>A: Signed delegation for 5 USDFC
  A->>S: Signed invocation and proof for 3 USDFC
  S->>S: Verify signers, scope, expiry and quote
  S->>L: Check revocation, nonce and budget atomically
  L-->>S: Hold recorded
  S-->>A: Signed evidence of reservation
  A->>S: Retry identical invocation
  S-->>A: Existing evidence
  A->>S: New invocation for another 3 USDFC
  S-->>A: Rejected, 2 USDFC remaining
```

## Reproduce

Use Node 24.12+ with built-in TypeScript and SQLite. Tested on Node 26.3. Run inside this directory with npm workspace traversal disabled so the lab uses its own lockfile.

```sh
npm ci --workspaces=false --ignore-scripts
npm run --workspaces=false typecheck
npm test --workspaces=false
node check-flows.ts   # both signed purchase bundles, offline
node check-flows.ts --latest  # live read-only reconciliation
node native-demo.ts
node browser.ts       # local Chrome, virtual authenticator
node evidence.ts      # public Calibration RPC, read only
node demo.ts          # original Ed25519 and detached wallet flow
node verify.ts fixtures/reservation.json fixtures/issuer.pub zdpuAwkgNooZFyYyWA2NSztFZEcP5hrZmFfneGFUtsdJ3eKnf
```

The demo uses an injected clock and an in-memory ledger. Tests also exercise file-backed SQLite, process-independent connections, concurrent workers and reopen after closing. The CLI exits nonzero on a mismatched invocation or invalid evidence. In a deployment, supply a trusted issuer key and an expected invocation CID independently of the evidence. The example key is public test data.

### Why these checks exist

1. **Authority comes from the resource owner.** The service pins the resource, owner key, authorized EVM account, agent key and service identity in trusted configuration. A valid signature from an unrelated owner conveys no authority over this resource. This prototype assumes that enrollment is correct.
2. **Consent binds the whole grant.** Native mode reconstructs EIP-712 typed data or the WebAuthn challenge from the canonical body. The original demo still requires Ed25519 and a detached EIP-712 signature. The service selects the mode from trusted configuration.
3. **Only the designated agent may invoke.** Verify the agent signature, subject, proof CID, resource, executor, command, time and quote hash. This profile accepts one direct proof, 16-byte nonces, one exact command and a fixed predicate order. It rejects other shapes. Time uses UTC seconds with an exclusive expiry. The protocol supports broader policies than this service.
4. **Scope and accounting differ.** A predicate limits one invocation. The service separately enforces the same ceiling across all reservations for that grant (issuer and nonce in native mode, delegation CID in the original demo). Two independent grants have separate allowances. A fresh grant does not revoke a previous one. Shared proof state is essential. Two databases can each spend the same allowance.
5. **Reserve the full exposure.** The trusted quote includes setup, accrual and wind-down. The example uses 0.5 + 1.5 + 1 = 3 USDFC against a seven-day 5 USDFC grant. Units are integer millionths for this experiment only. A future adapter must derive conservative bounds from verified provider terms and chain state, include every rail and fee, and reject unknown or unbounded exposure.
6. **Handle retries atomically.** Within a single SQLite write transaction, check current time and revocation, look up an existing invocation, check remaining capacity and insert the hold with its signed evidence. A replay while authorized returns the existing receipt. A second distinct 3 USDFC invocation fails. Dry run creates no hold. Revoking blocks new work, without undoing prior obligations.
7. **A service statement has limited meaning.** The local `veridex/reservation@0.1.0` evidence binds issuer, invocation, delegation, quote, time, reserved amount and explicit `unsubmitted` settlement. The offline CLI checks issuer signature, links and consistent request terms. It cannot establish payer authority, live revocation, storage success or on-chain settlement. The fixture bundle includes the original test inputs for reproducibility. Never export a real customer's full request in this format.

## Upstream baseline

[Core](https://github.com/ucan-wg/spec/tree/8072f3f23f451eaa1271269fe763aebcf294f4db) · [Delegation](https://github.com/ucan-wg/delegation/tree/1cb32dbc9d4d15a23bf9844a02515d760b81e816) · [Invocation](https://github.com/ucan-wg/invocation/tree/0f4c11325af6aca298b565cc19e90009d10e0197) · [Varsig](https://github.com/ChainAgnostic/varsig/tree/bd561db70df2d24b38ba54c87c69b57f1788620f) · [Receipt](https://github.com/ucan-wg/receipt/tree/f28f682bcb484cb515785b2a268d8a5b4cfc2b58)

The upstream fixture check uses Ed25519 did:key identities and a varsig v1 header. The native wallet and passkey profiles bind the canonical DAG-CBOR body and use provisional headers. Envelopes are addressed with CIDv1 DAG-CBOR SHA-256. The core spec uses base58btc display. The pinned delegation fixture uses base32, so the upstream check compares the CID in the fixture's encoding. Proof links use binary CIDs.

```sh
set -e
vectors=$(mktemp -d)
for kind in delegation invocation; do
  curl -fsSL "https://raw.githubusercontent.com/ucan-wg/spec/8072f3f23f451eaa1271269fe763aebcf294f4db/fixtures/1.0.0/$kind.json" -o "$vectors/$kind.json"
done
node upstream.ts "$vectors"
```

The script checks file hashes before reading public test vectors and checks the canonical envelope and signature of one valid delegation and seven valid invocations. It does not validate their authorization chains. Regenerate the separate local corpus with `node demo.ts --fixtures` only after reviewing any signing changes.

| Implementation | Baseline | Outstanding checks |
|---|---|---|
| This TypeScript lab | Offline tests, 8 upstream envelope signatures and a Chrome virtual authenticator | Hardware and extension UX, general policy and chain coverage |
| [WG TypeScript](https://github.com/ucan-wg/ts-ucan/tree/bf35b419fe3c6360e2fde32c00b8de06bca6d6b4) | README describes older JWT format | Identify current v1 target with maintainers before claiming parity |
| [Rust](https://github.com/ucan-wg/rs-ucan/tree/59ff9b9c8479b41072688d36709eb762ac9d8ecd) | Pinned command, predicate and CID helpers with a [local adapter](interop/rust/src/main.rs) | Upstream Ed25519 decoder rejects wallet signature bytes |
| [Go](https://github.com/ucan-wg/go-ucan/tree/46ec5c698dec427af6823ee9337b203163538299) | Pinned command, token and policy helpers with [go-varsig v1.0.0](https://github.com/ucan-wg/go-varsig/tree/v1.0.0) and a [local adapter](interop/go/main.go) | Upstream token reader rejects 1.0.0 tags |

## Roadmap

- Resolve the draft encoding choices and Receipt review path. Review the adapter boundaries with upstream maintainers.
- Bound the actual rail rate and all fixed charges. Preserve unpaid obligations beyond grant expiry and termination. The Calibration run found both a rate rounding difference and a residual lockup.
- Add authenticated revocation propagation with freshness checks and a durable submission/reconciliation state machine. Keep uncertain obligations reserved through recovery. Test termination with a wind-down period extending past delegation expiry. The one-order demo retains the full hold and uses a shared local ledger.
- Have an external team reproduce the cross-language checks and test the full provider workflow.

## Contributing

See [contribution guidelines](CONTRIBUTING.md) and [private security reporting](SECURITY.md).
