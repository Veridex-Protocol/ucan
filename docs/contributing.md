# contributing to veridex ucan

[all guides](readme.md) · [project home](../readme.md)

Start with the [quick start](../readme.md) and the [profile fixtures](../fixtures/profile-v1.json). For a change to the wire format, open a discussion in an issue first. Include the affected upstream revision, the current and proposed bytes, and the impact on verification.

Use Node 24.12 or later. Run `npm ci --ignore-scripts --workspaces=false`, `npm run check:docs`, `npm run typecheck`, `npm test` and `npm run demo:native`. For browser changes, run `npm run test:browser` with Chrome installed. CI does not fund wallets or write to a chain.

Add a failing example for the behavior you are fixing. When changing a signer or verifier, include a valid case and the corresponding rejection case. Explain any fixture changes in the pull request. Use only synthetic keys and public, non-sensitive inputs.

For security findings, follow [the reporting instructions](security.md).
