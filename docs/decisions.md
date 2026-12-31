# what can an agent safely infer?

Run this offline rehearsal from the repository root after [installation](../readme.md#quick-start).

```sh
npm run --silent demo:decisions
node --test tests/decisions.test.ts
npm run --silent bench:verify
```

The [scenarios](../scripts/decisions.ts) use software signers, a test service, a fixed clock and temporary SQLite databases. They send no payments. The JSON describes observations and omits signed bytes. The commands do not need a wallet, a private export, an RPC endpoint or test assets.

## identify the failed check

The [diagnostic helper](../scripts/diagnostics.ts) checks each envelope against a configured key and asks the existing [service](../src/service.ts) for a dry run. It reports the first failed check for one direct delegation. Only a trusted local operator should see these details. The service remains responsible for authorization at execution.

| Observation | Interpretation |
| --- | --- |
| `eligible` | This request passed at the sampled instant. No funds were reserved. |
| `delegation` or `invocation` with `unverified` | The corresponding envelope could not be verified. Do not trust its claimed identity. |
| `above_ceiling` | The agent requested more than the grant permits for one request. |
| `budget` | A valid 3-unit order would exceed 5 after an earlier 3-unit reservation. |
| `terms_mismatch` | When the original quote matches the signed digest, the diagnostic can name the changed fields. A provider change can leave the total unchanged. |
| `replay` | The existing hold still matches. A new purchase needs its own authorization checks. |
| `revoked` | The local service observed revocation. The earlier signed record remains available to its holder. |
| `unavailable` | The service could not supply a reliable decision. Check the dependency before proceeding. |

These labels follow the local verifier's errors and may change when it changes. The service applies its own exclusive cutoff at expiry. The shared draft clock comparison is [separate](shared.md).

## interpret a history

The experiment deliberately encodes a refusal after revocation as an error for an already completed reservation request. The service performed no new work on that attempt. Should a refusal to admit a retry count as a Task result at all? This is an open question for the [Receipt draft](https://github.com/ucan-wg/receipt/pull/2). The example illustrates the ambiguity without proposing a rule for other implementations.

The experiment checks each signed statement, the exact invocation and proof, and every positive result's signed reservation before counting unique statement and hold CIDs. Reordering or duplicating a complete record leaves the summary unchanged. One invalid entry invalidates the input set. A refusal carrying a hold is inconsistent with this local format.

The demo has three distinct statements covering one hold and a later refusal. Compare the **original hold time** with the latest signed refusal time. A replay assertion can be newer than both. Equal timestamps imply no order. Distinct signed holds for the same request require investigation. Timestamps reflect the issuer's clock and cannot prove causality, completeness or current permission. This experimental interpretation leaves settlement unproven and never recommends an automatic retry.

## reopen after interruption

Each row starts with a fresh database. The harness closes it at a chosen step, reopens it, verifies an identical hold replay and tests duplicate claim rejection whenever a claim exists. The dispatch counter belongs only to the simulator.

| Stop point | Simulated dispatches | Reopened journal | Next check |
| --- | ---: | --- | --- |
| Hold only | 0 | Unclaimed | Recheck current authority and quote before a claim |
| Claim recorded | 0 | No hash | Investigate |
| Simulated send before hash persistence | 1 | No hash | Investigate |
| Hash recorded | 1 | Hash available | Reconcile against payment evidence |

The middle rows are indistinguishable to the service. Keep the exposure reserved. The simulation exercises controlled closure at step boundaries. It cannot demonstrate crash durability, remote provider behavior, automatic recovery, multi-worker coordination or final settlement.

## separate organizational limits

In the worksheet a treasury sets aside 12 units, a department may use 7, and its agent may request 4. With 3 already held by a sibling and 5 used by other departments, exactly 4 remain. Increasing either commitment by 1 blocks the order at a different level. An external allowance of 15 cannot expand authority, and an allowance of 3 can still prevent execution. These are arithmetic examples with an assumed common unit. They do not implement multi-hop proof evaluation, distributed accounting or on-chain allowance lookup.

## measure the local verifier

The [benchmark](../scripts/bench-verify.ts) runs 12 warmups and 80 sequential samples per operation and signer direction using fixed test inputs. `envelopes` verifies the two native signatures and their links. `history` runs the entire history helper on one positive decision including repeated verifier calls, the signed assertion and the hold. The two measurements overlap. Do not add them.

The report uses nearest-rank p50 and p95 wall time in milliseconds, process user and system CPU totals across the measured loop, and a single process peak RSS in KiB including setup. Timings exclude signing, ledger setup, network and wallet interaction. Record Node, OS and architecture when comparing runs. These figures are a local baseline, with no throughput or production latency guarantee.

## independent reproduction

Before looking at the expected output, predict which cases leave the service uncertain and whether a later refusal erases the earlier hold. Run the commands above, then compare results and record your environment, first difference, any failing test and your explanation. Keep private wallet exports, tokens and raw signed evidence out of feedback. See the [tests](../tests/decisions.test.ts) for the controls and the [quote exercise](receipts.md#same-price-different-provider) for provider substitution.
