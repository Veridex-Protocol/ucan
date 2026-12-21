import { parentPort, workerData } from 'node:worker_threads'
import { flow, authenticator, ethereum } from './signing.ts'
import { fixture } from './fixture.ts'
import { service } from '../src/service.ts'
async function order() {
  if (workerData.method === 'legacy') {
    const { binding, input, issue } = await fixture()
    return { binding, input: { ...input, request: issue(workerData.n) } }
  }
  const f = await flow(
    workerData.method === 'evm' ? ethereum(7) : authenticator(7),
  )
  const { token: request } = await f.agent.sign(
    f.invoke(f.input.proof, workerData.n),
  )
  return { binding: f.binding, input: { ...f.input, request } }
}
const { binding, input } = await order()
const svc = service(workerData.path, binding)
const gate = new Int32Array(workerData.gate)
parentPort!.postMessage('ready')
Atomics.wait(gate, 0, 0, 10000)
try {
  parentPort!.postMessage(svc.reserve(input).status)
} catch (e) {
  parentPort!.postMessage((e as Error).message)
} finally {
  svc.close()
}
