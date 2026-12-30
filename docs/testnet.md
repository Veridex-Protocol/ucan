# run a fresh testnet purchase

[all guides](readme.md) · [verify existing purchases](flow.md)

**This is the only guide that submits Filecoin transactions.** To check the two published orders, use the [read-only procedure](flow.md#reproduce-the-checks). Run the commands below from the repository root after [installation](../readme.md#quick-start).

## prepare a disposable payer

Use a new private directory per run. The commands from `fund` onward can spend test assets. Never use a production key or fund the published accounts. Create a disposable payer and use Calibration faucets to provide gas and at least 1 tUSDFC to the address printed by init.

```sh
D="$(mktemp -d)/payer"
node scripts/calibration.ts init "$D"
# after faucet funding
node scripts/calibration.ts status "$D"
node scripts/calibration.ts fund "$D"
```

## submit one order

Choose one owner method per directory. Keep the enrollment and invocation CIDs printed by the service. The EIP-712 run deliberately stopped after recording its transaction. Recovery reopens the journal and checks the existing transaction. The WebAuthn run used installed Chrome with a virtual credential and completed normally. Either method accepts `--stop-after-submit`.

```sh
# eip-712 with simulated interruption
node scripts/calibration.ts buy-evm "$D" --stop-after-submit
node scripts/calibration.ts recover "$D"

# for a separate fresh funded directory use this instead
# node scripts/calibration.ts buy-passkey "$D"
```

## verify and close the rail

Run the following stages in order, checking each result before continuing.

```sh
node scripts/calibration.ts verify "$D"
node scripts/calibration.ts terminate "$D"
node scripts/calibration.ts settle "$D"
node scripts/calibration.ts revoke "$D"
node scripts/receipts.ts issue "$D"
node scripts/receipts.ts audit "$D/receipt.cbor" "$PIN" "$INVOCATION"
```

Set PIN and INVOCATION to the saved CIDs for this run before the audit. Each stage writes exclusive files. After interruption never delete a marker to retry. For an uncertain purchase use `recover`. A recorded transaction can rebuild a missing commit file. A claim without a hash needs manual reconciliation. Inspect other uncertain writes by their transaction hash before proceeding. If ordinary settlement cannot advance during preview, retain any outstanding obligations and revoke the operator after confirming termination. Receipt issuance blocks on an unresolved submitted settlement.
