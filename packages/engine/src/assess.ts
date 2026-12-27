import { fitPlan } from './fit.ts'
import { localDay } from './slots.ts'
import type { Assessment, Observation, PlanModel } from './types.ts'

/** Regras para publicar uma previsão. Mudar aqui muda o que o motorista vê. */
export const GATE = {
  minObservations: 12,
  minDays: 3,
  minCycleMass: 0.95,
  /** Meia-largura máxima do intervalo de 80% da abertura, em segundos. */
  maxOpenHalfWidth: 4,
  minBacktestLower: 0.8,
  maxAgeDays: 14,
  highBacktestLower: 0.88,
  highOpenHalfWidth: 2.5,
} as const

export const REASONS = {
  few: 'Poucas passagens registradas',
  days: 'Falta observar em mais dias',
  cycle: 'O ciclo ainda não está claro',
  spread: 'O instante de abertura ainda varia demais',
  backtest: 'As previsões de teste erraram demais',
  stale: 'Dados antigos: o plano pode ter mudado',
} as const

/** Observações suficientes para esperar um acerto. Falhar daqui em diante indica semáforo imprevisível. */
const ENOUGH = 60

export function assess(observations: Observation[], now: number): Assessment {
  const obs = observations.filter((o) => o.turn === 'through')
  const n = obs.length
  const days = new Set(obs.map((o) => localDay(o.t))).size
  const no = (level: Assessment['level'], reasons: string[]): Assessment => ({ level, confidence: null, reasons, model: null, n, days })

  if (n === 0) return no('none', [])
  const early: string[] = []
  if (n < GATE.minObservations) early.push(REASONS.few)
  if (days < GATE.minDays) early.push(REASONS.days)
  if (early.length) return no('learning', early)

  const model = fitPlan(obs)
  if (!model) return no('learning', [REASONS.few])
  const reasons = gateReasons(model, now)
  if (reasons.length) return no(n >= ENOUGH && days >= GATE.minDays ? 'rejected' : 'learning', reasons)

  const half = (model.open.p90 - model.open.p10) / 2
  const high = model.backtest.lower >= GATE.highBacktestLower && half <= GATE.highOpenHalfWidth
  return { level: 'predicted', confidence: high ? 'high' : 'medium', reasons: [], model, n, days }
}

export function gateReasons(m: PlanModel, now: number): string[] {
  const r: string[] = []
  if (m.cycleMass < GATE.minCycleMass) r.push(REASONS.cycle)
  if ((m.open.p90 - m.open.p10) / 2 > GATE.maxOpenHalfWidth) r.push(REASONS.spread)
  if (m.backtest.lower < GATE.minBacktestLower) r.push(REASONS.backtest)
  if (now - m.lastSeen > GATE.maxAgeDays * 86400) r.push(REASONS.stale)
  return r
}
