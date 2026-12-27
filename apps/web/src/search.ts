import type { LngLat } from '@sinaleira/engine'
import type { Area } from './area.ts'

export interface Place { name: string; at: LngLat; kind: 'lugar' | 'rua' | 'endereço'; note?: string }

const KIND = /^(rua|r|avenida|av|travessa|tv|praca|pc|estrada|estr|alameda|largo|beco|acesso|viaduto)\.?\s+/
export const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
const bare = (s: string) => plain(s).replace(KIND, '')

const SAME: Record<string, string> = { dr: 'doutor', dra: 'doutora', prof: 'professor', gen: 'general', mal: 'marechal', cel: 'coronel', pres: 'presidente', sen: 'senador', eng: 'engenheiro', cap: 'capitao', des: 'desembargador', pe: 'padre', sta: 'santa', sto: 'santo', n: 'nossa', sra: 'senhora' }
/** 0 = é a rua; 1 = começa igual; 2 = contém todas as palavras; null = não é. */
function score(name: string, q: string): number | null {
  const n = bare(name)
  const words = bare(q).split(' ').map((w) => SAME[w.replace('.', '')] ?? w)
  const text = words.join(' ')
  if (n === text) return 0
  if (n.startsWith(text)) return 1
  const have = n.split(' ')
  return words.every((w) => have.some((h) => h.startsWith(w))) ? 2 : null
}

export function placesOf(area: Area): Place[] {
  const streets = new Map<string, Place>()
  for (const r of area.roads.slice(0, area.own)) if (r.name && !streets.has(r.name)) streets.set(r.name, { name: r.name, at: r.coords[Math.floor(r.coords.length / 2)]!, kind: 'rua' })
  return [...area.places.map((p): Place => ({ ...p, kind: 'lugar' })), ...[...streets.values(), ...area.streets.map((p): Place => ({ ...p, kind: 'rua' }))].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))]
}

const meters = (a: LngLat, b: LngLat) => Math.hypot((a[0] - b[0]) * 96_380, (a[1] - b[1]) * 111_320)

/**
 * Em Porto Alegre o número da casa é, em média, a distância em metros desde o começo da rua.
 * Com os números conhecidos por perto dá para achar um que não está no mapa.
 */
function locate(area: Area, street: string, number: number): Place | null {
  const known = area.addresses.get(street) ?? []
  const name = `${street}, ${number}`
  const exact = known.find((a) => a.number === number)
  if (exact) return { name, at: exact.at, kind: 'endereço' }
  const near = [...known].sort((a, b) => Math.abs(a.number - number) - Math.abs(b.number - number)).slice(0, 5)
  if (near.length < 2) return null
  let best: { at: LngLat; cost: number } | null = null
  for (const r of area.roads.slice(0, area.own)) {
    if (r.name !== street) continue
    for (let i = 1; i < r.coords.length; i++) {
      const [a, b] = [r.coords[i - 1]!, r.coords[i]!]
      const n = Math.max(1, Math.round(meters(a, b) / 4))
      for (let k = 0; k <= n; k++) {
        const at: LngLat = [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]
        let cost = 0
        for (const x of near) {
          const d = Math.abs(x.number - number)
          cost += Math.abs(meters(at, x.at) - d) / (d + 40)
        }
        if (!best || cost < best.cost) best = { at, cost }
      }
    }
  }
  // Números que não batem entre si: melhor não inventar um ponto.
  return best && best.cost / near.length < 0.6 ? { name, at: best.at, kind: 'endereço', note: 'posição aproximada na rua' } : null
}

/** "otto niemeyer 1000" acha a rua e o número, com ou sem acento, vírgula ou "Rua". */
export function searchPlaces(area: Area, places: Place[], query: string): Place[] {
  const m = query.trim().match(/^(.*?\D)[\s,]+(?:n[ºo°.]*\s*)?(\d{1,5})$/i)
  const rank = (q: string, kinds: Place['kind'][]) =>
    places.flatMap((p) => {
      const s = kinds.includes(p.kind) ? score(p.name, q) : null
      return s === null ? [] : [{ p, s: s + (p.kind === 'lugar' ? 0 : 0.5) }]
    }).sort((a, b) => a.s - b.s).slice(0, 30).map((x) => x.p)
  if (!m) return rank(query, ['lugar', 'rua'])
  const streets = rank(m[1]!, ['rua'])
  // Número de casa só existe para Porto Alegre.
  const houses = streets.filter((s) => !s.note).slice(0, 8).flatMap((s) => locate(area, s.name, Number(m[2])) ?? [])
  // Rua cujo nome tem número, como "24 de Outubro" ou "Rua 1160".
  return [...houses, ...rank(query, ['lugar', 'rua']), ...streets].slice(0, 30)
}
