# reproduce the ucan experiments

[all guides](readme.md) · [project home](../readme.md)

## published results

The [shared EIP-712 comparison](shared.md) is a separate command. The [merged revision](https://github.com/Veridex-Protocol/ucan/commit/34941e8c215add4cf0199550a5a2f48a35051ec0) passed 88 local tests. The [draft report](../fixtures/shared/report.json) records 23 comparisons across TypeScript, Rust and Go, including 13 expected rejections. These comparisons exercise signatures and draft timing rules. They do not establish payment authority.

### earlier checkpoint

Veridex ran the [public verification report](../reports/verification-0f19823.json) from a clean checkout of [0f19823](https://github.com/Veridex-Protocol/ucan/commit/0f19823bd7f82976c067512b056ae8dec6d68010) on December 26, 2026. All 84 automated tests passed. TypeScript, Rust and Go adapters each matched the same 82 cases, including 62 expected rejections. The public JSON summarizes verdicts and omits signed envelopes. The 15 lifecycle cases include 13 simulations and two historical purchases.

The pinned UCANtone validator accepted both original executor receipts. Veridex verified UCANtone success and error receipts within the shared profile. A 12-byte nonce remains outside that profile. Separate live reads confirmed final settlement on Calibration rails 72403 and 72404 with zero locked funds and zero outstanding epochs at the checkpoint. Independent reproduction remains open.

## run the checks

Use a full checkout, Node 24.12 or later, Go 1.27 (required by the pinned UCANtone module), Rust stable with Cargo, Git, curl and a POSIX shell. Run from the package root. The first run needs internet access for dependencies and Working Group fixtures. No wallet, credentials, funded account or signing exports are required.

```sh
npm ci --workspaces=false --ignore-scripts
npm run verify:all
```

The terminal walkthrough shows a reservation and replay, competing writers, revocation, modeled recovery and both stored purchase records. For one JSON document on stdout use any of these commands. Save output outside the checkout to keep the revision clean.

```sh
npm run --silent verify:all -- --json > ../review.json
npm run --silent verify:all -- --offline --json > ../offline.json
npm run --silent verify:all -- --live --json > ../live.json
```

| Mode | Cross-language inputs | Calibration |
| --- | --- | --- |
| Default | Bundled plus [pinned WG fixtures](https://github.com/ucan-wg/spec/tree/8072f3f23f451eaa1271269fe763aebcf294f4db/fixtures/1.0.0) | Signed snapshots and saved checkpoint |
| Offline, after warming caches | Bundled only, Go proxy disabled and Cargo offline | Same local checks |
| Live | Same as default | Re-read both records through block 4346137 and compare the complete checkpoint |

Each report records the commit, dirty state, timestamp, tool versions, input hashes, expected and actual fixture outcomes, and elapsed time. A required failure exits 1. Invalid flags exit 2. Skipped live checks carry no claim about current RPC availability. With `--live`, missing history or inconsistent data fails the run. The stored checkpoint remains separately visible. See [archive RPC guidance](flow.md#historical-rpc-access). Errors are summarized to keep endpoint credentials out of reports.

## what the checks establish

- `npm run typecheck` and `npm test` cover the TypeScript suite. [Permission tests](../tests/permissions.test.ts) compare signed delegation and invocation fields with the displayed terms and service calculation. EIP-712 binds the Calibration domain. The passkey signs a challenge tied to the payload and relying party. The application provides the economic preview. The passkey profile has no separate signed chain ID.
- `node scripts/agent.ts evm` and `node scripts/agent.ts passkey` use simulated signers for the 3 of 5 tUSDFC local reservation. The SQLite worker tests race two requests. A separate restart test checks claim recovery. No funds move.
- `node scripts/check-flows.ts` verifies the two historical bundles. `node scripts/check-flows.ts --final` also audits chain history. Each signed receipt remains partial. Later finalization is separate evidence. Zero on-chain lockup leaves the full local hold in place.

### lifecycle replay

[Lifecycle v1](../fixtures/lifecycle/v1.json) contains 13 synthetic scenarios and two recorded ones. Replay the ordered events from an empty state and compare every field of `expected`. A timeout preserves one submission. Confirmation resolves that submission. Termination can leave epochs unpaid. Closing observations are idempotent. Expiry and revocation affect new work while recorded liabilities persist. The synthetic receipt comparison uses symbolic identifiers. [Signed tests](../tests/receipt.test.ts) check the actual same-task substitution. For recorded rows, `method` selects the corresponding [bundle, pins and checkpoint](../fixtures/flows). The [reader](../src/lifecycle.ts) checks the original signatures, invocation, receipt, rail and balance arithmetic. Only the live mode independently reads historical chain data.

### receipt exchange

`node scripts/ucantone.ts` uses [UCANtone 5007ae4](https://github.com/fil-forge/ucantone/tree/5007ae4f16f3468994dd1b8315c113af72d0e6b5/ucan/receipt) with no patches. Its native validator checks signature and expiry at a fixed fixture time. The Go harness separately checks issuer and task, and TypeScript compares the returned result bytes with the expected payment references. The reverse direction uses UCANtone-issued success and error receipts and a known public test identity. Both directions check unexpected signers, other tasks, expiry and changed results. A valid 12-byte nonce is explicitly outside the lab's 16-byte profile. Scope is Ed25519 direct executor assertions. The wallet signatures are verified by Veridex.

### adapter checks

`sh interop/check.sh` compares local adapters with shared expectations. The report keeps raw upstream diagnostics separate. The [existing patched-library comparison](../interop/compatibility/readme.md) uses its own pinned baseline and runs separately with `sh interop/compatibility/reproduce.sh`.

## filecoin for agents experiment

`node scripts/assess.ts` reads a [synthetic example](../fixtures/agents/partial.json) modeled on the [pinned CLI](https://github.com/filecoin-project/agents/blob/f90f1e95222c98c9dc0aaa4ed11fcaff24ba1d2f/packages/filecoin-cli/README.md) and its [resource fields](https://github.com/filecoin-project/agents/blob/f90f1e95222c98c9dc0aaa4ed11fcaff24ba1d2f/packages/filecoin-cli/src/state/resources.ts). One of two requested copies is partial, even when the command succeeded. Replacement providers can leave failed attempts alongside two successful copies.

For saved output, use `node scripts/assess.ts scope.json put.json`. Split the example into a trusted file containing `delegation`, `at` (Unix seconds at assessment), and `quote`, and the separate untrusted `uploadResult` object as the second file. Supply independently checked limits and an operation ID correlated by the caller. Amounts are integer decimal strings in token base units. A dry-run monthly rate cannot establish maximum cost. The adapter only compares a completed Calibration put with supplied constraints. It ignores suggested commands, never contacts providers, never retries and cannot authenticate a delegation, prove retrieval or settle a payment. Policy mismatch exits 1. Missing copy counts, conflicting envelopes, plans, duplicate providers and malformed inputs exit 2.

## scope boundary

These experiments establish a baseline for review. Wallet standardization and upstream approval, Receipt specification work and delegated issuers, complete native integrations and shared release gates, distributed revocation, reusable budget accounting, independent reproduction and provider deployment remain future work. The prototype adds no production payment path.
