import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { distance, findRoutes, projectOn, type LngLat } from '@sinaleira/engine'
import { unpack } from '../src/area.ts'
import { placesOf, searchPlaces } from '../src/search.ts'

const area = unpack(JSON.parse(readFileSync(new URL('../public/cidade/mapa.json', import.meta.url), 'utf8')))
const places = placesOf(area)
const find = (q: string) => searchPlaces(area, places, q)
const ll = (p: LngLat) => ({ lon: p[0], lat: p[1] })

describe('busca na cidade inteira', () => {
  it('acha rua sem acento, abreviada e sem "Avenida"', () => {
    for (const q of ['maua', 'av maua', 'Av. Mauá']) expect(find(q)[0]!.name).toBe('Avenida Mauá')
    expect(find('dr mario totta')[0]!.name).toBe('Rua Doutor Mário Totta')
    expect(find('24 de outubro')[0]!.name).toBe('Rua 24 de Outubro')
  })
  it('acha a casa pelo número', () => {
    const [a] = area.addresses.get('Rua dos Andradas')!
    for (const q of [`andradas ${a!.number}`, `Rua dos Andradas, ${a!.number}`, `rua dos andradas nº ${a!.number}`]) {
      expect(find(q)[0]).toMatchObject({ name: `Rua dos Andradas, ${a!.number}`, kind: 'endereço' })
      expect(find(q)[0]!.note).toBeUndefined()
    }
  })
  it('Avenida Otto Niemeyer, 1000 fica em cima da rua, com aviso de aproximado', () => {
    const [p] = find('avenida otto niemeyer 1000')
    expect(p).toMatchObject({ name: 'Avenida Otto Niemeyer, 1000', note: 'posição aproximada na rua' })
    const off = Math.min(...area.roads.filter((r) => r.name === 'Avenida Otto Niemeyer').map((r) => projectOn(r.coords, p!.at).off))
    expect(off).toBeLessThan(2)
  })
  it('esconde o número conhecido e a estimativa cai perto dele', () => {
    let bad = 0
    let n = 0
    for (const [street, list] of area.addresses) {
      if (list.length < 6 || !area.roads.some((r) => r.name === street)) continue
      const hidden = list[Math.floor(list.length / 2)]!
      const without = { ...area, addresses: new Map([[street, list.filter((a) => a.number !== hidden.number)]]) }
      const [p] = searchPlaces(without, places.filter((x) => x.name === street), `${street} ${hidden.number}`)
      if (p?.kind !== 'endereço') continue
      n++
      if (distance(ll(p.at), ll(hidden.at)) > 90) bad++
      if (n >= 250) break
    }
    expect(n).toBeGreaterThan(150)
    expect(bad / n).toBeLessThan(0.15)
  }, 60_000)
  it('endereço que não existe não vira lugar qualquer', () => {
    expect(find('rua que nao existe 80')).toEqual([])
  })
})

describe('rotas na cidade inteira', () => {
  it('todo lugar conhecido se alcança a partir de um bairro da Zona Sul, e se volta', () => {
    const home = find('avenida otto niemeyer 1000')[0]!
    for (const p of area.places) {
      const [go] = findRoutes(area.graph, home.at, p.at, area.signals, 1)
      const [back] = findRoutes(area.graph, p.at, home.at, area.signals, 1)
      expect(go, `ida ${p.name}`).toBeDefined()
      expect(back, `volta ${p.name}`).toBeDefined()
      const straight = distance(ll(home.at), ll(p.at))
      for (const r of [go!, back!]) expect(r.length).toBeLessThan(straight * 2.2 + 1500)
    }
  }, 60_000)
})
