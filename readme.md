# veridex ucan

Give an agent a budget for Filecoin storage while the buyer keeps the payer key. This research project uses **User Controlled Authorization Networks (UCAN)** to check who can place an order. A reservation ledger limits the total spend. Signed receipts record decisions, and Filecoin Pay records settlement.

[documentation](docs/readme.md) · [architecture](docs/architecture.md) · [verification guide](docs/review.md) · [agent instructions](agents.md) · [security](docs/security.md)

## quick start

From the repository root with Node.js 24.12 or later and npm, run a local reservation with public test keys. No wallet, RPC or funds are required.

```sh
npm ci --workspaces=false --ignore-scripts
node scripts/agent.ts evm
npm run verify:flows
```

The agent requests 3 tUSDFC against a 5 tUSDFC limit. Look for `reserved`, then `replay` with the same hold ID. A second order fails with `budget`. After revocation, new work fails with `revoked`. The local reservation stays `unsubmitted`.

The final command checks **two separate historical purchases**. Both signed snapshots should say `partial`. The rails finalized later. [Compare the original receipts with the closing transactions](docs/flow.md#later-chain-evidence).

## choose a starting point

| Goal | Start here |
| --- | --- |
| Understand the trust model and see the sequence diagram | [how a reservation works](docs/architecture.md) |
| Try MetaMask or a passkey without making a payment | [browser signing](docs/signing.md) |
| Verify a decision and follow a retry | [receipts](docs/receipts.md) |
| Investigate a changed quote, revocation or interrupted submission | [offline decision experiments](docs/decisions.md) |
| Reproduce the checks or export a JSON report | [review guide](docs/review.md) |
| Compare TypeScript, Rust and Go | [adapter checks](interop/readme.md) · [library hooks](interop/compatibility/readme.md) |
| Review proposed language-to-language checks | [six-direction acceptance plan](docs/interop-acceptance.md) |
| Check what survives a restart or competing requests | [concurrency and recovery limits](docs/architecture.md#concurrency-and-recovery-limits) |
| Test the proposed EIP-712 profile | [draft comparison](docs/shared.md) · [Loop v0.2.1](docs/shared.md#loop-v021) |
| Compare WebAuthn challenges across Veridex, Bridge and Loop | [reproduction and proposed common profile](docs/webauthn.md) |
| Change the code or fixtures | [repository map](docs/readme.md#repository-map) · [contributing](docs/contributing.md) |

## scope

This is an experimental reference implementation for Filecoin Calibration. The service checks UCANs off-chain. The two recorded orders used separate disposable payers. A finalized rail leaves the local hold in place. [Safe budget reuse across services](docs/architecture.md#remaining-work) remains open.

Use test identities only. Never fund fixture addresses or commit signing exports. See the [MIT license](LICENSE) and [private reporting instructions](docs/security.md#reporting-a-problem).
