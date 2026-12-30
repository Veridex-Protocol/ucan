# verify two delegated storage purchases on filecoin calibration

[all guides](readme.md) · [project home](../readme.md)

Each run used a different disposable payer and owner. A single agent signed an invocation for one 4,096-byte public piece on provider 2. The service checked the delegation off-chain, reserved the entire 1 tUSDFC budget, submitted the purchase, retrieved identical bytes, terminated service and reconciled the rail. Both operator approvals were revoked. The receipts attest to successful storage and retrieval with **partial payment settlement at issuance**. Both rails later finalized.

## original signed snapshots

| Owner signature | Dataset | Rail | Charged tUSDFC | Locked tUSDFC | Unsettled epochs | Evidence |
|---|---:|---:|---:|---:|---:|---|
| EIP-712, software wallet | [64007](https://filecoin-testnet.blockscout.com/tx/0x033f85117c4a7c7642be822e8fec3208689780587ac2b5095124a6a13992c841) | 72403 | 0.042 | 0.000002777777994992 | 2 | [Report](../fixtures/flows/evm.json) · [Bundle](../fixtures/flows/evm.cbor) |
| WebAuthn, Chrome virtual CTAP2 authenticator | [64008](https://filecoin-testnet.blockscout.com/tx/0x0b9d27cb5e28be5d1249763df214440c69e543ef7e6cf365eee3396c6db76af0) | 72404 | 0.042 | 0.000005555555989984 | 4 | [Report](../fixtures/flows/passkey.json) · [Bundle](../fixtures/flows/passkey.cbor) |

## later chain evidence

At block **4346137** the Filecoin Pay contract reported zero lockup for each isolated payer. Each rail reached its end epoch. The final calls emitted both `RailSettled` and `RailFinalized` with no additional charge.

| Rail | Finalization transaction by block | Settled through | Charged | Available |
|---|---|---:|---:|---:|
| 72403 | [4345958](https://filecoin-testnet.blockscout.com/tx/0x1c5d693e3fac13ef45ae10efdd35296e8d299b6ac16b4b91e2052f6917e4c555) | 4345641 | 0.042 tUSDFC | 0.958 tUSDFC |
| 72404 | [4345959](https://filecoin-testnet.blockscout.com/tx/0x764cdf24bd7b500f6243fa56d0246f1d841970213ee328bcccf2e9ec75bb2324) | 4345643 | 0.042 tUSDFC | 0.958 tUSDFC |

The [checkpoint report](../fixtures/flows/finalization.json) links each original invocation and receipt CID to its later transaction and balance. This is an unsigned, reproducible chain observation. The signed bundles remain unchanged. Replay requires a Calibration RPC with historical state, blocks and transaction receipts.

## reproduce the checks

Use Node 24.12+ in this package. The commands below require no wallet or funds. The last three read public Calibration data. No transaction is sent.

```sh
npm ci --workspaces=false --ignore-scripts
npm run typecheck --workspaces=false
npm test --workspaces=false
node scripts/check-flows.ts
node scripts/check-flows.ts --online
node scripts/check-flows.ts --final
node scripts/check-flows.ts --latest
```

- **Offline** uses [separate test pins](../fixtures/flows/pins.json) to verify the owner, agent, service, task, exact invocation, signed hold, receipt, order, report and accounting. In a deployment obtain the enrollment CID and expected invocation from independently trusted records. Anyone who replaces the bundle and its pins can substitute another order.
- **Online** recomputes each piece CID, reads the five transaction receipts, filters logs by the SDK's pinned contracts, checks initial rail terms and reads historical account, approval and rail state at the revocation block. It rejects any discrepancy. This assumes an honest RPC with historical state. The original download is a signed service observation. The audit reconstructs the public sample and does not download from a terminated dataset.
- **Final** repeats the online checks and verifies the two closing transactions against historical state at block 4346137. Both rails must have reached their end epochs, have zero outstanding lockup and match the entire published report. Run `node scripts/check-flows.ts --export-final > observed.json` to regenerate a separate copy and `diff -u fixtures/flows/finalization.json observed.json` to compare it.
- **Latest** uses the same original evidence and closing transactions, then reconciles each payer at the latest height returned by the RPC. Any subsequent change to the isolated payer can cause a discrepancy.

### historical rpc access

For the two published purchases, the verifier looks up the closing transaction by its public hash using the [commit-to-close mapping](../src/reconcile.ts). It reads the live receipt, verifies its block hash and position, and requires both `RailSettled` and `RailFinalized` from Filecoin Pay for the same rail. It compares the rail immediately before that block with the signed snapshot, checks fee arithmetic and independently reads the later account balance, lockup and operator approval. The closing hash locates evidence. The verifier derives the amounts, epochs and final status from RPC data. It never substitutes the saved report for missing history.

This direct path handles these two single-close examples without an `eth_getLogs` range query. Other rails use discovery in inclusive pages of at most 100 blocks with a bounded scan. Historical event indexes can have gaps even when individual receipts are available. A simulation alone cannot establish finality.

The read-only verifier starts with dRPC. If a provider lacks historical data or a request fails in transit, the verifier restarts that read on GLIF, then Filfox (`https://calibration.filfox.info/rpc/v1`). Each attempt checks chain ID 314159. A wrong chain or an evidence mismatch stops verification immediately.

Set `CALIBRATION_RPC_URL` to use just your own trusted archive endpoint. Keep credentials out of logs and issue reports. If historical data is unavailable, the command exits nonzero. An offline pass verifies the signed partial snapshots only.

To run the standalone verifier, take the pin and invocation from a trusted source. This example checks the EIP-712 fixture.

```sh
node scripts/receipts.ts audit fixtures/flows/evm.cbor \
  zdpuApGLkyKDRjZu93GcRjjFA2rqbvN6fGVCccsAqADGvCKrA \
  zdpuAoP6UKUpMmYKG2f1WKCdeno2yj1QmiQA12yatyvJKSjmX
```

Use `verify` in place of `audit` for offline verification or `latest` for current status. A failure exits nonzero.

## what the balances mean

All JSON token amounts are decimal strings in 10⁻¹⁸ tUSDFC. Grant budgets use millionths of a token. The order commits to the payer, chain, operator, token, provider, payee, piece, replication count and allowance limits. The setup and accrual fields of the local quote are zero because the entire ceiling is held in the wind-down field. The service never releases that hold in this example. Actual charges come from Filecoin Pay events. Gas is paid separately in tFIL.

Each deposit of 1 equals 0.042 charged plus 0.958 remaining. Of the charge, 0.04179 went to the payee and 0.00021 to the network. Recurring charges were zero. Both rails reached epoch 4345639. The two end epochs are 4345641 and 4345643. Their residual lockups equal the outstanding epochs times 1,388,888,997,496 base units per epoch. The validator reported no proven epochs in that range. The normal settlement simulation returned `NoProgressInSettlement` for both after revocation. No emergency settlement was used.

The snapshot states are `partial` while epochs remain, `terminated-pending` when the end is reached without finalization, and `final` only with the finalization event, the end epoch reached and zero lockup. The original signed observations remain partial. Both rails reached the final state in later transactions.

## trust and interoperability

- A local test harness provisions the owner, an EIP-712 agent and an Ed25519 executor for one configured payer. The agent receives no payer key. Use independent enrollment and secure key isolation for a real deployment. These purchases used software signatures and a virtual authenticator. The [separate manual signing demo](signing.md) covers MetaMask and WebAuthn through a local reservation only.
- The direct delegation lasts seven days and the invocation quote expires after 30 minutes. The purchase command is distinct from reserve-only authorization. SQLite serializes holds and claims. The service revokes the grant locally after submission and checks rejection on two connections to the same database. Revoking the operator on-chain is separate. Independent database replicas and authenticated distributed revocation remain outside this demo.
- [Receipt proposal #2](https://github.com/ucan-wg/receipt/pull/2) at c78f580 informs the receipt assertion. The task CID covers subject, command, arguments and nonce. The output also binds the actual invocation, delegation, hold and observation CIDs. The local result schema and native varsig profiles are experimental. The TypeScript CLI shares code with the issuer. [Rust and Go runners](../interop/readme.md) separately verify both fixture receipts offline. The live chain audit is implemented in TypeScript. Upstream ratification and external review remain open.
- Only the public demonstration bundles and reports belong in fixtures. They include public test credentials and signed requests to support replay verification. Keep private keys, the SQLite journal and all customer data outside the repository.

## run a fresh testnet purchase

The [separate testnet guide](testnet.md) uses a new payer and spends test assets. You can verify both recorded purchases without it.
