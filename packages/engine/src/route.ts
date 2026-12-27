import { angleDiff, bearing, distance, offsetMeters } from './geo.ts'
import { expectedWait, predict } from './predict.ts'
import type { PlanModel, SignalPoint } from './types.ts'

export type LngLat = [number, number]

export interface Road {
  coords: LngLat[]
  name: string
  /** 1 = serviço, 5 = via expressa. */
  cls: number
  /** km/h */
  speed: number
  lanes: number
  oneway: boolean
  tunnel?: boolean
}

interface Edge {
  from: number
  to: number
  road: number
  coords: LngLat[]
  length: number
  start: number
  end: number
}

export interface Graph {
  roads: Road[]
  edges: Edge[]
  out: number[][]
  /** "origem>destino" proibido. */
  banned: Set<string>
  /** De uma via só se pode entrar nestas. */
  only: Map<number, Set<number>>
  /** Trechos por quadrícula de uns 250 m. */
  cells: Map<number, number[]>
}

const CELL = 0.0025
const cell = (lon: number, lat: number) => Math.floor((lon + 180) / CELL) * 100_000 + Math.floor((lat + 90) / CELL)

/** Trechos que podem estar a até `meters` de um ponto. */
export function edgesNear(g: Graph, p: LngLat, meters: number): number[] {
  const dy = meters / 111_000
  const dx = dy / 0.86
  const found = new Set<number>()
  for (let x = p[0] - dx; ; x = Math.min(x + CELL, p[0] + dx)) {
    for (let y = p[1] - dy; ; y = Math.min(y + CELL, p[1] + dy)) {
      for (const e of g.cells.get(cell(x, y)) ?? []) found.add(e)
      if (y >= p[1] + dy) break
    }
    if (x >= p[0] + dx) break
  }
  return [...found]
}

const at = (p: LngLat) => ({ lon: p[0], lat: p[1] })
const dist = (a: LngLat, b: LngLat) => distance(at(a), at(b))

export function buildGraph(roads: Road[], turns: [from: number, to: number, only: number][] = []): Graph {
  // Chave numérica por ponto (milionésimo de grau): bem mais rápida que texto em celular.
  const key = (p: LngLat) => Math.round(p[0] * 1e6) * 67_108_864 + (((Math.round(p[1] * 1e6) % 67_108_864) + 67_108_864) % 67_108_864)
  const use = new Map<number, number>()
  for (const r of roads) r.coords.forEach((p, i) => use.set(key(p), (use.get(key(p)) ?? 0) + (i === 0 || i === r.coords.length - 1 ? 2 : 1)))
  const ids = new Map<number, number>()
  const id = (p: LngLat) => {
    const k = key(p)
    let i = ids.get(k)
    if (i === undefined) ids.set(k, (i = ids.size))
    return i
  }
  const g: Graph = { roads, edges: [], out: [], banned: new Set(), only: new Map(), cells: new Map() }
  const add = (road: number, coords: LngLat[]) => {
    let length = 0
    for (let i = 1; i < coords.length; i++) length += dist(coords[i - 1]!, coords[i]!)
    if (length < 0.2) return
    const e: Edge = { from: id(coords[0]!), to: id(coords.at(-1)!), road, coords, length, start: headingAlong(coords, true), end: headingAlong(coords, false) }
    ;(g.out[e.from] ??= []).push(g.edges.push(e) - 1)
    g.out[e.to] ??= []
  }
  roads.forEach((r, ri) => {
    let cut = 0
    for (let i = 1; i < r.coords.length; i++) {
      if (use.get(key(r.coords[i]!))! < 2 && i < r.coords.length - 1) continue
      const part = r.coords.slice(cut, i + 1)
      add(ri, part)
      if (!r.oneway) add(ri, [...part].reverse())
      cut = i
    }
  })
  g.edges.forEach((e, i) => {
    const seen = new Set<number>()
    for (let k = 1; k < e.coords.length; k++) {
      const [a, b] = [e.coords[k - 1]!, e.coords[k]!]
      const n = Math.ceil(Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])) / (CELL / 2)) || 1
      for (let j = 0; j <= n; j++) seen.add(cell(a[0] + ((b[0] - a[0]) * j) / n, a[1] + ((b[1] - a[1]) * j) / n))
    }
    for (const c of seen) (g.cells.get(c) ?? g.cells.set(c, []).get(c)!).push(i)
  })
  for (const [from, to, only] of turns) {
    if (only) g.only.set(from, (g.only.get(from) ?? new Set()).add(to))
    else g.banned.add(`${from}>${to}`)
  }
  return g
}

/** Rumo medido em até 12 m, para não se enganar com um vértice torto na esquina. */
function headingAlong(c: LngLat[], start: boolean): number {
  const pts = start ? c : [...c].reverse()
  let run = 0
  let i = 1
  for (; i < pts.length - 1; i++) {
    run += dist(pts[i - 1]!, pts[i]!)
    if (run >= 12) break
  }
  return start ? bearing(at(pts[0]!), at(pts[i]!)) : bearing(at(pts[i]!), at(pts[0]!))
}

interface Snap { edge: number; along: number; point: LngLat; off: number }

/** Vias perto de um ponto, em grupos do mais próximo ao mais distante. Mão dupla dá dois sentidos no grupo. */
function nearby(g: Graph, p: LngLat): Snap[][] {
  const found: Snap[] = []
  for (const reach of [160, 700]) {
    for (const edge of edgesNear(g, p, reach)) {
      const e = g.edges[edge]!
      if (g.roads[e.road]!.cls < 2) continue
      const r = projectOn(e.coords, p)
      if (r.off < reach) found.push({ edge, along: r.along, point: r.point, off: r.off })
    }
    if (found.length) break
  }
  found.sort((a, b) => a.off - b.off)
  const groups: Snap[][] = []
  for (const f of found) {
    const last = groups.at(-1)
    if (last && f.off - last[0]!.off < 1 && last.length < 2) last.push(f)
    else if (groups.push([f]) > 12) break
  }
  return groups
}

export const snap = (g: Graph, p: LngLat): Snap[] => nearby(g, p)[0] ?? []

export function projectOn(c: LngLat[], p: LngLat) {
  let best = { along: 0, off: Infinity, point: c[0]!, i: 0 }
  let run = 0
  for (let i = 1; i < c.length; i++) {
    const v = offsetMeters(at(c[i - 1]!), at(c[i]!))
    const w = offsetMeters(at(c[i - 1]!), at(p))
    const len = Math.hypot(v.x, v.y)
    const f = len ? Math.min(1, Math.max(0, (v.x * w.x + v.y * w.y) / (len * len))) : 0
    const off = Math.hypot(w.x - v.x * f, w.y - v.y * f)
    if (off < best.off) best = { along: run + len * f, off, i, point: [c[i - 1]![0] + (c[i]![0] - c[i - 1]![0]) * f, c[i - 1]![1] + (c[i]![1] - c[i - 1]![1]) * f] }
    run += len
  }
  return best
}

/** Acha onde pontos ficam ao longo de um caminho comprido sem percorrer ele inteiro a cada pergunta. */
export function alongPath(coords: LngLat[], cum: number[]): (p: LngLat, reach: number) => { along: number; off: number } | null {
  const SIZE = 40
  const boxes: { i: number; b: [number, number, number, number] }[] = []
  for (let i = 0; i < coords.length - 1; i += SIZE) {
    const b: [number, number, number, number] = [180, 90, -180, -90]
    for (let k = i; k <= Math.min(coords.length - 1, i + SIZE); k++) {
      const [x, y] = coords[k]!
      b[0] = Math.min(b[0], x)
      b[1] = Math.min(b[1], y)
      b[2] = Math.max(b[2], x)
      b[3] = Math.max(b[3], y)
    }
    boxes.push({ i, b })
  }
  return (p, reach) => {
    const dy = reach / 111_000
    const dx = dy / 0.86
    let best: { along: number; off: number } | null = null
    for (const { i, b } of boxes) {
      if (p[0] < b[0] - dx || p[0] > b[2] + dx || p[1] < b[1] - dy || p[1] > b[3] + dy) continue
      const r = projectOn(coords.slice(i, i + SIZE + 1), p)
      if (r.off <= reach && (!best || r.off < best.off)) best = { along: cum[i]! + r.along, off: r.off }
    }
    return best
  }
}

export type Turn4 = 'left' | 'right' | 'slight-left' | 'slight-right' | 'arrive'
export interface Step { s: number; turn: Turn4; street: string }
export interface RouteSignal { id: string; s: number; heading: number }
export interface Route {
  coords: LngLat[]
  cum: number[]
  length: number
  /** Trechos: início em metros, velocidade em m/s, nome. */
  legs: { s: number; speed: number; street: string; lanes: number }[]
  steps: Step[]
  signals: RouteSignal[]
  /** Trechos da malha, na ordem. */
  edges: number[]
}

/** Quanto do limite se anda de fato entre um cruzamento e outro. */
export const CRUISE = 0.82
/** Em rodovia se anda mais perto do limite. Com 0,92, Porto Alegre a Jurerê dá 5 h 17; o Valhalla estima 4 h 53. */
export const pace = (speed: number) => speed * (speed > 22 ? 0.92 : CRUISE)
/** Perda média em sinaleira sem previsão: metade das vezes fechada, com uns 20 s de espera. */
export const BLIND = 10
const TURN_COST = { left: 7, right: 3 }

/** Velocidade otimista usada para mirar no destino, em m/s. Na estrada, o máximo que se anda a 110 km/h. */
const AIM = 70 / 3.6
const AIM_FAR = pace(110 / 3.6)
const FAR = 40_000

function search(g: Graph, from: Snap[], to: Snap[], cost: (e: number) => number): number[] | null {
  const goal = to[0]!.point
  const kx = Math.cos((goal[1] * Math.PI) / 180) * 111_320
  const aim = dist(from[0]!.point, goal) > FAR ? AIM_FAR : AIM
  const left = (e: number) => {
    const p = g.edges[e]!.coords.at(-1)!
    return Math.hypot((p[0] - goal[0]) * kx, (p[1] - goal[1]) * 111_320) / aim
  }
  const best = new Float64Array(g.edges.length).fill(Infinity)
  const prev = new Int32Array(g.edges.length).fill(-1)
  const heap: [number, number][] = []
  const push = (c: number, e: number) => {
    let i = heap.push([c, e]) - 1
    while (i > 0) {
      const p = (i - 1) >> 1
      if (heap[p]![0] <= c) break
      ;[heap[i], heap[p]] = [heap[p]!, heap[i]!]
      i = p
    }
  }
  const pop = () => {
    const first = heap[0]!
    const last = heap.pop()!
    if (heap.length) {
      heap[0] = last
      let i = 0
      for (;;) {
        let m = i
        for (const k of [2 * i + 1, 2 * i + 2]) if (k < heap.length && heap[k]![0] < heap[m]![0]) m = k
        if (m === i) break
        ;[heap[i], heap[m]] = [heap[m]!, heap[i]!]
        i = m
      }
    }
    return first
  }
  const goals = new Map(to.map((t) => [t.edge, t.along]))
  for (const f of from) {
    const e = g.edges[f.edge]!
    const direct = goals.get(f.edge)
    if (direct !== undefined && direct > f.along) return [f.edge]
    best[f.edge] = cost(f.edge) * (1 - f.along / e.length)
    push(best[f.edge]! + left(f.edge), f.edge)
  }
  const done = new Uint8Array(g.edges.length)
  let first = true
  while (heap.length) {
    const [, ei] = pop()
    if (done[ei]) continue
    done[ei] = 1
    const c = best[ei]!
    if (goals.has(ei) && !(first && from.some((f) => f.edge === ei))) {
      const path = [ei]
      for (let p = prev[ei]!; p >= 0; p = prev[p]!) path.push(p)
      return path.reverse()
    }
    first = false
    const e = g.edges[ei]!
    const only = g.only.get(e.road)
    for (const ni of g.out[e.to] ?? []) {
      const n = g.edges[ni]!
      if (n.road !== e.road) {
        if (g.banned.has(`${e.road}>${n.road}`)) continue
        // Vale só na esquina onde a via obrigatória continua, e voltar pela mesma pista não conta.
        if (only && !only.has(n.road) && (g.out[e.to] ?? []).some((x) => only.has(g.edges[x]!.road) && g.edges[x]!.to !== e.from)) continue
      }
      const d = angleDiff(e.end, n.start)
      if (Math.abs(d) > 150) continue
      const next = c + cost(ni) + (d < -45 ? TURN_COST.left : d > 45 ? TURN_COST.right : 0)
      if (next < best[ni]!) {
        best[ni] = next
        prev[ni] = ei
        push(next + left(ni), ni)
      }
    }
  }
  return null
}

const nodesOf = new WeakMap<SignalPoint[], { g: Graph; at: Uint8Array }>()
/** Esquinas com sinaleira. Guardado enquanto a lista de sinaleiras for a mesma. */
function signalNodes(g: Graph, signals: SignalPoint[]): Uint8Array {
  const old = nodesOf.get(signals)
  if (old?.g === g) return old.at
  const at = new Uint8Array(g.out.length)
  for (const s of signals)
    for (const i of edgesNear(g, [s.lon, s.lat], 20)) {
      const e = g.edges[i]!
      if (dist(e.coords.at(-1)!, [s.lon, s.lat]) < (s.exact ? 1 : 20)) at[e.to] = 1
    }
  nodesOf.set(signals, { g, at })
  return at
}

/** `start` é o trecho onde o carro já está: a rota sai no sentido em que ele anda. */
export function findRoutes(g: Graph, from: LngLat, to: LngLat, signals: SignalPoint[], max = 3, start?: { edge: number; along: number }): Route[] {
  // A rua mais próxima pode não ter saída nesta área: tenta as seguintes.
  const starts = start ? [[{ ...start, point: from, off: 0 }], ...nearby(g, from)] : nearby(g, from)
  const ends = nearby(g, to)
  const pairs = starts.flatMap((a, i) => ends.map((b, j) => ({ a, b, rank: i + j }))).sort((x, y) => x.rank - y.rank).slice(0, 40)
  const stops = signalNodes(g, signals)
  const used = new Map<number, number>()
  const cost = (i: number) => {
    const e = g.edges[i]!
    const r = g.roads[e.road]!
    return (e.length / pace(r.speed / 3.6) + (stops[e.to] ? BLIND : 0)) * (used.get(i) ?? 1)
  }
  let path: number[] | null = null
  let pick = pairs[0]
  for (const p of pairs) {
    path = search(g, p.a, p.b, cost)
    pick = p
    if (path) break
  }
  if (!path || !pick) return []
  const { a, b } = pick
  const found: { edges: number[]; route: Route }[] = []
  for (let k = 0; k < max * 2 && found.length < max; k++) {
    if (k > 0) path = search(g, a, b, cost)
    if (!path) break
    const now = path
    for (const e of path) used.set(e, (used.get(e) ?? 1) * 1.7)
    const len = (es: number[]) => es.reduce((s, e) => s + g.edges[e]!.length, 0)
    const fresh = found.every((f) => len(now.filter((e) => f.edges.includes(e))) / len(now) < 0.7)
    if (!fresh) continue
    const route = assemble(g, now, a.find((s) => s.edge === now[0])!, b.find((s) => s.edge === now.at(-1))!, signals)
    if (found.length && route.length > found[0]!.route.length * 1.8) continue
    found.push({ edges: now, route })
    // Em viagem longa a segunda opção seria só a marginal da mesma rodovia.
    if (route.length > FAR) break
  }
  return found.map((f) => f.route)
}

/** Alça de acesso não tem nome na placa: vale o da via a que ela leva. */
function nameAhead(g: Graph, path: number[], k: number): string {
  let run = 0
  for (let i = k; i < path.length && run < 1500; i++) {
    const e = g.edges[path[i]!]!
    if (g.roads[e.road]!.name) return g.roads[e.road]!.name
    run += e.length
  }
  return ''
}

/** Saída suave de via rápida: sem ângulo de curva, mas quem segue reto erra o caminho. */
function forkAt(g: Graph, from: number, to: number): 'slight-left' | 'slight-right' | null {
  const a = g.edges[from]!
  const b = g.edges[to]!
  const [old, now] = [g.roads[a.road]!, g.roads[b.road]!]
  if (old.cls < 4 && old.name) return null
  const others = (g.out[a.to] ?? []).filter((i) => i !== to && g.edges[i]!.to !== a.from && Math.abs(angleDiff(a.end, g.edges[i]!.start)) < 40).map((i) => g.edges[i]!)
  if (!others.length) return null
  const keeps = (e: Edge) => old.name !== '' && g.roads[e.road]!.name === old.name
  // Quem continua na mesma via e só vê uma saída ao lado não precisa de aviso.
  if (keeps(b) || (now.name && !old.name && others.every((o) => g.roads[o.road]!.cls < now.cls))) return null
  const side = angleDiff(others[0]!.start, b.start)
  return Math.abs(side) < 1 ? null : side < 0 ? 'slight-left' : 'slight-right'
}

function assemble(g: Graph, path: number[], a: Snap, b: Snap, signals: SignalPoint[]): Route {
  const coords: LngLat[] = [a.point]
  const cum = [0]
  const legs: Route['legs'] = []
  const steps: Step[] = []
  const push = (p: LngLat) => {
    const d = dist(coords.at(-1)!, p)
    if (d < 0.05) return
    cum.push(cum.at(-1)! + d)
    coords.push(p)
  }
  path.forEach((ei, k) => {
    const e = g.edges[ei]!
    const r = g.roads[e.road]!
    const s = cum.at(-1)!
    if (k > 0) {
      const before = g.edges[path[k - 1]!]!
      const d = angleDiff(before.end, e.start)
      const same = g.roads[before.road]!.name === r.name
      const fork = Math.abs(d) < 28 ? forkAt(g, path[k - 1]!, ei) : null
      if (Math.abs(d) >= 50 || (Math.abs(d) >= 28 && !same)) steps.push({ s, turn: Math.abs(d) >= 50 ? (d < 0 ? 'left' : 'right') : d < 0 ? 'slight-left' : 'slight-right', street: nameAhead(g, path, k) })
      else if (fork) steps.push({ s, turn: fork, street: nameAhead(g, path, k) })
    }
    const last = legs.at(-1)
    if (!last || last.street !== r.name || last.speed !== r.speed / 3.6 || last.lanes !== r.lanes) legs.push({ s, speed: r.speed / 3.6, street: r.name, lanes: r.lanes })
    let run = 0
    e.coords.forEach((p, i) => {
      if (i) run += dist(e.coords[i - 1]!, p)
      if (k === 0 && run <= a.along) return
      if (k === path.length - 1 && run >= b.along) return
      push(p)
    })
    if (k === path.length - 1) push(b.point)
  })
  const length = cum.at(-1)!
  steps.push({ s: length, turn: 'arrive', street: '' })
  // Curva seguida de outra a poucos metros é uma manobra só.
  for (let i = steps.length - 2; i > 0; i--) {
    const p = steps[i - 1]!
    const q = steps[i]!
    if (q.s - p.s < 18) steps.splice(i - 1, 2, { s: p.s, turn: q.turn.includes('slight') ? p.turn : q.turn, street: q.street })
  }
  const find = alongPath(coords, cum)
  const on = signals.flatMap((x) => {
    const r = find([x.lon, x.lat], x.exact ? 1.5 : 14)
    return r && r.along > 15 && r.along < length - 8 ? [{ id: x.id, r }] : []
  })
    .sort((p, q) => p.r.along - q.r.along)
  const list: (RouteSignal & { off: number })[] = []
  for (const x of on) {
    const last = list.at(-1)
    const item = { id: x.id, s: x.r.along, off: x.r.off, heading: headingAt({ coords, cum }, x.r.along - 14) }
    if (last && item.s - last.s < 26) {
      if (item.off < last.off) list[list.length - 1] = { ...item, s: last.s }
    } else list.push(item)
  }
  return { coords, cum, length, legs, steps, edges: path, signals: list.map(({ id, s, heading }) => ({ id, s, heading })) }
}

export function pointAt(r: Pick<Route, 'coords' | 'cum'>, s: number): LngLat {
  const x = Math.min(r.cum.at(-1)!, Math.max(0, s))
  let lo = 0
  let hi = r.cum.length - 1
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1
    if (r.cum[m]! <= x) lo = m
    else hi = m
  }
  const f = (x - r.cum[lo]!) / (r.cum[hi]! - r.cum[lo]! || 1)
  const [a, b] = [r.coords[lo]!, r.coords[hi]!]
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]
}

export function headingAt(r: Pick<Route, 'coords' | 'cum'>, s: number, span = 8): number {
  const end = r.cum.at(-1)!
  return bearing(at(pointAt(r, Math.min(Math.max(0, s - span / 2), end - span))), at(pointAt(r, Math.min(Math.max(span, s + span / 2), end))))
}

export function slice(r: Pick<Route, 'coords' | 'cum'>, from: number, to: number): LngLat[] {
  const out = [pointAt(r, from)]
  r.cum.forEach((c, i) => c > from && c < to && out.push(r.coords[i]!))
  out.push(pointAt(r, to))
  return out
}

export function legAt(r: Route, s: number) {
  let leg = r.legs[0]!
  for (const l of r.legs) if (l.s <= s + 0.01) leg = l
  return leg
}

export interface Arrival { signal: RouteSignal; at: number; state: 'green' | 'red' | 'unsure' | 'none'; wait: number }
export interface Forecast { seconds: number; wait: number; known: number; arrivals: Arrival[] }

/** Percorre a rota no relógio: chega em cada sinaleira, espera se estiver fechada e segue. */
export function forecast(r: Route, from: number, now: number, modelOf: (s: RouteSignal) => PlanModel | null): Forecast {
  let t = now
  let s = from
  let wait = 0
  let known = 0
  const arrivals: Arrival[] = []
  const travel = (to: number) => {
    while (s < to - 0.01) {
      const next = Math.min(to, r.legs.find((l) => l.s > s + 0.01)?.s ?? r.length)
      t += (next - s) / pace(legAt(r, s).speed)
      s = next
    }
  }
  const marks = [...r.signals.map((x) => ({ s: x.s, signal: x })), ...r.steps.filter((x) => x.turn !== 'arrive').map((x) => ({ s: x.s, signal: null }))].filter((m) => m.s > from).sort((a, b) => a.s - b.s)
  for (const m of marks) {
    travel(m.s)
    if (!m.signal) {
      t += 3
      continue
    }
    const model = modelOf(m.signal)
    if (!model) {
      arrivals.push({ signal: m.signal, at: t, state: 'none', wait: 0 })
      t += BLIND
      continue
    }
    known++
    const p = predict(model, t)
    const w = p.state === 'red' ? (p.changesIn ?? expectedWait(model)) + 3 : 0
    arrivals.push({ signal: m.signal, at: t, state: p.state, wait: w })
    t += w
    wait += w
  }
  travel(r.length)
  return { seconds: t - now, wait, known, arrivals }
}
