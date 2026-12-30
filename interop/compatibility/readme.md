# can rust and go verify the same ucan wallet envelopes?

[all guides](../../docs/readme.md)

Both verification proposals preserved the four original content IDs and matched the EIP-712 digest or WebAuthn challenge for each signature. Each integration rejected all four modified signatures. The existing decoders remain unchanged. The new entry points take an explicit signature verifier supplied by the caller.

| Local comparison | Rust | Go |
| --- | --- | --- |
| Original decoder accepted wallet examples | 0/4 | 0/4 |
| Opt-in hook plus Veridex verifier matched CID and signing input | 4/4 | 4/4 |
| Changed signatures rejected through that path | 4/4 | 4/4 |
| Shared runner cases before and after | 82/82 | 82/82 |

Each wallet contributes one delegation and one invocation. Each negative control changes a signature byte and keeps the signed body fixed. The original Rust Ed25519 decoder reported invalid signature bytes. Go's FromSealed reported unknown 1.0.0 tags. Changing a tag would change the signed message.

## what runs where

The libraries check the canonical DAG-CBOR envelope, caller-selected tag and complete varsig header, issuer presence and command syntax. A downstream Rust or Go callback binds the key to the issuer and verifies the wallet signature. These draft APIs leave the default decoders intact. Neither library ships built-in EIP-712 or WebAuthn support through this experiment.

The shared suite has 20 expected accepts and 62 expected rejections, including 21 Working Group cases. The TypeScript control also matched all 82. The wallet checks above run separately. The harness routes wallet verification and Ed25519 delegation and invocation verification through the new hooks. Signing, service policy and receipt logic remain in the existing runners. These are local fixture results. Independent reproduction and maintainer acceptance remain open.

## review the changes

| Component | Unmodified source | Proposed source |
| --- | --- | --- |
| Go | [46ec5c6](https://github.com/ucan-wg/go-ucan/tree/46ec5c698dec427af6823ee9337b203163538299) | [PR #126](https://github.com/ucan-wg/go-ucan/pull/126) · [326d609](https://github.com/manny-uncharted/go-ucan/commit/326d60913f472e2133ac66d0ad17fd831ee62966) |
| Rust | [59ff9b9](https://github.com/ucan-wg/rs-ucan/tree/59ff9b9c8479b41072688d36709eb762ac9d8ecd) | [PR #200](https://github.com/ucan-wg/rs-ucan/pull/200) · [9d124f6](https://github.com/manny-uncharted/rs-ucan/commit/9d124f6a0ae25f57127eb25a56adf03ba237a00c) |
| Veridex | [6f30b84](https://github.com/Veridex-Protocol/ucan/tree/6f30b84b08ad360bd16ec6f5c5666dbdf53196f7) | [Runner changes](harness.patch) |

[Summary](results.json) · [Original results](baseline.json) · [Patched results](patched.json) · [Comparison checks](compare.mjs) · [Working Group corpus](https://github.com/ucan-wg/spec/tree/8072f3f23f451eaa1271269fe763aebcf294f4db/fixtures/1.0.0)

The revisions in both detailed JSON files identify the original bases. The summary records both patched revisions. Separately, the Go repository tests passed across 20 packages with tests. The Rust ucan package passed 207 tests including one doctest. Its baseline dev dependencies required a local proptest 1.11.0 pin, documented in PR #200. No dependency manifest change is proposed.

## reproduce

Use a full Git clone, Node 24.12 or newer, npm, Go 1.25 or newer, stable Rust, Git, curl and tar. From the repository root run

```sh
npm ci --workspaces=false --ignore-scripts
sh interop/compatibility/reproduce.sh
```

The [script](reproduce.sh) fetches pinned source and fixtures, builds in a temporary directory and prints its location for inspection. It compares the input hash, expected results, runner verdicts, content IDs and signing inputs. Any mismatch fails the run. No wallet, private signing export, payment or Filecoin RPC is needed. Only public test identities are used. To recheck just the published reports offline, run

```sh
npm run --silent check:reports | diff -u interop/compatibility/results.json -
```

Please share the revision, tool versions, elapsed time and outcome in the [reproduction issue](https://github.com/Veridex-Protocol/ucan/issues/1). Omit credentials and private evidence.
