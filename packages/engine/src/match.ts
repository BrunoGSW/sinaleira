import { angleDiff, bearing, distance, project } from './geo.ts'
import { edgesNear, projectOn, type Graph, type LngLat } from './route.ts'
import type { Fix } from './types.ts'

/** Onde o carro está, já encaixado na rua quando há certeza. */
export interface Located {
  t: number
  point: LngLat
  /** Posição do GPS filtrada, sem encaixe. É a que vale parado ou fora da rua. */
  raw: LngLat
  heading: number | null
  speed: number
  accuracy: number
  /** Trecho da malha, ou `null` fora de rua conhecida. */
  edge: number | null
  along: number
  street: string
  /** km/h, 0 quando não se sabe. */
  limit: number
  /** Sem leitura nova há alguns segundos: seguindo pela rua, como em um túnel. */
  lost: boolean
}

interface Guess { edge: number; along: number; cost: number; spread: number; off: number }

/** Acima disso a leitura é de Wi-Fi ou antena: não dá para dizer a rua. */
const COARSE = 65
const KEEP = 10
const COAST = 30
/** Em túnel de rodovia o GPS some por mais de um minuto: ali segue até sair do outro lado. */
const TUNNEL = 150

/**
 * Encaixa o GPS na malha de ruas. Guarda várias hipóteses de rua ao mesmo tempo e pesa, a cada leitura,
 * a distância até a rua, o rumo, a mão de direção e se dava para ter chegado ali andando.
 */
export class Tracker {
  private readonly g: Graph
  private guesses: Guess[] = []
  private last: Fix | null = null
  private raw: { lat: number; lon: number; spread: number } | null = null
  private route: Set<number> | null = null
  private next = new Map<number, number>()
  private odd = 0
  private heading: number | null = null
  /** Metros andados desde o último rumo bom. */
  private since = 0

  constructor(g: Graph) {
    this.g = g
  }

  /** Trechos da rota ativa: em dúvida, a rota pesa a favor. */
  setRoute(edges: number[] | null) {
    this.route = edges && new Set(edges)
    this.next = new Map((edges ?? []).slice(0, -1).map((e, i) => [e, edges![i + 1]!]))
  }

  reset() {
    this.guesses = []
    this.last = this.raw = this.heading = null
    this.odd = 0
  }

  /** Devolve `false` quando a leitura foi descartada por ser impossível. */
  push(f: Fix): boolean {
    const old = this.last
    const dt = old ? f.t - old.t : 0
    if (old && dt <= 0) return false
    if (old && dt < 10) {
      const reach = (Math.max(old.speed, f.speed) + 12) * dt + 2.5 * (f.accuracy + old.accuracy) + 15
      // Salto que nenhum carro daria: reflexo em prédio. Três seguidos é mudança de verdade.
      if (distance(old, f) > reach && ++this.odd < 3) return false
      if (this.odd >= 3) this.guesses = []
    } else if (dt >= 60) this.guesses = []
    this.odd = 0
    this.last = f
    if (f.speed > 1.5 && f.heading !== null) {
      this.heading = f.heading
      this.since = 0
    } else this.since += f.speed * dt
    this.smooth(f, dt)
    this.match(f, old, dt)
    return true
  }

  /** Filtro simples para a posição livre: leituras repetidas de quem está parado vão ficando mais certas. */
  private smooth(f: Fix, dt: number) {
    const noise = Math.max(3, f.accuracy) ** 2
    if (!this.raw || dt > 30) {
      this.raw = { lat: f.lat, lon: f.lon, spread: noise }
      return
    }
    const moved = f.speed > 0.7 && f.heading !== null ? project(this.raw, f.heading, f.speed * dt) : this.raw
    const spread = this.raw.spread + (f.speed > 0.7 ? 3 + f.speed * dt * 0.6 : 0.15) * dt
    const k = spread / (spread + noise)
    this.raw = { lat: moved.lat + (f.lat - moved.lat) * k, lon: moved.lon + (f.lon - moved.lon) * k, spread: spread * (1 - k) }
  }

  private match(f: Fix, old: Fix | null, dt: number) {
    if (f.accuracy > COARSE) {
      this.guesses = []
      return
    }
    const g = this.g
    const at: LngLat = [f.lon, f.lat]
    const reach = Math.min(75, Math.max(24, f.accuracy * 2.2))
    const sigma = Math.min(25, Math.max(4.5, f.accuracy * 0.7))
    const before = this.guesses
    const expected = old ? ((old.speed + f.speed) / 2) * dt : 0
    // Parado, o erro do GPS se repete: ler dez vezes o mesmo desvio não é dez provas de que mudou de rua.
    if (before.length && f.speed < 0.7 && expected < 1.2) return
    // Devagar, o rumo do GPS não presta: vale o último bom, se ainda não andou uma esquina.
    const heading = f.speed > 1.5 && f.heading !== null ? f.heading : this.since < 12 ? this.heading : null
    const loose = f.speed > 6 ? 18 : f.speed > 2.5 ? 28 : 42
    const paths = before.map((h) => ({ h, to: this.ahead(h, expected + reach + 25) }))
    const floor = Math.min(...before.map((h) => h.cost), Infinity)
    const beta = Math.max(4, f.accuracy * 0.35 + expected * 0.2)
    const fresh = before.length ? Math.min(1, Math.max(0.15, expected / 8)) : 1
    const found: Guess[] = []
    for (const i of edgesNear(g, at, reach)) {
      const e = g.edges[i]!
      const p = projectOn(e.coords, at)
      if (p.off > reach) continue
      let own = 0.5 * (p.off / sigma) ** 2 * fresh
      if (heading !== null) {
        const a = e.coords[p.i - 1]!
        const b = e.coords[p.i]!
        const turn = Math.abs(angleDiff(bearing({ lon: a[0], lat: a[1] }, { lon: b[0], lat: b[1] }), heading))
        own += Math.min(13, 0.5 * (turn / loose) ** 2) * Math.max(fresh, 0.4)
      }
      if (g.roads[e.road]!.cls < 2) own += 1.4 * fresh
      if (this.route?.has(i)) own -= 1.5 * fresh
      const noise = (Math.max(3.5, f.accuracy) * 0.9) ** 2
      let best: Guess = { edge: i, along: p.along, cost: own + (before.length ? floor + 14 : 0), spread: noise, off: p.off }
      for (const { h, to } of paths) {
        let gap: number
        let extra = 0
        if (h.edge === i) gap = p.along - h.along
        else {
          const s = to.get(i)
          if (s === undefined) continue
          gap = s.d + p.along
          extra = s.cost
        }
        const slip = gap - expected
        const cost = h.cost + own + Math.abs(slip) / beta + extra
        if (cost >= best.cost) continue
        const spread = h.spread + (f.speed < 0.7 ? 0.02 : 0.25 + (0.35 * dt) ** 2)
        const k = spread / (spread + noise)
        best = { edge: i, along: Math.min(e.length, Math.max(0, p.along - (1 - k) * slip)), cost, spread: spread * (1 - k), off: p.off }
      }
      found.push(best)
    }
    found.sort((a, b) => a.cost - b.cost)
    const low = found[0]?.cost ?? 0
    this.guesses = found.filter((x) => x.cost - low < 18).slice(0, KEEP).map((x) => ({ ...x, cost: x.cost - low }))
  }

  /** Trechos alcançáveis a partir de uma hipótese, com a distância até o começo de cada um. */
  private ahead(h: Guess, reach: number): Map<number, { d: number; cost: number }> {
    const g = this.g
    const out = new Map<number, { d: number; cost: number }>()
    const queue: { e: number; d: number; cost: number }[] = [{ e: h.edge, d: g.edges[h.edge]!.length - h.along, cost: 0 }]
    // Retorno no meio da quadra: possível, mas raro.
    const here = g.edges[h.edge]!
    if (!g.roads[here.road]!.oneway) for (const i of g.out[here.to] ?? []) if (g.edges[i]!.to === here.from && g.edges[i]!.road === here.road) out.set(i, { d: h.along - here.length, cost: 6 })
    for (let q = 0; q < queue.length && q < 80; q++) {
      const { e, d, cost } = queue[q]!
      if (d > reach) continue
      const from = g.edges[e]!
      for (const i of g.out[from.to] ?? []) {
        const to = g.edges[i]!
        const back = to.to === from.from && to.road === from.road
        const c = cost + (back ? 6 : 0) + (g.banned.has(`${from.road}>${to.road}`) ? 3 : 0)
        const seen = out.get(i)
        if (seen && seen.d + seen.cost <= d + c) continue
        out.set(i, { d, cost: c })
        queue.push({ e: i, d: d + to.length, cost: c })
      }
    }
    return out
  }

  /** Posição em um instante qualquer: completa o atraso do GPS e atravessa túnel andando pela rua. */
  at(t: number): Located | null {
    const f = this.last
    if (!f || !this.raw) return null
    const late = Math.max(0, t - f.t)
    const best = this.guesses[0]
    const lost = late > 4
    if (!best) {
      const run = f.speed > 0.7 && this.heading !== null ? f.speed * Math.min(1.5, late) : 0
      const p = run ? project(this.raw, this.heading!, run) : this.raw
      return { t, point: [p.lon, p.lat], raw: [p.lon, p.lat], heading: this.heading, speed: lost ? 0 : f.speed, accuracy: f.accuracy, edge: null, along: 0, street: '', limit: 0, lost }
    }
    const coast = this.coast(best, f.speed, late)
    const run = f.speed < 0.7 ? 0 : f.speed * (f.speed > 4 ? Math.min(coast, late) : Math.min(1.5, late))
    const w = this.walk(best.edge, best.along, run)
    const e = this.g.edges[w.edge]!
    const r = this.g.roads[e.road]!
    const p = pointOn(e.coords, w.along)
    return { t, point: p.at, raw: [this.raw.lon, this.raw.lat], heading: p.heading, speed: late > coast ? 0 : f.speed, accuracy: f.accuracy, edge: w.edge, along: w.along, street: r.name, limit: r.speed, lost }
  }

  /** Por quantos segundos dá para seguir sem GPS. */
  private coast(from: Guess, speed: number, late: number): number {
    let t = COAST
    if (speed <= 4) return t
    for (; t < Math.min(TUNNEL, late); t += 3) if (!this.g.roads[this.g.edges[this.walk(from.edge, from.along, speed * t).edge]!.road]!.tunnel) break
    return t
  }

  /** Segue a rota; sem rota, segue em frente. Numa bifurcação sem resposta, espera. */
  private walk(edge: number, along: number, run: number): { edge: number; along: number } {
    const g = this.g
    let e = edge
    let s = along + run
    for (let n = 0; n < 40; n++) {
      const here = g.edges[e]!
      if (s <= here.length) break
      let to = this.next.get(e)
      if (to === undefined) {
        const options = (g.out[here.to] ?? []).map((i) => ({ i, turn: Math.abs(angleDiff(here.end, g.edges[i]!.start)), same: g.roads[g.edges[i]!.road]!.name === g.roads[here.road]!.name })).filter((o) => o.turn < 50 && g.roads[g.edges[o.i]!.road]!.cls >= 2)
        options.sort((a, b) => Number(b.same) - Number(a.same) || a.turn - b.turn)
        to = options[0]?.i
      }
      if (to === undefined) return { edge: e, along: here.length }
      s -= here.length
      e = to
    }
    return { edge: e, along: Math.min(s, g.edges[e]!.length) }
  }
}

function pointOn(c: LngLat[], along: number): { at: LngLat; heading: number } {
  let run = 0
  for (let i = 1; i < c.length; i++) {
    const [a, b] = [{ lon: c[i - 1]![0], lat: c[i - 1]![1] }, { lon: c[i]![0], lat: c[i]![1] }]
    const d = distance(a, b)
    if (run + d >= along || i === c.length - 1) {
      const f = d ? Math.min(1, Math.max(0, (along - run) / d)) : 0
      return { at: [a.lon + (b.lon - a.lon) * f, a.lat + (b.lat - a.lat) * f], heading: bearing(a, b) }
    }
    run += d
  }
  return { at: c[0]!, heading: 0 }
}
