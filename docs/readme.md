# documentation

[project home](../readme.md) · [quick start](../readme.md#quick-start) · [agent instructions](../agents.md)

A buyer signs a delegation, an agent invokes it, and a service decides whether to reserve funds. Check the reservation, delivery and payment separately. A signed decision alone cannot establish settlement.

## follow an order

1. [Architecture](architecture.md) explains who signs what, how a retry works and where the spending limit is enforced.
2. [Signing](signing.md) walks through a ten-minute permission with MetaMask or WebAuthn. The browser exercise stays local.
3. [Receipts](receipts.md) covers the task ID, the exact invocation, budget refusals and revocation.
4. [Calibration records](flow.md) traces two historical purchases from partial receipts to later settlement. Verification is read-only.
5. [New testnet purchase](testnet.md) is optional. It requires a separate disposable payer and can spend test assets.

## reproduce the evidence

Run commands from the repository root after [installation](../readme.md#quick-start). The [review guide](review.md) lists tool versions, JSON output, exit codes and offline options.

| Question | Command | Evidence and limits |
| --- | --- | --- |
| Do the local checks pass? | `npm run typecheck` and `npm test` | [TypeScript tests](../tests/) with synthetic inputs and public records |
| Do both signed bundles verify? | `npm run verify:flows` | [Snapshot pins](../fixtures/flows/pins.json) and original partial observations, offline |
| Did both rails close? | `npm run verify:flows -- --final` | [Checkpoint](../fixtures/flows/finalization.json) compared with historical Calibration RPC data |
| Do the language adapters agree? | `npm run verify:all` | [82 cases per adapter](../interop/readme.md), including 21 fetched Working Group cases. Offline mode runs 61. |
| Does the proposed EIP-712 profile match? | `npm run test:shared` | [23 separate comparisons](shared.md) with pinned external code and vectors |
| Can three WebAuthn implementations verify the same assertion? | [Run the comparison](webauthn.md#reproduce-the-comparison) | [Challenge differences](webauthn.md#what-we-reproduced), [challenge freshness and retries](webauthn.md#challenge-freshness) and a [proposed common profile](webauthn.md#proposed-common-profile) |
| Do Loop signatures and clocks agree? | `npm run test:loop:021` | [23 selected Loop cases across three languages](shared.md#loop-v021) |
| Can UCANtone read the receipts? | `npm run test:ucantone` | [Direct executor signatures](review.md#receipt-exchange) with a pinned Go validator |
| What happens when a provider returns fewer copies? | `npm run demo:agents` | [Synthetic CLI output](review.md#filecoin-for-agents-experiment) with partial delivery |
| Can a retry silently change providers? | `npm run demo:quote-change` | [Same price, different provider](receipts.md#same-price-different-provider) with two signing directions and an exact budget check |
| What can a service infer after a refusal or a restart? | `npm run demo:decisions` | [Decision experiments](decisions.md) with signed history, interruption points, treasury examples and a verification benchmark |

The [six-direction acceptance plan](interop-acceptance.md) describes how to test each producer against the other two readers. The [concurrency and recovery limits](architecture.md#concurrency-and-recovery-limits) explain what a shared ledger protects and when an operator must intervene.

For native library work, start with the [unmodified and patched Rust and Go comparison](../interop/compatibility/readme.md). The [upstream baseline](upstream.md) lists specifications and discussion links. The [published results](review.md#published-results) identify the exact revisions tested.

## repository map

| Path | Responsibility |
| --- | --- |
| [src/](../src/) | Protocol, wallet profiles, reservation ledger, receipt verification and chain reconciliation |
| [scripts/](../scripts/) | Command-line entry points. [package.json](../package.json) defines npm shortcuts. |
| [signing/](../signing/) | Static files served by the [loopback signing server](../scripts/signing.ts) |
| [tests/](../tests/) | Unit tests, public test identities, synthetic scenarios and race workers |
| [fixtures/](../fixtures/) | Inputs and expected outputs. Start with [schemas](../fixtures/profile-v1.json), [signed vectors](../fixtures/native-v1.json) or [payment lifecycle cases](../fixtures/lifecycle/v1.json). |
| [interop/](../interop/readme.md) | Rust and Go adapters, UCANtone harness and pinned library comparisons |
| [reports/](../reports/) | Historical verification reports, each tied to its own revision |

## working with an earlier checkout

Older instructions referenced root scripts such as `check-flows.ts`. Use `node scripts/check-flows.ts` or the existing npm shortcut. The former root guides now live under `docs/` with lowercase filenames. When reproducing a pinned commit, use its own paths and lockfile.

[contributing](contributing.md) · [security policy](security.md) · [share a reproduction](https://github.com/Veridex-Protocol/ucan/issues/1)
