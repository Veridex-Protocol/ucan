import assert from 'node:assert/strict'
import { createPublicKey } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { decisionService } from '../src/decide.ts'
import { service, type Submission } from '../src/service.ts'
import { purchase } from '../src/tokens.ts'
import { authenticator, ethereum, flow } from '../tests/signing.ts'
import { inspectReservations, reviewHistory } from './diagnostics.ts'

function scratch<T>(run: (file: string) => T) {
  const dir = mkdtempSync(join(tmpdir(), 'veridex-orders-'))
  try {
    return run(join(dir, 'orders.sqlite'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export async function permissions() {
  const f = await flow(authenticator(7), ethereum(8))
  const original = f.binding.currentQuote()
  let current = original
  let now = f.binding.clock()
  const binding = {
    ...f.binding,
    clock: () => now,
    currentQuote: () => current,
  }
  const altered = async (
    args: Partial<typeof f.request.args>,
  ): Promise<Submission> => ({
    proof: f.input.proof,
    request: (
      await f.agent.sign({ ...f.request, args: { ...f.request.args, ...args } })
    ).token,
  })
  const wrongResource = await altered({
    resource: 'urn:veridex:calibration:archive',
  })
  const tooMuch = await altered({ maxMicroUsdfc: 5_000_001 })
  const fresh = {
    proof: f.input.proof,
    request: (await f.agent.sign(f.invoke(f.input.proof, 13))).token,
  }
  return scratch((path) => {
    const decisions = decisionService(path, binding)
    const inspector = inspectReservations(path, binding)
    try {
      const explain = inspector.explain
      const before = {
        allowed: explain(f.input),
        delegation: explain({ ...f.input, proof: new Uint8Array() }),
        invocation: explain({ ...f.input, request: new Uint8Array() }),
        resource: explain(wrongResource),
        ceiling: explain(tooMuch),
      }
      current = { ...original, provider: 'other-provider' }
      const substitution = explain(f.input, original)
      current = original
      now = original.expires
      const expired = explain(f.input)
      now = f.binding.clock()
      const held = decisions.decide(f.input)
      assert.equal(held.status, 'reserved')
      const replay = explain(f.input)
      const remaining = explain(fresh)
      const repeated = decisions.decide(f.input)
      assert.equal(repeated.status, 'replay')
      decisions.revoke(f.input.proof)
      now++
      const revoked = explain(f.input)
      const refused = decisions.decide(f.input)
      assert.equal(refused.status, 'revoked')
      const trust = {
        owner: binding.owner,
        agent: binding.agent,
        issuer: createPublicKey(binding.service),
      }
      const history = reviewHistory(
        trust,
        f.input,
        [refused, held, repeated, held],
        now,
      )
      return {
        diagnostics: {
          ...before,
          substitution,
          expired,
          replay,
          remaining,
          revoked,
        },
        history,
      }
    } finally {
      inspector.close()
      decisions.close()
    }
  })
}

const cuts = [
  'hold_only',
  'claimed',
  'sent_without_hash',
  'hash_saved',
] as const
export async function interruptions() {
  const f = await flow()
  const proof = (await f.owner.sign({ ...f.data, cmd: purchase })).token
  const request = (await f.agent.sign({ ...f.invoke(proof), cmd: purchase }))
    .token
  const input = { proof, request }
  const binding = { ...f.binding, action: purchase } as const
  return cuts.map((cut) =>
    scratch((path) => {
      // The observer knows the simulated side effect. The reopened service sees only its journal.
      const calls: string[] = []
      const first = service(path, binding)
      let original: Uint8Array
      try {
        const held = first.reserve(input)
        assert(held.status === 'reserved')
        original = held.evidence
        if (cut !== 'hold_only') first.claim(input)
        if (cut === 'sent_without_hash' || cut === 'hash_saved')
          calls.push('0x' + 'ab'.repeat(32))
        if (cut === 'hash_saved') first.submitted(request, calls[0])
      } finally {
        first.close()
      }
      const next = service(path, binding)
      try {
        const replay = next.reserve(input)
        assert(replay.status === 'replay')
        assert.deepEqual(Buffer.from(replay.evidence), Buffer.from(original))
        const row = next.submission(request)
        if (row) assert.throws(() => next.claim(input), /already claimed/)
        const journal = !row
          ? 'unclaimed'
          : row.tx === null
            ? 'unknown'
            : 'hash_recorded'
        return {
          cut,
          simulatedDispatches: calls.length,
          journal,
          hold: 'identical',
          next: !row
            ? 'recheck_before_claim'
            : row.tx === null
              ? 'investigate'
              : 'reconcile_hash',
          settlement: 'unproven',
        }
      } finally {
        next.close()
      }
    }),
  )
}

// A planning worksheet in whole test units. No UCAN proof parser, ledger or provider.
export function treasuryCases() {
  // A department may spend 7 of a treasury's 12. A single agent may spend 4.
  // Sibling commitments draw from the same department and treasury.
  const examples = [
    {
      name: 'exact_remainder',
      held: 3,
      otherDepartments: 5,
      request: 4,
      allowance: 15,
    },
    {
      name: 'agent_cap',
      held: 0,
      otherDepartments: 0,
      request: 5,
      allowance: 15,
    },
    {
      name: 'sibling_pending',
      held: 4,
      otherDepartments: 0,
      request: 4,
      allowance: 15,
    },
    {
      name: 'treasury_committed',
      held: 3,
      otherDepartments: 6,
      request: 4,
      allowance: 15,
    },
    {
      name: 'low_allowance',
      held: 0,
      otherDepartments: 0,
      request: 4,
      allowance: 3,
    },
  ]
  return examples.map((example) => {
    const { held, otherDepartments, request, allowance } = example
    const limits = {
      agent: 4,
      department: 7 - held,
      treasury: 12 - held - otherDepartments,
      allowance,
    }
    return {
      ...example,
      limits,
      blockedBy: Object.entries(limits)
        .filter(([, n]) => request > n)
        .map(([key]) => key),
    }
  })
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const summary = {
    mode: 'offline',
    ...(await permissions()),
    interruptions: await interruptions(),
    conceptualTreasury: treasuryCases(),
  }
  console.log(JSON.stringify(summary, null, 2))
}
