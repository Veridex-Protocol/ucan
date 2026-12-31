# check an agent's decisions and two filecoin settlements

[all guides](readme.md) · [project home](../readme.md)

A signature can prove that an executor made a statement. It cannot tell you how much budget is left on a second service or whether a payment settled. The examples below check those facts separately.

## reproduce locally

Use Node 24.12 or newer. From a clean checkout, install the locked dependencies. No private keys, credentials or new transactions are needed.

```sh
npm ci --ignore-scripts --workspaces=false
node scripts/agent.ts evm
node scripts/agent.ts passkey
node --test tests/receipt.test.ts tests/profile.test.ts
node scripts/check-flows.ts
```

The two agent commands use disposable scenarios with **public test keys** and a fixed clock. Each uses a separate in-memory database, a simulated owner and an EIP-712 agent. For manual browser signatures see [Signing](signing.md). Never fund a fixture or publish a personal signing export.

| Agent action | Signed outcome | Ledger effect |
|---|---|---|
| Request 3 under a 5-unit limit | ok with the hold CID | 3 reserved |
| Retry the same request | ok with the same hold CID | Still 3 reserved |
| Ask for another 3 | error with reason budget | Still 3 reserved |
| Revoke and try a new request | error with reason revoked | No new hold |

These are local reservation outcomes. All report unsubmitted. A fresh assertion has a random nonce, so compare hold IDs on retry. Invalid signatures and unexpected execution errors propagate without issuing a decision. Two concurrent workers with one SQLite database must produce one successful reservation and one budget refusal. Separate databases do not share limits.

## same price, different provider

An archive agent has a 4.500012 tUSDFC grant. The first reservation costs 2.250006. Before the agent receives the response, the service changes providers at the same price. What should happen to a retry, and what should happen to a new request?

Run this [offline experiment](../scripts/quote-change.ts) after installation. It uses the existing direct delegation, simulated passkey and shared EIP-712 draft in both owner and agent roles. Each run starts with a separate in-memory ledger.

```sh
npm run --silent demo:quote-change
node --test tests/quote-change.test.ts
```

| Step | Expected observation | Evidence |
|---|---|---|
| Reserve with the first provider | `reserved` | Signed hold for 2,250,006 millionths |
| Repeat the exact signed request after the switch | `replay` | Identical hold bytes, even though the signed assertion can change |
| Send a new invocation with the old quote | `quote` | Only the provider changed. The entire quoted price still fits. |
| Try a second variation with the original provider | `quote` | Setup rises by one millionth and wind-down falls by one millionth. Total cost stays constant. |
| Sign a current quote for 2.250007 | `budget` | Signed refusal for exceeding the remaining amount by one millionth |
| Sign a current quote for 2.250006 | `reserved` | A second, distinct hold fits exactly |
| Revoke the grant and retry the first request | `revoked` | Signed refusal. The saved original hold and decision still verify. |

The two `quote` errors occur before a signed decision. The diagnostic compares each proposed quote with the original after checking the original against the signed invocation’s quote hash. It prints the changed field names and whether totals match. The [tests](../tests/quote-change.test.ts) require the specific rejection reason and an affordable positive control.

The script keeps the first response locally for comparison. It simulates a retry without testing network recovery. The historical hold identifies the original terms. It grants no permission to switch providers. All settlement values stay `unsubmitted`. This exercise covers one TypeScript service and uses no RPC, physical device or payment.

## what the verifier checks

[Working Group Receipt PR 2 at c78f580](https://github.com/ucan-wg/receipt/blob/c78f580accdb418dfe22771f80c873a088317bd3/README.md) defines a receipt as an invocation of `/ucan/assert/receipt` tagged `ucan/inv@1.0.0-rc.1`. Our [direct executor subset](../src/receipt.ts) requires the pinned executor as both issuer and subject, no audience, an empty proof array, a 16-byte nonce and an issue time. The assertion is valid from issue until the exclusive expiry, or indefinitely for an immutable historical decision. It carries exactly one result branch. Delegated receipt issuers, optional metadata and cause links are outside this subset. The experimental wallet requests use separate 1.0.0 profiles.

The [same-task test](../tests/receipt.test.ts) signs two invocations that differ in expiry. Both have the same task CID, computed over subject, command, arguments and nonce. A task-level receipt can describe either. For payment attribution, the application also binds the exact invocation and delegation CIDs inside the result. The verifier rejects a substituted invocation even with a matching task. These extra links are application data, not proposed mandatory UCAN fields.

Use a trusted executor key, agent identity and clock. The [CLI](../scripts/agent.ts) verifies the signed decision, compares the hold link and checks the signed hold against the request and proof. The service checks authority and available budget at execution. A historical decision grants no new authority.

## verify the original reservation example

The earlier Ed25519 example includes a detached wallet approval. Run this from the repository root to check the original reservation against the public issuer key and expected invocation ID.

```sh
npm run demo
node scripts/verify.ts fixtures/reservation.json fixtures/issuer.pub zdpuAwkgNooZFyYyWA2NSztFZEcP5hrZmFfneGFUtsdJ3eKnf
```

Expect `unsubmitted`. For other evidence, obtain the issuer key and invocation ID independently of the bundle.

## reconcile independently

`npm run verify:flows` verifies both original Calibration snapshots. Expect partial settlement. To check the later finalization against public Calibration RPC data, run the read-only command below. This can take longer on a rate-limited endpoint.

```sh
node scripts/check-flows.ts --final
```

If historical reads fail, see [RPC requirements and the archive endpoint override](flow.md#historical-rpc-access). Expect rails 72403 and 72404 to finalize at 4345958 and 4345959 respectively. The original signed assertions remain unchanged. The reference still retains the local hold after chain finalization. Releasing it across retries and concurrent requests requires further work.

[Chain records](flow.md) · [Adapter checks and upstream limits](../interop/readme.md) · [Report a reproduction](https://github.com/Veridex-Protocol/ucan/issues/1)

Please include your commit, platform, commands, elapsed time, observed results and first blocker. Redact local paths, wallet addresses and secrets.
