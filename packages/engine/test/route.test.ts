import { describe, expect, it } from 'vitest'
import { advise, bands, buildGraph, CRUISE, findRoutes, forecast, predict, project, type LngLat, type PlanModel, type Road } from '../src/index.ts'
import { MONDAY } from './simulate.ts'

const O = { lat: -30.03, lon: -51.22 }
/** Metros para leste e norte a partir de um ponto fixo. */
const P = (east: number, north: number): LngLat => {
  const p = project(project(O, 90, east), 0, north)
  return [Number(p.lon.toFixed(6)), Number(p.lat.toFixed(6))]
}
const road = (name: string, coords: LngLat[], over: Partial<Road> = {}): Road => ({ name, coords, cls: 3, speed: 40, lanes: 2, oneway: false, ...over })
const model = (cycle: number, open: number, green: number): PlanModel => ({
  cycle, cycleMass: 1, pGreen: Array.from({ length: cycle }, (_, i) => ((i - open + cycle) % cycle < green ? 1 : 0)),
  open: { p10: open, p50: open, p90: open }, close: { p10: open + green, p50: open + green, p90: open + green }, n: 1, days: 1, lastSeen: 0, backtest: { n: 1, hits: 1, lower: 1 },
})
// Quadra de 300 m: base, lado direito, topo, lado esquerdo.
const block = (over: Partial<Record<'base' | 'direita' | 'topo' | 'esquerda', Partial<Road>>> = {}) => [
  road('Base', [P(0, 0), P(300, 0), P(600, 0)], over.base), road('Direita', [P(300, 0), P(300, 300)], over.direita),
  road('Topo', [P(0, 300), P(300, 300)], over.topo), road('Esquerda', [P(0, 0), P(0, 300)], over.esquerda),
]
const go = (g: ReturnType<typeof buildGraph>, a: LngLat, b: LngLat) => findRoutes(g, a, b, [])[0]

describe('rotas', () => {
  it('vira à esquerda na esquina certa', () => {
    const r = go(buildGraph(block()), P(150, 0), P(300, 200))!
    expect(r.length).toBeCloseTo(350, -1)
    expect(r.steps).toMatchObject([{ turn: 'left', street: 'Direita' }, { turn: 'arrive' }])
    expect(r.steps[0]!.s).toBeCloseTo(150, 0)
  })
  it('respeita mão única', () => {
    const r = go(buildGraph(block({ direita: { oneway: true, coords: [P(300, 300), P(300, 0)] } })), P(150, 0), P(300, 200))!
    expect(r.length).toBeGreaterThan(800)
    expect(r.legs.map((l) => l.street)).toEqual(['Base', 'Esquerda', 'Topo', 'Direita'])
  })
  it('respeita conversão proibida e conversão obrigatória', () => {
    expect(go(buildGraph(block(), [[0, 1, 0]]), P(150, 0), P(300, 200))!.length).toBeGreaterThan(800)
    expect(go(buildGraph(block(), [[0, 0, 1]]), P(150, 0), P(300, 200))!.length).toBeGreaterThan(800)
  })
  it('sem caminho, sem rota', () => {
    expect(findRoutes(buildGraph([...block(), road('Ilha', [P(2000, 0), P(2100, 0)])]), P(150, 0), P(2050, 0), [])).toEqual([])
  })
  it('acha as sinaleiras do caminho, em ordem e sem repetir o mesmo cruzamento', () => {
    const at = (id: string, p: LngLat) => ({ id, lon: p[0], lat: p[1] })
    const s = [at('b', P(300, 150)), at('a', P(290, 3)), at('a2', P(306, 6)), at('fora', P(500, 0)), at('longe', P(330, 150))]
    const [r] = findRoutes(buildGraph(block()), P(100, 0), P(300, 280), s)
    expect(r!.signals.map((x) => x.id)).toEqual(['a', 'b'])
    expect(r!.signals[1]!.heading % 360).toBeCloseTo(0, 0)
  })
})

describe('chegada e onda', () => {
  const six = MONDAY + 6 * 3600 + 400
  const base = six - ((six - MONDAY) % 100)
  it('soma a espera no vermelho e segue no relógio', () => {
    const at = P(300, 0)
    const [r] = findRoutes(buildGraph(block()), P(0, 0), P(590, 0), [{ id: 's', lon: at[0], lat: at[1] }])
    const travel = 300 / ((40 / 3.6) * CRUISE)
    const f = forecast(r!, 0, base, () => model(100, 60, 30))
    expect(f.arrivals[0]!.at - base).toBeCloseTo(travel, 0)
    expect(f.arrivals[0]!.state).toBe('red')
    expect(f.wait).toBeCloseTo(60 - travel + 3, 0)
    expect(forecast(r!, 0, base, () => null)).toMatchObject({ known: 0, wait: 0, arrivals: [{ state: 'none' }] })
  })
  it('faixa na rua diz a mesma coisa que a chegada', () => {
    const m = model(80, 20, 40)
    for (let now = base; now < base + 80; now += 7)
      for (const b of bands(m, now, 10, 400)) {
        const d = (b.from + b.to) / 2
        expect(predict(m, now + d / 10).state).toBe(b.state)
      }
  })
  it('conselho nunca passa do limite nem manda arrastar', () => {
    for (let k = 0; k < 300; k++) {
      const now = base + k * 1.7
      const ahead = [120, 300, 520].map((meters, i) => ({ meters, model: model(80, (k * 7 + i * 13) % 80, 35) }))
      const a = advise(ahead, now, 40 / 3.6)
      if (!a) continue
      expect(a.speed).toBeLessThanOrEqual(40)
      expect(a.speed).toBeGreaterThanOrEqual(20)
      for (const x of ahead.slice(0, a.count)) expect(predict(x.model, now + x.meters / (a.speed / 3.6)).state).toBe('green')
    }
  })
  it('sem modelo não há conselho', () => {
    expect(advise([{ meters: 100, model: null }], base, 11)).toBeNull()
  })
})
