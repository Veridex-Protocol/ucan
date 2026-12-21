import { createPublicKey } from 'node:crypto'
import { INV, cid, requireThat as check } from './tokens.ts'
import { openNative } from './native.ts'
import { signStatement, taskId } from './receipt.ts'
import {
  service,
  ReservationDenied,
  verifyReceipt,
  type Binding,
  type Submission,
} from './service.ts'

// Keep signer, ledger and policy bound together. Replaying a hold can produce
// a new assertion about that same hold, never a second budget debit.
export function decisionService(
  path: string,
  binding: Extract<Binding, { mode: 'native' }>,
) {
  check(binding.action === undefined, 'reservation only')
  const ledger = service(path, binding)
  function decide(input: Submission) {
    const i = openNative(input.request, INV, binding.agent)
    const context = {
      invocation: cid(input.request),
      delegation: cid(input.proof),
      settlement: 'unsubmitted' as const,
    }
    const statement = (out: Parameters<typeof signStatement>[1]['out']) =>
      signStatement(binding.service, {
        ran: taskId(i),
        out,
        iat: binding.clock(),
        exp: null,
      })
    try {
      const result = ledger.reserve(input)
      check(
        result.status === 'reserved' || result.status === 'replay',
        'unexpected decision',
      )
      verifyReceipt(result.evidence, createPublicKey(binding.service), input)
      return {
        status: result.status,
        evidence: result.evidence,
        receipt: statement({ ok: { ...context, hold: cid(result.evidence) } }),
      }
    } catch (e) {
      // Never turn invalid authentication, a database failure or an
      // indeterminate result into a signed policy decision.
      if (!(e instanceof ReservationDenied)) throw e
      return {
        status: e.reason,
        receipt: statement({ error: { ...context, reason: e.reason } }),
      }
    }
  }
  return { decide, revoke: ledger.revoke, close: ledger.close }
}
