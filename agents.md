# working on veridex ucan

Start at the [project overview](readme.md) and [repository map](docs/readme.md#repository-map). Run commands from the package root. This is a research implementation. Keep changes scoped to the requested layer.

## locate a change

| Task | Implementation | Focused checks |
| --- | --- | --- |
| Encode a delegation or invocation | [tokens](src/tokens.ts), [native profiles](src/native.ts), [wallet](src/wallet.ts) | [native](tests/native.test.ts), [permissions](tests/permissions.test.ts) |
| Compare draft EIP-712 signatures | [shared profile](src/shared.ts), [comparison runner](scripts/shared.mjs) | [draft tests](tests/shared.test.ts), [comparison guide](docs/shared.md) |
| Reserve funds or handle retries | [service](src/service.ts), [decision](src/decide.ts) | [ledger and concurrency](tests/profile.test.ts) |
| Bind a receipt to an invocation | [receipt](src/receipt.ts), [execution](src/execution.ts) | [receipts](tests/receipt.test.ts), [flows](tests/flow.test.ts) |
| Check a historical purchase | [order](src/order.ts), [history](src/history.ts), [reconciliation](src/reconcile.ts) | [history](tests/history.test.ts), [finalization](tests/finalization.test.ts) |
| Evaluate delivery and recovery | [agent adapter](src/agents.ts), [lifecycle](src/lifecycle.ts) | [review tests](tests/review.test.ts) |

## verify a change

- Run `npm ci --workspaces=false --ignore-scripts` to install. Run `npm run check:docs` for local links and command paths.
- For code changes, run `npm run typecheck`, `npm test` and `npm run verify:flows`. For one test file use `node --test tests/receipt.test.ts`, substituting the relevant path.
- For cross-language changes, see the [review modes](docs/review.md#run-the-checks). Record the commit, commands, failures and skipped checks. Report the [draft comparison](docs/shared.md) separately.
- Preserve the canonical bytes and pinned inputs unless the task explicitly changes a profile. Explain fixture changes and add acceptance and rejection tests. Never regenerate fixtures just to clear a failing test.

## safety boundaries

Use public test inputs. Keep payer keys, signing exports, credentials and private requests outside the checkout. Leave the [testnet write procedure](docs/testnet.md) and manual signing to an explicitly authorized run. Routine checks need neither.

Keep signature verification, authorization, reservation and settlement distinct. Preserve historical receipts, report later chain observations separately and never treat an unavailable RPC as a successful live check. Read the [verification rules](docs/architecture.md#verification-rules) before changing spending behavior.
