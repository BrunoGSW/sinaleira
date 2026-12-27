import { bearing, distance, headingAt, legAt, pointAt, project, type Fix, type LngLat, type Route } from '../src/index.ts'
import { rng } from './simulate.ts'

export interface Truth { t: number; s: number; at: LngLat; speed: number; heading: number }
export interface Noise {
  /** Erro típico em metros. Ele muda devagar, como em rua com prédio. */
  sigma: number
  /** Chance por leitura de um salto por reflexo. */
  jump?: number
  /** Trechos sem sinal, em metros da rota. */
  gaps?: [number, number][]
}

/** Dirige uma rota com paradas nas sinaleiras e devolve a verdade a cada décimo de segundo. */
export function driveRoute(r: Route, seed: number): Truth[] {
  const u = rng(seed)
  const stops = r.signals.filter(() => u.u() < 0.4).map((x) => ({ s: x.s - 11, wait: 5 + u.u() * 35 }))
  const out: Truth[] = []
  let [s, v, t] = [0, 0, 1000]
  while (s < r.length - 3 && t < 20_000) {
    let want = legAt(r, s).speed * 0.85
    for (const x of r.steps) if (x.s > s - 5 && x.s < s + 80) want = Math.min(want, Math.sqrt(36 + 2 * 1.8 * Math.max(0, x.s - s)))
    const stop = stops.find((x) => x.s > s - 2 && x.wait > 0)
    if (stop) want = Math.min(want, Math.sqrt(2 * 2 * Math.max(0, stop.s - s)))
    if (stop && stop.s - s < 0.8) {
      stop.wait -= 0.1
      want = 0
    }
    v = Math.max(0, v + Math.min(0.18, Math.max(-0.35, want - v)))
    s += v * 0.1
    t += 0.1
    out.push({ t, s, at: pointAt(r, s), speed: v, heading: headingAt(r, s, 6) })
  }
  return out
}

/** O que um celular entrega: posição com erro que muda devagar, velocidade boa, rumo ruim em baixa velocidade. */
export function readGps(truth: Truth[], seed: number, n: Noise): Fix[] {
  const u = rng(seed + 991)
  const keep = Math.exp(-1 / 25)
  const push = n.sigma * Math.sqrt(1 - keep * keep)
  let [x, y] = [u.normal() * n.sigma, u.normal() * n.sigma]
  const out: Fix[] = []
  for (let i = 0; i < truth.length; i += 10) {
    const q = truth[i]!
    x = x * keep + u.normal() * push
    y = y * keep + u.normal() * push
    if (n.gaps?.some(([a, b]) => q.s > a && q.s < b)) continue
    const far = u.u() < (n.jump ?? 0) ? 60 + u.u() * 60 : 0
    const p = project(project({ lon: q.at[0], lat: q.at[1] }, 90, x + u.normal() * 1.2 + far), 0, y + u.normal() * 1.2)
    const speed = Math.max(0, q.speed + u.normal() * 0.35)
    // O horário da leitura é o da medida; ela chega ao app um pouco depois.
    out.push({ t: q.t, lat: p.lat, lon: p.lon, speed, heading: speed > 0.8 ? (q.heading + u.normal() * (2 + 14 / speed) + 360) % 360 : null, accuracy: Math.max(4, n.sigma * (0.9 + u.u() * 0.5)) })
  }
  return out
}

export { bearing, distance }
