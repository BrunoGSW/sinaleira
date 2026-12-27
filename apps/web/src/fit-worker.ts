import { assess, type Observation } from '@sinaleira/engine'

self.onmessage = (e: MessageEvent<{ key: string; observations: Observation[]; now: number }>) => {
  self.postMessage({ key: e.data.key, assessment: assess(e.data.observations, e.data.now) })
}
