/**
 * Mede a precisão da localização dirigindo rotas reais de Porto Alegre com GPS ruim de propósito.
 *   node tools/validate-gps.ts --routes 12 --sigma 5,10,18
 * Compara o GPS puro com o rastreador do app, sem rota e com rota.
 */
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { unpack } from '../apps/web/src/area.ts'
import { clusterSignals, distance, findRoutes, projectOn, Tracker, type LngLat, type Route } from '../packages/engine/src/index.ts'
import { driveRoute, readGps } from '../packages/engine/test/gps.ts'
import { rng } from '../packages/engine/test/simulate.ts'

const { values: v } = parseArgs({ options: { routes: { type: 'string', default: '12' }, sigma: { type: 'string', default: '5,10,18' }, seed: { type: 'string', default: '4' }, delay: { type: 'string', default: '0.7' }, worst: { type: 'string' } } })
const area = unpack(JSON.parse(readFileSync('apps/web/public/cidade/mapa.json', 'utf8')))
const signals = clusterSignals(area.signals).map((c) => ({ id: c.members[0]!.id, lat: c.lat, lon: c.lon }))
const u = rng(Number(v.seed))
const roads = area.roads.filter((r) => r.cls >= 2 && r.name)
const spot = (): LngLat => {
  const r = roads[u.int(0, roads.length - 1)]!
  return r.coords[u.int(0, r.coords.length - 1)]!
}
const routes: Route[] = []
while (routes.length < Number(v.routes)) {
  const [r] = findRoutes(area.graph, spot(), spot(), signals, 1)
  if (r && r.length > 2500 && r.length < 14_000) routes.push(r)
}
const q = (l: number[], p: number) => [...l].sort((a, b) => a - b)[Math.floor(l.length * p)] ?? NaN
const why = new Map<string, number>()
const m = (a: LngLat, b: LngLat) => distance({ lon: a[0], lat: a[1] }, { lon: b[0], lat: b[1] })
const names = (e: number) => area.graph.roads[area.graph.edges[e]!.road]!
const delay = Number(v.delay)
/** Trecho da rota no metro `s`. O primeiro começa no meio da quadra. */
const under = (r: (typeof routes)[number], s: number) => {
  let end = area.graph.edges[r.edges[0]!]!.length - projectOn(area.graph.edges[r.edges[0]!]!.coords, r.coords[0]!).along
  for (let i = 0; i < r.edges.length - 1; i++) {
    if (s <= end) return r.edges[i]!
    end += area.graph.edges[r.edges[i + 1]!]!.length
  }
  return r.edges.at(-1)!
}

console.log(`${routes.length} rotas, ${(routes.reduce((s, r) => s + r.length, 0) / 1000).toFixed(0)} km. Leitura por segundo, chega ${delay} s atrasada.`)
console.log('erro do GPS | modo          | erro mediano | pior 5% | rua certa | sentido certo')
for (const sigma of v.sigma.split(',').map(Number)) {
  const rows = new Map<string, { err: number[]; street: number; way: number; n: number; seen: number }>()
  const row = (k: string) => rows.get(k) ?? rows.set(k, { err: [], street: 0, way: 0, n: 0, seen: 0 }).get(k)!
  routes.forEach((r, k) => {
    const truth = driveRoute(r, k + 1)
    const fixes = readGps(truth, k + 1, { sigma, jump: 0.004 })
    for (const mode of ['GPS puro', 'app sem rota', 'app com rota'] as const) {
      const tr = new Tracker(area.graph)
      if (mode === 'app com rota') tr.setRoute(r.edges)
      const cell = row(mode)
      let f = 0
      let miss = 0
      for (let i = 30; i < truth.length; i += 3) {
        const now = truth[i]!
        while (f < fixes.length && fixes[f]!.t + delay <= now.t) tr.push(fixes[f++]!)
        if (!f) continue
        const last = fixes[f - 1]!
        const l = tr.at(now.t)!
        const p: LngLat = mode === 'GPS puro' ? [last.lon, last.lat] : l.point
        cell.err.push(m(p, now.at))
        cell.n++
        // Rua verdadeira: a do trecho da rota sob o carro.
        const on = under(r, now.s)
        if (mode === 'GPS puro') continue
        cell.seen++
        const ok = l.edge !== null && (names(l.edge).name === names(on).name || names(l.edge) === names(on))
        cell.street += Number(ok)
        cell.way += Number(l.heading !== null && Math.abs(((l.heading - now.heading + 540) % 360) - 180) < 60)
        miss += Number(!ok)
        if (!ok && v.worst) why.set(`${names(on).name || '?'} → ${l.edge === null ? 'fora de rua' : names(l.edge).name || '(sem nome)'}`, (why.get(`${names(on).name || '?'} → ${l.edge === null ? 'fora de rua' : names(l.edge).name || '(sem nome)'}`) ?? 0) + 1)
      }
      if (v.worst && miss > 60) console.log(`  rota ${k} ${mode}: ${miss} de ${Math.round(truth.length / 3)} fora da rua`)
    }
  })
  for (const [k, c] of rows) console.log(`${String(sigma).padStart(8)} m  | ${k.padEnd(13)} | ${q(c.err, 0.5).toFixed(1).padStart(8)} m   | ${q(c.err, 0.95).toFixed(0).padStart(4)} m  | ${k === 'GPS puro' ? '      -  ' : `${((c.street / c.seen) * 100).toFixed(1).padStart(7)} %`} | ${k === 'GPS puro' ? '-' : `${((c.way / c.seen) * 100).toFixed(1)} %`}`)
}
if (v.worst) console.log([...why].sort((a, b) => b[1] - a[1]).slice(0, 25))
