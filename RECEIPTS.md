# Check an agent's decisions and two Filecoin settlements

A signature can prove that an executor made a statement. It cannot tell you how much budget is left on a second service or whether a payment settled. The examples below check those facts separately.

## Reproduce locally

Use Node 24.12 or newer. From a clean checkout, install the locked dependencies. No private keys, credentials or new transactions are needed.

```sh
npm ci --ignore-scripts --workspaces=false
node agent.ts evm
node agent.ts passkey
node --test tests/receipt.test.ts tests/profile.test.ts
node check-flows.ts
```

The first two runs use disposable scenarios with **public test keys** and a fixed clock. Each uses a separate in-memory database, a simulated owner and an EIP-712 agent. For manual browser signatures see [Signing](SIGNING.md). Never fund a fixture or publish a personal signing export.

| Agent action | Signed outcome | Ledger effect |
|---|---|---|
| Request 3 under a 5-unit limit | ok with the hold CID | 3 reserved |
| Retry the same request | ok with the same hold CID | Still 3 reserved |
| Ask for another 3 | error with reason budget | Still 3 reserved |
| Revoke and try a new request | error with reason revoked | No new hold |

These are local reservation outcomes. All report unsubmitted. A fresh assertion has a random nonce, so compare hold IDs on retry. Invalid signatures and unexpected execution errors propagate without issuing a decision. Two concurrent workers with one SQLite database must produce one successful reservation and one budget refusal. Separate databases do not share limits.

## What the verifier checks

[Working Group Receipt PR 2 at c78f580](https://github.com/ucan-wg/receipt/blob/c78f580accdb418dfe22771f80c873a088317bd3/README.md) defines a receipt as an invocation of `/ucan/assert/receipt` tagged `ucan/inv@1.0.0-rc.1`. Our [direct executor subset](src/receipt.ts) requires the pinned executor as both issuer and subject, no audience, an empty proof array, a 16-byte nonce and an issue time. The assertion is valid from issue until the exclusive expiry, or indefinitely for an immutable historical decision. It carries exactly one result branch. Delegated receipt issuers, optional metadata and cause links are outside this subset. The experimental wallet requests use separate 1.0.0 profiles.

The [same-task test](tests/receipt.test.ts) signs two invocations that differ in expiry. Both have the same task CID, computed over subject, command, arguments and nonce. A task-level receipt can describe either. For payment attribution, the application also binds the exact invocation and delegation CIDs inside the result. The verifier rejects a substituted invocation even with a matching task. These extra links are application data, not proposed mandatory UCAN fields.

Use a trusted executor key, agent identity and clock. The [CLI](agent.ts) verifies the signed decision, compares the hold link and checks the signed hold against the request and proof. The service checks authority and available budget at execution. A historical decision grants no new authority.

## Reconcile independently

The last offline command verifies both original Calibration snapshots. Expect partial settlement. To check the later finalization against public Calibration RPC data, run the read-only command below. This can take longer on a rate-limited endpoint.

```sh
node check-flows.ts --final
```

If historical reads fail, see [RPC requirements and the archive endpoint override](FLOW.md#historical-rpc-access). Expect rails 72403 and 72404 to finalize at 4345958 and 4345959 respectively. The original signed assertions remain unchanged. The reference still retains the local hold after chain finalization. Releasing it across retries and concurrent requests requires further work.

[Chain records](FLOW.md) · [Adapter checks and upstream limits](interop/README.md) · [Report a reproduction](https://github.com/Veridex-Protocol/ucan/issues/1)

Please include your commit, platform, commands, elapsed time, observed results and first blocker. Redact local paths, wallet addresses and secrets.
