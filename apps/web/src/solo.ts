import { assess, clusterSignals, sectorOf, slotKey, type Assessment, type DetectedObservation, type Observation } from '@sinaleira/engine'
import type { Area, AreaSignal } from './area.ts'
import { serverNow } from './clock.ts'
import { approachesOf, registryName } from './sim.ts'
import { read, write } from './storage.ts'
import { plural } from './words.ts'
import type { Approach, Known, Sig, World } from './world.ts'

const DAYS = 42
const NEED = { n: 12, days: 3 }
type Row = [id: string, sector: number, kind: 0 | 1, t: number, sigma: number, stopped: number, turn: Observation['turn']]

function saved(): Row[] {
  try {
    const l = JSON.parse(read('passagens') ?? '[]') as unknown
    return Array.isArray(l) ? (l as Row[]) : []
  } catch {
    return []
  }
}

/**
 * Sem servidor: as sinaleiras vêm do cadastro que está no app, e os tempos são aprendidos
 * só com as passagens deste aparelho. Nada sai dele.
 */
export class SoloWorld implements World {
  readonly kind = 'live' as const
  readonly shares = false
  readonly area: Area
  private readonly list: Sig[]
  private readonly home = new Map<string, AreaSignal>()
  private readonly rows: Row[]
  private readonly results = new Map<string, Assessment | null>()
  private readonly legs = new Map<string, Approach[]>()
  private readonly names = new Map<string, string>()
  private readonly listeners = new Set<() => void>()
  private worker: Worker | null = null
  private readonly run: (key: string, o: Observation[], now: number) => void

  constructor(area: Area, worker: (() => Worker) | null) {
    this.area = area
    this.list = clusterSignals(area.signals.filter((s) => !s.exact)).map((c) => {
      const first = c.members[0]!
      this.home.set(first.id, first)
      return { id: first.id, lat: c.lat, lon: c.lon }
    })
    // As de Florianópolis já vêm no ponto exato da rua: juntar tiraria do lugar.
    for (const s of area.signals) if (s.exact) {
      this.home.set(s.id, s)
      this.list.push(s)
    }
    const old = this.now() - DAYS * 86_400
    this.rows = saved().filter((r) => r[3] > old)
    const done = (key: string, a: Assessment) => {
      this.results.set(key, a)
      for (const f of this.listeners) f()
    }
    this.run = (key, observations, now) => {
      if (!worker) return done(key, assess(observations, now))
      if (!this.worker) {
        this.worker = worker()
        this.worker.onmessage = (e: MessageEvent<{ key: string; assessment: Assessment }>) => done(e.data.key, e.data.assessment)
      }
      this.worker.postMessage({ key, observations, now })
    }
  }

  now = () => serverNow()
  signals = () => this.list
  onChange(fn: () => void) {
    this.listeners.add(fn)
    return () => void this.listeners.delete(fn)
  }
  get passes() {
    return this.rows.length
  }

  /** Uma passagem medida agora. Fica no aparelho e refaz a conta daquele sentido. */
  record(o: DetectedObservation) {
    this.rows.push([o.signalId, o.sector, o.kind === 'pass' ? 0 : 1, Math.round(o.t * 10) / 10, Math.round(o.sigma * 10) / 10, o.stoppedFrom ? Math.round(o.stoppedFrom * 10) / 10 : 0, o.turn])
    if (this.rows.length > 8000) this.rows.splice(0, this.rows.length - 8000)
    write('passagens', JSON.stringify(this.rows))
    this.results.delete(`${o.signalId}|${o.sector}|${slotKey(o.t)}`)
    for (const f of this.listeners) f()
  }
  forget() {
    this.rows.length = 0
    this.results.clear()
    write('passagens', '[]')
    for (const f of this.listeners) f()
  }

  nameOf(id: string): string {
    let n = this.names.get(id)
    if (!n) this.names.set(id, (n = registryName(this.area, this.home.get(id))))
    return n
  }
  approaches(id: string): Approach[] {
    const s = this.home.get(id)
    if (!s) return []
    let l = this.legs.get(id)
    if (!l) this.legs.set(id, (l = approachesOf(this.area, s).list))
    return l
  }

  known(id: string, heading: number): Known {
    const slot = slotKey(this.now())
    const sector = sectorOf(heading)
    const key = `${id}|${sector}|${slot}`
    let a = this.results.get(key)
    if (a === undefined) {
      const mine = this.rows.filter((r) => r[0] === id && r[1] === sector && slotKey(r[3]) === slot)
      if (!mine.length) return { model: null, note: 'Você ainda não passou neste sentido, neste horário, com o app.' }
      this.results.set(key, (a = null))
      this.run(key, mine.map((r) => ({ kind: r[2] ? 'stop' : 'pass', t: r[3], sigma: r[4], turn: r[6], ...(r[5] ? { stoppedFrom: r[5] } : {}) })), this.now())
      a = this.results.get(key) ?? null
    }
    if (!a) return { model: null, note: 'Calculando.' }
    const seen = `${plural(a.n, 'passagem sua', 'passagens suas')} em ${plural(a.days, 'dia', 'dias')}`
    if (a.model) return { model: a.model, note: `Previsão feita com ${seen}. Não é informação oficial.` }
    if (a.level === 'rejected') return { model: null, note: 'O tempo desta sinaleira varia demais para prever.' }
    return { model: null, note: a.n < NEED.n || a.days < NEED.days ? `${seen}. A cor aparece a partir de ${NEED.n}, em ${NEED.days} dias.` : `${seen}. ${a.reasons[0] ?? 'Ainda aprendendo'}.` }
  }
}
