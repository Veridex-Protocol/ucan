// A rehearsal using public software signers. No client, payer or chain access.
import assert from 'node:assert/strict'
import { createPublicKey } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { decisionService } from '../src/decide.ts'
import {
  identity,
  openNative,
  sharedPreview,
  type SharedAccount,
} from '../src/native.ts'
import { readDecision } from '../src/receipt.ts'
import { quoteHash, verifyReceipt } from '../src/service.ts'
import {
  cid,
  did,
  grantData,
  INV,
  requestData,
  type Grant,
  type Request,
} from '../src/tokens.ts'
import { testKey } from '../tests/fixture.ts'
import { authenticator, ethereum } from '../tests/signing.ts'

type Quote = Parameters<typeof quoteHash>[0]
const total = (q: Quote) =>
  BigInt(q.setup) + BigInt(q.accrual) + BigInt(q.windDown)
const terms = [
  'resource',
  'provider',
  'expires',
  'setup',
  'accrual',
  'windDown',
] as const

// Only explain differences against a quote bound to the verified invocation.
// Equal totals alone do not establish consent to the new terms.
export function compareQuotes(
  digest: string,
  original: Quote,
  proposed: Quote,
) {
  assert.equal(
    quoteHash(original),
    digest,
    'original quote does not match the invocation',
  )
  quoteHash(proposed) // Apply the same strict schema to both inputs.
  return {
    changed: terms.filter((field) => original[field] !== proposed[field]),
    sameTotal: total(original) === total(proposed),
  }
}

const methods = ['ucan-712-draft', 'passkey'] as const
type Method = (typeof methods)[number]
function signer(method: Method, seed: number) {
  if (method === 'passkey') return authenticator(seed)
  const { key: account, wallet } = ethereum(seed)
  const key: SharedAccount = { ...account, profile: method }
  return {
    key,
    async sign(data: Grant | Request) {
      const p = sharedPreview(key, data)
      const signature = await wallet.signTypedData(p.domain, p.types, p.value)
      return { token: p.finish(signature) }
    },
  }
}

export async function exercise(ownerMethod: Method) {
  const agentMethod = ownerMethod === 'passkey' ? 'ucan-712-draft' : 'passkey'
  const owner = signer(ownerMethod, 21)
  const agent = signer(agentMethod, 22)
  const executor = testKey(23)
  const trusted = createPublicKey(executor)
  const start = 1_800_100_000
  const resource = 'urn:veridex:calibration:field-recordings'
  const scope = {
    resource,
    executor: did(trusted),
    budget: 4_500_012,
    start,
    end: start + 600,
  }
  const original = {
    resource,
    provider: 'north',
    expires: start + 180,
    setup: 250_000,
    accrual: 1_500_000,
    windDown: 500_006,
  }
  const replacement = { ...original, provider: 'south' }
  const shifted = {
    ...original,
    setup: original.setup + 1,
    windDown: original.windDown - 1,
  }
  let current = original
  let now = start
  const ledger = decisionService(':memory:', {
    mode: 'native',
    owner: owner.key,
    agent: agent.key,
    service: executor,
    resource,
    clock: () => now,
    currentQuote: () => current,
  })
  try {
    const grant = grantData(
      identity(owner.key),
      identity(agent.key),
      scope,
      Buffer.alloc(16, 31),
    )
    const { token: proof } = await owner.sign(grant)
    async function ticket(quote: Quote, nonce: number) {
      const maximum = Number(total(quote))
      assert(Number.isSafeInteger(maximum))
      const request = requestData(
        grant.aud,
        proof,
        grant.iss,
        {
          resource,
          executor: scope.executor,
          quoteHash: quoteHash(quote),
          maxMicroUsdfc: maximum,
        },
        start + 240,
        Buffer.alloc(16, nonce),
      )
      return { proof, request: (await agent.sign(request)).token }
    }
    type Ticket = Awaited<ReturnType<typeof ticket>>
    const holds = new Set<string>()
    function check(
      input: Ticket,
      expected: 'reserved' | 'replay' | 'budget' | 'revoked',
    ) {
      const result = ledger.decide(input)
      assert.equal(result.status, expected)
      const out = readDecision(
        result.receipt,
        trusted,
        agent.key,
        input.request,
        now,
      )
      if (expected === 'reserved' || expected === 'replay') {
        assert('ok' in out && result.evidence)
        const hold = verifyReceipt(result.evidence, trusted, input)
        assert.equal(hold.settlement, 'unsubmitted')
        assert(out.ok.hold.equals(cid(result.evidence)))
        holds.add(out.ok.hold.toString())
      } else {
        assert('error' in out)
        assert.equal(out.error.reason, expected)
        assert.equal(result.evidence, undefined)
      }
      return result
    }

    const order = await ticket(original, 32)
    const signed = openNative(order.request, INV, agent.key)
    const first = check(order, 'reserved')
    assert(first.evidence)
    const hold = verifyReceipt(first.evidence, trusted, order)
    const remaining = scope.budget - hold.reservedMicroUsdfc
    assert.equal(remaining, signed.args.maxMicroUsdfc)
    now++
    current = replacement
    const retry = check(order, 'replay')
    assert.deepEqual(retry.evidence, first.evidence)

    // New, validly signed requests cannot reuse a stale quote. A failed
    // signature or a signed budget refusal would fail these checks.
    async function stale(proposal: Quote, nonce: number) {
      current = proposal
      const fresh = await ticket(original, nonce)
      const request = openNative(fresh.request, INV, agent.key)
      assert.equal(request.args.quoteHash, signed.args.quoteHash)
      assert.equal(request.args.maxMicroUsdfc, remaining)
      assert.notDeepEqual(request.nonce, signed.nonce)
      const diff = compareQuotes(request.args.quoteHash, original, proposal)
      assert.equal(diff.sameTotal, true)
      try {
        ledger.decide(fresh)
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'quote') throw error
        return { diff, reason: error.message }
      }
      assert.fail('expected a quote mismatch on a fresh order')
    }
    const providerChange = await stale(replacement, 33)
    const costChange = await stale(shifted, 34)

    // Keep an affordable control, so refusing every fresh order cannot pass.
    current = { ...replacement, windDown: replacement.windDown + 1 }
    assert.equal(total(current), BigInt(remaining) + 1n)
    const over = check(await ticket(current, 35), 'budget')
    current = replacement
    assert.equal(total(current), BigInt(remaining))
    const exact = check(await ticket(current, 36), 'reserved')
    assert.equal(holds.size, 2)
    now++
    ledger.revoke(proof)
    const denied = check(order, 'revoked')
    const historical = readDecision(
      first.receipt,
      trusted,
      agent.key,
      order.request,
      now,
    )
    assert('ok' in historical && historical.ok.hold.equals(cid(first.evidence)))
    assert.deepEqual(verifyReceipt(first.evidence, trusted, order), hold)
    return {
      owner: ownerMethod,
      agent: agentMethod,
      budgetMicro: scope.budget,
      firstMicro: hold.reservedMicroUsdfc,
      remainingAfterFirstMicro: remaining,
      providerChange: providerChange.diff,
      costChange: costChange.diff,
      outcomes: {
        first: first.status,
        retryAfterSwitch: retry.status,
        oldQuoteOnNewOrder: providerChange.reason,
        shiftedCostsOnNewOrder: costChange.reason,
        oneMicroOverRemaining: over.status,
        exactRemaining: exact.status,
        retryAfterRevocation: denied.status,
      },
      distinctHolds: holds.size,
      originalHoldStillVerifies: historical.ok.hold.equals(cid(first.evidence)),
      settlement: hold.settlement,
    }
  } finally {
    ledger.close()
  }
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  assert.equal(process.argv.length, 2, 'Usage: node scripts/quote-change.ts')
  const runs = await Promise.all(methods.map(exercise))
  console.log(
    JSON.stringify({ mode: 'offline synthetic reservations', runs }, null, 2),
  )
}
