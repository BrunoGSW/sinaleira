import { alongPath, angleDiff, bearing, headingAt, offsetMeters, pointAt, type LngLat, type Located, type Route } from '@sinaleira/engine'
import type { Alert, Highway, Kind, Vehicle } from './area.ts'

/** Um ponto do caminho, em metros desde a saída. */
export interface Stop { s: number; spot: Alert }
/** Até quantos metros do eixo ainda é "na estrada". Radar da cidade fica no poste certo; o da ANTT, não. */
const REACH: Record<Kind, number> = { radar: 16, lombada: 5, pedagio: 90, prf: 120, base: 160, posto: 140, eletro: 140, tunel: 30, ponte: 30, atencao: 80, divisa: 80 }
/** Com quantos metros avisar enquanto dirige. Sem número, não interrompe. */
const WARN: Partial<Record<Kind, number>> = { radar: 450, lombada: 90, pedagio: 2000, prf: 1200, tunel: 1000, atencao: 2500 }
/** O radar aparece com uns 25 s de folga também a 110 km/h. */
export const warnAt = (a: Pick<Alert, 'kind'>, speed: number) => (a.kind === 'radar' ? Math.max(WARN.radar!, speed * 25) : (WARN[a.kind] ?? 0))
const SERVICE = new Set<Kind>(['posto', 'eletro'])

/** O que o caminho encontra, na ordem. Fica de fora o que é do outro sentido ou está do outro lado do canteiro. */
export function stopsOn(r: Pick<Route, 'coords' | 'cum'>, list: Alert[]): Stop[] {
  const find = alongPath(r.coords, r.cum)
  const found = list.flatMap((spot): Stop[] => {
    const p = find(spot.at, spot.far && spot.kind === 'radar' ? 45 : REACH[spot.kind])
    if (!p) return []
    const h = headingAt(r, p.along, 40)
    if (spot.heading !== undefined && Math.abs(angleDiff(h, spot.heading)) > 75) return []
    if (SERVICE.has(spot.kind) && sideOf(pointAt(r, p.along), h, spot.at) < 0) return []
    return [{ s: p.along, spot }]
  }).sort((a, b) => a.s - b.s)
  return found.filter((a, i) => !found.slice(Math.max(0, i - 12), i).some((b) => b.spot.kind === a.spot.kind && a.s - b.s < 60))
}

/** Metros para a direita de quem anda no rumo `h`. À esquerda é negativo. */
function sideOf(from: LngLat, h: number, to: LngLat): number {
  const v = offsetMeters({ lon: from[0], lat: from[1] }, { lon: to[0], lat: to[1] })
  const a = (h * Math.PI) / 180
  return v.x * Math.cos(a) - v.y * Math.sin(a)
}

/** Placa de saída desta manobra, se houver uma no lugar e no rumo certos. */
export function signAt(r: Pick<Route, 'coords' | 'cum'>, s: number, exits: Highway['exits']) {
  const p = pointAt(r, s)
  const h = headingAt(r, Math.max(0, s - 20), 30)
  let best: { off: number; sign: Highway['exits'][number] } | null = null
  for (const sign of exits) {
    const v = offsetMeters({ lon: p[0], lat: p[1] }, { lon: sign.at[0], lat: sign.at[1] })
    const off = Math.hypot(v.x, v.y)
    if (off < 260 && off < (best?.off ?? Infinity) && Math.abs(angleDiff(h, sign.heading)) < 50) best = { off, sign }
  }
  return best?.sign ?? null
}

const MAIN = new Set<Kind>(['pedagio', 'prf', 'base', 'tunel', 'ponte', 'atencao', 'divisa', 'eletro'])
export type Filter = 'principais' | 'pedagio' | 'posto' | 'radar'
export const pick = <T extends Stop>(stops: T[], f: Filter) => stops.filter((x) => (f === 'principais' ? MAIN.has(x.spot.kind) : x.spot.kind === f))
/** Só o que a estrada tem: radar e lombada da cidade ficam no mapa. */
export const roadOnly = (stops: Stop[]) => stops.filter((x) => x.spot.far)

export function tollsOf(stops: Stop[], v: Vehicle) {
  const list = stops.filter((x) => x.spot.toll)
  return { count: list.length, total: list.reduce((n, x) => n + Math.round(x.spot.toll!.price[v] * 100), 0) / 100, list }
}

/** Sem rota: o que está à frente, na direção em que o carro anda. */
export function spotAhead(l: Located, alerts: Alert[]): { spot: Alert; meters: number } | null {
  if (l.heading === null || l.speed < 3) return null
  const h = (l.heading * Math.PI) / 180
  let best: { spot: Alert; meters: number } | null = null
  for (const a of alerts) {
    if (Math.abs(a.at[1] - l.point[1]) > 0.02 || Math.abs(a.at[0] - l.point[0]) > 0.023) continue
    if (a.heading !== undefined && Math.abs(angleDiff(l.heading, a.heading)) > 60) continue
    const v = offsetMeters({ lon: l.point[0], lat: l.point[1] }, { lon: a.at[0], lat: a.at[1] })
    const along = v.x * Math.sin(h) + v.y * Math.cos(h)
    const side = Math.abs(v.x * Math.cos(h) - v.y * Math.sin(h))
    // Em linha reta não dá para prometer tanto quanto numa rota.
    const far = Math.min(1200, warnAt(a, l.speed) * 0.9)
    const wide = a.kind === 'lombada' ? 5 : a.kind === 'radar' ? (a.far ? 30 : 12) : 40
    if (along < 0 || along > far || side > wide + along * 0.05) continue
    if (Math.abs(angleDiff(l.heading, bearing({ lon: l.point[0], lat: l.point[1] }, { lon: a.at[0], lat: a.at[1] }))) > 40 && along > 60) continue
    if (!best || along < best.meters) best = { spot: a, meters: along }
  }
  return best
}

export const money = (n: number) => `R$ ${n.toFixed(2).replace('.', ',')}`
/** "6,90" vira "6 reais e 90 centavos", para a voz. */
export function spokenMoney(n: number): string {
  const [r, c] = n.toFixed(2).split('.') as [string, string]
  return `${r} ${r === '1' ? 'real' : 'reais'}${c === '00' ? '' : ` e ${Number(c)} centavos`}`
}
export const dayOf = (iso: string) => iso.split('-').reverse().join('/')
