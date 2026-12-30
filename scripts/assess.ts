import { readFileSync } from 'node:fs'
import { assessStoragePurchase } from '../src/agents.ts'
const [policy, output, ...rest] = process.argv.slice(2)
const read = (p: string) => JSON.parse(readFileSync(p, 'utf8'))
try {
  if (rest.length || Boolean(policy) !== Boolean(output)) throw Error()
  const { uploadResult, ...scope } = policy
    ? { ...read(policy), uploadResult: read(output) }
    : read('fixtures/agents/partial.json')
  const result = assessStoragePurchase(scope, uploadResult)
  console.log(JSON.stringify({ synthetic: !policy, ...result }))
  if (result.reasons.length) process.exitCode = 1
} catch {
  console.log(
    JSON.stringify({
      error:
        'Unsupported input. Use node scripts/assess.ts [scope.json put.json] with a completed put and explicit copy count.',
    }),
  )
  process.exitCode = 2
}
