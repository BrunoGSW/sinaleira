import { parentPort } from 'node:worker_threads'
import { assess, type Observation } from '@sinaleira/engine'

parentPort!.on('message', (m: { id: number; observations: Observation[]; now: number }) => {
  parentPort!.postMessage({ id: m.id, assessment: assess(m.observations, m.now) })
})
