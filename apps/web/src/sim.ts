import { angleDiff, edgesNear, headingAt, projectOn, sectorOf, slice, slotIndex, type LngLat, type PlanModel } from '@sinaleira/engine'
import type { Area, AreaSignal } from './area.ts'
import { short } from './style.ts'
import { fromRegistry } from './words.ts'
import type { Approach, Known, Sig, World } from './world.ts'

const rad = Math.PI / 180

/**
 * Cenário de demonstração: ruas, sentidos e sinaleiras são reais; os tempos são inventados.
 * As previsões passam pelo mesmo código que roda com dados medidos.
 */
export class SimWorld implements World {
  readonly kind = 'sim' as const
  readonly shares = false
  readonly area: Area
  rate = 1
  private base: number
  private mark = performance.now()
  private readonly legs = new Map<string, Approach[]>()
  private readonly axis = new Map<string, number>()
  private readonly models = new Map<string, PlanModel>()
  private readonly names = new Map<string, string>()
  private readonly byId: Map<string, AreaSignal>

  constructor(area: Area) {
    this.area = area
    const t = Date.now() / 1000
    // Longe da troca de faixa horária, para a contagem não sumir no meio da demonstração.
    this.base = slotIndex(t) === slotIndex(t + 2700) ? t : t - 3600
    this.byId = new Map(area.signals.map((s) => [s.id, s]))
  }

  now(): number {
    return this.base + ((performance.now() - this.mark) / 1000) * this.rate
  }
  setRate(rate: number) {
    this.base = this.now()
    this.mark = performance.now()
    this.rate = rate
  }
  signals(): Sig[] {
    return this.area.signals
  }
  onChange() {
    return () => {}
  }
  approaches(id: string): Approach[] {
    let l = this.legs.get(id)
    if (!l) {
      const found = approachesOf(this.area, this.byId.get(id)!)
      if (found.axis !== null) this.axis.set(id, found.axis)
      this.legs.set(id, (l = found.list))
    }
    return l
  }

  known(id: string, heading: number): Known {
    const s = this.byId.get(id)
    if (s) this.approaches(id)
    const axis = this.axis.get(id)
    if (!s || axis === undefined) return { model: null, note: '' }
    const main = Math.abs(Math.abs(angleDiff(axis, heading)) - 90) > 45
    const key = `${id}:${main}`
    let m = this.models.get(key)
    if (!m) this.models.set(key, (m = this.plan(s, axis, main)))
    return { model: m, note: 'Simulação, tempo inventado' }
  }

  private plan(s: AreaSignal, axis: number, main: boolean): PlanModel {
    const seed = [...s.id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7)
    const cycle = 80
    const share = s.pedestrian ? 0.68 : 0.5 + (seed % 7) * 0.015
    const long = Math.round(cycle * share)
    // Avenidas coordenadas a 40 km/h no sentido principal, com um desvio por cruzamento.
    const x = (s.lon + 51.23) * 96_380
    const y = (s.lat + 30.03) * 111_320
    const start = Math.round((x * Math.sin(axis * rad) + y * Math.cos(axis * rad)) / 11.1 + (seed % 9) - 4)
    const open = (((main ? start : start + long + 3) % cycle) + cycle) % cycle
    const green = main ? long : cycle - long - 6
    const pGreen = Array.from({ length: cycle }, (_, i) => {
      const d = (i - open + cycle) % cycle
      return d === 0 || d === green - 1 ? 0.5 : d < green ? 1 : 0
    })
    return {
      cycle, cycleMass: 1, pGreen,
      open: { p10: open, p50: open + 0.5, p90: open + 1 },
      close: { p10: open + green - 1, p50: open + green - 0.5, p90: open + green },
      n: 0, days: 0, lastSeen: 0, backtest: { n: 0, hits: 0, lower: 0 },
    }
  }

  nameOf(id: string): string {
    let n = this.names.get(id)
    if (!n) this.names.set(id, (n = registryName(this.area, this.byId.get(id))))
    return n
  }
}

/** Sentidos que chegam em uma sinaleira, pela malha de ruas. O principal vem primeiro. */
export function approachesOf(area: Area, s: AreaSignal): { list: Approach[]; axis: number | null } {
  const g = area.graph
  const p: LngLat = [s.lon, s.lat]
  const found = new Map<number, Approach & { off: number; cls: number }>()
  for (const i of edgesNear(g, p, 20)) {
    const e = g.edges[i]!
    const r = projectOn(e.coords, p)
    if (r.off > 20 || r.along < 14) continue
    const cum = [0]
    for (let i = 1; i < e.coords.length; i++) cum.push(cum[i - 1]! + Math.hypot((e.coords[i]![0] - e.coords[i - 1]![0]) * 96_380, (e.coords[i]![1] - e.coords[i - 1]![1]) * 111_320))
    const path = { coords: e.coords, cum }
    const stop = Math.max(6, r.along - 9)
    const heading = headingAt(path, stop)
    const cls = g.roads[e.road]!.cls
    const k = sectorOf(heading)
    const old = found.get(k)
    if (!old || r.off < old.off) found.set(k, { heading, strip: slice(path, Math.max(0, stop - 24), stop), off: r.off, cls })
  }
  const list = [...found.values()].sort((a, b) => b.cls - a.cls || a.off - b.off)
  return { list: list.map(({ heading, strip }) => ({ heading, strip })), axis: list[0]?.heading ?? null }
}

/** Nome com acento vem do OpenStreetMap; sem rua por perto, usa o texto do cadastro. */
export function registryName(area: Area, s: AreaSignal | undefined): string {
  if (!s) return 'Cruzamento sem nome'
  const g = area.graph
  const near = edgesNear(g, [s.lon, s.lat], 20)
    .map((i) => ({ r: g.roads[g.edges[i]!.road]!, off: projectOn(g.edges[i]!.coords, [s.lon, s.lat]).off }))
    .filter((x) => x.off < 20 && x.r.name)
    .sort((a, b) => b.r.cls - a.r.cls || a.off - b.off)
  const names = [...new Set(near.map((x) => short(x.r.name)))]
  if (s.pedestrian && names[0]) return `Travessia na ${names[0]}`
  return names.length ? names.slice(0, 2).join(' com ') : fromRegistry(s.raw)
}
