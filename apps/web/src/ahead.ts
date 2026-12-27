import { angleDiff, bearing, offsetMeters, type LngLat, type Located } from '@sinaleira/engine'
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

export const away = (a: LngLat, b: LngLat) => Math.hypot(...Object.values(offsetMeters({ lon: a[0], lat: a[1] }, { lon: b[0], lat: b[1] })))
