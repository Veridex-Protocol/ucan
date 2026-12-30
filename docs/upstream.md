# upstream baseline

[all guides](readme.md) · [adapter results](../interop/readme.md)

## implementation discussions

[Dialog PR #1161](https://github.com/dialog-db/dialog-db/pull/1161) proposes preserving integer policy bounds during DAG-CBOR round trips. Converting a bound to a float changed the delegation CID and prevented proof lookup. The [fixture generator](../scripts/dialog-vectors.ts) uses public Ed25519 test keys to sign fresh rc.1 examples at 5,000,000 and 5,000,001 units. Run `node scripts/dialog-vectors.ts` to reproduce the [fixture in the draft](https://github.com/manny-uncharted/dialog-db/blob/a7021994aafa83d8c93ad5e416daa14f1882ef95/rust/dialog-ucan-core/tests/fixtures/reservation.json). This contribution covers policy encoding. Wallet profile support and upstream review remain separate work.

See the [EIP-712 draft comparison](shared.md#working-group-discussions) and the [Rust and Go hook comparison](../interop/compatibility/readme.md). Earlier discussions cover [receipt semantics](https://github.com/ucan-wg/receipt/pull/2#issuecomment-7873556485), [Rust verification](https://github.com/ucan-wg/rs-ucan/issues/29#issuecomment-7873556872), [Go token versions](https://github.com/ucan-wg/go-ucan/issues/125), [WebAuthn](https://github.com/ChainAgnostic/varsig/issues/20#issuecomment-7873557783) and [EIP-712 vectors](https://github.com/ChainAgnostic/varsig/pull/13#issuecomment-7873558147). These are review requests. No upstream endorsement is implied.

## pinned specifications

[Core](https://github.com/ucan-wg/spec/tree/8072f3f23f451eaa1271269fe763aebcf294f4db) · [Delegation](https://github.com/ucan-wg/delegation/tree/1cb32dbc9d4d15a23bf9844a02515d760b81e816) · [Invocation](https://github.com/ucan-wg/invocation/tree/0f4c11325af6aca298b565cc19e90009d10e0197) · [Varsig](https://github.com/ChainAgnostic/varsig/tree/bd561db70df2d24b38ba54c87c69b57f1788620f) · [Receipt](https://github.com/ucan-wg/receipt/tree/f28f682bcb484cb515785b2a268d8a5b4cfc2b58)

The upstream fixture check uses Ed25519 did:key identities and a varsig v1 header. The native wallet and passkey profiles bind the canonical DAG-CBOR body and use provisional headers. Envelopes are addressed with CIDv1 DAG-CBOR SHA-256. The core spec uses base58btc display. The pinned delegation fixture uses base32, so the upstream check compares the CID in the fixture's encoding. Proof links use binary CIDs.

```sh
set -e
vectors=$(mktemp -d)
for kind in delegation invocation; do
  curl -fsSL "https://raw.githubusercontent.com/ucan-wg/spec/8072f3f23f451eaa1271269fe763aebcf294f4db/fixtures/1.0.0/$kind.json" -o "$vectors/$kind.json"
done
node scripts/upstream.ts "$vectors"
```

The script checks file hashes before reading public test vectors and checks the canonical envelope and signature of one valid delegation and seven valid invocations. It does not validate their authorization chains. Regenerate the separate local corpus with `node scripts/demo.ts --fixtures` only after reviewing any signing changes.

## library coverage

| Implementation | Baseline | Outstanding checks |
|---|---|---|
| This TypeScript lab | Offline checks, eight upstream envelope signatures and [manual Chrome signing](signing.md) | Independent reproduction, additional browsers and live payment integration with manual signers |
| [WG TypeScript](https://github.com/ucan-wg/ts-ucan/tree/bf35b419fe3c6360e2fde32c00b8de06bca6d6b4) | README describes older JWT format | Identify current v1 target with maintainers before claiming parity |
| [Rust](https://github.com/ucan-wg/rs-ucan/tree/59ff9b9c8479b41072688d36709eb762ac9d8ecd) | Pinned command, predicate and CID helpers with a [local adapter](../interop/rust/src/main.rs) | Upstream Ed25519 decoder rejects wallet signature bytes |
| [Go](https://github.com/ucan-wg/go-ucan/tree/46ec5c698dec427af6823ee9337b203163538299) | Pinned command, token and policy helpers with [go-varsig v1.0.0](https://github.com/ucan-wg/go-varsig/tree/v1.0.0) and a [local adapter](../interop/go/main.go) | Upstream token reader rejects 1.0.0 tags |
