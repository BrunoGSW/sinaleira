import type { DetectedObservation, EvidenceLevel, PlanModel } from '@sinaleira/engine'
import { syncClock } from './clock.ts'
import { read, remove, write } from './storage.ts'

export interface Intersection { id: string; name: string | null; lat: number; lon: number; level: EvidenceLevel }
export interface Approach { sector: number; level: EvidenceLevel; confidence: 'high' | 'medium' | null; reasons: string[]; model: PlanModel | null; n: number; days: number }
export interface Detail extends Omit<Intersection, 'level'> {
  slot: string
  validFor: number
  needed: { observations: number; days: number }
  approaches: Approach[]
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = read('device')
  const sent = performance.now()
  const r = await fetch(path, { ...init, headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, signal: AbortSignal.timeout(12_000) })
  if (r.status === 401) remove('device')
  if (!r.ok) throw new Error(String(r.status))
  const body = (await r.json()) as T & { time?: number }
  if (typeof body.time === 'number') syncClock(body.time, performance.now() - sent)
  return body
}

export type Box = [number, number, number, number]

export const getIntersections = (b: Box) => call<{ intersections: Intersection[] }>(`/v1/intersections?bbox=${b.map((n) => n.toFixed(5)).join(',')}`).then((r) => r.intersections)

const details = new Map<string, { until: number; value: Promise<Detail> }>()
/** Um pedido por cruzamento e faixa horária: a contagem regressiva roda no aparelho. */
export function getDetail(id: string): Promise<Detail> {
  const hit = details.get(id)
  if (hit && hit.until > performance.now()) return hit.value
  const entry = { until: performance.now() + 60_000, value: call<Detail>(`/v1/intersections/${encodeURIComponent(id)}`) }
  details.set(id, entry)
  entry.value.then(
    (d) => (entry.until = performance.now() + Math.min(d.validFor, 900) * 1000),
    () => details.delete(id),
  )
  return entry.value
}
export const forgetDetail = (id: string) => details.delete(id)

const QUEUE = 'queue'
const queued = (): DetectedObservation[] => {
  try {
    return JSON.parse(read(QUEUE) ?? '[]') as DetectedObservation[]
  } catch {
    return []
  }
}
export function queueObservation(o: DetectedObservation): void {
  write(QUEUE, JSON.stringify([...queued(), o].slice(-200)))
}
let sending = false
/** Envia em lote. Sem internet, guarda no aparelho e tenta depois. */
export async function sendQueue(): Promise<void> {
  if (sending) return
  sending = true
  try {
    let batch = queued().slice(0, 50)
    while (batch.length) {
      if (!read('device')) write('device', (await call<{ token: string }>('/v1/devices', { method: 'POST' })).token)
      await call('/v1/observations', { method: 'POST', body: JSON.stringify({ observations: batch }) })
      write(QUEUE, JSON.stringify(queued().slice(batch.length)))
      batch = queued().slice(0, 50)
    }
  } catch {
    // Fica na fila para a próxima tentativa.
  } finally {
    sending = false
  }
}

export function openLive(b: Box, onApproach: (id: string) => void): () => void {
  let ws: WebSocket | null = null
  let retry: ReturnType<typeof setTimeout>
  let wait = 2000
  let closed = false
  const open = () => {
    ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/v1/live?bbox=${b.map((n) => n.toFixed(5)).join(',')}`)
    ws.onopen = () => (wait = 2000)
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data)) as { type: string; id: string }
      if (m.type === 'approach') onApproach(m.id)
    }
    ws.onclose = () => {
      if (closed) return
      retry = setTimeout(open, wait)
      wait = Math.min(60_000, wait * 2)
    }
  }
  open()
  return () => {
    closed = true
    clearTimeout(retry)
    ws?.close()
  }
}
