import { existsSync } from 'node:fs'
import cors from '@fastify/cors'
import rateLimit from '@fastify/rate-limit'
import fastifyStatic from '@fastify/static'
import websocket from '@fastify/websocket'
import { GATE, gateReasons, localDay, secondsToSlotEnd, slotKey, type EvidenceLevel, type PlanModel } from '@sinaleira/engine'
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify'
import type { Db } from './db.ts'
import { Fitter, HISTORY_DAYS } from './fitter.ts'
import { contributorKey, issueDevice, same, verifyDevice } from './tokens.ts'

export interface AppOptions {
  db: Db
  secret: string
  adminToken?: string
  /** Pasta do app web já compilado. */
  webDir?: string
  origins?: string[]
  now?: () => number
  fitDelay?: number
  logger?: boolean
}

const MAX_SPAN = 0.35
/** Um aparelho não pode dominar um modelo: máximo por aproximação, faixa e dia. */
const CAP_PER_DAY = 6
const BBOX = '^-?\\d+(\\.\\d+)?(,-?\\d+(\\.\\d+)?){3}$'

interface ObservationBody {
  signalId: string
  sector: number
  kind: 'pass' | 'stop'
  t: number
  sigma: number
  stoppedFrom?: number
  turn: 'through' | 'left' | 'right'
}

interface AssessmentRow {
  intersection_id: string
  sector: number
  slot: string
  level: EvidenceLevel
  confidence: 'high' | 'medium' | null
  reasons: string[]
  model: PlanModel | null
  n: number
  days: number
}

interface Box { w: number; s: number; e: number; n: number }

export async function buildApp(o: AppOptions) {
  const { db, secret } = o
  const now = o.now ?? (() => Date.now() / 1000)
  // Endereço IP e coordenadas não vão para o log.
  const app = Fastify({
    bodyLimit: 64 * 1024,
    logger: o.logger ? { serializers: { req: (r: FastifyRequest) => ({ method: r.method, route: r.routeOptions?.url }) } } : false,
  })
  const listeners = new Map<{ send(data: string): void }, Box>()

  const fitter = new Fitter(db, {
    now,
    ...(o.fitDelay === undefined ? {} : { delay: o.fitDelay }),
    onError: (e) => app.log.error(e),
    onChange: (k, a) => void announce(k.intersectionId, { type: 'approach', id: k.intersectionId, sector: k.sector, slot: k.slot, level: a.level }),
  })

  async function announce(id: string, message: object) {
    const [p] = await db.query<{ lat: number; lon: number }>('select st_y(geom::geometry) lat, st_x(geom::geometry) lon from intersections where id = $1', [id])
    if (!p) return
    const text = JSON.stringify(message)
    for (const [socket, b] of listeners) if (p.lon >= b.w && p.lon <= b.e && p.lat >= b.s && p.lat <= b.n) socket.send(text)
  }

  await app.register(cors, { origin: o.origins ?? false })
  // Operadora de celular põe muita gente atrás do mesmo IP: o limite é por aparelho quando há token válido.
  const deviceOf = (req: FastifyRequest) => verifyDevice(secret, req.headers.authorization?.replace(/^Bearer /, ''))
  await app.register(rateLimit, { max: 600, timeWindow: '1 minute', keyGenerator: (req) => deviceOf(req) ?? req.ip })
  await app.register(websocket, { options: { maxPayload: 1024 } })

  /** Modelo guardado pode ter vencido desde o último ajuste: confere de novo ao ler. */
  const fresh = (r: AssessmentRow): AssessmentRow => {
    if (r.level !== 'predicted' || !r.model) return { ...r, model: null }
    const reasons = gateReasons(r.model, now())
    return reasons.length ? { ...r, level: 'learning', confidence: null, reasons, model: null } : r
  }

  app.get('/v1/health', async () => {
    await db.query('select 1')
    return { ok: true, time: now(), fitQueue: fitter.pending }
  })

  app.post('/v1/devices', { config: { rateLimit: { max: 100, timeWindow: '1 hour', keyGenerator: (req: FastifyRequest) => req.ip } } }, async (_req, reply) => {
    return reply.code(201).send({ token: issueDevice(secret) })
  })

  app.get<{ Querystring: { bbox: string } }>('/v1/intersections', {
    schema: { querystring: { type: 'object', required: ['bbox'], properties: { bbox: { type: 'string', pattern: BBOX } } } },
  }, async (req, reply) => {
    const b = parseBox(req.query.bbox)
    if (!b) return reply.code(400).send({ error: 'Área inválida ou grande demais. Aproxime o mapa.' })
    const slot = slotKey(now())
    const rows = await db.query<{ id: string; name: string | null; lat: number; lon: number; a: AssessmentRow[] | null }>(
      `select i.id, i.name, st_y(i.geom::geometry) lat, st_x(i.geom::geometry) lon,
              (select jsonb_agg(to_jsonb(a) - 'fitted_at') from assessments a where a.intersection_id = i.id and a.slot = $5) a
       from intersections i
       where i.status = 'active' and i.geom && st_makeenvelope($1, $2, $3, $4, 4326)::geography
       order by i.id limit 3000`,
      [b.w, b.s, b.e, b.n, slot],
    )
    return {
      slot,
      time: now(),
      intersections: rows.map((r) => ({ id: r.id, name: r.name, lat: r.lat, lon: r.lon, level: bestLevel((r.a ?? []).map(fresh)) })),
    }
  })

  app.get<{ Params: { id: string } }>('/v1/intersections/:id', async (req, reply) => {
    const [i] = await db.query<{ id: string; name: string | null; lat: number; lon: number; source: string }>(
      `select id, name, st_y(geom::geometry) lat, st_x(geom::geometry) lon, source from intersections where id = $1 and status = 'active'`, [req.params.id])
    if (!i) return reply.code(404).send({ error: 'Cruzamento não encontrado.' })
    const slot = slotKey(now())
    const rows = await db.query<AssessmentRow>('select * from assessments where intersection_id = $1 order by sector, slot', [i.id])
    return {
      ...i,
      slot,
      time: now(),
      validFor: secondsToSlotEnd(now()),
      needed: { observations: GATE.minObservations, days: GATE.minDays },
      approaches: rows.filter((r) => r.slot === slot).map(fresh).map(({ sector, level, confidence, reasons, model, n, days }) => ({ sector, level, confidence, reasons, model, n, days })),
      history: rows.map(fresh).map((r) => ({ sector: r.sector, slot: r.slot, level: r.level, n: r.n, days: r.days, cycle: r.model?.cycle ?? null })),
    }
  })

  app.post<{ Body: { observations: ObservationBody[] } }>('/v1/observations', {
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    schema: {
      body: {
        type: 'object', required: ['observations'], additionalProperties: false,
        properties: {
          observations: {
            type: 'array', minItems: 1, maxItems: 50,
            items: {
              type: 'object', additionalProperties: false, required: ['signalId', 'sector', 'kind', 't', 'sigma', 'turn'],
              properties: {
                signalId: { type: 'string', maxLength: 64 }, sector: { type: 'integer', minimum: 0, maximum: 7 },
                kind: { enum: ['pass', 'stop'] }, t: { type: 'number' }, sigma: { type: 'number', minimum: 0.5, maximum: 10 },
                stoppedFrom: { type: 'number' }, turn: { enum: ['through', 'left', 'right'] },
              },
            },
          },
        },
      },
    },
  }, async (req, reply) => {
    const device = deviceOf(req)
    if (!device) return reply.code(401).send({ error: 'Aparelho não reconhecido.' })
    let accepted = 0
    for (const b of req.body.observations) {
      if (b.t > now() + 60 || b.t < now() - 2 * 86400) continue
      if (b.kind === 'stop' && !(b.stoppedFrom !== undefined && b.stoppedFrom < b.t && b.t - b.stoppedFrom <= 600)) continue
      const day = localDay(b.t)
      const slot = slotKey(b.t)
      const contributor = contributorKey(secret, device, day)
      const inserted = await db.query<{ id: number }>(
        `insert into observations (intersection_id, sector, slot, kind, t, sigma, stopped_from, turn, contributor, local_day)
         select i.id, $2, $3, $4, $5, $6, $7, $8, $9, $10 from intersections i
         where i.id = $1 and i.status = 'active'
           and (select count(*) from observations where contributor = $9 and intersection_id = $1 and sector = $2 and slot = $3) < ${CAP_PER_DAY}
           and not exists (select 1 from observations where contributor = $9 and intersection_id = $1 and abs(t - $5) < 20)
         returning id`,
        [b.signalId, b.sector, slot, b.kind, b.t, b.sigma, b.kind === 'stop' ? b.stoppedFrom : null, b.turn, contributor, day],
      )
      if (!inserted.length) continue
      accepted++
      if (b.turn === 'through') fitter.add({ intersectionId: b.signalId, sector: b.sector, slot })
    }
    return reply.code(202).send({ accepted })
  })

  app.get<{ Querystring: { bbox: string } }>('/v1/live', { websocket: true }, (socket, req) => {
    const b = new RegExp(BBOX).test(req.query.bbox ?? '') ? parseBox(req.query.bbox) : null
    if (!b) return socket.close(1008, 'bbox')
    listeners.set(socket, b)
    socket.on('close', () => listeners.delete(socket))
  })

  const admin = async (req: FastifyRequest, reply: FastifyReply) => {
    const token = req.headers.authorization?.replace(/^Bearer /, '') ?? ''
    if (!o.adminToken || !same(token, o.adminToken)) return reply.code(401).send({ error: 'Acesso restrito.' })
  }

  app.get('/v1/admin/stats', { preHandler: admin }, async () => {
    const [i] = await db.query(`select count(*)::int total, count(*) filter (where status = 'active')::int active from intersections`)
    const levels = await db.query('select level, count(*)::int approaches from assessments group by level order by level')
    const [obs] = await db.query('select count(*)::int total, count(*) filter (where t > $1)::int last24h, count(distinct contributor) filter (where t > $1)::int contributors24h from observations', [now() - 86400])
    const [quality] = await db.query(`select sum((model->'backtest'->>'hits')::int)::int hits, sum((model->'backtest'->>'n')::int)::int n from assessments where level = 'predicted'`)
    return { intersections: i, levels, observations: obs, backtest: quality, connected: listeners.size, fitQueue: fitter.pending }
  })

  app.patch<{ Params: { id: string }; Body: { name?: string; lat?: number; lon?: number; status?: 'active' | 'removed' } }>('/v1/admin/intersections/:id', {
    preHandler: admin,
    schema: {
      body: {
        type: 'object', additionalProperties: false, minProperties: 1, dependencies: { lat: ['lon'], lon: ['lat'] },
        properties: { name: { type: 'string', minLength: 1, maxLength: 120 }, lat: { type: 'number', minimum: -90, maximum: 90 }, lon: { type: 'number', minimum: -180, maximum: 180 }, status: { enum: ['active', 'removed'] } },
      },
    },
  }, async (req, reply) => {
    const read = `select id, name, status, st_y(geom::geometry) lat, st_x(geom::geometry) lon from intersections where id = $1`
    const [before] = await db.query(read, [req.params.id])
    if (!before) return reply.code(404).send({ error: 'Cruzamento não encontrado.' })
    const { name, lat, lon, status } = req.body
    await db.query(
      `update intersections set name = coalesce($2, name), status = coalesce($3, status), edited_at = now(), updated_at = now(),
         geom = case when $4::float8 is null then geom else st_setsrid(st_makepoint($5::float8, $4::float8), 4326)::geography end
       where id = $1`,
      [req.params.id, name ?? null, status ?? null, lat ?? null, lon ?? null],
    )
    const [after] = await db.query(read, [req.params.id])
    await db.query('insert into audit_log (action, target, before, after) values ($1, $2, $3, $4)', ['intersection.update', req.params.id, JSON.stringify(before), JSON.stringify(after)])
    return after
  })

  if (o.webDir && existsSync(o.webDir)) await app.register(fastifyStatic, { root: o.webDir })

  const purge = () => db.query('delete from observations where t < $1', [now() - (HISTORY_DAYS + 2) * 86400]).catch((e) => app.log.error(e))
  await purge()
  const daily = setInterval(purge, 86400_000)
  daily.unref()
  app.addHook('onClose', async () => {
    clearInterval(daily)
    await fitter.close()
  })
  return { app, fitter }
}

function parseBox(text: string): Box | null {
  const [w, s, e, n] = text.split(',').map(Number) as [number, number, number, number]
  if (!(w < e && s < n) || e - w > MAX_SPAN || n - s > MAX_SPAN) return null
  return { w, s, e, n }
}

const RANK: EvidenceLevel[] = ['predicted', 'learning', 'rejected']
function bestLevel(rows: { level: EvidenceLevel }[]): EvidenceLevel {
  return RANK.find((l) => rows.some((r) => r.level === l)) ?? 'none'
}
