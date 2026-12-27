import { findRoutes, forecast, headingAt, pace, pointAt, Tracker, type Located, type LngLat, type Route } from '@sinaleira/engine'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { covers, unpack } from '../src/area.ts'
import { placesOf, searchPlaces } from '../src/search.ts'
import { SoloWorld } from '../src/solo.ts'
import { pick, roadOnly, spokenMoney, spotAhead, stopsOn, tollsOf } from '../src/stops.ts'
import { Trip } from '../src/trip.ts'
import { phrase } from '../src/voice.ts'

const json = (p: string) => JSON.parse(readFileSync(new URL(`../public/${p}`, import.meta.url), 'utf8'))
const area = unpack(json('cidade/mapa.json'), json('estrada/estrada.json'))
const world = new SoloWorld(area, null)
const places = placesOf(area)
const at = (name: string) => area.places.find((p) => p.name === name)!.at
const route = (a: LngLat, b: LngLat) => findRoutes(area.graph, a, b, world.signals(), 3)
const [go] = route(at('Mercado Público'), at('Jurerê Internacional')) as [Route]
const [back] = route(at('Jurerê Internacional'), at('Mercado Público')) as [Route]
const kinds = (r: Route) => roadOnly(stopsOn(r, area.alerts))
const cents = (r: Route, v: 'carro' | 'moto') => tollsOf(kinds(r), v)

describe('Porto Alegre a Jurerê', () => {
  it('tem o mesmo tamanho que o Valhalla mede, na ida e na volta', () => {
    for (const r of [go, back]) expect(Math.abs(r.length / 1000 - 481.3)).toBeLessThan(4)
    const h = forecast(go, 0, 0, () => null).seconds / 3600
    expect(h).toBeGreaterThan(4.8)
    expect(h).toBeLessThan(6)
  })
  it('passa nos 8 pedágios, na ordem, nos dois sentidos', () => {
    const order = ['Gravataí', 'Santo Antônio da Patrulha', 'Três Cachoeiras', 'São João do Sul', 'Araranguá', 'Tubarão', 'Laguna', 'Palhoça']
    expect(cents(go, 'carro').list.map((x) => x.spot.name)).toEqual(order)
    expect(cents(back, 'carro').list.map((x) => x.spot.name)).toEqual([...order].reverse())
    expect([cents(go, 'carro').total, cents(back, 'carro').total, cents(go, 'moto').total]).toEqual([38.6, 38.6, 19.3])
  })
  it('separa o que é de cada sentido', () => {
    const [a, b] = [kinds(go), kinds(back)]
    expect(pick(a, 'principais').filter((x) => x.spot.kind === 'tunel').map((x) => x.spot.name)).toEqual(['Túnel do Morro Alto'])
    expect(pick(b, 'principais').filter((x) => x.spot.kind === 'tunel').map((x) => x.spot.name)).toEqual(['Túnel do Morro Agudo', 'Túnel do Morro do Formigão', 'Túnel do Morro Alto'])
    expect(pick(a, 'principais').filter((x) => x.spot.kind === 'prf').length).toBeGreaterThan(5)
    const same = pick(a, 'posto').filter((x) => pick(b, 'posto').some((y) => y.spot.id === x.spot.id))
    expect(pick(a, 'posto').length).toBeGreaterThan(15)
    expect(same.length).toBeLessThan(pick(a, 'posto').length * 0.35)
    for (const [r, list] of [[go, a], [back, b]] as const)
      for (const x of pick(list, 'radar')) if (x.spot.heading !== undefined) expect(Math.abs(((headingAt(r, x.s, 40) - x.spot.heading + 540) % 360) - 180)).toBeLessThan(76)
  })
  it('avisa o pedágio antes, com o preço do veículo, e fala a saída pelo número', () => {
    const trip = new Trip(world, go)
    const toll = trip.spots.find((x) => x.spot.toll)!
    trip.s = toll.s - 900
    trip.v = 28
    const v = trip.view()
    expect(v.alert?.spot.name).toBe('Gravataí')
    expect(phrase(v, 'carro').map((x) => x.text)).toContain('Pedágio em 900 metros. 6 reais e 90 centavos.')
    expect(phrase(v, 'moto').map((x) => x.text)).toContain('Pedágio em 900 metros. 3 reais e 45 centavos.')
    const exit = go.steps.find((x) => x.street === 'BR-282 Via Expressa')!
    trip.s = exit.s - 800
    expect(phrase(trip.view()).map((x) => x.text)).toContain('Em 800 metros, pegue a saída 206 A na BR-282 Via Expressa.')
  })
  it('na estrada mostra o que vem, na cidade mostra sinaleira', () => {
    const trip = new Trip(world, go)
    expect(trip.view().next.length).toBeGreaterThan(0)
    trip.s = 200_000
    const v = trip.view()
    expect(v.next).toEqual([])
    expect(v.road[0]!.meters).toBeGreaterThan(0)
    expect(v.road.every((x, i) => !i || x.s >= v.road[i - 1]!.s)).toBe(true)
  })
  it('segue o GPS a 110 km/h sem sair da rota', () => {
    const tracker = new Tracker(area.graph)
    tracker.setRoute(go.edges)
    const trip = new Trip(world, go)
    trip.s = 150_000
    let left = 0
    for (let i = 0; i < 240; i++) {
      const s = 150_000 + i * 30
      const [lon, lat] = pointAt(go, s)
      const n = ((i * 7919) % 13) - 6
      tracker.push({ t: i, lon: lon + n * 1e-5, lat: lat - n * 8e-6, speed: 30, heading: headingAt(go, s), accuracy: 8 })
      const l = tracker.at(i)!
      if (trip.check(l)) left++
      for (let k = 0; k < 10; k++) trip.follow(l, 0.1)
    }
    expect(left).toBe(0)
    expect(Math.abs(trip.s - (150_000 + 239 * 30))).toBeLessThan(60)
  })
  it('atravessa o túnel do Morro Alto sem GPS e para de adivinhar depois dele', () => {
    const tunnel = kinds(go).find((x) => x.spot.kind === 'tunel')!
    const run = (from: number, wait: number) => {
      const tracker = new Tracker(area.graph)
      tracker.setRoute(go.edges)
      for (let i = 0; i < 20; i++) {
        const [lon, lat] = pointAt(go, from - (19 - i) * 28)
        tracker.push({ t: i, lon, lat, speed: 28, heading: headingAt(go, from - (19 - i) * 28), accuracy: 6 })
      }
      const trip = new Trip(world, go)
      trip.s = from
      for (let t = 0; t < wait; t += 0.5) trip.follow(tracker.at(19 + t)!, 0.5)
      return trip.s - from
    }
    expect(Math.abs(run(tunnel.s - 60, 62) - 62 * 28)).toBeLessThan(80)
    expect(run(tunnel.s - 60, 140)).toBeLessThan(2100)
    expect(run(180_000, 140)).toBeLessThan(1000)
  })
  it('sem rota, avisa o que está à frente e ignora o outro sentido', () => {
    const toll = kinds(go).find((x) => x.spot.name === 'Laguna')!
    const l = (r: Route, s: number, turn = 0): Located => ({ t: 0, point: pointAt(r, s), raw: pointAt(r, s), heading: (headingAt(r, s) + turn) % 360, speed: 28, accuracy: 6, edge: 1, along: 0, street: 'BR-101', limit: 110, lost: false })
    const near = area.alerts.filter((x) => x.toll)
    expect(spotAhead(l(go, toll.s - 600), near)?.spot.name).toBe('Laguna')
    expect(spotAhead(l(go, toll.s - 600, 180), near)).toBeNull()
  })
  it('sabe onde o mapa vale e onde não vale', () => {
    expect([at('Mercado Público'), at('Jurerê Internacional'), pointAt(go, 250_000)].map((p) => covers(area, p))).toEqual([true, true, true])
    expect([[-51.18, -29.16], [-49.38, -20.8], [-50.2, -28.0]].map((p) => covers(area, p as LngLat))).toEqual([false, false, false])
  })
  it('acha Jurerê e as ruas de lá sem misturar com as daqui', () => {
    expect(searchPlaces(area, places, 'jurere inter')[0]!.name).toBe('Jurerê Internacional')
    expect(searchPlaces(area, places, 'avenida dos buzios')[0]).toMatchObject({ note: 'Florianópolis' })
    expect(searchPlaces(area, places, 'avenida otto niemeyer 1000')[0]!.at[1]).toBeLessThan(-30)
  })
  it('fala dinheiro por extenso', () => {
    expect([6.9, 3, 1.5, 1, 3.45].map(spokenMoney)).toEqual(['6 reais e 90 centavos', '3 reais', '1 real e 50 centavos', '1 real', '3 reais e 45 centavos'])
    expect(pace(110 / 3.6) * 3.6).toBeCloseTo(101.2)
  })
})
