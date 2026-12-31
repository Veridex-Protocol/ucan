// Read-only experiments for a trusted local operator. Never use the explanation to authorize a request.
import assert from 'node:assert/strict'
import type { KeyObject } from 'node:crypto'
import { openNative, type Principal } from '../src/native.ts'
import { readDecision, readStatement, taskId } from '../src/receipt.ts'
import {
  ReservationDenied,
  service,
  verifyReceipt,
  type Binding,
  type Submission,
} from '../src/service.ts'
import { cid, DLG, INV } from '../src/tokens.ts'
import { compareQuotes } from './quote-change.ts'

type Native = Extract<Binding, { mode: 'native' }>
type Quote = ReturnType<Native['currentQuote']>
const blocked = (stage: string, reason: string) =>
  ({ status: 'blocked', stage, reason }) as const
const unavailable = {
  status: 'unavailable',
  stage: 'service',
  reason: 'check_failed',
} as const

// Sample external inputs only when the service asks for them. Diagnostic detail
// must describe the actual decision, even if a provider rotates its quote.
export function inspectReservations(path: string, binding: Native) {
  let sample: { observed?: Quote; at?: number } = {}
  const ledger = service(path, {
    ...binding,
    clock() {
      try {
        return (sample.at = binding.clock())
      } catch {
        throw new Error('clock unavailable')
      }
    },
    currentQuote() {
      try {
        return (sample.observed = structuredClone(binding.currentQuote()))
      } catch {
        throw new Error('provider unavailable')
      }
    },
  })
  function explain(input: Submission, original?: Quote) {
    if (input.approval !== undefined)
      return blocked('delegation', 'unexpected_approval')
    let grant, request
    try {
      grant = openNative(input.proof, DLG, binding.owner)
    } catch {
      return blocked('delegation', 'unverified')
    }
    try {
      request = openNative(input.request, INV, binding.agent)
    } catch {
      return blocked('invocation', 'unverified')
    }

    // Clear per attempt, including for paths that never read the provider.
    sample = {}
    try {
      const result = ledger.dryRun(input)
      if (result.status === 'eligible')
        return { status: 'eligible', microUsdfc: result.exposure } as const
      if (result.status === 'replay')
        return { status: 'replay', reason: 'existing_hold' } as const
      return unavailable
    } catch (error) {
      const { observed, at } = sample
      if (error instanceof ReservationDenied)
        return blocked('ledger', error.reason)
      if (!(error instanceof Error)) return unavailable
      switch (error.message) {
        case 'command':
        case 'principal':
        case 'audience':
        case 'resource':
          return blocked('policy', error.message)
        case 'proof link':
          return blocked('invocation', 'different_delegation')
        case 'scope':
          return blocked(
            'policy',
            request.exp > grant.exp ? 'outlives_delegation' : 'above_ceiling',
          )
        case 'time':
          return blocked(
            'clock',
            at !== undefined && at < grant.nbf
              ? 'before_start'
              : 'service_cutoff',
          )
        case 'exposure':
          return blocked('quote', 'cost_mismatch')
        case 'quote': {
          if (!observed || at === undefined) return unavailable
          if (at >= observed.expires) return blocked('quote', 'expired')
          const result = blocked('quote', 'terms_mismatch')
          if (!original) return result
          try {
            const delta = compareQuotes(
              request.args.quoteHash,
              original,
              observed,
            )
            return delta.changed.length ? { ...result, ...delta } : result
          } catch {
            return result
          }
        }
        case 'receipt binding':
        case 'receipt terms':
          return blocked('ledger', 'prior_hold_mismatch')
        default:
          return unavailable
      }
    }
  }
  return { explain, close: ledger.close }
}

export type Observation = { receipt: Uint8Array; evidence?: Uint8Array }
type Trust = { owner: Principal; agent: Principal; issuer: KeyObject }

// Evidence about one exact invocation. The service clock can order its own
// assertions, but cannot establish current permission, delivery or settlement.
export function reviewHistory(
  trust: Trust,
  input: Submission,
  observations: Observation[],
  at: number,
) {
  assert(observations.length > 0, 'missing history')
  const grant = openNative(input.proof, DLG, trust.owner)
  const request = openNative(input.request, INV, trust.agent)
  assert(
    request.prf[0].equals(cid(input.proof)) &&
      grant.aud === request.iss &&
      grant.iss === request.sub,
    'delegation binding',
  )
  const task = taskId(request)
  const assertions = new Set<string>()
  const holds = new Set<string>()
  const refusals = new Set<string>()
  let earliestSuccess = Infinity
  let latestRefusal = -Infinity
  for (const { receipt, evidence } of observations) {
    const out = readDecision(
      receipt,
      trust.issuer,
      trust.agent,
      input.request,
      at,
    )
    const { iat } = readStatement(receipt, trust.issuer, task, at)
    if ('ok' in out) {
      assert(
        evidence && out.ok.hold.equals(cid(evidence)),
        'missing or mismatched hold',
      )
      const hold = verifyReceipt(evidence, trust.issuer, input)
      assert(hold.at <= iat, 'hold dated after assertion')
      holds.add(out.ok.hold.toString())
      // A fresh replay assertion can postdate the original reservation.
      earliestSuccess = Math.min(earliestSuccess, hold.at)
    } else {
      assert(evidence === undefined, 'refusal carries a hold')
      refusals.add(out.error.reason)
      latestRefusal = Math.max(latestRefusal, iat)
    }
    assertions.add(cid(receipt).toString())
  }
  function disposition() {
    if (holds.size > 1) return 'conflicting_holds'
    if (!holds.size) return 'refusal_only'
    if (!refusals.size) return 'hold_only'
    if (latestRefusal === earliestSuccess) return 'same_time'
    return latestRefusal > earliestSuccess
      ? 'refusal_after_hold'
      : 'refusal_before_hold'
  }
  return {
    assertions: assertions.size,
    distinctHolds: holds.size,
    refusals: [...refusals].sort(),
    disposition: disposition(),
    settlement: 'unproven',
    automaticRetry: false,
  }
}
