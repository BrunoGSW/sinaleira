import { buildGraph, type Graph, type LngLat, type Road } from '@sinaleira/engine'

export interface AreaSignal { id: string; lat: number; lon: number; pedestrian: boolean; detector: boolean; raw: string }
/** Aviso de fiscalização ou de quebra-molas. `limit` em km/h, 0 quando não se sabe. */
export interface Alert { id: number; kind: 'radar' | 'lombada'; limit: number; at: LngLat }
export type Blocks = Map<string, [pack: number, index: number]>
/** O que o app precisa para rota e busca. O desenho vem à parte, em blocos. */
export interface Area {
  bounds: [number, number, number, number]
  roads: Road[]
  signals: AreaSignal[]
  places: { name: string; at: LngLat }[]
  alerts: Alert[]
  /** Números de casa conhecidos, por rua. */
  addresses: Map<string, { number: number; at: LngLat }[]>
  /** Em que pacote está cada bloco do mapa, e em que posição. */
  blocks: Blocks
  /** Muda quando o desenho do mapa muda: o aparelho sabe que precisa baixar de novo. */
  version: string
  graph: Graph
}

export interface Packed {
  versao: string; origin: LngLat; bounds: Area['bounds']; blocos: string[]; names: string[]; roads: number[][]; turns: [number, number, number][]
  signals: [string, string, number, number, number, number][]; places: [string, number, number][]; alerts: [number, number, number, number][]; addresses: [number, number, number, number][]
}

export function unpack(a: Packed): Area {
  const at = (x: number, y: number): LngLat => [(a.origin[0] + x) / 1e6, (a.origin[1] + y) / 1e6]
  const roads = a.roads.map((r): Road => {
    let [x, y] = a.origin
    const coords: LngLat[] = []
    for (let i = 5; i < r.length; i += 2) coords.push([(x += r[i]!) / 1e6, (y += r[i + 1]!) / 1e6])
    return { cls: r[0]!, name: a.names[r[1]!]!, speed: r[2]!, lanes: r[3]!, oneway: r[4] === 1, coords }
  })
  const addresses: Area['addresses'] = new Map()
  for (const [n, number, x, y] of a.addresses) (addresses.get(a.names[n]!) ?? addresses.set(a.names[n]!, []).get(a.names[n]!)!).push({ number, at: at(x, y) })
  return {
    version: a.versao, bounds: a.bounds, roads, addresses, graph: buildGraph(roads, a.turns), blocks: new Map(a.blocos.flatMap((p, n) => p.split(' ').map((k, i) => [k, [n, i]] as const))) as Blocks,
    signals: a.signals.map(([code, raw, ped, det, x, y]) => ({ id: `eptc-${code}`, raw, pedestrian: ped === 1, detector: det === 1, lon: at(x, y)[0], lat: at(x, y)[1] })),
    alerts: a.alerts.map(([k, limit, x, y], id) => ({ id, kind: k ? 'lombada' : 'radar', limit, at: at(x, y) })),
    places: a.places.map(([name, x, y]) => ({ name, at: at(x, y) })),
  }
}
