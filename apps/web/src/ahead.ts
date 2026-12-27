import { angleDiff, bearing, offsetMeters, type LngLat, type Located } from '@sinaleira/engine'
import type { Alert } from './area.ts'
import type { AlertAhead } from './trip.ts'
import type { Sig } from './world.ts'

const RAD = Math.PI / 180

/** Metros à frente e para o lado, olhando no rumo do carro. */
function relative(l: Located, at: { lat: number; lon: number }) {
  const h = (l.heading ?? 0) * RAD
  const v = offsetMeters({ lon: l.point[0], lat: l.point[1] }, at)
  return { along: v.x * Math.sin(h) + v.y * Math.cos(h), side: Math.abs(v.x * Math.cos(h) - v.y * Math.sin(h)) }
}

/** Sem rota: a próxima sinaleira na direção em que o carro anda. */
export function signalAhead(l: Located, signals: Sig[]): { sig: Sig; meters: number } | null {
  if (l.heading === null) return null
  let best: { sig: Sig; meters: number } | null = null
  for (const s of signals) {
    if (Math.abs(s.lat - l.point[1]) > 0.005 || Math.abs(s.lon - l.point[0]) > 0.006) continue
    const { along, side } = relative(l, s)
    if (along < 5 || along > 400 || side > 12 + along * 0.08) continue
    if (Math.abs(angleDiff(l.heading, bearing({ lon: l.point[0], lat: l.point[1] }, s))) > 35) continue
    if (!best || along < best.meters) best = { sig: s, meters: along }
  }
  return best
}

export function alertAhead(l: Located, alerts: Alert[]): AlertAhead | null {
  if (l.heading === null || l.speed < 3) return null
  let best: AlertAhead | null = null
  for (const a of alerts) {
    if (Math.abs(a.at[1] - l.point[1]) > 0.004 || Math.abs(a.at[0] - l.point[0]) > 0.0045) continue
    const { along, side } = relative(l, { lon: a.at[0], lat: a.at[1] })
    if (along < 0 || along > (a.kind === 'radar' ? 400 : 80) || side > (a.kind === 'radar' ? 12 : 5) + along * 0.05) continue
    if (!best || along < best.meters) best = { id: a.id, kind: a.kind, limit: a.limit, meters: along }
  }
  return best
}

export const away = (a: LngLat, b: LngLat) => Math.hypot(...Object.values(offsetMeters({ lon: a[0], lat: a[1] }, { lon: b[0], lat: b[1] })))
