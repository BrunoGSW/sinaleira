/**
 * Importa a localização dos semáforos para o banco.
 *   node tools/import-signals.ts --source eptc      cadastro oficial que já vem no projeto
 *   node tools/import-signals.ts --source osm       OpenStreetMap, pela internet
 *   node tools/import-signals.ts --source file --file semaforos.geojson --origin eptc
 * Pare a API antes quando usar o banco embutido (.data/db só abre em um processo).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { migrate, openDb, type Db } from '../apps/api/src/db.ts'
import { fromRegistry } from '../apps/web/src/words.ts'
import { clusterSignals } from '../packages/engine/src/index.ts'

export interface RawSignal { id: string; lat: number; lon: number; streets: string[] }

const QUERY = `[out:json][timeout:120];
area["name"="Porto Alegre"]["boundary"="administrative"]["admin_level"="8"]->.a;
node["highway"="traffic_signals"](area.a)->.s;
.s out body;
way(bn.s)["highway"]["name"];
out body;`

interface OverpassElement { type: string; id: number; lat?: number; lon?: number; tags?: Record<string, string>; nodes?: number[] }

export function parseOverpass(json: { elements: OverpassElement[] }): RawSignal[] {
  const streets = new Map<number, Set<string>>()
  for (const e of json.elements)
    if (e.type === 'way' && e.tags?.name) for (const n of e.nodes ?? []) (streets.get(n) ?? streets.set(n, new Set()).get(n)!).add(e.tags.name)
  return json.elements
    .filter((e) => e.type === 'node' && e.tags?.highway === 'traffic_signals')
    .map((e) => ({ id: `osm-${e.id}`, lat: e.lat!, lon: e.lon!, streets: [...(streets.get(e.id) ?? [])] }))
}

export function parseGeoJson(json: { features: { id?: string | number; geometry: { type: string; coordinates: number[] } | null; properties: Record<string, unknown> | null }[] }, origin: string): RawSignal[] {
  const out: RawSignal[] = []
  json.features.forEach((f, i) => {
    if (f.geometry?.type !== 'Point') return
    const [lon, lat] = f.geometry.coordinates as [number, number]
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new Error('Coordenadas fora de graus. Converta o arquivo para WGS84 (EPSG:4326) antes.')
    const p = f.properties ?? {}
    const name = typeof p.description === 'string' ? fromRegistry(p.description) || 'Travessia de pedestres' : (p.nome ?? p.NOME ?? p.name ?? p.local ?? p.LOCAL)
    const id = p.code ?? f.id ?? p.id ?? p.ID ?? p.OBJECTID ?? i
    out.push({ id: `${origin}-${id}`, lat, lon, streets: name ? [String(name)] : [] })
  })
  return out
}

export async function store(db: Db, raw: RawSignal[], origin: string) {
  const groups = clusterSignals(raw)
  let kept = 0
  for (const g of groups) {
    const names = [...new Set(g.members.flatMap((m) => m.streets.flatMap((x) => x.split(' com '))))]
    const rows = await db.query(
      `insert into intersections (id, name, geom, source, source_ref)
       values ($1, $2, st_setsrid(st_makepoint($3::float8, $4::float8), 4326)::geography, $5, $6)
       on conflict (id) do update set name = excluded.name, geom = excluded.geom, source_ref = excluded.source_ref, updated_at = now()
       where intersections.edited_at is null returning id`,
      [g.members[0]!.id, names.slice(0, 3).join(' com ') || null, g.lon, g.lat, origin, JSON.stringify({ ids: g.members.map((m) => m.id) })],
    )
    if (!rows.length) kept++
  }
  return { points: raw.length, intersections: groups.length, unnamed: groups.filter((g) => !g.members.some((m) => m.streets.length)).length, keptManual: kept }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values: v } = parseArgs({ options: { source: { type: 'string', default: 'eptc' }, file: { type: 'string' }, origin: { type: 'string', default: 'eptc' }, db: { type: 'string', default: '.data/db' } } })
  let raw: RawSignal[]
  if (v.source === 'osm') {
    let text: string
    if (v.file) text = readFileSync(v.file, 'utf8')
    else {
      const r = await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', body: new URLSearchParams({ data: QUERY }), headers: { 'user-agent': 'sinaleira-import/0.1' } })
      if (!r.ok) throw new Error(`Overpass respondeu ${r.status}. Tente de novo em alguns minutos.`)
      text = await r.text()
      mkdirSync('.data', { recursive: true })
      writeFileSync('.data/osm-signals.json', text)
    }
    raw = parseOverpass(JSON.parse(text))
  } else {
    if (!v.file && v.source !== 'eptc') throw new Error('Informe --file.')
    raw = parseGeoJson(JSON.parse(readFileSync(v.file ?? fileURLToPath(new URL('../data/semaforos-eptc.geojson', import.meta.url)), 'utf8')), v.origin)
  }
  if (!raw.length) throw new Error('Nenhum semáforo na resposta. Nada foi alterado.')
  const db = await openDb(process.env.DATABASE_URL ? { url: process.env.DATABASE_URL } : { dir: v.db })
  await migrate(db)
  console.log(JSON.stringify(await store(db, raw, v.source === 'osm' ? 'osm' : v.origin)))
  await db.close()
}
