import { spawnSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { lifecycle } from '../src/lifecycle.ts'

const flags = new Set(process.argv.slice(2))
const offline = flags.has('--offline'),
  live = flags.has('--live'),
  json = flags.has('--json')
if (
  (offline && live) ||
  [...flags].some((f) => !['--offline', '--live', '--json'].includes(f))
) {
  console.error('Usage: node scripts/review.ts [--offline | --live] [--json]')
  process.exit(2)
}
const start = Date.now()
const sha = (path: string) =>
  createHash('sha256').update(readFileSync(path)).digest('hex')
function run(cmd: string, ...args: string[]) {
  const p = spawnSync(cmd, args, {
    encoding: 'utf8',
    timeout: 360000,
    maxBuffer: 16 * 1024 * 1024,
    env: offline
      ? {
          ...process.env,
          GOPROXY: 'off',
          CARGO_NET_OFFLINE: 'true',
          GOTOOLCHAIN: 'local',
        }
      : process.env,
  })
  if (p.error || p.status !== 0) {
    const reason =
      (p.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'
        ? 'missing tool'
        : (p.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT'
          ? 'timeout'
          : p.stderr?.includes('Calibration history unavailable')
            ? 'history unavailable'
            : 'command failed'
    throw Error(reason)
  }
  return p.stdout.trim()
}
function info(cmd: string, ...args: string[]) {
  try {
    return run(cmd, ...args)
  } catch {
    return null
  }
}
const checks: { name: string; status: string; ms: number; detail: unknown }[] =
  []
async function check(name: string, fn: () => unknown, skip = false) {
  const t = Date.now()
  let status = skip ? 'skipped' : 'passed',
    detail: unknown = null
  if (!skip)
    try {
      detail = await fn()
    } catch (e) {
      status = 'failed'
      const reason = e instanceof Error ? e.message : ''
      detail = [
        'history unavailable',
        'timeout',
        'missing tool',
        'command failed',
      ].includes(reason)
        ? reason
        : 'unexpected result'
      process.exitCode = 1
    }
  checks.push({ name, status, ms: Date.now() - t, detail })
  if (!json) console.log(status.padEnd(9), name)
}
const node = (...args: string[]) => run(process.execPath, ...args)
const revision = info('git', 'rev-parse', 'HEAD')
const status = info('git', 'status', '--porcelain')
await check('inputs', () => {
  const files = [
    'package-lock.json',
    'interop/go/go.sum',
    'interop/rust/Cargo.lock',
    'interop/ucantone/go.sum',
    'interop/ucantone/go.mod',
    ...readdirSync('fixtures', { recursive: true, encoding: 'utf8' })
      .filter((f) => /\.(json|cbor|pub)$/.test(f))
      .map((f) => 'fixtures/' + f),
  ]
  return {
    sha256: Object.fromEntries(files.sort().map((p) => [p, sha(p)])),
    dependencies: JSON.parse(readFileSync('package.json', 'utf8')).dependencies,
    ucantone: readFileSync('interop/ucantone/go.mod', 'utf8').match(
      /github\.com\/fil-forge\/ucantone (\S+)/,
    )![1],
  }
})
await check('typecheck', () =>
  node('node_modules/typescript/bin/tsc', '--noEmit'),
)
await check('unit', () => {
  const files = readdirSync('tests')
    .filter((f) => f.endsWith('.test.ts'))
    .map((f) => 'tests/' + f)
  const tap = node('--test', '--test-reporter=tap', ...files)
  const count = (key: string) =>
    Number(tap.match(new RegExp('^# ' + key + ' ([0-9]+)$', 'm'))?.[1])
  assert.ok(count('pass') > 0 && count('pass') === count('tests'))
  const concurrent = tap
    .split('\n')
    .filter((line) =>
      /^ok [0-9]+ .*two simultaneous writers cannot reserve 6 against a budget of 5/.test(
        line,
      ),
    ).length
  assert.equal(concurrent, 3)
  return {
    concurrent,
    passed: count('pass'),
    failed: count('fail'),
    skipped: count('skipped'),
  }
})
await check('reservations', () =>
  ['evm', 'passkey'].map((m) => JSON.parse(node('scripts/agent.ts', m))),
)
await check('filecoin-agents', () => JSON.parse(node('scripts/assess.ts')))
await check('snapshots', () => node('scripts/check-flows.ts').split('\n'))
await check('lifecycle', lifecycle)
await check('ucantone-native', () => JSON.parse(node('scripts/ucantone.ts')))
await check('local-adapters', () => {
  const r = JSON.parse(
    offline ? node('scripts/interop.ts', 'all') : run('sh', 'interop/check.sh'),
  )
  assert.equal(r.passed, true)
  assert.deepEqual(Object.keys(r.runners).sort(), ['go', 'rust', 'ts'])
  return {
    workingGroup: offline ? 'skipped' : 'included',
    revisions: r.revisions,
    inputSha256: r.inputSha256,
    summary: r.summary,
    passedByRunner: Object.fromEntries(
      Object.entries(r.runners).map(([lang, rows]) => [
        lang,
        (rows as unknown[]).length,
      ]),
    ),
    upstreamDiagnostics: r.upstreamProbes,
    cases: r.cases,
    observed: r.runners,
  }
})
await check(
  'live-calibration',
  () => {
    const result = JSON.parse(node('scripts/check-flows.ts', '--export-final'))
    assert.deepEqual(
      result,
      JSON.parse(readFileSync('fixtures/flows/finalization.json', 'utf8')),
    )
    return result
  },
  !live,
)
const report = {
  format: 'veridex-review-v1',
  revision,
  dirty: status === null ? null : !!status,
  started: new Date(start).toISOString(),
  durationMs: Date.now() - start,
  tools: {
    node: process.version,
    go: info('go', 'version'),
    rust: info('rustc', '--version'),
    cargo: info('cargo', '--version'),
  },
  mode: offline ? 'offline' : live ? 'live' : 'pinned-vectors',
  independentReproduction: 'unassessed',
  passed: !process.exitCode,
  checks,
}
if (json) console.log(JSON.stringify(report, null, 2))
else {
  const get = (name: string) =>
    checks.find((c) => c.name === name && c.status === 'passed')?.detail
  const local = get('local-adapters') as
    | { passedByRunner: Record<string, number> }
    | undefined
  if (local) console.log('Local adapter matches', local.passedByRunner)
  const rows = get('lifecycle') as
    | Awaited<ReturnType<typeof lifecycle>>
    | undefined
  const agent = get('reservations') as
    | {
        first: { status: string }
        retry: { status: string }
        revoked: { status: string }
      }[]
    | undefined
  const unit = get('unit') as { concurrent: number } | undefined
  if (rows && agent && unit?.concurrent && get('snapshots')) {
    const recovery = rows.find((c) => c.id === 'recovered')
    console.log(
      '\nFailure and recovery   |   test identities and public records',
    )
    console.log(
      'Local reservation      |  ',
      agent[0].first.status,
      '->',
      agent[0].retry.status,
      '-> same hold',
    )
    console.log(
      'Concurrent 3 + 3 of 5  |   one reserved -> one refused (local worker tests)',
    )
    console.log(
      'After revocation       |  ',
      agent[0].revoked.status,
      '-> no new reservation',
    )
    console.log(
      'Interrupted (model)    |  ',
      recovery.events.join(' -> '),
      '| submissions',
      recovery.observed.submissions,
    )
    for (const row of rows.filter((r) => r.source === 'calibration')) {
      const o = row.observed
      console.log(
        'Calibration rail',
        o.railId,
        '|   retrieved ->',
        o.original,
        '(' + o.unsettledEpochs + ' epochs) ->',
        o.later,
        get('live-calibration')
          ? '(RPC checked)'
          : live
            ? '(saved only, RPC unverified)'
            : '(saved checkpoint)',
      )
    }
    console.log('The local purchase holds remain reserved.')
  }
  if (!report.passed)
    console.error(
      'Required checks failed. See docs/review.md for individual commands.',
    )
}
