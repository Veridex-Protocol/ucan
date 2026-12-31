import assert from 'node:assert/strict'
import test from 'node:test'
import { quoteHash } from '../src/service.ts'
import { compareQuotes, exercise } from '../scripts/quote-change.ts'
import { fixture } from './fixture.ts'

test('explain only changes relative to the committed quote', async () => {
  const { quote } = await fixture()
  const digest = quoteHash(quote)
  const changed = {
    ...quote,
    provider: 'second-provider',
    setup: quote.setup + 1,
    accrual: quote.accrual - 1,
  }
  assert.deepEqual(compareQuotes(digest, quote, changed), {
    changed: ['provider', 'setup', 'accrual'],
    sameTotal: true,
  })
  assert.throws(() => compareQuotes(digest, changed, quote), /original quote/)
  assert.deepEqual(compareQuotes(digest, quote, quote), {
    changed: [],
    sameTotal: true,
  })
  assert.deepEqual(
    compareQuotes(digest, quote, {
      ...quote,
      resource: 'different',
      expires: quote.expires + 1,
      windDown: quote.windDown + 1,
    }),
    { changed: ['resource', 'expires', 'windDown'], sameTotal: false },
  )
  assert.throws(() => compareQuotes(digest, quote, { ...changed, setup: -1 }))
})

test('quote totals preserve a single micro-unit above the safe integer range', async () => {
  const { quote } = await fixture()
  const left = {
    ...quote,
    setup: Number.MAX_SAFE_INTEGER,
    accrual: 1,
    windDown: 0,
  }
  const right = { ...left, windDown: 1 }
  assert.equal(compareQuotes(quoteHash(left), left, right).sameTotal, false)
})

for (const owner of ['passkey', 'ucan-712-draft'] as const)
  test(
    owner + ' | provider change separates a retry from a second order',
    async () => {
      const result = await exercise(owner)
      assert.equal(result.owner, owner)
      assert.equal(
        result.agent,
        owner === 'passkey' ? 'ucan-712-draft' : 'passkey',
      )
      assert.equal(result.budgetMicro, 4_500_012)
      assert.equal(result.firstMicro, 2_250_006)
      assert.equal(result.remainingAfterFirstMicro, 2_250_006)
      assert.deepEqual(result.outcomes, {
        first: 'reserved',
        retryAfterSwitch: 'replay',
        oldQuoteOnNewOrder: 'quote',
        shiftedCostsOnNewOrder: 'quote',
        oneMicroOverRemaining: 'budget',
        exactRemaining: 'reserved',
        retryAfterRevocation: 'revoked',
      })
      assert.deepEqual(result.providerChange, {
        changed: ['provider'],
        sameTotal: true,
      })
      assert.deepEqual(result.costChange, {
        changed: ['setup', 'windDown'],
        sameTotal: true,
      })
      assert.equal(result.distinctHolds, 2)
      assert.equal(result.originalHoldStillVerifies, true)
      assert.equal(result.settlement, 'unsubmitted')
      assert.doesNotMatch(
        JSON.stringify(result),
        /credentialId|privateKey|did:|0x[0-9a-f]{40}/i,
      )
    },
  )
