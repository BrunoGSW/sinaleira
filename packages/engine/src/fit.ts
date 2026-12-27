import { localDay, localSeconds } from './slots.ts'
import type { Backtest, Observation, PlanModel, Quantiles } from './types.ts'

export const MIN_CYCLE = 50
export const MAX_CYCLE = 180
const MIN_GREEN = 7
const MIN_RED = 10
/** Penalidade (nats) de uma passagem que cai no vermelho do modelo: ln(0,95/0,05). */
const PASS_PENALTY = 2.94
/** Penalidade por segundo parado no verde do modelo, com teto por observação. */
const RED_PER_SECOND = 0.3
const RED_CAP = 4
/** Fração de arrancadas que podem não ter relação com a abertura (fila, pedestre, distração). */
const OUTLIER = 0.1

interface Core {
  cycle: number
  cycleMass: number
  pGreen: number[]
  open: Quantiles
  close: Quantiles
}

interface Prepared {
  passes: number[]
  opens: { t: number; sigma: number }[]
  reds: { from: number; to: number; w: number }[]
}

function prepare(obs: Observation[]): Prepared {
  const p: Prepared = { passes: [], opens: [], reds: [] }
  for (const o of obs) {
    const s = localSeconds(o.t)
    if (o.kind === 'pass') p.passes.push(Math.floor(s))
    else {
      const sigma = Math.max(1, o.sigma)
      p.opens.push({ t: s, sigma })
      if (o.stoppedFrom !== undefined) {
        const len = o.t - o.stoppedFrom - 2 * sigma
        if (len >= 2) p.reds.push({ from: Math.ceil(s - (o.t - o.stoppedFrom)), to: Math.floor(s - 2 * sigma), w: Math.min(RED_PER_SECOND, RED_CAP / len) })
      }
    }
  }
  return p
}

/**
 * Posterior exata em grade sobre (ciclo, abertura, duração do verde), passo de 1 s.
 * O relógio de referência é a meia-noite local: supõe que o plano recomeça igual todo dia.
 */
function posterior(p: Prepared): Core | null {
  if (p.opens.length < 3) return null
  const perCycle: { cycle: number; mass: number }[] = []
  let best = { score: -Infinity, cycle: 0 }

  const O = new Float64Array(MAX_CYCLE)
  const P = new Float64Array(2 * MAX_CYCLE + 1)
  const R = new Float64Array(2 * MAX_CYCLE + 1)

  const load = (C: number) => {
    const pass = new Float64Array(C)
    const red = new Float64Array(C)
    for (const s of p.passes) pass[s % C]! += PASS_PENALTY
    for (const r of p.reds) for (let s = r.from; s < r.to; s++) red[((s % C) + C) % C]! += r.w
    P[0] = 0
    R[0] = 0
    for (let i = 0; i < 2 * C; i++) {
      P[i + 1] = P[i]! + pass[i % C]!
      R[i + 1] = R[i]! + red[i % C]!
    }
    for (let phi = 0; phi < C; phi++) {
      let s = 0
      for (const o of p.opens) {
        let d = (o.t - phi) % C
        if (d < 0) d += C
        if (d > C / 2) d -= C
        const g = Math.exp(-0.5 * (d / o.sigma) ** 2) / (o.sigma * 2.5066)
        // Razão contra uma arrancada em instante qualquer: não favorece ciclo curto nem longo.
        s += Math.log((1 - OUTLIER) * C * g + OUTLIER)
      }
      O[phi] = s
    }
    return P[C]!
  }

  const scoreAt = (phi: number, g: number, passTotal: number) =>
    O[phi]! - (R[phi + g]! - R[phi]!) - (passTotal - (P[phi + g]! - P[phi]!))

  for (let C = MIN_CYCLE; C <= MAX_CYCLE; C++) {
    const total = load(C)
    const gMax = C - MIN_RED
    let max = -Infinity
    for (let phi = 0; phi < C; phi++)
      for (let g = MIN_GREEN; g <= gMax; g++) {
        const s = scoreAt(phi, g, total)
        if (s > max) max = s
      }
    let sum = 0
    for (let phi = 0; phi < C; phi++)
      for (let g = MIN_GREEN; g <= gMax; g++) {
        const d = scoreAt(phi, g, total) - max
        if (d > -14) sum += Math.exp(d)
      }
    const mass = max + Math.log(sum) - Math.log(C * (gMax - MIN_GREEN + 1))
    perCycle.push({ cycle: C, mass })
    if (mass > best.score) best = { score: mass, cycle: C }
  }

  const C = best.cycle
  let z = 0
  for (const c of perCycle) z += Math.exp(c.mass - best.score)
  const cycleMass = 1 / z

  // Marginais de abertura e fechamento para o ciclo vencedor.
  const total = load(C)
  let max = -Infinity
  let map = { phi: 0, g: 0 }
  for (let phi = 0; phi < C; phi++)
    for (let g = MIN_GREEN; g <= C - MIN_RED; g++) {
      const s = scoreAt(phi, g, total)
      if (s > max) {
        max = s
        map = { phi, g }
      }
    }
  const half = Math.floor(C / 2)
  const openDist = new Float64Array(C)
  const closeDist = new Float64Array(C)
  const diff = new Float64Array(2 * C + 1)
  let sum = 0
  const mapClose = map.phi + map.g
  for (let phi = 0; phi < C; phi++)
    for (let g = MIN_GREEN; g <= C - MIN_RED; g++) {
      const d = scoreAt(phi, g, total) - max
      if (d < -14) continue
      const w = Math.exp(d)
      sum += w
      openDist[(((phi - map.phi + half) % C) + C) % C]! += w
      closeDist[(((phi + g - mapClose + half) % C) + C) % C]! += w
      diff[phi]! += w
      diff[phi + g]! -= w
    }
  const pGreen = new Array<number>(C).fill(0)
  let run = 0
  for (let i = 0; i < 2 * C; i++) {
    run += diff[i]!
    pGreen[i % C]! += run / sum
  }
  const quant = (dist: Float64Array, center: number): Quantiles => {
    let acc = 0
    const q: number[] = []
    const targets = [0.1, 0.5, 0.9]
    for (let i = 0; i < C && q.length < 3; i++) {
      acc += dist[i]! / sum
      while (q.length < 3 && acc >= targets[q.length]!) q.push(center + i - half)
    }
    return { p10: q[0]!, p50: q[1]!, p90: q[2]! }
  }
  return {
    cycle: C,
    cycleMass,
    pGreen: pGreen.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000),
    open: quant(openDist, map.phi),
    close: quant(closeDist, mapClose),
  }
}

function hit(core: Core, o: Observation): boolean {
  const s = localSeconds(o.t)
  const C = core.cycle
  if (o.kind === 'pass') return core.pGreen[Math.floor(s) % C]! >= 0.5
  let d = (((s - core.open.p50) % C) + C) % C
  if (d > C / 2) d -= C
  return Math.abs(d) <= 3 + 2 * Math.max(1, o.sigma)
}

/** Limite inferior de Wilson, 95% unilateral. */
export function wilsonLower(hits: number, n: number, z = 1.645): number {
  if (n === 0) return 0
  const p = hits / n
  const z2 = z * z
  return (p + z2 / (2 * n) - z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n)
}

/** Prevê cada dia usando só os outros dias. É o teste que derruba semáforo adaptativo. */
function backtest(obs: Observation[]): Backtest {
  const days = [...new Set(obs.map((o) => localDay(o.t)))].sort((a, b) => a - b)
  if (days.length < 2) return { n: 0, hits: 0, lower: 0 }
  const folds = Math.min(5, days.length)
  let n = 0
  let hits = 0
  for (let f = 0; f < folds; f++) {
    const out = new Set(days.filter((_, i) => i % folds === f))
    const core = posterior(prepare(obs.filter((o) => !out.has(localDay(o.t)))))
    const held = obs.filter((o) => out.has(localDay(o.t)))
    n += held.length
    if (core) hits += held.filter((o) => hit(core, o)).length
  }
  return { n, hits, lower: wilsonLower(hits, n) }
}

export function fitPlan(observations: Observation[]): PlanModel | null {
  const obs = observations.filter((o) => o.turn === 'through')
  const core = posterior(prepare(obs))
  if (!core) return null
  return {
    ...core,
    n: obs.length,
    days: new Set(obs.map((o) => localDay(o.t))).size,
    lastSeen: Math.max(...obs.map((o) => o.t)),
    backtest: backtest(obs),
  }
}
