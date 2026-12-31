import assert from 'node:assert/strict'
import { createPublicKey } from 'node:crypto'
import test from 'node:test'
import {
  permissions,
  interruptions,
  treasuryCases,
} from '../scripts/decisions.ts'
import { inspectReservations, reviewHistory } from '../scripts/diagnostics.ts'
import { decisionService } from '../src/decide.ts'
import { purchase } from '../src/tokens.ts'
import { authenticator, ethereum, flow } from './signing.ts'

test('a dry run distinguishes the cap from remaining funds, and a replay from new permission', async () => {
  const { diagnostics: d, history } = await permissions()
  assert.deepEqual(d.allowed, { status: 'eligible', microUsdfc: 3_000_000 })
  for (const [sample, stage, reason] of [
    [d.delegation, 'delegation', 'unverified'],
    [d.invocation, 'invocation', 'unverified'],
    [d.resource, 'policy', 'resource'],
    [d.ceiling, 'policy', 'above_ceiling'],
    [d.remaining, 'ledger', 'budget'],
    [d.revoked, 'ledger', 'revoked'],
    [d.expired, 'quote', 'expired'],
  ] as const)
    assert.deepEqual(sample, { status: 'blocked', stage, reason })
  assert.deepEqual(d.substitution, {
    status: 'blocked',
    stage: 'quote',
    reason: 'terms_mismatch',
    changed: ['provider'],
    sameTotal: true,
  })
  assert.deepEqual(d.replay, { status: 'replay', reason: 'existing_hold' })
  assert.deepEqual(history, {
    assertions: 3,
    distinctHolds: 1,
    refusals: ['revoked'],
    disposition: 'refusal_after_hold',
    settlement: 'unproven',
    automaticRetry: false,
  })
})

test('one provider observation per check, no unbound quote explanation or leaking infrastructure error', async (t) => {
  const f = await flow()
  const quote = f.binding.currentQuote()
  let calls = 0
  const db = inspectReservations(':memory:', {
    ...f.binding,
    currentQuote() {
      calls++
      if (calls === 2) throw new Error('resource')
      return { ...quote, provider: 'new-provider' }
    },
  })
  t.after(db.close)
  assert.deepEqual(db.explain(f.input, { ...quote, provider: 'unsigned' }), {
    status: 'blocked',
    stage: 'quote',
    reason: 'terms_mismatch',
  })
  assert.equal(calls, 1)
  assert.deepEqual(db.explain(f.input, quote), {
    status: 'unavailable',
    stage: 'service',
    reason: 'check_failed',
  })
  assert.equal(calls, 2)
})

test('signed requests fail at the matching scope, linkage or clock gate', async (t) => {
  const f = await flow(ethereum(7), authenticator(8))
  let at = f.binding.clock()
  const inspector = inspectReservations(':memory:', {
    ...f.binding,
    clock: () => at,
  })
  t.after(inspector.close)
  for (const [request, stage, reason] of [
    [{ ...f.request, cmd: purchase }, 'policy', 'command'],
    [{ ...f.request, exp: f.data.exp + 1 }, 'policy', 'outlives_delegation'],
    [
      f.invoke(Buffer.from('different proof')),
      'invocation',
      'different_delegation',
    ],
    [
      { ...f.request, args: { ...f.request.args, maxMicroUsdfc: 2_999_999 } },
      'quote',
      'cost_mismatch',
    ],
  ] as const) {
    const token = await f.agent.sign(request)
    assert.deepEqual(inspector.explain({ ...f.input, request: token.token }), {
      status: 'blocked',
      stage,
      reason,
    })
  }
  at = f.data.nbf - 1
  assert.deepEqual(inspector.explain(f.input), {
    status: 'blocked',
    stage: 'clock',
    reason: 'before_start',
  })
  at = f.request.exp
  assert.deepEqual(inspector.explain(f.input), {
    status: 'blocked',
    stage: 'clock',
    reason: 'service_cutoff',
  })
})

async function historyExample() {
  const f = await flow()
  const trust = {
    issuer: createPublicKey(f.binding.service),
    owner: f.owner.key,
    agent: f.agent.key,
  }
  const ledger = decisionService(':memory:', f.binding)
  try {
    const yes = ledger.decide(f.input)
    ledger.revoke(f.input.proof)
    const no = ledger.decide(f.input)
    const at = f.binding.clock()
    return { f, trust, yes, no, at }
  } finally {
    ledger.close()
  }
}

test('equal timestamps remain unordered and duplication or reordering cannot change the result', async () => {
  const { f, trust, yes, no, at } = await historyExample()
  const mixed = reviewHistory(trust, f.input, [yes, no], at)
  assert.equal(mixed.disposition, 'same_time')
  assert.deepEqual(reviewHistory(trust, f.input, [no, yes, no], at), mixed)
  assert.equal(
    reviewHistory(trust, f.input, [no], at).disposition,
    'refusal_only',
  )
  assert.equal(
    reviewHistory(trust, f.input, [yes], at).disposition,
    'hold_only',
  )
})

test('reject incomplete history, altered duplicates, future assertions and different inputs', async () => {
  const { f, trust, yes, no, at } = await historyExample()
  assert(yes.evidence)
  const swapped = (await f.agent.sign(f.invoke(f.input.proof, 77))).token
  const bad = Buffer.from(yes.receipt)
  bad[8] ^= 1
  for (const observations of [
    [],
    [yes, { receipt: yes.receipt }],
    [{ ...yes, evidence: no.receipt }],
    [{ ...no, evidence: yes.evidence }],
    [no, { ...yes, receipt: bad }],
  ])
    assert.throws(() => reviewHistory(trust, f.input, observations, at))
  assert.throws(() => reviewHistory(trust, f.input, [yes], at - 1))
  assert.throws(() =>
    reviewHistory(trust, { ...f.input, request: swapped }, [yes], at),
  )
  assert.throws(() =>
    reviewHistory(trust, { ...f.input, proof: bad }, [no], at),
  )
  assert.throws(() =>
    reviewHistory({ ...trust, agent: ethereum(9).key }, f.input, [yes], at),
  )
})

test('two separate ledgers can produce conflicting holds for one invocation', async (t) => {
  const { f, trust, yes, no, at } = await historyExample()
  const other = decisionService(':memory:', {
    ...f.binding,
    clock: () => at + 1,
  })
  t.after(other.close)
  const another = other.decide(f.input)
  assert.equal(
    reviewHistory(trust, f.input, [another, no], at + 1).disposition,
    'refusal_before_hold',
  )
  const verdict = reviewHistory(trust, f.input, [yes, another, no], at + 1)
  assert.equal(verdict.disposition, 'conflicting_holds')
  assert.equal(verdict.distinctHolds, 2)
  assert.equal(verdict.automaticRetry, false)
})

test('a replay signed later keeps the original reservation time', async (t) => {
  const f = await flow()
  const start = f.binding.clock()
  let at = start
  const binding = { ...f.binding, clock: () => at }
  const first = decisionService(':memory:', binding)
  const second = decisionService(':memory:', binding)
  t.after(first.close)
  t.after(second.close)
  const trust = {
    issuer: createPublicKey(binding.service),
    owner: binding.owner,
    agent: binding.agent,
  }
  first.decide(f.input)
  at++
  second.revoke(f.input.proof)
  const refusal = second.decide(f.input)
  at++
  const replay = first.decide(f.input)
  assert.equal(
    reviewHistory(trust, f.input, [replay, refusal], at).disposition,
    'refusal_after_hold',
  )
})

test('different interruption points give the same local evidence before hash persistence', async () => {
  const rows = await interruptions()
  assert.deepEqual(
    rows.map((r) => [r.cut, r.simulatedDispatches, r.journal, r.next]),
    [
      ['hold_only', 0, 'unclaimed', 'recheck_before_claim'],
      ['claimed', 0, 'unknown', 'investigate'],
      ['sent_without_hash', 1, 'unknown', 'investigate'],
      ['hash_saved', 1, 'hash_recorded', 'reconcile_hash'],
    ],
  )
  assert(
    rows.every(
      (row) => row.hold === 'identical' && row.settlement === 'unproven',
    ),
  )
})

test('the planning worksheet keeps allowance, per-agent and ancestor constraints separate', () => {
  assert.deepEqual(
    treasuryCases().map((row) => row.blockedBy),
    [[], ['agent'], ['department'], ['treasury'], ['allowance']],
  )
})
