import { createHash, createPublicKey, type KeyObject } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { encode, decode } from '@ipld/dag-cbor'
import { z } from 'zod'
import {
  ACK,
  INV,
  command,
  purchase,
  DLG,
  cid,
  did,
  id,
  invocation,
  open,
  requireThat,
  seal,
} from './tokens.ts'
import { identity, openNative, type Principal } from './native.ts'

import { verifyApproval } from './wallet.ts'

// Values are conservative upper bounds in millionths of USDFC.
// A future Synapse adapter must round each exposure up before conversion.
const cost = z.number().int().nonnegative()
const quoteSchema = z.strictObject({
  resource: z.string(),
  provider: z.string().min(1).max(128),
  expires: z.number().int().positive(),
  setup: cost,
  accrual: cost,
  windDown: cost,
})
type Quote = z.infer<typeof quoteSchema>
export const quoteHash = (q: Quote) =>
  createHash('sha256')
    .update(encode(quoteSchema.parse(q)))
    .digest('hex')
export type Binding = {
  service: KeyObject
  resource: string
  clock: () => number
  currentQuote: () => Quote
} & (
  | { mode?: 'legacy'; owner: KeyObject; agent: KeyObject; wallet: string }
  | {
      mode: 'native'
      action?: typeof purchase
      owner: Principal
      agent: Principal
    }
)
export type Submission = {
  proof: Uint8Array
  request: Uint8Array
  approval?: string
}
const receipt = z.strictObject({
  iss: z.string(),
  invocation: z.string(),
  delegation: z.string(),
  quoteHash: z.string(),
  reservedMicroUsdfc: z.number().int().positive(),
  outcome: z.literal('reserved'),
  settlement: z.literal('unsubmitted'),
  at: z.number().int().nonnegative(),
})
export function verifyReceipt(
  bytes: Uint8Array,
  issuer: KeyObject,
  expected: Pick<Submission, 'proof' | 'request'>,
) {
  const r = open(bytes, ACK, issuer, receipt)
  // Check internal consistency even when the signer is trusted. This verifies
  // the service statement only. Authorization requires the other pinned keys.
  const envelope = decode(expected.request)
  requireThat(
    Array.isArray(envelope) && envelope.length === 2,
    'invocation envelope',
  )
  const req = invocation.parse(envelope[1]?.[INV])
  requireThat(
    req.prf[0].equals(cid(expected.proof)) &&
      req.aud === r.iss &&
      req.args.executor === r.iss &&
      req.args.quoteHash === r.quoteHash &&
      req.args.maxMicroUsdfc === r.reservedMicroUsdfc,
    'receipt terms',
  )
  requireThat(
    r.iss === did(issuer) &&
      r.invocation === id(expected.request) &&
      r.delegation === id(expected.proof),
    'receipt binding',
  )
  return r
}

export class ReservationDenied extends Error {
  readonly reason: 'budget' | 'revoked'
  constructor(reason: 'budget' | 'revoked') {
    super(reason)
    this.reason = reason
  }
}

export function service(path: string, binding: Binding) {
  const db = new DatabaseSync(path)
  db.exec(`PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS submissions (
 invocation TEXT PRIMARY KEY, tx TEXT UNIQUE, accepted_at INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS revoked (grant_id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS holds (
      invocation_id TEXT PRIMARY KEY, grant_id TEXT NOT NULL,
      amount INTEGER NOT NULL CHECK(amount>0), evidence BLOB NOT NULL);
    CREATE INDEX IF NOT EXISTS by_grant ON holds(grant_id);`)
  const executor = did(binding.service)
  function authority(proof: Uint8Array, approval?: string) {
    if (binding.mode !== 'native') {
      requireThat(approval, 'wallet approval')
      const d = verifyApproval(proof, binding.owner, binding.wallet, approval)
      return { ...d, cmd: command, ledgerId: d.delegationCid }
    }
    requireThat(approval === undefined, 'unexpected detached approval')
    const d = openNative(proof, DLG, binding.owner)
    return {
      cmd: d.cmd,
      owner: d.iss,
      agent: d.aud,
      executor: d.pol[1][2],
      resource: d.pol[0][2],
      validFrom: d.nbf,
      expiresAt: d.exp,
      budgetMicroUSDFC: d.pol[2][2],
      delegationCid: id(proof),
      ledgerId: id(encode([DLG, d.iss, d.nonce])),
    }
  }
  function process(input: Submission, dryRun: boolean, claim = false) {
    const { resource } = binding
    const { proof, request, approval } = input
    const d = authority(proof, approval)
    const agent =
      binding.mode === 'native' ? identity(binding.agent) : did(binding.agent)
    const i =
      binding.mode === 'native'
        ? openNative(request, INV, binding.agent)
        : open(request, INV, binding.agent, invocation)
    const action =
      binding.mode === 'native' && binding.action === purchase
        ? purchase
        : command
    requireThat(
      d.cmd === action && i.cmd === action && (!claim || action === purchase),
      'command',
    )
    requireThat(
      d.agent === agent && i.iss === d.agent && i.sub === d.owner,
      'principal',
    )
    requireThat(
      i.aud === executor &&
        executor !== i.sub &&
        d.executor === executor &&
        i.args.executor === executor,
      'audience',
    )
    requireThat(
      d.resource === resource && i.args.resource === resource,
      'resource',
    )
    requireThat(i.prf[0].equals(cid(proof)), 'proof link')
    requireThat(
      i.exp <= d.expiresAt && i.args.maxMicroUsdfc <= d.budgetMicroUSDFC,
      'scope',
    )
    const ref = id(request)
    const operation =
      binding.mode === 'native' ? id(encode([INV, i.iss, i.nonce])) : ref
    db.exec(dryRun ? 'BEGIN' : 'BEGIN IMMEDIATE')
    try {
      const now = z.number().int().nonnegative().parse(binding.clock())
      requireThat(now >= d.validFrom && now < i.exp, 'time')
      if (db.prepare('SELECT 1 FROM revoked WHERE grant_id=?').get(d.ledgerId))
        throw new ReservationDenied('revoked')
      const prior = db
        .prepare('SELECT evidence FROM holds WHERE invocation_id=?')
        .get(operation)
      if (claim) {
        requireThat(prior, 'missing hold')
        verifyReceipt(
          prior.evidence as Uint8Array,
          createPublicKey(binding.service),
          input,
        )
        const current = quoteSchema.parse(binding.currentQuote())
        requireThat(
          current.resource === resource &&
            current.expires > now &&
            quoteHash(current) === i.args.quoteHash,
          'quote',
        )
        const entry = db
          .prepare(
            'INSERT OR IGNORE INTO submissions(invocation,accepted_at) VALUES (?,?)',
          )
          .run(ref, now)
        requireThat(entry.changes === 1, 'submission already claimed')
        db.exec('COMMIT')
        return { status: 'claimed' as const, at: now }
      }
      if (prior) {
        // A fresh assertion over the same nonce must never return evidence for different bytes.
        if (binding.mode === 'native')
          verifyReceipt(
            prior.evidence as Uint8Array,
            createPublicKey(binding.service),
            input,
          )
        db.exec('COMMIT')
        return {
          status: 'replay' as const,
          evidence: prior.evidence as Uint8Array,
        }
      }
      const q = quoteSchema.parse(binding.currentQuote())
      requireThat(
        q.resource === resource &&
          quoteHash(q) === i.args.quoteHash &&
          now < q.expires,
        'quote',
      )
      const total = q.setup + q.accrual + q.windDown
      requireThat(
        Number.isSafeInteger(total) &&
          total > 0 &&
          total === i.args.maxMicroUsdfc,
        'exposure',
      )
      const used = db
        .prepare(
          'SELECT COALESCE(SUM(amount),0) AS n FROM holds WHERE grant_id=?',
        )
        .get(d.ledgerId)!.n as number
      if (total > d.budgetMicroUSDFC - used)
        throw new ReservationDenied('budget')
      if (dryRun) {
        db.exec('COMMIT')
        return { status: 'eligible' as const, exposure: total }
      }
      const evidence = seal(
        binding.service,
        ACK,
        receipt.parse({
          iss: executor,
          invocation: ref,
          delegation: d.delegationCid,
          quoteHash: i.args.quoteHash,
          reservedMicroUsdfc: total,
          outcome: 'reserved',
          settlement: 'unsubmitted',
          at: now,
        }),
      )
      db.prepare('INSERT INTO holds VALUES (?,?,?,?)').run(
        operation,
        d.ledgerId,
        total,
        evidence,
      )
      db.exec('COMMIT')
      return { status: 'reserved' as const, evidence }
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  return {
    // Only the worker that claims a live hold may submit. Uncertain broadcasts never retry.
    claim: (input: Submission) => process(input, false, true),
    submitted: (request: Uint8Array, tx: string, revokeProof?: Uint8Array) => {
      requireThat(/^0x[a-f0-9]{64}$/i.test(tx), 'tx hash')
      db.exec('BEGIN IMMEDIATE')
      try {
        if (revokeProof) {
          const grant = authority(revokeProof)
          requireThat(
            binding.mode === 'native' &&
              openNative(request, INV, binding.agent).prf[0].equals(
                cid(revokeProof),
              ),
            'submission proof',
          )
          db.prepare('INSERT OR IGNORE INTO revoked VALUES (?)').run(
            grant.ledgerId,
          )
        }
        requireThat(
          db
            .prepare(
              'UPDATE submissions SET tx=? WHERE invocation=? AND tx IS NULL',
            )
            .run(tx, id(request)).changes === 1,
          'submission state',
        )
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },
    submission: (request: Uint8Array) =>
      db
        .prepare('SELECT tx,accepted_at FROM submissions WHERE invocation=?')
        .get(id(request)),
    reserve: (input: Submission) => process(input, false),
    dryRun: (input: Submission) => process(input, true),
    // Local operator API only. No external revocation messages accepted.
    revoke: (proof: Uint8Array) =>
      db
        .prepare('INSERT OR IGNORE INTO revoked VALUES (?)')
        .run(binding.mode === 'native' ? authority(proof).ledgerId : id(proof)),
    close: () => db.close(),
  }
}
