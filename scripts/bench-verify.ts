// Warm single-process verification of fixed, signed examples. Setup and signing are outside the samples.
import assert from 'node:assert/strict'
import { createPublicKey } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { decisionService } from '../src/decide.ts'
import { openNative } from '../src/native.ts'
import { DLG, INV, cid } from '../src/tokens.ts'
import { authenticator, ethereum, flow } from '../tests/signing.ts'
import { reviewHistory } from './diagnostics.ts'

const warmups = 12
const samples = 80
function measure(run: () => void) {
  for (let n = 0; n < warmups; n++) run()
  const times: number[] = []
  const cpu = process.cpuUsage()
  for (let n = 0; n < samples; n++) {
    const start = performance.now()
    run()
    times.push(performance.now() - start)
  }
  const used = process.cpuUsage(cpu)
  times.sort((a, b) => a - b)
  const percentile = (p: number) =>
    Number(times[Math.ceil(p * samples) - 1].toFixed(3))
  return {
    p50Ms: percentile(0.5),
    p95Ms: percentile(0.95),
    cpuUserMs: used.user / 1000,
    cpuSystemMs: used.system / 1000,
  }
}

async function benchmark(f: Awaited<ReturnType<typeof flow>>) {
  const { input, binding } = f
  const { agent, owner } = binding
  const trust = { agent, owner, issuer: createPublicKey(binding.service) }
  const ledger = decisionService(':memory:', binding)
  try {
    const record = ledger.decide(input)
    assert.equal(record.status, 'reserved')
    const at = binding.clock()
    const envelopes = measure(() => {
      const d = openNative(input.proof, DLG, owner)
      const i = openNative(input.request, INV, agent)
      assert(
        d.aud === i.iss && d.iss === i.sub && i.prf[0].equals(cid(input.proof)),
      )
    })
    const history = measure(() => {
      assert.equal(
        reviewHistory(trust, input, [record], at).disposition,
        'hold_only',
      )
    })
    return { owner: owner.kind, agent: agent.kind, envelopes, history }
  } finally {
    ledger.close()
  }
}
const results = [
  await benchmark(await flow(authenticator(7), ethereum(8))),
  await benchmark(await flow(ethereum(7), authenticator(8))),
]
console.log(
  JSON.stringify(
    {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      warmups,
      samples,
      results,
      peakProcessRssKiB: process.resourceUsage().maxRSS,
    },
    null,
    2,
  ),
)
