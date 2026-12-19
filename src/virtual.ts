import { chromium } from 'playwright'
import { passkeyPreview, type Credential } from './native.ts'
import type { Grant } from './tokens.ts'
export async function signVirtual(build: (key: Credential) => Grant) {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const page = await browser.newPage()
    const session = await page.context().newCDPSession(page)
    await session.send('WebAuthn.enable')
    await session.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    })
    const origin = 'http://localhost:8753',
      rpId = 'localhost'
    await page.route('**/*', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><title>UCAN isolated test</title>',
      }),
    )
    await page.goto(origin)
    const created = await page.evaluate(async () => {
      const c = (await navigator.credentials.create({
        publicKey: {
          challenge: crypto.getRandomValues(new Uint8Array(32)),
          rp: { name: 'Veridex isolated test' },
          user: {
            id: crypto.getRandomValues(new Uint8Array(32)),
            name: 'test',
            displayName: 'Test',
          },
          pubKeyCredParams: [{ alg: -7, type: 'public-key' }],
          authenticatorSelection: { userVerification: 'required' },
        },
      })) as PublicKeyCredential
      const a = c.response as AuthenticatorAttestationResponse
      return {
        id: [...new Uint8Array(c.rawId)],
        spki: [...new Uint8Array(a.getPublicKey()!)],
      }
    })
    const owner: Credential = {
      kind: 'passkey',
      rpId,
      origin,
      spki: Uint8Array.from(created.spki),
      credentialId: Uint8Array.from(created.id),
    }
    const preview = passkeyPreview(owner, build(owner))
    const response = await page.evaluate(
      async ({ challenge, credential, rpId }) => {
        const c = (await navigator.credentials.get({
          publicKey: {
            challenge: Uint8Array.from(challenge),
            rpId,
            userVerification: 'required',
            allowCredentials: [
              { id: Uint8Array.from(credential), type: 'public-key' },
            ],
          },
        })) as PublicKeyCredential
        const a = c.response as AuthenticatorAssertionResponse
        return [
          [...new Uint8Array(c.rawId)],
          [...new Uint8Array(a.authenticatorData)],
          [...new Uint8Array(a.clientDataJSON)],
          [...new Uint8Array(a.signature)],
        ]
      },
      {
        challenge: [...preview.publicKey.challenge],
        credential: created.id,
        rpId,
      },
    )
    const [credentialId, authenticatorData, clientDataJSON, signature] =
      response.map((x) => Uint8Array.from(x))
    const proof = preview.finish({
      credentialId,
      authenticatorData,
      clientDataJSON,
      signature,
    })
    return { owner, proof, version: browser.version() }
  } finally {
    await browser.close()
  }
}
