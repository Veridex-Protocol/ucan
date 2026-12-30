import { writeFileSync } from 'node:fs'
import { vectors } from '../tests/signing.ts'
import { schemas, headers } from '../src/native.ts'
writeFileSync(
  'fixtures/native-v1.json',
  JSON.stringify(await vectors(), null, 2) + '\n',
)
writeFileSync(
  'fixtures/profile-v1.json',
  JSON.stringify({ headers, ...schemas }, null, 2) + '\n',
)
