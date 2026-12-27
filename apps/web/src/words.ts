import { HIDE_BELOW, phases, predict, type PlanModel, type Prediction } from '@sinaleira/engine'

export const DIRECTIONS = ['norte', 'nordeste', 'leste', 'sudeste', 'sul', 'sudoeste', 'oeste', 'noroeste'] as const
/** No fim do verde o número some: contagem ali convida a acelerar. Os 4 s de amarelo já foram descontados antes. */
const BRAKE_AT = 5

/** `amber`: perto de mudar, sem número. */
export type Tone = 'red' | 'green' | 'amber' | 'unknown'
export interface Light {
  tone: Tone
  /** Número da placa. Vazio quando não deve haver contagem. */
  text: string
  title: string
  line: string
  /** Quanto falta da cor atual, de 1 a 0. */
  left: number
}

const UNKNOWN: Light = { tone: 'unknown', text: '', title: 'Sem previsão', line: 'Poucas passagens medidas aqui', left: 0 }

export function lightOf(model: PlanModel | null, now: number): Light {
  if (!model) return UNKNOWN
  return describe(predict(model, now), model)
}

export function describe(p: Prediction, model: PlanModel): Light {
  const s = p.changesIn === null ? null : Math.ceil(p.changesIn)
  const part = phases(model)
  const left = s === null ? 0 : Math.min(1, Math.max(0, p.changesIn! / (p.state === 'red' ? part.red : part.green)))
  if (p.state === 'unsure') return { tone: 'amber', text: '', title: 'Vai mudar', line: 'Olhe a sinaleira', left: 0 }
  if (p.state === 'red') {
    if (s === null) return { tone: 'red', text: '', title: 'Fechada', line: 'Sem hora certa para abrir', left: 0 }
    if (s <= HIDE_BELOW) return { tone: 'red', text: '', title: 'Quase abrindo', line: 'Olhe a sinaleira', left }
    return { tone: 'red', text: String(s), title: 'Fechada', line: `Abre em ${s} s`, left }
  }
  if (s === null) return { tone: 'green', text: '', title: 'Aberta', line: 'Sem hora certa para fechar', left: 0 }
  if (s <= BRAKE_AT) return { tone: 'amber', text: '', title: 'Vai fechar', line: 'Prepare para parar', left }
  return { tone: 'green', text: String(s), title: 'Aberta', line: `Fecha em ${s} s`, left }
}

export const meters = (m: number) => (m >= 99_500 ? `${Math.round(m / 1000)} km` : m < 995 ? `${Math.max(10, Math.round(m / 10) * 10)} m` : `${(m / 1000).toFixed(1).replace('.', ',')} km`)
export function minutes(s: number): string {
  const m = Math.max(1, Math.round(s / 60))
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${String(m % 60).padStart(2, '0')}` : ''}`
}
export function waitText(s: number): string {
  if (s < 5) return 'sem espera'
  const r = s < 55 ? Math.round(s / 5) * 5 : s < 115 ? Math.round(s / 10) * 10 : Math.round(s / 60) * 60
  return `${r < 60 ? `${r} s` : `${Math.floor(r / 60)} min${r % 60 ? ` ${r % 60} s` : ''}`} parado`
}
export const clock = (t: number) => new Date(t * 1000).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' })
export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

const SMALL = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'com'])
const properCase = (s: string) => s.toLowerCase().split(/\s+/).map((w, i) => (i && SMALL.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1))).join(' ')
/** "BORGES DE MEDEIROS X RIACHUELO" vira "Borges de Medeiros com Riachuelo". */
export const fromRegistry = (raw: string) => raw.split(/\s+X\s+/).filter((p) => !/^PEDESTRE/i.test(p)).slice(0, 2).map(properCase).join(' com ')
