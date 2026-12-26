import { z } from 'zod'
import { CID } from 'multiformats/cid'

// Caller supplies a previously checked policy and bounded quote, separately
// from untrusted CLI output. A monthly rate is never a maximum obligation.
const decimal = z.string().regex(/^(0|[1-9][0-9]{0,77})$/)
const unique = z
  .array(decimal)
  .min(1)
  .max(2)
  .refine((v) => new Set(v).size === v.length)
const context = z.strictObject({
  at: z.int().nonnegative(),
  delegation: z.strictObject({
    chainId: z.literal(314159),
    payer: z.string().regex(/^0x[a-f0-9]{40}$/),
    pieceCid: z.string().max(200),
    providers: unique,
    copies: z.int().min(1).max(2),
    ceilingAtto: decimal,
    expires: z.int(),
    revoked: z.boolean(),
  }),
  quote: z.strictObject({
    operationId: z.string().min(1),
    maxAtto: decimal,
    providers: unique,
    pieceCid: z.string(),
  }),
})
const put = z.object({
  error: z.never().optional(),
  data: z.object({
    operationId: z.string(),
    dryRun: z.literal(false),
    state: z.literal('ready'),
    requestedCopies: z.int().min(1).max(2),
    copyFailures: z.array(z.object({})).optional(),
    resource: z.object({
      status: z.literal('active'),
      chainId: z.int(),
      payer: z.string(),
      pieceCid: z.string(),
      copies: z
        .array(
          z.object({
            providerId: decimal,
            dataSetId: decimal,
            pieceId: decimal,
          }),
        )
        .min(1)
        .max(2),
    }),
  }),
})
export function assessStoragePurchase(policy: unknown, output: unknown) {
  const { at, delegation: d, quote: q } = context.parse(policy)
  const { data } = put.parse(output)
  const r = data.resource,
    ids = r.copies.map((c) => c.providerId)
  if (new Set(ids).size !== ids.length || ids.length > data.requestedCopies)
    throw Error('inconsistent copy count')
  const reasons: string[] = []
  if (d.revoked || at >= d.expires) reasons.push('inactive')
  if (r.chainId !== d.chainId || r.payer !== d.payer)
    reasons.push('payer or chain')
  if (
    CID.parse(d.pieceCid).toString() !== r.pieceCid ||
    q.pieceCid !== r.pieceCid ||
    data.operationId !== q.operationId
  )
    reasons.push('resource or operation')
  if (
    data.requestedCopies !== d.copies ||
    q.providers.length !== d.copies ||
    !q.providers.every((p) => d.providers.includes(p)) ||
    !ids.every((p) => q.providers.includes(p))
  )
    reasons.push('provider or copies')
  if (BigInt(q.maxAtto) > BigInt(d.ceilingAtto)) reasons.push('over ceiling')
  return {
    policy: reasons.length ? 'mismatch' : 'within supplied limits',
    reasons,
    requestedCopies: data.requestedCopies,
    reportedCopies: ids.length,
    reportedDelivery:
      ids.length === data.requestedCopies ? 'complete' : 'partial',
    failedAttempts: data.copyFailures?.length ?? 0,
    settlement: 'unverified',
    remainingLiability: 'unknown',
    automaticRetry: false,
  }
}
