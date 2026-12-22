import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
const read = path => JSON.parse(readFileSync(path, 'utf8'))
const baseline = read('baseline.json')
const patched = read('patched.json')
const input = 'ccb86de40a314a2448dc624683e93e7fd2dac48660fc504edfe1dc1811077130'
for (const r of [baseline, patched]) {
  assert.equal(r.passed, true)
  assert.equal(r.inputSha256, input)
  assert.deepEqual(r.summary, {total: 82, accept: 20, reject: 62})
  assert.equal(r.cases.length, 82)
  for (const l of ['ts','rust','go']) {
    assert.equal(r.runners[l].length, 82)
    for (const [i, row] of r.runners[l].entries()) {
      const {id, expected} = r.cases[i]
      assert.equal(row.id, id)
      if (expected === 'reject') assert(row.error && !row.result)
      else {
        assert(!row.error)
        assert.deepEqual(row.result, expected)
      }
    }
  }
}
assert.deepEqual(patched.cases, baseline.cases)
const probes = {}
for (const lang of ['go', 'rust']) {
  const before = baseline.upstreamProbes[lang]
  const after = patched.upstreamProbes[lang]
  assert.equal(before.length, 4)
  assert.equal(after.length, 8)
  for (const method of ['evm','passkey']) {
    const expected = baseline.cases.find(c => c.id === method+'/valid').expected
    for (const [type, field, signed] of [['dlg','delegation','ownerInput'], ['inv','invocation','agentInput']]) {
      const id = method+'/ucan/'+type+'@1.0.0'
      assert.match(before.find(r => r.id === id).error, lang === 'go' ? /unknown tag/ : /invalid signature bytes/)
      const row = after.find(r => r.id === id)
      assert.deepEqual(row.result, {cid: expected[field], input: expected[signed]})
      assert(!row.error)
      const changed = after.find(r => r.id === id+'/changed-signature')
      assert(changed.error && !changed.result)
    }
  }
  probes[lang] = {baselineDecoded:0, matchedCidAndSigningInput:4, changedSignaturesRejected:4}
}
console.log(JSON.stringify({source:'6f30b84b08ad360bd16ec6f5c5666dbdf53196f7', bases:baseline.revisions,
  patches: {go:'326d60913f472e2133ac66d0ad17fd831ee62966',rust:'9d124f6a0ae25f57127eb25a56adf03ba237a00c'},
  inputSha256:input, perRunner:patched.summary, runners:Object.keys(patched.runners), probes},null,2))
