import { predict } from './predict.ts'
import type { PlanModel } from './types.ts'

export interface Band { from: number; to: number; state: 'green' | 'red' }

/**
 * Onda na rua: para cada ponto antes da sinaleira, a cor que se encontra lá mantendo `speed`.
 * As faixas andam nessa velocidade: quem mantém o ritmo fica na mesma faixa até a sinaleira.
 * Distâncias em metros até a linha de retenção.
 */
export function bands(model: PlanModel, now: number, speed: number, reach: number, step = 4): Band[] {
  const out: Band[] = []
  for (let d = 0; d < reach; d += step) {
    const state = predict(model, now + (d + step / 2) / speed).state
    if (state === 'unsure') continue
    const last = out.at(-1)
    const to = Math.min(reach, d + step)
    // Dúvida curta entre duas cores iguais não quebra a faixa.
    if (last?.state === state && d - last.to < step * 1.5) last.to = to
    else out.push({ from: d, to, state })
  }
  return out
}

export interface Advice { speed: number; count: number }

const SAFETY = 2
/**
 * Velocidade que pega mais sinaleiras abertas em sequência. Nunca passa do limite da via
 * e nunca manda andar a menos da metade dele, para não atrapalhar quem vem atrás.
 */
export function advise(ahead: { meters: number; model: PlanModel | null }[], now: number, limit: number): Advice | null {
  let best: Advice | null = null
  const top = Math.floor(limit * 3.6)
  for (let kmh = top; kmh >= Math.max(20, top / 2); kmh--) {
    const v = kmh / 3.6
    let count = 0
    for (const a of ahead.slice(0, 4)) {
      if (!a.model) break
      const t = now + a.meters / v
      if (predict(a.model, t).state !== 'green' || predict(a.model, t + SAFETY).state !== 'green' || predict(a.model, t - SAFETY).state !== 'green') break
      count++
    }
    if (count > (best?.count ?? 0)) best = { speed: kmh, count }
  }
  return best
}
