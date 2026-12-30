# Veridex UCAN

**How can a storage buyer let an agent spend up to 1 tUSDFC for seven days without giving it the payer key?**

A buyer signs a scoped UCAN delegation with an EVM wallet or passkey. An agent signs the exact request. A service checks authority off-chain, reserves the maximum cost and buys storage through Synapse and Filecoin Pay. Anyone with the trusted enrollment and invocation can verify what the service attested and check the later payment on Calibration.

## Reproduce the reviewer checks

Run `npm ci --ignore-scripts` and `npm run verify:all` with Node 24.12+, Go 1.27 and Rust. The [review guide](REVIEW.md) covers offline replay, live read-only verification, the UCANtone exchange and the Filecoin CLI prototype.

## Compare the proposed EIP-712 profile

Run `npm run test:shared` after installation to compare the pinned bridge, TypeScript, Rust and Go. The [guide and synthetic fixtures](SHARED.md) cover signature compatibility, profile migration and the difference between a signed amount and an authorized reservation. The draft is opt-in.

## Verify a decision from the command line

[Run the receipt examples](RECEIPTS.md) with an EIP-712 or simulated passkey owner. Compare the signed hold on retry, verify budget and revocation failures, and test why the same task ID can refer to two different signed requests. The examples use public test keys and never submit a transaction.

## Sign a delegation in Chrome

[Run the local signing demo](SIGNING.md) with MetaMask or a WebAuthn passkey. The preview shows the agent, executor, resource, limit and expiry. Each run creates a new agent and service. The owner signs a ten-minute permission capped at 5 tUSDFC. The service records one simulated 3 tUSDFC reservation in memory.

We completed both manual paths and verified the exports offline against the identities and three content IDs displayed in Chrome. The service marked both reservations `unsubmitted`. The signing demo sends no payment. Keep your own exports private.

## Two purchases, two points in time

These separate Calibration runs used test signers.

| Owner | Dataset / rail | When storage was retrieved | Later Filecoin Pay result |
|---|---|---|---|
| EIP-712 software wallet | 64007 / 72403 | [Signed snapshot](fixtures/flows/evm.json) · 2 epochs outstanding | [Finalized at 4345958](https://filecoin-testnet.blockscout.com/tx/0x1c5d693e3fac13ef45ae10efdd35296e8d299b6ac16b4b91e2052f6917e4c555) |
| WebAuthn virtual authenticator | 64008 / 72404 | [Signed snapshot](fixtures/flows/passkey.json) · 4 epochs outstanding | [Finalized at 4345959](https://filecoin-testnet.blockscout.com/tx/0x764cdf24bd7b500f6243fa56d0246f1d841970213ee328bcccf2e9ec75bb2324) |

Both orders returned the original 4 KiB. The signed receipts recorded partial settlement. At [block 4346137](fixtures/flows/finalization.json), each payer had spent **0.042 tUSDFC** and had **0.958 available**, with zero locked and no unpaid epochs. The later observation leaves the original signatures intact.

```sh
npm ci --workspaces=false --ignore-scripts
node check-flows.ts          # verify the original signed bundles offline
node check-flows.ts --final  # reproduce the later report from Calibration
```

The live check reads the closing transactions and historical balances directly. If a public provider lacks history, [configure a Calibration archive RPC](FLOW.md#historical-rpc-access).

[Reproduction guide](FLOW.md) · [Rust and Go compatibility report](interop/compatibility/README.md) · [Cross-language checks](interop/README.md) · [Signing schemas](fixtures/profile-v1.json) · [Test vectors](fixtures/native-v1.json) · [Roadmap](#roadmap)

## Why a signed permission needs a ledger

Imagine two 3 USDFC orders arrive together under a 5 USDFC grant. Each order fits by itself. The [reservation service](src/service.ts) checks authority, expiry, revocation, the quote and remaining capacity in a single reservation workflow. SQLite serializes competing writes. Only one order can reserve 3. An authorized retry gets the same evidence. This separate [local demo](demo.ts) illustrates why services that enforce the same allowance need shared accounting.

| Question | What answers it |
|---|---|
| Who can authorize which action? | A trusted owner binding, scoped delegation and agent invocation |
| What can still be committed? | A ledger that counts each hold, outstanding liability or completed charge once |
| What did the service deliver? | A signed execution receipt bound to the task and exact invocation |
| What was actually paid? | Filecoin Pay events and balances at an identified block |

A successful retrieval can precede final payment. Revocation prevents new work while earlier obligations may continue. The Calibration demo uses one disposable payer per order and retains the entire local hold. **Zero on-chain lockup does not release that hold.** Safe reuse across orders still needs a reconciled release step.

The same questions apply when an agent discovers a merchant and checks out. Discovery supplies a candidate, the owner limits spending, the merchant attests to delivery and the payment provider confirms settlement. This repository implements the Filecoin reference only. UCAN checks run off-chain.

The TypeScript, Rust and Go runners each matched 82 expected outcomes locally using experimental profiles and adapters. [Upstream compatibility limits](interop/README.md#upstream-compatibility) and [review discussions](#upstream-baseline) remain open. Never fund test identities.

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

[Dialog PR #1161](https://github.com/dialog-db/dialog-db/pull/1161) proposes preserving integer policy bounds during DAG-CBOR round trips. Converting a bound to a float changed the delegation CID and prevented proof lookup. The [fixture generator](dialog-vectors.ts) uses public Ed25519 test keys to sign fresh rc.1 examples at 5,000,000 and 5,000,001 units. Run `node dialog-vectors.ts` to reproduce the [fixture in the draft](https://github.com/manny-uncharted/dialog-db/blob/a7021994aafa83d8c93ad5e416daa14f1882ef95/rust/dialog-ucan-core/tests/fixtures/reservation.json). This contribution covers policy encoding. Wallet profile support and upstream review remain separate work.

Open discussions cover [receipt semantics](https://github.com/ucan-wg/receipt/pull/2#issuecomment-7873556485), [Rust verification](https://github.com/ucan-wg/rs-ucan/issues/29#issuecomment-7873556872), [Go token versions](https://github.com/ucan-wg/go-ucan/issues/125), [WebAuthn](https://github.com/ChainAgnostic/varsig/issues/20#issuecomment-7873557783) and [EIP-712 vectors](https://github.com/ChainAgnostic/varsig/pull/13#issuecomment-7873558147). These are review requests. No upstream endorsement is implied.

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
| This TypeScript lab | Offline checks, eight upstream envelope signatures and [manual Chrome signing](SIGNING.md) | Independent reproduction, additional browsers and live payment integration with manual signers |
| [WG TypeScript](https://github.com/ucan-wg/ts-ucan/tree/bf35b419fe3c6360e2fde32c00b8de06bca6d6b4) | README describes older JWT format | Identify current v1 target with maintainers before claiming parity |
| [Rust](https://github.com/ucan-wg/rs-ucan/tree/59ff9b9c8479b41072688d36709eb762ac9d8ecd) | Pinned command, predicate and CID helpers with a [local adapter](interop/rust/src/main.rs) | Upstream Ed25519 decoder rejects wallet signature bytes |
| [Go](https://github.com/ucan-wg/go-ucan/tree/46ec5c698dec427af6823ee9337b203163538299) | Pinned command, token and policy helpers with [go-varsig v1.0.0](https://github.com/ucan-wg/go-varsig/tree/v1.0.0) and a [local adapter](interop/go/main.go) | Upstream token reader rejects 1.0.0 tags |

## Roadmap

- Resolve the draft encoding choices and Receipt review path. Review the adapter boundaries with upstream maintainers.
- Bound the actual rail rate and all fixed charges. Preserve unpaid obligations beyond grant expiry and termination. Account for rate rounding and temporary lockups until the finalization event.
- Add authenticated revocation propagation with freshness checks and a durable submission/reconciliation state machine. Keep uncertain obligations reserved through recovery. Test termination with a wind-down period extending past delegation expiry. The one-order demo retains the full hold and uses a shared local ledger.
- Have an external team reproduce the cross-language checks and test the full provider workflow.

## Contributing

See [contribution guidelines](CONTRIBUTING.md) and [private security reporting](SECURITY.md).
