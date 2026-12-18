import { chromium } from 'playwright'
import { strict as assert } from 'node:assert'
import { fixture } from './tests/fixture.ts'
import {
  passkeyPreview,
  identity,
  walletPreview,
  type Credential,
} from './src/native.ts'
import { grantData, requestData, id } from './src/tokens.ts'
import { service, quoteHash } from './src/service.ts'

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
  const f = await fixture()
  const agent = { kind: 'evm' as const, address: f.wallet.address }
  const preview = passkeyPreview(
    owner,
    grantData(identity(owner), identity(agent), f.scope),
  )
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
  const scope = f.scope
  const p = walletPreview(
    agent,
    requestData(
      identity(agent),
      proof,
      identity(owner),
      {
        resource: scope.resource,
        executor: scope.executor,
        maxMicroUsdfc: 3000000,
        quoteHash: quoteHash(f.quote),
      },
      scope.end,
    ),
  )
  const request = p.finish(
    await f.wallet.signTypedData(p.domain, p.types, p.value),
  )
  const s = service(':memory:', { ...f.binding, mode: 'native', owner, agent })
  try {
    const result = s.reserve({ proof, request })
    assert.equal(result.status, 'reserved')
    console.log({
      chrome: browser.version(),
      authenticator: 'virtual CTAP2',
      delegation: id(proof),
      invocation: id(request),
      result: result.status,
    })
  } finally {
    s.close()
  }
} finally {
  await browser.close()
}
