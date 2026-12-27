import { findRoutes, pointAt, sectorOf, Tracker, type Located, type LngLat } from '@sinaleira/engine'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { driveRoute, readGps } from '../../../packages/engine/test/gps.ts'
import { drive, makeSignal, MONDAY } from '../../../packages/engine/test/simulate.ts'
import { unpack } from '../src/area.ts'
import { toFix } from '../src/gps.ts'
import { SoloWorld } from '../src/solo.ts'
import { Trip } from '../src/trip.ts'
import { phrase } from '../src/voice.ts'

const area = unpack(JSON.parse(readFileSync(new URL('../public/cidade/mapa.json', import.meta.url), 'utf8')))
const at = (name: string) => area.places.find((p) => p.name === name)!.at
const world = new SoloWorld(area, null)
const route = (a: LngLat, b: LngLat) => findRoutes(area.graph, a, b, world.signals(), 1)[0]!

describe('viagem com GPS', () => {
  const r = route(at('Mercado Público'), at('BarraShoppingSul'))
  /** Dirige a rota com leitura ruim e devolve o que o app mostraria. */
  const ride = (sigma: number, gaps: [number, number][] = []) => {
    const truth = driveRoute(r, 3)
    const fixes = readGps(truth, 3, { sigma, gaps })
    const tracker = new Tracker(area.graph)
    tracker.setRoute(r.edges)
    const trip = new Trip(world, r)
    const err: number[] = []
    let back = 0
    let left = 0
    let f = 0
    for (const q of truth) {
      while (fixes[f] && fixes[f]!.t + 0.5 <= q.t) {
        tracker.push(fixes[f]!)
        if (trip.check(tracker.at(fixes[f]!.t)!)) left++
        f++
      }
      const l = f ? tracker.at(q.t) : null
      if (!l) continue
      const s = trip.s
      trip.follow(l, 0.1)
      if (trip.s < s - 0.01) back++
      if (q.s > 150) err.push(Math.abs(trip.s - q.s))
    }
    err.sort((a, b) => a - b)
    return { mid: err[err.length >> 1]!, bad: err[Math.floor(err.length * 0.95)]!, back: back / truth.length, left, done: trip.view().done }
  }
  it('segue a rota inteira sem se perder e chega ao fim', () => {
    const x = ride(6)
    expect(x.mid).toBeLessThan(6)
    expect(x.bad).toBeLessThan(18)
    expect(x.left).toBe(0)
    expect(x.back).toBeLessThan(0.01)
    expect(x.done).toBe(true)
  })
  it('atravessa um trecho sem sinal, como um túnel', () => {
    const x = ride(6, [[2000, 2350]])
    expect(x.left).toBe(0)
    expect(x.done).toBe(true)
    expect(x.bad).toBeLessThan(45)
  })
  it('percebe em três leituras que o carro saiu da rota', () => {
    const trip = new Trip(world, r)
    trip.s = 900
    const other = route(at('Arena do Grêmio'), at('Shopping Iguatemi'))
    const l = (s: number): Located => ({ t: 0, point: pointAt(other, s), raw: pointAt(other, s), heading: 90, speed: 12, accuracy: 6, edge: other.edges[3]!, along: 0, street: '', limit: 60, lost: false })
    expect([l(500), l(512), l(524)].map((x) => trip.check(x))).toEqual([false, false, true])
  })
  it('avisa radar com o limite, uma vez por radar', () => {
    const radars = area.alerts.filter((a) => a.kind === 'radar')
    expect(radars.length).toBeGreaterThan(80)
    const trip = new Trip(world, route(at('Arena do Grêmio'), at('BarraShoppingSul')))
    const seen = new Map<number, number>()
    for (trip.s = 0; trip.s < trip.route.length; trip.s += 20) {
      const a = trip.view().alert
      if (a?.spot.kind === 'radar') seen.set(a.spot.id, Math.max(seen.get(a.spot.id) ?? 0, a.meters))
    }
    expect(seen.size).toBeGreaterThan(0)
    for (const far of seen.values()) expect(far).toBeGreaterThan(100)
  })
})

describe('voz', () => {
  const step = { s: 500, turn: 'right' as const, street: 'Avenida Ipiranga', sign: null }
  it('avisa longe, com rua, e perto, com a curva seguinte', () => {
    expect(phrase({ speed: 50, step: { ...step, meters: 210 }, then: null, alert: null })).toEqual([{ key: 'right500:longe', text: 'Em 200 metros, vire à direita na Avenida Ipiranga.' }])
    expect(phrase({ speed: 50, step: { ...step, meters: 40 }, then: { s: 560, turn: 'left', street: 'Rua X' }, alert: null })[0]!.text).toBe('Vire à direita, e depois vire à esquerda.')
    expect(phrase({ speed: 50, step: { ...step, meters: 700 }, then: null, alert: null })).toEqual([])
  })
  it('usa "no" para viaduto e fala o limite do radar', () => {
    expect(phrase({ speed: 40, step: { ...step, street: 'Viaduto Otávio Rocha', meters: 190 }, then: null, alert: null })[0]!.text).toContain('no Viaduto')
    expect(phrase({ speed: 60, step: null, then: null, alert: { spot: { id: 7, kind: 'radar', limit: 60, at: [0, 0] }, meters: 400 } })).toEqual([{ key: 'aviso7', text: 'Radar em 400 metros. Limite 60.' }])
  })
})

describe('leitura do aparelho', () => {
  const pos = (over: Partial<GeolocationCoordinates>, timestamp: number) => ({ timestamp, coords: { latitude: -30.03, longitude: -51.22, accuracy: 5, speed: null, heading: null, altitude: null, altitudeAccuracy: null, ...over } }) as GeolocationPosition
  it('calcula velocidade e rumo quando o aparelho não informa, e parado não inventa rumo', () => {
    const a = toFix(pos({}, 1_000_000), null, 1_000_000)
    expect(a.speed).toBe(0)
    const b = toFix(pos({ longitude: -51.2198 }, 1_002_000), a, 1_002_000)
    expect(b.speed).toBeCloseTo(9.6, 0)
    expect(b.heading).toBeCloseTo(90, 0)
    expect(toFix(pos({ longitude: -51.21998 }, 1_001_000), a, 1_001_000)).toMatchObject({ speed: 0, heading: null })
  })
  it('hora absurda no aparelho vira a hora de chegada', () => {
    expect(toFix(pos({}, 12), null, 5_000_000).t).toBe(5000)
  })
})

describe('aprendizado no aparelho', () => {
  it('só mostra cor depois de passagens suficientes, e a cor bate com o gabarito', () => {
    const mine = new SoloWorld(area, null)
    const now = MONDAY + 14 * 86_400 + 7 * 3600
    mine.now = () => now
    const id = mine.signals()[100]!.id
    expect(mine.known(id, 90)).toMatchObject({ model: null })
    const truth = makeSignal(77)
    const seen = drive(truth, 60, 10, 3)
    for (const [i, o] of seen.entries()) {
      mine.record({ ...o, signalId: id, sector: sectorOf(90) })
      if (i === 5) expect(mine.known(id, 90)).toMatchObject({ model: null, note: expect.stringContaining('a partir de 12') })
    }
    const k = mine.known(id, 90)
    expect(k.model).not.toBeNull()
    expect(k.note).toContain('Não é informação oficial')
    expect(mine.known(id, 270).model).toBeNull()
  })
})
