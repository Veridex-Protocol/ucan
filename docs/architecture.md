# how a storage reservation works

[all guides](readme.md) · [project home](../readme.md)

## why a signed permission needs a ledger

Imagine two 3 USDFC orders arrive together under a 5 USDFC grant. Each order fits by itself. The [reservation service](../src/service.ts) checks authority, expiry, revocation, the quote and remaining capacity in a single reservation workflow. SQLite serializes competing writes. Only one order can reserve 3. An authorized retry gets the same evidence. Run the [local demo](../scripts/demo.ts) with `npm run demo` to see how services that enforce the same allowance need shared accounting.

| Question | What answers it |
|---|---|
| Who can authorize which action? | A trusted owner binding, scoped delegation and agent invocation |
| What can still be committed? | A ledger that counts each hold, outstanding liability or completed charge once |
| What did the service deliver? | A signed execution receipt bound to the task and exact invocation |
| What was actually paid? | Filecoin Pay events and balances at an identified block |

A successful retrieval can precede final payment. Revocation prevents new work while earlier obligations may continue. The Calibration demo uses one disposable payer per order and retains the entire local hold. **Zero on-chain lockup does not release that hold.** Safe reuse across orders still needs a reconciled release step.

The local example reserves 3 of 5 units. The [recorded Calibration orders](flow.md) each reserved a separate 1 tUSDFC budget. Both use off-chain UCAN checks.

## components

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

## reservation flow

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

## verification rules

1. **Authority comes from the resource owner.** The service pins the resource, owner key, authorized EVM account, agent key and service identity in trusted configuration. A valid signature from an unrelated owner conveys no authority over this resource. This prototype assumes that enrollment is correct.
2. **Consent binds the whole grant.** Native mode reconstructs EIP-712 typed data or the WebAuthn challenge from the canonical body. The original demo still requires Ed25519 and a detached EIP-712 signature. The service selects the mode from trusted configuration. The [proposed EIP-712 profile](shared.md) requires explicit enrollment and fresh approval.
3. **Only the designated agent may invoke.** Verify the agent signature, subject, proof CID, resource, executor, command, time and quote hash. This profile accepts one direct proof, 16-byte nonces, one exact command and a fixed predicate order. It rejects other shapes. Time uses UTC seconds with an exclusive expiry. The protocol supports broader policies than this service.
4. **Scope and accounting differ.** A predicate limits one invocation. The service separately enforces the same ceiling across all reservations for that grant (issuer and nonce in native mode, delegation CID in the original demo). Two independent grants have separate allowances. A fresh grant does not revoke a previous one. Shared proof state is essential. Two databases can each spend the same allowance.
5. **Reserve the full exposure.** The trusted quote includes setup, accrual and wind-down. The example uses 0.5 + 1.5 + 1 = 3 USDFC against a seven-day 5 USDFC grant. Units are integer millionths for this experiment only. A future adapter must derive conservative bounds from verified provider terms and chain state, include every rail and fee, and reject unknown or unbounded exposure.
6. **Handle retries atomically.** Within a single SQLite write transaction, check current time and revocation, look up an existing invocation, check remaining capacity and insert the hold with its signed evidence. A replay while authorized returns the existing receipt. A second distinct 3 USDFC invocation fails. Dry run creates no hold. Revoking blocks new work, without undoing prior obligations.
7. **A service statement has limited meaning.** The local `veridex/reservation@0.1.0` evidence binds issuer, invocation, delegation, quote, time, reserved amount and explicit `unsubmitted` settlement. The offline CLI checks issuer signature, links and consistent request terms. It cannot establish payer authority, live revocation, storage success or on-chain settlement. The fixture bundle includes the original test inputs for reproducibility. Never export a real customer's full request in this format.

## remaining work

- Resolve the draft encoding choices and Receipt review path. Review the adapter boundaries with upstream maintainers.
- Bound the actual rail rate and all fixed charges. Preserve unpaid obligations beyond grant expiry and termination. Account for rate rounding and temporary lockups until the finalization event.
- Add authenticated revocation propagation with freshness checks and a durable submission/reconciliation state machine. Keep uncertain obligations reserved through recovery. Test termination with a wind-down period extending past delegation expiry. The one-order demo retains the full hold and uses a shared local ledger.
- Have an external team reproduce the cross-language checks and test the full provider workflow.
