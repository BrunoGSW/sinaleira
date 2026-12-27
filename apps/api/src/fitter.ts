import { Worker } from 'node:worker_threads'
import type { Assessment, Observation } from '@sinaleira/engine'
import type { Db } from './db.ts'

export const HISTORY_DAYS = 42

export interface ApproachKey {
  intersectionId: string
  sector: number
  slot: string
}

/** Reajusta só as aproximações que receberam dado novo, fora da thread que atende o app. */
export class Fitter {
  private readonly queue = new Map<string, ApproachKey>()
  private timer: NodeJS.Timeout | null = null
  private running: Promise<void> | null = null
  private worker: Worker | null = null
  private seq = 0
  private readonly db: Db
  private readonly onChange: (k: ApproachKey, a: Assessment) => void
  private readonly delay: number
  private readonly now: () => number
  private readonly onError: (e: unknown) => void

  constructor(db: Db, opts: { onChange: (k: ApproachKey, a: Assessment) => void; onError: (e: unknown) => void; now: () => number; delay?: number }) {
    this.db = db
    this.onChange = opts.onChange
    this.onError = opts.onError
    this.now = opts.now
    this.delay = opts.delay ?? 2000
  }

  get pending(): number {
    return this.queue.size
  }

  add(k: ApproachKey): void {
    this.queue.set(`${k.intersectionId}|${k.sector}|${k.slot}`, k)
    if (!this.timer && !this.running) this.timer = setTimeout(() => void this.flush(), this.delay)
  }

  /** Processa tudo que está na fila. */
  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (this.running) return this.running
    this.running = this.drain().finally(() => {
      this.running = null
      if (this.queue.size) this.timer = setTimeout(() => void this.flush(), this.delay)
    })
    return this.running
  }

  private async drain(): Promise<void> {
    for (const [id, k] of this.queue) {
      this.queue.delete(id)
      try {
        await this.fitOne(k)
      } catch (e) {
        this.onError(e)
      }
    }
  }

  private async fitOne(k: ApproachKey): Promise<void> {
    const now = this.now()
    const rows = await this.db.query<{ kind: 'pass' | 'stop'; t: number; sigma: number; stopped_from: number | null; turn: Observation['turn'] }>(
      `select kind, t, sigma, stopped_from, turn from observations
       where intersection_id = $1 and sector = $2 and slot = $3 and t > $4 order by t desc limit 600`,
      [k.intersectionId, k.sector, k.slot, now - HISTORY_DAYS * 86400],
    )
    const a = await this.assess(rows.map((r) => ({ kind: r.kind, t: r.t, sigma: r.sigma, turn: r.turn, ...(r.stopped_from === null ? {} : { stoppedFrom: r.stopped_from }) })), now)
    await this.db.query(
      `insert into assessments (intersection_id, sector, slot, level, confidence, reasons, model, n, days, fitted_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       on conflict (intersection_id, sector, slot) do update set
         level = excluded.level, confidence = excluded.confidence, reasons = excluded.reasons,
         model = excluded.model, n = excluded.n, days = excluded.days, fitted_at = excluded.fitted_at`,
      [k.intersectionId, k.sector, k.slot, a.level, a.confidence, JSON.stringify(a.reasons), a.model ? JSON.stringify(a.model) : null, a.n, a.days, now],
    )
    this.onChange(k, a)
  }

  private assess(observations: Observation[], now: number): Promise<Assessment> {
    this.worker ??= new Worker(new URL('./fit-worker.ts', import.meta.url))
    const w = this.worker
    w.unref()
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      const clean = () => {
        w.off('message', msg)
        w.off('error', err)
      }
      const msg = (m: { id: number; assessment: Assessment }) => {
        if (m.id !== id) return
        clean()
        resolve(m.assessment)
      }
      const err = (e: unknown) => {
        clean()
        this.worker = null
        reject(e as Error)
      }
      w.on('message', msg)
      w.on('error', err)
      w.postMessage({ id, observations, now })
    })
  }

  async close(): Promise<void> {
    if (this.timer) clearTimeout(this.timer)
    this.queue.clear()
    await this.running
    await this.worker?.terminate()
  }
}
