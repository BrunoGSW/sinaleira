import { beforeEach, describe, expect, it } from 'vitest'
import { buildGraph, distance, findRoutes, project, Tracker, type Fix, type LngLat, type Road } from '../src/index.ts'
import { driveRoute, readGps } from './gps.ts'

const O = { lat: -30.03, lon: -51.22 }
const P = (east: number, north: number): LngLat => {
  const p = project(project(O, 90, east), 0, north)
  return [Number(p.lon.toFixed(6)), Number(p.lat.toFixed(6))]
}
const road = (name: string, coords: LngLat[], over: Partial<Road> = {}): Road => ({ name, coords, cls: 3, speed: 40, lanes: 2, oneway: false, ...over })
const fix = (t: number, east: number, north: number, over: Partial<Fix> = {}): Fix => {
  const [lon, lat] = P(east, north)
  return { t, lat, lon, speed: 10, heading: 90, accuracy: 6, ...over }
}
const street = (t: Tracker, at: number) => t.at(at)!.street
const gap = (a: LngLat, b: LngLat) => distance({ lon: a[0], lat: a[1] }, { lon: b[0], lat: b[1] })

// Avenida de mão única para leste e, 14 m ao norte, a pista de volta. Uma transversal em x = 400.
const g = buildGraph([
  road('Ida', [P(0, 0), P(400, 0), P(900, 0)], { oneway: true }), road('Volta', [P(900, 14), P(400, 14), P(0, 14)], { oneway: true }),
  road('Transversal', [P(400, -300), P(400, 0), P(400, 14), P(400, 300)]),
])

describe('encaixe do GPS na rua', () => {
  let t: Tracker
  beforeEach(() => void (t = new Tracker(g)))

  it('escolhe a pista pela mão, mesmo com o ponto mais perto da outra', () => {
    for (let i = 0; i < 6; i++) t.push(fix(i, 50 + i * 10, 9))
    expect(street(t, 5)).toBe('Ida')
    t.reset()
    for (let i = 0; i < 6; i++) t.push(fix(i, 300 - i * 10, 5, { heading: 270 }))
    expect(street(t, 5)).toBe('Volta')
  })
  it('a posição sai em cima da rua, e entre leituras o carro continua andando', () => {
    for (let i = 0; i < 8; i++) t.push(fix(i, 50 + i * 10, i % 2 ? 6 : -6))
    const [a, b] = [t.at(7)!, t.at(8)!]
    expect(Math.abs(a.point[1] - P(0, 0)[1]) * 111_000).toBeLessThan(0.5)
    expect(gap(a.point, b.point)).toBeCloseTo(10, 0)
    expect(b.heading).toBeCloseTo(90, 0)
  })
  it('percebe a curva', () => {
    for (let i = 0; i < 5; i++) t.push(fix(i, 360 + i * 9, 0, { speed: 9 }))
    for (let i = 5; i < 11; i++) t.push(fix(i, 401, (i - 4) * 9, { speed: 9, heading: 1 }))
    expect(street(t, 10)).toBe('Transversal')
  })
  it('parado na esquina, o GPS passeando não muda a rua', () => {
    for (let i = 0; i < 9; i++) t.push(fix(i, 300 + i * 10, 0))
    t.push(fix(9, 388, 0, { speed: 1 }))
    for (let i = 10; i < 70; i++) t.push(fix(i, 404, 12, { speed: 0, heading: null }))
    expect(street(t, 69)).toBe('Ida')
  })
  it('descarta salto impossível, mas aceita quando ele se repete', () => {
    for (let i = 0; i < 6; i++) t.push(fix(i, 100 + i * 10, 0))
    expect(t.push(fix(6, 420, 250))).toBe(false)
    expect(street(t, 6)).toBe('Ida')
    t.push(fix(7, 400, 230, { heading: 0 }))
    expect(t.push(fix(8, 400, 240, { heading: 0 }))).toBe(true)
    t.push(fix(9, 400, 250, { heading: 0 }))
    expect(street(t, 9)).toBe('Transversal')
  })
  it('sem sinal, segue pela rua e avisa; depois de meio minuto para', () => {
    for (let i = 0; i < 6; i++) t.push(fix(i, 100 + i * 10, 0))
    const l = t.at(15)!
    expect(l.lost).toBe(true)
    expect(gap(l.point, P(250, 0))).toBeLessThan(8)
    expect(gap(t.at(60)!.point, t.at(90)!.point)).toBeLessThan(0.1)
  })
  it('localização por Wi-Fi não é encaixada em rua nenhuma, e melhora com o carro parado', () => {
    t.push(fix(0, 200, 90, { accuracy: 80, speed: 0, heading: null }))
    expect(t.at(0)!.edge).toBeNull()
    for (let i = 1; i < 40; i++) t.push(fix(i, i % 2 ? 260 : 140, 0, { accuracy: 80, speed: 0, heading: null }))
    expect(gap(t.at(39)!.point, P(200, 0))).toBeLessThan(25)
  })
  it('a rota sai no sentido em que o carro anda', () => {
    for (let i = 0; i < 6; i++) t.push(fix(i, 100 + i * 10, 0))
    const l = t.at(5)!
    const [r] = findRoutes(g, l.point, P(20, 14), [], 1, { edge: l.edge!, along: l.along })
    expect(r!.legs.map((x) => x.street)[0]).toBe('Ida')
  })
  it('com GPS ruim, o erro fica bem menor que o da leitura crua', () => {
    const [r] = findRoutes(g, P(10, 0), P(400, 290), [], 1)
    const truth = driveRoute(r!, 5)
    const fixes = readGps(truth, 5, { sigma: 9 })
    t.setRoute(r!.edges)
    const [raw, mine]: [number[], number[]] = [[], []]
    let f = 0
    truth.forEach((q, i) => {
      while (fixes[f] && fixes[f]!.t + 0.7 <= q.t) t.push(fixes[f++]!)
      if (!f || i % 5) return
      raw.push(gap([fixes[f - 1]!.lon, fixes[f - 1]!.lat], q.at))
      mine.push(gap(t.at(q.t)!.point, q.at))
    })
    const mid = (l: number[]) => l.sort((a, b) => a - b)[l.length >> 1]!
    expect(mid(mine)).toBeLessThan(mid(raw) * 0.65)
  })
})
