import { advise, angleDiff, bands, CRUISE, forecast, headingAt, legAt, pointAt, predict, projectOn, slice, type Advice, type Forecast, type Located, type LngLat, type Route, type Step } from '@sinaleira/engine'
import type { Alert, Highway } from './area.ts'
import { signAt, stopsOn, warnAt, type Stop } from './stops.ts'
import { lightOf, type Light } from './words.ts'
import { modelFor, type World } from './world.ts'

export interface NextSignal { id: string; meters: number; at: LngLat; light: Light; arrival: { tone: 'green' | 'red' | 'amber' | 'unknown'; text: string } }
export interface AlertAhead { spot: Alert; meters: number }
export type StepAhead = Step & { meters: number; sign: Highway['exits'][number] | null }
export interface TripView {
  speed: number
  limit: number
  street: string
  step: StepAhead | null
  /** Curva logo depois da próxima. */
  then: Step | null
  alert: AlertAhead | null
  next: NextSignal[]
  /** O que vem na estrada, do mais perto ao mais longe. Vazio na cidade. */
  road: (Stop & { meters: number })[]
  meters: number
  forecast: Forecast
  advice: Advice | null
  stops: number
  waited: number
  done: boolean
}

const STOP_LINE = 11
/** Sinaleira mais longe que isso não interessa agora: na estrada o espaço é do que vem antes. */
const SOON = 3000
/** Conselho de velocidade só para o que está perto: de longe, a conta não significa nada. */
const TIP = 1500
/** De quantos em quantos metros o resto da rota é redesenhado. */
const PIECE = 5000
const ACCEL = 2
const BRAKE = 2.6
const HARD = 3.6
const TURN_SPEED = 5.5

/** Uma viagem em andamento. Na simulação anda sozinha e respeita a sinaleira; na rua segue o GPS. */
export class Trip {
  readonly route: Route
  s = 0
  v = 0
  heading: number
  private stops = 0
  private waited = 0
  private standing = false
  private readonly world: World
  private off = 0
  private readonly edges: Set<number>
  readonly spots: Stop[]
  private readonly signs = new Map<Step, Highway['exits'][number] | null>()

  constructor(world: World, route: Route, before: Trip | null = null) {
    this.v = before?.v ?? 0
    this.world = world
    this.route = route
    this.heading = headingAt(route, 0)
    this.edges = new Set(route.edges)
    this.spots = stopsOn(route, world.area.alerts)
    for (const x of route.steps) this.signs.set(x, signAt(route, x.s, world.area.highway?.exits ?? []))
  }

  get position(): LngLat {
    return pointAt(this.route, this.s)
  }

  /**
   * Leitura nova do GPS, já encaixada na rua. Devolve `true` quando o carro saiu da rota de verdade:
   * três leituras seguidas em outra rua, ou longe de qualquer rua da rota.
   */
  check(l: Located): boolean {
    if (l.speed < 1.5 || l.lost) return false
    const p = this.near(l.point)
    const other = l.edge !== null && !this.edges.has(l.edge) && (p.off > 18 || (l.heading !== null && Math.abs(angleDiff(headingAt(this.route, p.along), l.heading)) > 60))
    this.off = other || p.off > 55 ? this.off + 1 : 0
    return this.off >= 3
  }

  /** A mesma avenida pode aparecer duas vezes na rota: procura só perto de onde o carro já está. */
  private near(at: LngLat) {
    const from = Math.max(0, this.s - 70)
    const to = Math.min(this.route.length, this.s + 160 + this.v * 4)
    const p = projectOn(slice(this.route, from, to), at)
    if (p.off < 45) return { off: p.off, along: from + p.along }
    const all = projectOn(this.route.coords, at)
    return { off: all.off, along: all.along }
  }

  /** Quadro a quadro na rua: anda na velocidade do GPS e corrige a diferença aos poucos, sem pular nem voltar. */
  follow(l: Located, dt: number) {
    const p = this.near(l.point)
    this.v = l.speed
    if (p.off < 55) {
      const gap = p.along - this.s
      if (Math.abs(gap) > 60) this.s = p.along
      else this.s += Math.max(gap > -18 ? 0 : -Infinity, Math.min(l.speed * dt * 2.2 + 0.4 * dt, l.speed * dt + gap * (1 - Math.exp(-dt * 1.8))))
    }
    this.s = Math.min(this.route.length, this.s)
    this.heading = headingAt(this.route, this.s + 3, 12)
  }

  step(dt: number) {
    if (this.s >= this.route.length - 4) {
      this.v = 0
      return
    }
    this.drive(dt)
    this.s = Math.min(this.route.length, this.s + this.v * dt)
    this.heading = headingAt(this.route, this.s + 3, 12)
  }

  private drive(dt: number) {
    const now = this.world.now()
    const limit = legAt(this.route, this.s).speed
    const tip = advise(this.ahead(), now, limit)
    let target = Math.min(limit * 0.96, tip ? tip.speed / 3.6 : limit)
    const slowFor = (at: number, v: number, a: number) => {
      const d = at - this.s
      if (d >= 0) target = Math.min(target, Math.sqrt(v * v + 2 * a * d))
    }
    for (const x of this.route.steps) {
      if (x.s <= this.s - 6 || x.s > this.s + 90) continue
      slowFor(Math.max(this.s, x.s), x.turn === 'arrive' ? 0 : x.turn.startsWith('slight') ? 9 : TURN_SPEED, BRAKE * 0.7)
    }
    let red = false
    for (const x of this.route.signals) {
      const d = x.s - STOP_LINE - this.s
      if (d < -3 || d > 130) continue
      const m = this.world.known(x.id, x.heading).model
      if (!m) continue
      const state = predict(m, now).state
      if (state === 'green') break
      // Perto demais para parar com segurança: segue, como manda o amarelo.
      if (state === 'unsure' && this.v > 2 && d < (this.v * this.v) / (2 * HARD)) break
      if (state === 'red' && d < 0 && this.v > 3) continue
      red = d < 40
      target = Math.min(target, d <= 0.6 ? 0 : Math.sqrt(2 * BRAKE * Math.max(0, d - 0.4)))
      break
    }
    const dv = target - this.v
    this.v = Math.max(0, this.v + Math.min(ACCEL * dt, Math.max(-HARD * 1.4 * dt, dv)))
    if (this.v < 0.4 && red) {
      this.waited += dt
      if (!this.standing) this.stops++
      this.standing = true
    } else if (this.v > 2) this.standing = false
  }

  private ahead() {
    const limitTo = this.route.steps.find((x) => x.s > this.s + 5 && x.turn !== 'arrive' && !x.turn.startsWith('slight'))?.s ?? Infinity
    return this.route.signals.filter((x) => x.s < this.s + TIP && x.s - STOP_LINE > this.s + 25 && x.s < limitTo).map((x) => ({ meters: x.s - STOP_LINE - this.s, model: this.world.known(x.id, x.heading).model }))
  }

  /** Trechos da rua pintados com a cor que se encontra ao chegar, no mesmo ritmo do tempo previsto. */
  waves(): { coords: LngLat[]; s: 'green' | 'red' }[] {
    const now = this.world.now()
    const out: { coords: LngLat[]; s: 'green' | 'red' }[] = []
    let begin = this.s
    for (const x of this.route.signals.filter((q) => q.s - STOP_LINE > this.s).slice(0, 3)) {
      const m = this.world.known(x.id, x.heading).model
      const stop = x.s - STOP_LINE
      if (m) for (const b of bands(m, now, legAt(this.route, stop - 5).speed * CRUISE, Math.min(420, stop - begin))) if (b.to - b.from > 3) out.push({ coords: slice(this.route, stop - b.to, stop - b.from), s: b.state })
      begin = x.s + 6
    }
    return out
  }

  /** O que falta, em dois pedaços: o de perto muda a toda hora; o de longe, só a cada 5 km. */
  rest(): { near: LngLat[]; from: number; far: () => LngLat[] } {
    const cut = Math.min(this.route.length, (Math.floor(this.s / PIECE) + 2) * PIECE)
    return { near: slice(this.route, this.s, cut), from: cut, far: () => (cut < this.route.length ? slice(this.route, cut, this.route.length) : []) }
  }

  view(): TripView {
    const now = this.world.now()
    const leg = legAt(this.route, this.s)
    const cast = forecast(this.route, this.s, now, modelFor(this.world))
    const next = this.route.signals.filter((x) => x.s - STOP_LINE > this.s - 4 && (this.route.length < SOON * 10 || x.s - this.s < SOON)).slice(0, 4).map((x): NextSignal => {
      const a = cast.arrivals.find((q) => q.signal.id === x.id && q.signal.s === x.s)
      const arrival: NextSignal['arrival'] = !a || a.state === 'none' ? { tone: 'unknown', text: 'sem previsão' } : a.state === 'green' ? { tone: 'green', text: 'passa aberta' } : a.state === 'red' ? { tone: 'red', text: `espera ${Math.max(1, Math.round(a.wait))} s` } : { tone: 'amber', text: 'pode fechar' }
      return { id: x.id, meters: Math.max(0, x.s - STOP_LINE - this.s), at: pointAt(this.route, x.s), light: lightOf(this.world.known(x.id, x.heading).model, now), arrival }
    })
    const at = this.route.steps.findIndex((x) => x.s > this.s - 2)
    const step = this.route.steps[at]
    const after = this.route.steps[at + 1]
    const alert = this.spots.find((x) => x.s > this.s - 6 && x.s - this.s < warnAt(x.spot, this.v))
    const rest = this.route.length - this.s
    // Na rua ninguém para no metro exato do endereço.
    const done = rest < 6 || (this.world.kind === 'live' && (rest < 12 || (rest < 35 && this.v < 1.5)))
    return {
      speed: Math.round(this.v * 3.6), limit: Math.round(leg.speed * 3.6), street: leg.street, next,
      step: step ? { ...step, meters: Math.max(0, step.s - this.s), sign: this.signs.get(step) ?? null } : null,
      then: step && after && after.s - step.s < 110 ? after : null,
      alert: alert ? { spot: alert.spot, meters: Math.max(0, alert.s - this.s) } : null,
      road: this.spots.filter((x) => x.spot.far && x.s > this.s).map((x) => ({ ...x, meters: x.s - this.s })),
      meters: this.route.length - this.s, forecast: cast, done, stops: this.stops, waited: this.waited,
      advice: this.standing ? null : advise(this.ahead(), now, leg.speed),
    }
  }
}
