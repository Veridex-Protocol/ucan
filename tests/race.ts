import { parentPort, workerData } from 'node:worker_threads'
import { fixture } from './fixture.ts'
import { service } from '../src/service.ts'
const { binding, input, issue } = await fixture()
const svc = service(workerData.path, binding)
const gate = new Int32Array(workerData.gate)
parentPort!.postMessage('ready')
Atomics.wait(gate, 0, 0, 10000)
try {
  parentPort!.postMessage(
    svc.reserve({ ...input, request: issue(workerData.n) }).status,
  )
} catch (e) {
  parentPort!.postMessage((e as Error).message)
} finally {
  svc.close()
}
