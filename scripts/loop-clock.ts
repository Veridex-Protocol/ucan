// Exact-clock experiment for Loop v0.2.1. Only the single-proof time vectors
// use this helper. Callers authenticate the two envelopes separately.
import type { CID } from 'multiformats/cid'
import { cid } from '../src/tokens.ts'

type Window = { exp: number | null }

export function loopClock(
  request: Window & { prf: CID[] },
  grant: Window & { nbf?: number },
  proof: Uint8Array,
  now: number,
) {
  if (request.prf.length !== 1 || !request.prf[0].equals(cid(proof)))
    return 'proof_mismatch'
  if (request.exp !== null && now > request.exp) return 'expired'
  if (grant.nbf != null && now < grant.nbf) return 'proof_not_yet_valid'
  if (grant.exp !== null && now > grant.exp) return 'proof_expired'
  return 'valid'
}
