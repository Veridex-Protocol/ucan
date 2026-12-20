const el = (id) => document.getElementById(id)
const bytes = (b) => [...new Uint8Array(b)]
let preview, owner, provider, bundle
function show(id) {
  for (const name of ['start', 'preview', 'done']) el(name).hidden = id !== name
  el('status').textContent = ''
  el(id === 'start' ? 'passkey' : id === 'done' ? 'success' : 'review').focus()
}
function clear() {
  preview = owner = provider = bundle = undefined
  el('payload').textContent = ''
  el('terms').replaceChildren()
  el('results').replaceChildren()
  document.querySelector('details').open = false
  show('start')
}
function rows(id, entries) {
  el(id).replaceChildren(
    ...Object.entries(entries).flatMap(([k, v]) => {
      const label = document.createElement('dt'),
        text = document.createElement('dd')
      label.textContent = k
      text.textContent = v
      return [label, text]
    }),
  )
}
async function post(path, data) {
  const r = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  })
  if (!r.ok)
    throw Error('This preview is invalid or expired. Please start again.')
  return r.json()
}
function action(id, fn) {
  el(id).onclick = async () => {
    const buttons = document.querySelectorAll('button')
    buttons.forEach((b) => (b.disabled = true))
    el('status').textContent = 'Waiting for approval…'
    try {
      await fn()
    } catch (error) {
      clear()
      el('status').textContent =
        error.name === 'NotAllowedError' || error.code === 4001
          ? 'Approval cancelled. Nothing was reserved.'
          : error.message || 'Approval failed. Start again.'
    } finally {
      buttons.forEach((b) => (b.disabled = false))
    }
  }
}
const network = async () => {
  if (Number(await provider.request({ method: 'eth_chainId' })) !== 314159)
    throw Error(
      'Select Filecoin Calibration (314159) in MetaMask, then connect again.',
    )
}
const wallets = new Set()
window.addEventListener('eip6963:announceProvider', (e) => {
  if (e.detail?.info?.rdns === 'io.metamask') wallets.add(e.detail.provider)
})
window.dispatchEvent(new Event('eip6963:requestProvider'))
action('wallet', async () => {
  provider =
    [...wallets][0] ||
    window.ethereum?.providers?.find((p) => p.isMetaMask) ||
    (window.ethereum?.isMetaMask && window.ethereum)
  if (!provider)
    throw Error(
      'Open this page in a browser with MetaMask installed, or choose a passkey.',
    )
  await network()
  const [address] = await provider.request({ method: 'eth_requestAccounts' })
  await prepare({ kind: 'evm', address })
})
action('passkey', async () => {
  if (!window.PublicKeyCredential)
    throw Error('This browser does not support passkeys.')
  const c = await navigator.credentials.create({
    publicKey: {
      rp: { name: 'Veridex local demo', id: 'localhost' },
      user: {
        id: crypto.getRandomValues(new Uint8Array(32)),
        name: 'Veridex demo ' + new Date().toISOString(),
        displayName: 'Veridex local test',
      },
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
      authenticatorSelection: {
        userVerification: 'required',
        residentKey: 'preferred',
      },
      attestation: 'none',
      timeout: 120000,
    },
  })
  const key = c.response.getPublicKey?.()
  if (!key) throw Error('This device did not provide a P-256 public key.')
  await prepare({
    kind: 'passkey',
    credentialId: bytes(c.rawId),
    spki: bytes(key),
  })
})
async function prepare(input) {
  owner = input
  preview = await post('/prepare', owner)
  const d = preview.display
  if (
    d.budgetMicroUSDFC !== 5000000 ||
    d.resource !== 'urn:veridex:calibration:local-preview' ||
    d.command !== '/filecoin/storage/reserve' ||
    d.expiresAt - d.validFrom !== 600
  )
    throw Error('Unexpected delegation terms.')
  rows('terms', {
    Action: d.command,
    Resource: d.resource,
    Expires: new Date(d.expiresAt * 1000).toLocaleString(),
    Owner: d.issuer,
    Agent: d.audience,
    Executor: d.executor,
  })
  el('payload').textContent = JSON.stringify(
    preview.typed || { display: d, challenge: preview.challenge },
    null,
    2,
  )
  el('sign').textContent =
    owner.kind === 'evm' ? 'Sign in MetaMask' : 'Sign with passkey'
  show('preview')
}
action('sign', async () => {
  if (Date.now() >= preview.display.expiresAt * 1000)
    throw Error('Preview expired. Start again.')
  let signature
  if (owner.kind === 'evm') {
    await network()
    const [account] = await provider.request({ method: 'eth_accounts' })
    if (account?.toLowerCase() !== owner.address.toLowerCase())
      throw Error('Account changed. Connect again.')
    signature = await provider.request({
      method: 'eth_signTypedData_v4',
      params: [owner.address, JSON.stringify(preview.typed)],
    })
  } else {
    const c = await navigator.credentials.get({
      publicKey: {
        rpId: 'localhost',
        timeout: 120000,
        userVerification: 'required',
        challenge: Uint8Array.from(preview.challenge),
        allowCredentials: [
          { type: 'public-key', id: Uint8Array.from(owner.credentialId) },
        ],
      },
    })
    const a = c.response
    signature = {
      credentialId: bytes(c.rawId),
      authenticatorData: bytes(a.authenticatorData),
      clientDataJSON: bytes(a.clientDataJSON),
      signature: bytes(a.signature),
    }
  }
  const r = await post('/sign', { session: preview.session, signature })
  bundle = r.bundle
  const d = r.report
  rows('results', {
    Owner: d.owner,
    Executor: d.executor,
    Delegation: d.delegation,
    Invocation: d.invocation,
    Reservation: d.receipt,
  })
  show('done')
})
el('save').onclick = () => {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(
    new Blob([Uint8Array.from(atob(bundle), (c) => c.charCodeAt(0))], {
      type: 'application/cbor',
    }),
  )
  a.download = 'veridex-local-' + owner.kind + '.cbor'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 5000)
}
el('cancel').onclick = el('reset').onclick = clear
