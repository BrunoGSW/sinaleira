import { project, sectorOf } from '@sinaleira/engine'
import { queueObservation, forgetDetail, getDetail, getIntersections, openLive, type Approach as ApiApproach, type Box, type Detail, type Intersection } from './api.ts'
import type { Area } from './area.ts'
import { serverNow } from './clock.ts'
import { plural } from './words.ts'
import type { Approach, Known, World } from './world.ts'

const MIN_SPAN = 0.349

/** Dados de verdade: sinaleiras e modelos vêm da API, hora vem do servidor. */
export class LiveWorld implements World {
  readonly kind = 'live' as const
  readonly shares = true
  readonly area: Area
  status: 'loading' | 'ready' | 'error' = 'loading'
  private list: Intersection[] = []
  private readonly details = new Map<string, Detail>()
  private readonly asked = new Set<string>()
  private readonly listeners = new Set<() => void>()
  private loaded: Box | null = null
  private stop = () => {}

  constructor(area: Area) {
    this.area = area
    void this.load(area.bounds)
    // A faixa horária troca o plano: esquece tudo de tempos em tempos.
    setInterval(() => {
      this.loaded = null
      this.details.clear()
      this.asked.clear()
      void this.load(area.bounds)
    }, 10 * 60_000)
  }
  now = () => serverNow()
  record = queueObservation
  signals = () => this.list
  onChange(fn: () => void) {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }
  private tell() {
    for (const f of this.listeners) f()
  }

  async load(b: Box) {
    const l = this.loaded
    if (l && b[0] >= l[0] && b[1] >= l[1] && b[2] <= l[2] && b[3] <= l[3]) return
    if (b[2] - b[0] > MIN_SPAN || b[3] - b[1] > MIN_SPAN) return
    const grow = (a: number, z: number) => Math.min((z - a) * 0.4, (MIN_SPAN - (z - a)) / 2)
    const [x, y] = [grow(b[0], b[2]), grow(b[1], b[3])]
    const box: Box = [b[0] - x, b[1] - y, b[2] + x, b[3] + y]
    this.loaded = box
    try {
      this.list = await getIntersections(box)
      this.status = 'ready'
      this.stop()
      this.stop = openLive(box, (id) => {
        forgetDetail(id)
        this.asked.delete(id)
        this.detail(id)
      })
    } catch {
      this.loaded = null
      this.status = 'error'
    }
    this.tell()
  }

  private detail(id: string): Detail | null {
    if (!this.asked.has(id)) {
      this.asked.add(id)
      getDetail(id).then((d) => {
        this.details.set(id, d)
        this.tell()
      }, () => this.asked.delete(id))
    }
    return this.details.get(id) ?? null
  }

  nameOf = (id: string) => this.list.find((s) => s.id === id)?.name ?? 'Cruzamento sem nome'

  approaches(id: string): Approach[] {
    const s = this.list.find((x) => x.id === id)
    if (!s || s.level === 'none') return []
    return [...(this.detail(id)?.approaches ?? [])].sort((a, b) => Number(b.level === 'predicted') - Number(a.level === 'predicted') || b.n - a.n).map(({ sector }) => {
      const back = sector * 45 + 180
      const [far, near] = [project(s, back, 34), project(s, back, 12)]
      return { heading: sector * 45, strip: [[far.lon, far.lat], [near.lon, near.lat]] }
    })
  }

  known(id: string, heading: number): Known {
    const s = this.list.find((x) => x.id === id)
    if (!s || s.level === 'none') return { model: null, note: 'Ninguém passou por aqui com o app neste horário.' }
    const d = this.detail(id)
    const a = d?.approaches.find((x) => x.sector === sectorOf(heading))
    return { model: a?.model ?? null, note: d ? note(a, d.needed) : 'Carregando' }
  }
}

function note(a: ApiApproach | undefined, needed: Detail['needed']): string {
  if (!a || a.n === 0) return 'Ninguém passou neste sentido com o app neste horário.'
  if (a.level === 'rejected') return 'O tempo desta sinaleira varia demais para prever.'
  const seen = `${plural(a.n, 'passagem', 'passagens')} em ${plural(a.days, 'dia', 'dias')}`
  if (a.model) return `Previsão, confiança ${a.confidence === 'high' ? 'alta' : 'média'}. ${seen}. Não é informação oficial.`
  return a.n < needed.observations || a.days < needed.days ? `${seen}. Precisa de pelo menos ${needed.observations}, em ${needed.days} dias.` : `${seen}. ${a.reasons[0] ?? 'Ainda aprendendo'}.`
}
