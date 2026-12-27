import { angleDiff, bearing, distance, offsetMeters, sectorOf } from './geo.ts'
import type { DetectedObservation, Fix, SignalPoint } from './types.ts'

const APPROACH_RADIUS = 150
/** Distância típica entre a linha de retenção e o centro do cruzamento. */
const STOP_LINE = 12
const MAX_LATERAL = 25
const QUEUE_LIMIT = 80
const STOP_SPEED = 1
const MIN_STOP = 3
/** Atraso do primeiro carro ao abrir, e velocidade da onda de arrancada na fila. */
const START_LAG = 2
const QUEUE_WAVE = 5
const MIN_PASS_SPEED = 4
const MAX_GAP = 5

interface Track {
  signal: SignalPoint
  heading: number
  along: number
  t: number
  speed: number
  stopStart: number | null
  stopEnd: number | null
  stopDistance: number
}

interface Pending {
  obs: Omit<DetectedObservation, 'turn'>
  heading: number
  t: number
  signal: SignalPoint
}

/**
 * Roda no aparelho. Recebe posições de GPS e devolve só eventos por cruzamento.
 * O trajeto nunca sai do celular.
 */
export class CrossingDetector {
  private readonly tracks = new Map<string, Track>()
  private pending: Pending[] = []
  private lastHeading: number | null = null
  private last: Fix | null = null
  private readonly nearby: (fix: Fix) => SignalPoint[]
  private readonly emit: (o: DetectedObservation) => void

  constructor(nearby: (fix: Fix) => SignalPoint[], emit: (o: DetectedObservation) => void) {
    this.nearby = nearby
    this.emit = emit
  }

  push(fix: Fix): void {
    if (fix.accuracy > 30) return
    if (this.last && (fix.t - this.last.t > MAX_GAP || fix.t <= this.last.t)) {
      this.tracks.clear()
      this.pending = []
    }
    const moving = fix.speed > 2
    if (moving) {
      const h = fix.heading ?? (this.last && distance(this.last, fix) > 3 ? bearing(this.last, fix) : null)
      if (h !== null) this.lastHeading = h
    }
    this.last = fix
    this.finishPending(fix)
    if (this.lastHeading === null) return
    const heading = this.lastHeading

    for (const s of this.nearby(fix)) {
      const tr = this.tracks.get(s.id)
      const v = offsetMeters(fix, s)
      const ref = (tr?.heading ?? heading) * (Math.PI / 180)
      const along = v.x * Math.sin(ref) + v.y * Math.cos(ref) - STOP_LINE
      const lateral = Math.abs(v.x * Math.cos(ref) - v.y * Math.sin(ref))

      if (!tr) {
        if (moving && along > 0 && along < APPROACH_RADIUS && lateral < MAX_LATERAL)
          this.tracks.set(s.id, { signal: s, heading, along, t: fix.t, speed: fix.speed, stopStart: null, stopEnd: null, stopDistance: 0 })
        continue
      }
      if (lateral > MAX_LATERAL * 1.6 || Math.abs(angleDiff(tr.heading, heading)) > 60) {
        this.tracks.delete(s.id)
        continue
      }
      // Curva suave antes do cruzamento: acompanha o rumo enquanto anda.
      if (moving && along > 20) tr.heading = heading

      if (along <= 0) {
        this.cross(tr, fix, along)
        this.tracks.delete(s.id)
        continue
      }
      if (fix.speed < STOP_SPEED) {
        if (tr.stopStart === null || tr.stopEnd !== null) {
          tr.stopStart = fix.t
          tr.stopEnd = null
        }
        tr.stopDistance = along
      } else if (tr.stopStart !== null && tr.stopEnd === null) {
        if (tr.t - tr.stopStart >= MIN_STOP) tr.stopEnd = (tr.t + fix.t) / 2
        else tr.stopStart = null
      }
      tr.along = along
      tr.t = fix.t
      tr.speed = fix.speed
    }
  }

  private cross(tr: Track, fix: Fix, along: number): void {
    const f = tr.along / (tr.along - along)
    const t = tr.t + f * (fix.t - tr.t)
    const speed = tr.speed + f * (fix.speed - tr.speed)
    const base = { signalId: tr.signal.id, sector: sectorOf(tr.heading) }
    if (tr.stopStart !== null && tr.stopEnd !== null) {
      // Fila longa demais: pode ter perdido um verde inteiro no meio.
      if (tr.stopDistance > QUEUE_LIMIT || t - tr.stopEnd > 10 + tr.stopDistance / 3) return
      const open = tr.stopEnd - START_LAG - tr.stopDistance / QUEUE_WAVE
      if (open <= tr.stopStart) return
      this.pending.push({ obs: { ...base, kind: 'stop', t: open, sigma: 1.5 + tr.stopDistance / 20, stoppedFrom: tr.stopStart }, heading: tr.heading, t, signal: tr.signal })
    } else if (tr.stopStart === null && speed >= MIN_PASS_SPEED) {
      this.pending.push({ obs: { ...base, kind: 'pass', t, sigma: Math.min(3, Math.max(1, fix.accuracy / speed)) }, heading: tr.heading, t, signal: tr.signal })
    }
  }

  private finishPending(fix: Fix): void {
    this.pending = this.pending.filter((p) => {
      if (distance(p.signal, fix) < 30 && fix.t - p.t < 15) return true
      const d = angleDiff(p.heading, this.lastHeading ?? p.heading)
      this.emit({ ...p.obs, turn: Math.abs(d) < 45 ? 'through' : d > 0 ? 'right' : 'left' })
      return false
    })
  }
}
