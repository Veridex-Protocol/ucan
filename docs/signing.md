# verify a local filecoin delegation

[all guides](readme.md) · [project home](../readme.md)

Use Node 24.12 or newer. Run these commands from the repository root.

```sh
npm ci --workspaces=false --ignore-scripts
npm run demo:signing
```

Open [localhost](http://localhost:8754) in Chrome. The server binds to IPv4 loopback only. Stop it with Ctrl+C after testing.

1. Choose a test MetaMask account on Filecoin Calibration (314159) or create a
   localhost passkey. A passkey can be saved by your browser or device.
2. Check the owner, ephemeral agent, local executor, expiry and reservation
   limits. The signed delegation covers /filecoin/storage/reserve for up to
   5 tUSDFC for ten minutes. The demo makes a single 3 tUSDFC reservation
   in memory. There is no chain submission, payment approval or token transfer.
3. Record the owner and executor IDs from the preview separately. Approve the
   signature yourself. For a passkey, creating the credential and signing the
   delegation are separate steps. The platform prompt may only show the site.
4. Download the CBOR evidence and treat it as private. It includes signed
   tokens, identity information and for WebAuthn a credential ID and public
   key. Never commit it. Reloading the page loses the download.
5. Verify offline using the IDs from the preview, in this order.

```sh
node scripts/signing.ts verify /path/to/export.cbor 'EXECUTOR_DID' 'OWNER_DID'
```

Expect a reservation of 3000000 micro-units, settlement unsubmitted and
the same three CIDs as the browser. A verifier must get the identity pins
from a trusted source separate from the bundle. The verifier checks authority
at the signed service time. It does not prove current authority, a particular
wallet brand, device hardware, human identity or chain settlement. Registration
uses a locally supplied public key with no manufacturer attestation. For a
human demonstration, record the device and method separately with permission.

## manual results

On 20 December 2026 we tested both owner methods in Chrome. For each export, offline verification matched the owner and executor IDs and the content IDs for the delegation, invocation and signed reservation against the browser result.

| Owner approval | Checks | Result |
|---|---|---|
| MetaMask | EIP-712 owner and agent addresses recovered for chain 314159, Ed25519 service signature verified | 3 of 5 tUSDFC reserved locally |
| Passkey | WebAuthn challenge, origin, relying party, presence and user verification checked, agent and service signatures verified | 3 of 5 tUSDFC reserved locally |

Both reservations fell inside their ten-minute windows. Both reported `unsubmitted`. For each run, the verifier rejected swapped identity pins and separately altered signatures on the delegation, invocation and reservation. These are team-run observations. To reproduce them, generate your own evidence. We keep manual exports and identifiers private.

## repeatable checks

Run `npm run test:browser` for the standalone virtual authenticator test. Run `npm run demo:native` for the software wallet example. Neither requires the signing server.

With the local server running and Google Chrome installed, run
`npm run test:signing`. It uses a simulated wallet and virtual authenticator
in a separate browser. Never label these automated runs as user signatures.
The local server never writes proofs or keys to disk. Use only test identities.
A new preview uses new ephemeral service and agent identities. The demo does
not bind a caller to a funded payer or enforce budgets across services.
