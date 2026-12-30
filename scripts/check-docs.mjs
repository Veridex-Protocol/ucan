// Check the local Markdown conventions used here without fetching any URLs.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, relative, resolve, sep } from 'node:path'

const root = dirname(import.meta.dirname)
const read = (name) => readFileSync(resolve(root, name), 'utf8')
const { scripts } = JSON.parse(read('package.json'))
const docs = new Map()
const problems = []
let links = 0
for (const dir of ['', 'docs/', 'interop/', 'interop/compatibility/']) {
  for (const name of readdirSync(resolve(root, dir))) {
    if (!/\.md$/i.test(name) || ['MILESTONE-1.md', 'CALIBRATION.md'].includes(name)) continue
    const path = dir + name
    if (path !== path.toLowerCase()) problems.push(path + ' should be lowercase')
    docs.set(path, read(path))
  }
}

// Inspect directory entries so a case mismatch also fails on macOS.
function check(from, ref, base = '') {
  const [path, anchor] = ref.split('#')
  const target = path ? relative(root, resolve(root, base, path)) : from
  let dir = root
  for (const part of target.split(sep)) {
    if (!statSync(dir).isDirectory() || !readdirSync(dir).includes(part)) {
      problems.push(from + ' -> missing or wrong case: ' + ref)
      return
    }
    dir = resolve(dir, part)
  }
  if (anchor && docs.has(target)) {
    const headings = [...docs.get(target).matchAll(/^#+ (.+)$/gm)]
    const slug = (s) => s.toLowerCase().replace(/[^a-z0-9 -]/g, '').replaceAll(' ', '-')
    if (!headings.some((m) => slug(m[1]) === anchor))
      problems.push(from + ' -> missing heading: ' + ref)
  }
}

for (const [file, body] of docs) {
  for (const [, ref] of body.matchAll(/\]\(([^)]+)\)/g)) {
    if (/^[a-z]+:/i.test(ref)) continue
    check(file, ref, dirname(file))
    links++
  }
  for (const [, cmd] of body.matchAll(/\bnpm run (?:--[\w=-]+ )*([\w:-]+)/g))
    if (!Object.hasOwn(scripts, cmd)) problems.push(file + ' -> unknown npm script: ' + cmd)
  for (const [, path] of body.matchAll(/\b(?:node|sh) (?:--[\w-]+ )*([\w./-]+\.(?:ts|mjs|sh))\b/g))
    check(file, path)
}
for (const [cmd, value] of Object.entries(scripts)) {
  const entry = value.match(/^node (scripts\/\S+)/)
  if (entry) check('package.json (' + cmd + ')', entry[1])
}
if (problems.length) {
  console.error(problems.join('\n'))
  process.exitCode = 1
} else console.log(`Checked ${docs.size} guides, ${links} local links and command paths.`)
