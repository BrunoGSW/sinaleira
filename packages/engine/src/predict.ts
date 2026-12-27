import { localSeconds, secondsToSlotEnd } from './slots.ts'
import type { PlanModel } from './types.ts'

/** Amarelo suposto. O fechamento é antecipado por este valor: errar para o lado de frear. */
export const YELLOW = 4
/** Abaixo disso o app some com o número e pede atenção à via. */
export const HIDE_BELOW = 4
const SURE = 0.9
const MAX_CLOSE_HALF_WIDTH = 6

export type PredictedState = 'green' | 'red' | 'unsure'

export interface Prediction {
  state: PredictedState
  /** Segundos até a mudança. `null` quando não há base para dizer. */
  changesIn: number | null
  /** Margem (80%), em segundos. */
  margin: number | null
  probability: number
}

export function predict(model: PlanModel, now: number): Prediction {
  const C = model.cycle
  const s = localSeconds(now) % C
  const p = model.pGreen[Math.floor(s) % C]!
  const until = (x: number) => ((((x - s) % C) + C) % C)
  if (p <= 1 - SURE) {
    return bounded({ state: 'red', changesIn: until(model.open.p50), margin: (model.open.p90 - model.open.p10) / 2, probability: 1 - p }, now)
  }
  if (p >= SURE) {
    const margin = (model.close.p90 - model.close.p10) / 2
    const left = until(model.close.p50) - YELLOW
    if (left <= 0) return { state: 'unsure', changesIn: null, margin: null, probability: p }
    return bounded({ state: 'green', changesIn: margin <= MAX_CLOSE_HALF_WIDTH ? left : null, margin: margin <= MAX_CLOSE_HALF_WIDTH ? margin : null, probability: p }, now)
  }
  return { state: 'unsure', changesIn: null, margin: null, probability: Math.max(p, 1 - p) }
}

function bounded(p: Prediction, now: number): Prediction {
  // A troca de plano pode acontecer antes: não prometer além da faixa horária.
  if (p.changesIn !== null && p.changesIn >= secondsToSlotEnd(now)) return { ...p, changesIn: null, margin: null }
  return p
}

/** Duração de cada cor no ciclo, já com o verde encurtado pelo amarelo. */
export function phases(model: PlanModel): { green: number; red: number } {
  const green = Math.max(0, model.close.p50 - model.open.p50 - YELLOW)
  return { green, red: model.cycle - green }
}

/** Espera média de quem chega em instante qualquer: r²/(2C). */
export function expectedWait(model: PlanModel): number {
  const { red } = phases(model)
  return (red * red) / (2 * model.cycle)
}
