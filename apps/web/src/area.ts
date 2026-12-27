import { buildGraph, type Graph, type LngLat, type Road } from '@sinaleira/engine'

export interface AreaSignal { id: string; lat: number; lon: number; pedestrian: boolean; detector: boolean; raw: string; exact?: boolean }
export type Vehicle = 'carro' | 'moto'
export interface Toll { road: string; km: string; company: string; price: Record<Vehicle, number> }
export const KINDS = ['radar', 'lombada', 'pedagio', 'prf', 'base', 'posto', 'eletro', 'tunel', 'ponte', 'atencao', 'divisa'] as const
export type Kind = (typeof KINDS)[number]
/** O que há no caminho. `limit` em km/h, 0 quando não se sabe. */
export interface Alert {
  id: number
  kind: Kind
  limit: number
  at: LngLat
  /** Ponto da estrada até Jurerê, não da cidade. */
  far?: true
  name?: string
  detail?: string
  /** Rumo de quem o aviso atende. Sem ele, vale para os dois lados. */
  heading?: number
  toll?: Toll
}
export type Blocks = Map<string, [pack: number, index: number]>
export interface Drawing { blocks: Blocks; version: string }
/** A estrada de Porto Alegre a Jurerê, quando já baixou. */
export interface Highway extends Drawing {
  /** Dia em que os preços foram conferidos, em AAAA-MM-DD. */
  checked: string
  phones: [number: string, name: string, where: string][]
  axis: LngLat[]
  /** Placas de saída: número, para onde e o rumo de quem as lê. */
  exits: { number: string; to: string; at: LngLat; heading: number }[]
  /** Mar e lagoas. `city` marca o pedaço que de perto a cidade já desenha. */
  sea: { city: boolean; rings: LngLat[][] }[]
}
/** O que o app precisa para rota e busca. O desenho vem à parte, em blocos. */
export interface Area extends Drawing {
  bounds: [number, number, number, number]
  roads: Road[]
  /** Quantas das vias são da cidade. As seguintes são da estrada. */
  own: number
  signals: AreaSignal[]
  places: { name: string; at: LngLat; note?: string }[]
  /** Ruas de Florianópolis que dá para buscar. */
  streets: { name: string; at: LngLat; note: string }[]
  alerts: Alert[]
  /** Números de casa conhecidos, por rua. */
  addresses: Map<string, { number: number; at: LngLat }[]>
  graph: Graph
  highway: Highway | null
}

export interface Packed {
  versao: string; origin: LngLat; bounds: Area['bounds']; blocos: string[]; names: string[]; roads: number[][]; turns: [number, number, number][]
  signals: [string, string, number, number, number, number][]; places: [string, number, number][]; alerts: [number, number, number, number][]; addresses: [number, number, number, number][]
}
export interface PackedRoad {
  versao: string; origin: LngLat; conferido: string; telefones: Highway['phones']; blocos: string[]; axis: number[]; names: string[]; roads: number[][]
  tolls: [string, string, string, string, number, number, number, number][]
  points: [kind: string, name: string, detail: string, x: number, y: number, heading?: number][]
  exits: [string, string, number, number, number][]; radars: [number, number, number, number][]; lights: [number, number][]; places: [string, string, number, number][]
  sea: [number, ...number[][]][]
}

const TUNNEL = 2
const NAMED = 4
const indexOf = (packs: string[]): Blocks => new Map(packs.flatMap((p, n) => p.split(' ').map((k, i) => [k, [n, i]] as const))) as Blocks
const chain = ([x, y]: LngLat, r: number[], from = 0): LngLat[] => {
  const out: LngLat[] = []
  for (let i = from; i < r.length; i += 2) out.push([(x += r[i]!) / 1e6, (y += r[i + 1]!) / 1e6])
  return out
}

/** `far` é a estrada. As duas malhas se encontram no mesmo ponto da Freeway e viram uma só. */
export function unpack(a: Packed, far: PackedRoad | null = null): Area {
  const at = (x: number, y: number): LngLat => [(a.origin[0] + x) / 1e6, (a.origin[1] + y) / 1e6]
  const roads = a.roads.map((r): Road => ({ cls: r[0]!, name: a.names[r[1]!]!, speed: r[2]!, lanes: r[3]!, oneway: r[4] === 1, coords: chain(a.origin, r, 5) }))
  const own = roads.length
  const addresses: Area['addresses'] = new Map()
  for (const [n, number, x, y] of a.addresses) (addresses.get(a.names[n]!) ?? addresses.set(a.names[n]!, []).get(a.names[n]!)!).push({ number, at: at(x, y) })
  const area: Omit<Area, 'graph'> = {
    version: a.versao, bounds: a.bounds, roads, own, addresses, blocks: indexOf(a.blocos), streets: [], highway: null,
    signals: a.signals.map(([code, raw, ped, det, x, y]) => ({ id: `eptc-${code}`, raw, pedestrian: ped === 1, detector: det === 1, lon: at(x, y)[0], lat: at(x, y)[1] })),
    alerts: a.alerts.map(([k, limit, x, y], id) => ({ id, kind: k ? 'lombada' : 'radar', limit, at: at(x, y) })),
    places: a.places.map(([name, x, y]) => ({ name, at: at(x, y) })),
  }
  if (far) join(area, far)
  return { ...area, graph: buildGraph(roads, a.turns) }
}

function join(area: Omit<Area, 'graph'>, f: PackedRoad) {
  const at = (x: number, y: number): LngLat => [(f.origin[0] + x) / 1e6, (f.origin[1] + y) / 1e6]
  const streets = new Map<string, Area['streets'][number]>()
  for (const r of f.roads) {
    const flags = r[4]!
    const road: Road = { cls: r[0]!, name: f.names[r[1]!]!, speed: r[2]!, lanes: r[3]!, oneway: (flags & 1) === 1, coords: chain(f.origin, r, 5) }
    if (flags & TUNNEL) road.tunnel = true
    area.roads.push(road)
    if (flags & NAMED && road.name && !streets.has(road.name)) streets.set(road.name, { name: road.name, at: road.coords[road.coords.length >> 1]!, note: 'Florianópolis' })
  }
  area.streets = [...streets.values()]
  area.places.push(...f.places.map(([name, note, x, y]) => ({ name, note, at: at(x, y) })))
  area.signals.push(...f.lights.map(([x, y], i) => ({ id: `osm-${i}`, raw: '', exact: true, pedestrian: false, detector: false, lon: at(x, y)[0], lat: at(x, y)[1] })))
  const add = (x: Omit<Alert, 'id' | 'far'>) => area.alerts.push({ ...x, id: area.alerts.length, far: true })
  for (const [limit, h, x, y] of f.radars) add({ kind: 'radar', limit, at: at(x, y), ...(h >= 0 ? { heading: h } : {}) })
  for (const [name, road, km, company, carro, moto, x, y] of f.tolls) add({ kind: 'pedagio', limit: 0, name, at: at(x, y), toll: { road, km, company, price: { carro, moto } } })
  const help = new Map(f.telefones.map(([number, name]) => [name.toLowerCase(), number]))
  for (const [kind, name, detail, x, y, h] of f.points) add({ kind: kind as Kind, limit: 0, name, detail: detail || (kind === 'base' ? `Socorro: ${help.get(name.replace('Base da ', '').toLowerCase()) ?? ''}` : ''), at: at(x, y), ...(h === undefined ? {} : { heading: h }) })
  area.highway = {
    version: f.versao, blocks: indexOf(f.blocos), checked: f.conferido, phones: f.telefones, axis: chain(f.origin, f.axis),
    exits: f.exits.map(([number, to, x, y, heading]) => ({ number, to, at: at(x, y), heading })),
    sea: f.sea.map(([k, ...rings]) => ({ city: k === 1, rings: rings.map((r) => chain(f.origin, r)) })),
  }
}

/** O ponto está no mapa: na cidade, na ilha ou perto da estrada. */
export function covers(area: Pick<Area, 'bounds' | 'highway'>, p: LngLat): boolean {
  const b = area.bounds
  if (p[0] > b[0] - 0.01 && p[0] < b[2] + 0.01 && p[1] > b[1] - 0.01 && p[1] < b[3] + 0.01) return true
  if (!area.highway) return false
  if (p[0] > -48.72 && p[0] < -48.36 && p[1] > -27.85 && p[1] < -27.37) return true
  const line = area.highway.axis
  for (let i = 1; i < line.length; i++) {
    const [a, c] = [line[i - 1]!, line[i]!]
    const [vx, vy, wx, wy] = [(c[0] - a[0]) * 0.875, c[1] - a[1], (p[0] - a[0]) * 0.875, p[1] - a[1]]
    const k = Math.min(1, Math.max(0, (vx * wx + vy * wy) / (vx * vx + vy * vy || 1)))
    if (Math.hypot(wx - vx * k, wy - vy * k) < 0.036) return true
  }
  return false
}
