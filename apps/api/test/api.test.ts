import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { predict, type PlanModel } from '@sinaleira/engine'
import { drive, makeSignal, MONDAY } from '../../../packages/engine/test/simulate.ts'
import { parseGeoJson, parseOverpass, store } from '../../../tools/import-signals.ts'
import { buildApp } from '../src/app.ts'
import { migrate, openDb, type Db } from '../src/db.ts'
import { contributorKey, issueDevice, verifyDevice } from '../src/tokens.ts'

const SECRET = 'segredo-de-teste'
let clock = MONDAY
let db: Db
let ctx: Awaited<ReturnType<typeof buildApp>>
const bbox = '-51.25,-30.08,-51.15,-30.0'

/** Resposta no formato do Overpass. Posições inventadas para o teste. */
const overpass: Parameters<typeof parseOverpass>[0] = {
  elements: [
    { type: 'node', id: 10, lat: -30.04, lon: -51.2, tags: { highway: 'traffic_signals' } },
    { type: 'node', id: 11, lat: -30.0401, lon: -51.2001, tags: { highway: 'traffic_signals' } },
    { type: 'node', id: 20, lat: -30.05, lon: -51.21, tags: { highway: 'traffic_signals' } },
    { type: 'node', id: 30, lat: -30.05, lon: -51.22, tags: { highway: 'crossing' } },
    { type: 'way', id: 1, nodes: [10, 20], tags: { highway: 'primary', name: 'Rua Teste A' } },
    { type: 'way', id: 2, nodes: [11], tags: { highway: 'primary', name: 'Rua Teste B' } },
  ],
}

beforeAll(async () => {
  db = await openDb(process.env.TEST_DATABASE_URL ? { url: process.env.TEST_DATABASE_URL } : {})
  await migrate(db)
  await store(db, parseOverpass(overpass), 'osm')
  ctx = await buildApp({ db, secret: SECRET, adminToken: 'adm', now: () => clock, fitDelay: 60_000 })
  await ctx.app.listen({ port: 0, host: '127.0.0.1' })
}, 60_000)
afterAll(async () => {
  await ctx.app.close()
  await db.close()
})

const get = async (url: string, headers = {}) => {
  const r = await ctx.app.inject({ url, headers })
  return { status: r.statusCode, body: r.json() }
}
const send = (observations: object[], token = issueDevice(SECRET)) =>
  ctx.app.inject({ method: 'POST', url: '/v1/observations', headers: { authorization: `Bearer ${token}` }, payload: { observations } })

describe('importação', () => {
  it('agrupa focos, junta nomes e ignora travessia', async () => {
    const { body } = await get(`/v1/intersections?bbox=${bbox}`)
    expect(body.intersections).toHaveLength(2)
    expect(body.intersections[0]).toMatchObject({ id: 'osm-10', name: 'Rua Teste A com Rua Teste B', level: 'none' })
  })
  it('recusa GeoJSON em metros', () => {
    expect(() => parseGeoJson({ features: [{ geometry: { type: 'Point', coordinates: [280000, 1670000] }, properties: {} }] }, 'eptc')).toThrow(/WGS84/)
  })
  it('migração roda uma vez só', async () => {
    expect(await migrate(db)).toEqual([])
  })
})

describe('observações', () => {
  it('exige aparelho válido', async () => {
    expect((await send([], 'x.y')).statusCode).toBe(400)
    const one = [{ signalId: 'osm-10', sector: 0, kind: 'pass', t: clock, sigma: 1, turn: 'through' }]
    expect((await send(one, 'x.y')).statusCode).toBe(401)
  })
  it('não guarda coordenada enviada junto do evento', async () => {
    const r = await send([{ signalId: 'osm-20', sector: 0, kind: 'pass', t: clock, sigma: 1, turn: 'through', lat: -30.05 }])
    // Campo desconhecido é descartado antes de chegar ao banco, que nem tem onde guardar.
    expect(r.json()).toEqual({ accepted: 1 })
    const cols = await db.query<{ column_name: string }>(`select column_name from information_schema.columns where table_name = 'observations'`)
    expect(cols.map((c) => c.column_name)).not.toContain('lat')
  })
  it('limita quanto um aparelho pesa e descarta repetição', async () => {
    const token = issueDevice(SECRET)
    const many = Array.from({ length: 12 }, (_, i) => ({ signalId: 'osm-20', sector: 1, kind: 'pass', t: clock - i * 60, sigma: 1, turn: 'through' }))
    const r = await send(many, token)
    expect(r.json().accepted).toBeGreaterThan(0)
    const again = await send([many[0]!], token)
    expect(again.json().accepted).toBe(0)
    const [c] = await db.query<{ m: number }>(`select max(n)::int m from (select count(*) n from observations where sector = 1 group by contributor, slot) q`)
    expect(c!.m).toBeLessThanOrEqual(6)
  })
  it('descarta futuro e passado distante', async () => {
    const r = await send([
      { signalId: 'osm-20', sector: 2, kind: 'pass', t: clock + 3600, sigma: 1, turn: 'through' },
      { signalId: 'osm-20', sector: 2, kind: 'pass', t: clock - 5 * 86400, sigma: 1, turn: 'through' },
      { signalId: 'nao-existe', sector: 2, kind: 'pass', t: clock, sigma: 1, turn: 'through' },
    ])
    expect(r.json().accepted).toBe(0)
  })
  it('código do colaborador muda a cada dia', () => {
    const id = verifyDevice(SECRET, issueDevice(SECRET))!
    expect(contributorKey(SECRET, id, 1)).not.toBe(contributorKey(SECRET, id, 2))
  })
})

describe('do evento à previsão', () => {
  it('aprende, avisa ao vivo, prevê e depois expira', async () => {
    const truth = makeSignal(77)
    const obs = drive(truth, 100, 10, 3).sort((a, b) => a.t - b.t)
    const address = ctx.app.server.address() as { port: number }
    const ws = new WebSocket(`ws://127.0.0.1:${address.port}/v1/live?bbox=${bbox}`)
    const messages: { type: string; id: string; level: string }[] = []
    ws.on('message', (m) => messages.push(JSON.parse(String(m))))
    await new Promise((r) => ws.once('open', r))

    let token = issueDevice(SECRET)
    for (const [i, o] of obs.entries()) {
      clock = o.t + 5
      if (i % 3 === 0) token = issueDevice(SECRET)
      await send([{ ...o, signalId: 'osm-10', sector: 2 }], token)
      if (i === 5) {
        await ctx.fitter.flush()
        const { body } = await get('/v1/intersections/osm-10')
        expect(body.approaches[0]).toMatchObject({ level: 'learning', model: null })
      }
    }
    await ctx.fitter.flush()
    clock = MONDAY + 14 * 86400 + 6.5 * 3600
    const { body } = await get('/v1/intersections/osm-10')
    expect(body.approaches).toHaveLength(1)
    expect(body.approaches[0]).toMatchObject({ sector: 2, level: 'predicted' })
    const model = body.approaches[0].model as PlanModel
    expect(model.cycle).toBe(truth.cycle)
    const p = predict(model, clock)
    if (p.state !== 'unsure') expect(p.state === 'green').toBe(truth.isOpen(clock))
    expect((await get(`/v1/intersections?bbox=${bbox}`)).body.intersections[0].level).toBe('predicted')
    await new Promise((r) => setTimeout(r, 50))
    expect(messages.at(-1)).toMatchObject({ type: 'approach', id: 'osm-10', level: 'predicted' })
    ws.close()

    // Outra faixa horária: o modelo da manhã não vale à tarde.
    clock = MONDAY + 14 * 86400 + 15 * 3600
    expect((await get('/v1/intersections/osm-10')).body.approaches).toHaveLength(0)
    // Um mês sem dado novo: some sozinho, sem reajuste.
    clock = MONDAY + 42 * 86400 + 6.5 * 3600
    expect((await get('/v1/intersections/osm-10')).body.approaches[0]).toMatchObject({ level: 'learning', model: null })
  }, 60_000)
})

describe('mapa e administração', () => {
  it('recusa área enorme ou malformada', async () => {
    expect((await get('/v1/intersections?bbox=-60,-40,-40,-20')).status).toBe(400)
    expect((await get('/v1/intersections?bbox=abc')).status).toBe(400)
  })
  it('painel fechado sem senha', async () => {
    expect((await get('/v1/admin/stats')).status).toBe(401)
    expect((await get('/v1/admin/stats', { authorization: 'Bearer adm' })).body.intersections).toMatchObject({ total: 2 })
  })
  it('correção manual fica registrada e sobrevive à reimportação', async () => {
    const r = await ctx.app.inject({ method: 'PATCH', url: '/v1/admin/intersections/osm-20', headers: { authorization: 'Bearer adm' }, payload: { name: 'Nome corrigido', lat: -30.0502, lon: -51.2102 } })
    expect(r.json()).toMatchObject({ name: 'Nome corrigido', lat: -30.0502 })
    const again = await store(db, parseOverpass(overpass), 'osm')
    expect(again.keptManual).toBe(1)
    expect((await get('/v1/intersections/osm-20')).body.name).toBe('Nome corrigido')
    expect(await db.query('select * from audit_log')).toHaveLength(1)
  })
})
