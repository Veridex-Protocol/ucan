import { chromium } from 'playwright'
import { Wallet } from 'ethers'
import { strict as assert } from 'node:assert'
import { verifyDemo } from './signing.ts'
import { readFileSync } from 'node:fs'
import { encode, decode } from '@ipld/dag-cbor'
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const url = 'http://localhost:8754'
try {
  const page = await browser.newPage({
    viewport: { width: 1100, height: 830 },
    reducedMotion: 'reduce',
  })
  page.setDefaultTimeout(6500)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const mock = Wallet.createRandom()
  await page.exposeFunction('signTyped', async (data: string) => {
    const { domain, types, message } = JSON.parse(data)
    delete types.EIP712Domain
    return mock.signTypedData(domain, types, message)
  })
  await page.addInitScript((address) => {
    Object.assign(window, {
      ethereum: {
        isMetaMask: true,
        request: async ({
          method,
          params,
        }: {
          method: string
          params: string[]
        }) => {
          switch (method) {
            case 'eth_chainId':
              return (window as any).chain || '0x4cb2f'
            case 'eth_accounts':
            case 'eth_requestAccounts':
              return [address]
            case 'eth_signTypedData_v4':
              return (window as any).signTyped(params[1])
            default:
              throw Error('Unexpected ' + method)
          }
        },
      },
    })
  }, mock.address)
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
  await page.goto(url)
  await page.keyboard.press('Tab')
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'passkey')
  await page.evaluate(() => Object.assign(window, { chain: '0x1' }))
  await page.click('#wallet')
  await page.getByText(/Select Filecoin/).waitFor()
  await page.evaluate(() => Object.assign(window, { chain: '0x4cb2f' }))
  await page.click('#wallet')
  await page.click('#cancel')
  for (const method of ['wallet', 'passkey']) {
    if (method === 'passkey')
      await page.setViewportSize({ width: 375, height: 800 })
    await page.click('#' + method)
    await page.waitForSelector('#sign')
    await page.click('summary')
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    )
    await page.click('summary')
    const sent = page.waitForRequest((r) => r.url() === url + '/sign')
    await page.click('#sign')
    await page.waitForSelector('#save').catch(async (e) => {
      console.error(await page.innerText('#status'))
      throw e
    })
    const results = await page.locator('#results dd').allTextContents()
    const download = page.waitForEvent('download')
    await page.click('#save')
    const bytes = readFileSync(await (await download).path())
    const report = verifyDemo(bytes, results[1], results[0])
    assert.equal(report.method, method === 'wallet' ? 'evm' : 'passkey')
    assert.equal(report.reserved, 3000000)
    assert.equal(report.settlement, 'unsubmitted')
    assert.deepEqual(
      [report.delegation, report.invocation, report.receipt],
      results.slice(2),
    )
    assert.throws(
      () => verifyDemo(bytes, results[0], results[1]),
      /identity pins/,
    )
    for (const field of ['proof', 'request', 'evidence']) {
      const copy = decode<Record<string, Uint8Array>>(bytes)
      const token = decode<[Uint8Array, unknown]>(copy[field])
      if (field === 'proof' && method === 'passkey') {
        const assertion = decode<{ signature: Uint8Array }>(token[0])
        assertion.signature[0] ^= 1
        token[0] = encode(assertion)
      } else {
        token[0][0] ^= 1
      }
      copy[field] = encode(token)
      assert.throws(() => verifyDemo(encode(copy), results[1], results[0]))
    }
    const replay = await page.request.post(url + '/sign', {
      headers: { origin: url },
      data: (await sent).postDataJSON(),
    })
    assert.equal(replay.status(), 400)
    await page.click('#reset')
    console.log(
      method,
      'simulated signing, offline verification, changed pins/evidence and replay checks passed',
    )
  }
  assert.deepEqual(errors, [])
  const other = await page.request.post(url + '/prepare', {
    headers: { origin: 'https://example.org' },
    data: { kind: 'evm', address: mock.address },
  })
  assert.equal(other.status(), 400)
} finally {
  await browser.close()
}
