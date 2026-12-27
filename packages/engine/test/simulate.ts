import { UTC_OFFSET } from '../src/slots.ts'
import type { Observation } from '../src/types.ts'

/** Gerador determinístico (mulberry32). */
export function rng(seed: number) {
  let a = seed >>> 0
  const u = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const normal = () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u())
  return { u, normal, int: (lo: number, hi: number) => lo + Math.floor(u() * (hi - lo + 1)) }
}

export type Behavior =
  /** Mesmo ciclo e mesma defasagem todo dia. */
  | 'fixed'
  /** Ciclo muda a cada volta conforme a demanda. */
  | 'adaptive'
  /** Ciclo fixo, mas o relógio recomeça em ponto diferente a cada dia. */
  | 'drifting'

export interface Truth {
  behavior: Behavior
  cycle: number
  /** Verde + amarelo. */
  green: number
  offset: number
  /** Sinal permite passagem no instante `t`? */
  isOpen(t: number): boolean
  nextOpen(t: number): number
}

/** Segunda-feira 7/12/2026, 00:00 em Porto Alegre. */
export const MONDAY = Date.UTC(2026, 11, 7) / 1000 - UTC_OFFSET

export function makeSignal(seed: number, behavior: Behavior = 'fixed'): Truth {
  const r = rng(seed)
  const cycle = r.int(60, 150)
  const green = Math.round(cycle * (0.3 + 0.35 * r.u()))
  const offset = r.int(0, cycle - 1)
  const dayStarts = new Map<number, number[]>()

  const starts = (day: number): number[] => {
    let s = dayStarts.get(day)
    if (s) return s
    s = []
    const dr = rng(seed * 7919 + day)
    let t = MONDAY + day * 86400 + (behavior === 'drifting' ? dr.int(0, cycle - 1) : offset) - cycle * 2
    const end = MONDAY + (day + 1) * 86400 + cycle * 2
    while (t < end) {
      s.push(t)
      t += behavior === 'adaptive' ? Math.max(45, cycle + Math.round(dr.normal() * cycle * 0.12)) : cycle
    }
    dayStarts.set(day, s)
    return s
  }
  const at = (t: number) => {
    const s = starts(Math.floor((t - MONDAY) / 86400))
    let lo = 0
    let hi = s.length - 1
    while (lo < hi) {
      const m = (lo + hi + 1) >> 1
      if (s[m]! <= t) lo = m
      else hi = m - 1
    }
    return { start: s[lo]!, next: s[lo + 1]! }
  }
  return {
    behavior, cycle, green, offset,
    isOpen: (t) => t - at(t).start < green,
    nextOpen: (t) => at(t).next,
  }
}

/**
 * Passagens em instantes aleatórios da faixa 6h-9h de dias úteis, com os defeitos do mundo real:
 * GPS impreciso, fila escoando depois da abertura e 5% de eventos sem relação com o sinal.
 */
export function drive(truth: Truth, count: number, days: number, seed: number): Observation[] {
  const r = rng(seed)
  const out: Observation[] = []
  for (let i = 0; i < count; i++) {
    const day = i % days
    const t = MONDAY + (day + 2 * Math.floor(day / 5)) * 86400 + 6 * 3600 + 300 + r.u() * (3 * 3600 - 900)
    if (r.u() < 0.05) {
      out.push(r.u() < 0.5
        ? { kind: 'pass', t, sigma: 1.5, turn: 'through' }
        : { kind: 'stop', t, sigma: 2, stoppedFrom: t - 5 - 40 * r.u(), turn: 'through' })
      continue
    }
    const queue = r.u() * 50
    if (truth.isOpen(t)) {
      const opened = truth.isOpen(t - queue / 5)
      if (opened) out.push({ kind: 'pass', t: t + r.normal() * 1.5, sigma: 1.5, turn: 'through' })
      else {
        // Chegou com o verde aberto, mas parou atrás da fila que ainda escoava.
        const late = r.u() * 8
        out.push({ kind: 'stop', t: t + late, sigma: 1.5 + queue / 20, stoppedFrom: t - 2, turn: 'through' })
      }
    } else {
      const sigma = 1.5 + queue / 20
      const open = truth.nextOpen(t) + r.normal() * sigma
      if (open - t < 3) continue
      out.push({ kind: 'stop', t: open, sigma, stoppedFrom: t, turn: 'through' })
    }
  }
  return out
}
