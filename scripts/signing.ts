import { createPublicKey, generateKeyPairSync, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { Wallet, TypedDataEncoder } from 'ethers'
import { encode, decode } from '@ipld/dag-cbor'
import { z } from 'zod'
import {
  identity,
  walletPreview,
  passkeyPreview,
  openNative,
  type Principal,
} from '../src/native.ts'
import {
  command,
  DLG,
  INV,
  did,
  grantData,
  requestData,
  requireThat as check,
  id,
} from '../src/tokens.ts'
import { service, verifyReceipt, quoteHash } from '../src/service.ts'
import { pathToFileURL } from 'node:url'

const resource = 'urn:veridex:calibration:local-preview'
const now = () => Math.floor(Date.now() / 1000)
const quote = (expires: number) => ({
  resource,
  provider: 'localhost',
  expires,
  setup: 500000,
  accrual: 1500000,
  windDown: 1000000,
})
const fields = z
  .array(z.number().int().min(0).max(255))
  .min(1)
  .max(4096)
  .transform((a) => Uint8Array.from(a))
const signer = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('evm'), address: z.string().length(42) }),
  z.strictObject({
    kind: z.literal('passkey'),
    credentialId: fields,
    spki: fields,
  }),
])
const assertion = z.strictObject({
  credentialId: fields,
  authenticatorData: fields,
  clientDataJSON: fields,
  signature: fields,
})
const host = 'localhost:8754'
const origin = 'http://' + host

export function verifyDemo(
  bytes: Uint8Array,
  expectedExecutor: string,
  expectedOwner: string,
) {
  check(bytes.byteLength < 65536, 'bundle size')
  const bin = z.instanceof(Uint8Array)
  const account = z.strictObject({
    kind: z.literal('evm'),
    address: z.string().length(42),
  })
  const b = z
    .strictObject({
      version: z.literal(1),
      issuer: bin,
      proof: bin,
      request: bin,
      evidence: bin,
      agent: account,
      owner: z.union([
        account,
        z.strictObject({
          kind: z.literal('passkey'),
          origin: z.literal(origin),
          rpId: z.literal('localhost'),
          credentialId: bin,
          spki: bin,
        }),
      ]),
    })
    .parse(decode(bytes))
  check(b.version === 1 && Buffer.from(bytes).equals(encode(b)), 'bundle')
  const issuer = createPublicKey({
    key: Buffer.from(b.issuer),
    format: 'der',
    type: 'spki',
  })
  check(
    did(issuer) === expectedExecutor && identity(b.owner) === expectedOwner,
    'identity pins',
  )

  const grant = openNative(b.proof, DLG, b.owner),
    call = openNative(b.request, INV, b.agent)
  const r = verifyReceipt(b.evidence, issuer, b)
  check(
    grant.cmd === command &&
      call.cmd === command &&
      grant.aud === call.iss &&
      call.sub === grant.iss &&
      call.aud === expectedExecutor &&
      grant.pol[1][2] === expectedExecutor,
    'authority',
  )
  check(
    grant.pol[0][2] === resource &&
      call.args.resource === resource &&
      call.args.quoteHash === quoteHash(quote(grant.exp)) &&
      grant.pol[2][2] === 5000000 &&
      call.args.maxMicroUsdfc === 3000000,
    'terms',
  )
  check(
    grant.exp - grant.nbf === 600 &&
      grant.nbf <= r.at &&
      r.at < call.exp &&
      call.exp === grant.exp,
    'window',
  )
  return {
    method: b.owner.kind,
    owner: expectedOwner,
    executor: expectedExecutor,
    delegation: id(b.proof),
    invocation: id(b.request),
    receipt: id(b.evidence),
    reserved: r.reservedMicroUsdfc,
    settlement: r.settlement,
    at: r.at,
  }
}

export function signingServer() {
  const pending = new Map<
    string,
    { expires: number; finish: (signature: unknown) => Promise<unknown> }
  >()
  function prepare(raw: unknown) {
    const input = signer.parse(raw)
    const owner: Principal =
      input.kind === 'evm' ? input : { ...input, rpId: 'localhost', origin }
    const agentWallet = Wallet.createRandom(),
      agent = { kind: 'evm' as const, address: agentWallet.address }
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    const start = now(),
      end = start + 600,
      executor = did(publicKey)
    const data = grantData(identity(owner), identity(agent), {
      resource,
      executor,
      budget: 5000000,
      start,
      end,
    })
    const p =
      owner.kind === 'evm'
        ? walletPreview(owner, data)
        : passkeyPreview(owner, data)
    const session = randomUUID()
    for (const [key, entry] of pending)
      if (entry.expires <= start) pending.delete(key)
    check(pending.size < 32, 'too many open previews')
    pending.set(session, {
      expires: end,
      async finish(signature) {
        const proof =
          'domain' in p
            ? p.finish(z.string().length(132).parse(signature))
            : p.finish(assertion.parse(signature))
        const q = quote(end)
        const a = walletPreview(
          agent,
          requestData(
            identity(agent),
            proof,
            identity(owner),
            {
              resource,
              executor,
              maxMicroUsdfc: 3000000,
              quoteHash: quoteHash(q),
            },
            end,
          ),
        )
        const request = a.finish(
          await agentWallet.signTypedData(a.domain, a.types, a.value),
        )
        const s = service(':memory:', {
          service: privateKey,
          clock: now,
          currentQuote: () => q,
          owner,
          agent,
          resource,
          mode: 'native',
        })
        try {
          const result = s.reserve({ proof, request })
          check(result.status === 'reserved', 'reservation')
          const bundle = encode({
            version: 1,
            owner,
            agent,
            proof,
            request,
            evidence: result.evidence,
            issuer: publicKey.export({ format: 'der', type: 'spki' }),
          })
          return {
            report: verifyDemo(bundle, executor, identity(owner)),
            bundle: Buffer.from(bundle).toString('base64'),
          }
        } finally {
          s.close()
        }
      },
    })
    return {
      session,
      display: p.value,
      ...('domain' in p
        ? { typed: TypedDataEncoder.getPayload(p.domain, p.types, p.value) }
        : { challenge: Array.from(p.publicKey.challenge) }),
    }
  }
  return createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    )
    try {
      check(req.headers.host === host, 'host')
      if (req.method === 'GET') {
        const path =
          req.url === '/'
            ? 'index.html'
            : req.url === '/app.js'
              ? 'app.js'
              : req.url === '/style.css'
                ? 'style.css'
                : null
        if (!path) {
          res.writeHead(404).end()
          return
        }
        res.setHeader(
          'Content-Type',
          path === 'app.js'
            ? 'text/javascript'
            : path === 'style.css'
              ? 'text/css'
              : 'text/html; charset=utf-8',
        )
        res.end(readFileSync(new URL('../signing/' + path, import.meta.url)))
        return
      }
      check(
        req.method === 'POST' &&
          req.headers.origin === origin &&
          req.headers['content-type'] === 'application/json',
        'origin',
      )
      let body = ''
      req.setEncoding('utf8')
      for await (const chunk of req) {
        body += chunk
        check(body.length <= 65536, 'size')
      }
      const input = JSON.parse(body)
      res.setHeader('Content-Type', 'application/json')
      if (req.url === '/prepare')
        return void res.end(JSON.stringify(prepare(input)))
      check(req.url === '/sign', 'route')
      const entry = pending.get(input.session)
      pending.delete(input.session)
      check(entry && entry.expires > now(), 'expired')
      res.end(JSON.stringify(await entry.finish(input.signature)))
    } catch {
      res.writeHead(400).end('Preview expired or invalid. Start a new preview.')
    }
  })
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  if (process.argv[2] === 'verify') {
    const [, , , file, executor, owner] = process.argv
    check(
      file && executor && owner,
      'Usage: node scripts/signing.ts verify FILE EXECUTOR_DID OWNER_DID',
    )
    console.log(verifyDemo(readFileSync(file), executor, owner))
  } else signingServer().listen(8754, '127.0.0.1', () => console.log(origin))
}
