import type { Step } from '@sinaleira/engine'
import type { Vehicle } from './area.ts'
import { spokenMoney } from './stops.ts'
import type { TripView } from './trip.ts'

const HE = /^(Viaduto|Largo|Beco|Acesso|Túnel|Parque|Caminho|Anel|Corredor|Elevado)\b/i
export const onto = (street: string) => (street ? ` ${HE.test(street) ? 'no' : 'na'} ${street}` : '')
const VERB: Record<Step['turn'], string> = { left: 'vire à esquerda', right: 'vire à direita', 'slight-left': 'mantenha à esquerda', 'slight-right': 'mantenha à direita', arrive: 'você chega ao destino' }
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const spoken = (m: number) => (m >= 20_000 ? `${Math.round(m / 1000)} quilômetros` : m >= 950 ? `${(Math.round(m / 100) / 10).toString().replace('.', ',')} quilômetros`.replace(/^1 quilômetros/, '1 quilômetro') : `${Math.round(m / 50) * 50 || 50} metros`)

/**
 * O que dizer neste instante, ou `null`. Cada curva tem dois avisos: um com tempo para trocar de faixa
 * e um em cima da hora. A distância cresce com a velocidade.
 */
export function phrase(v: Pick<TripView, 'step' | 'then' | 'speed' | 'alert'>, vehicle: Vehicle = 'carro'): { key: string; text: string }[] {
  const out: { key: string; text: string }[] = []
  const ms = Math.max(4, v.speed / 3.6)
  const s = v.step
  if (s) {
    const id = `${s.turn}${Math.round(s.s)}`
    const near = Math.max(35, ms * 5)
    // Placa de saída tem número: vale mais que o nome da rua.
    const how = s.sign?.number ? `pegue a saída ${s.sign.number}` : VERB[s.turn]
    const far = Math.max(200, ms * 20, s.sign ? 1000 : 0)
    if (s.meters <= near) {
      if (s.turn !== 'arrive') out.push({ key: `${id}:perto`, text: `${cap(how)}${v.then ? `, e depois ${VERB[v.then.turn]}` : ''}.` })
    } else if (s.meters <= far && s.meters > near + ms * 4) out.push({ key: `${id}:longe`, text: `Em ${spoken(s.meters)}, ${how}${s.turn === 'arrive' ? '' : onto(s.street)}.` })
    else if (s.meters > 1200) out.push({ key: `${id}:siga`, text: `Siga por ${spoken(s.meters)}.` })
  }
  const a = v.alert
  if (a && a.meters > 40) {
    const { id, kind, limit, name, toll } = a.spot
    const at = `em ${spoken(a.meters)}`
    const text = kind === 'radar' ? `Radar ${at}.${limit ? ` Limite ${limit}.` : ''}`
      : toll ? `Pedágio ${at}. ${spokenMoney(toll.price[vehicle])}.`
      : kind === 'prf' ? `Posto da polícia rodoviária ${at}.`
      : kind === 'tunel' ? `${name} ${at}. Ligue o farol.`
      : kind === 'atencao' ? `Atenção, ${name} ${at}. Trecho com histórico de filas e acidentes.` : ''
    if (text) out.push({ key: `aviso${id}`, text })
  }
  return out
}

/** Voz do próprio aparelho, em português. */
export class Speaker {
  on: boolean
  private readonly said = new Set<string>()
  constructor(on: boolean) {
    this.on = on
  }
  get available() {
    return typeof speechSynthesis !== 'undefined'
  }
  reset() {
    this.said.clear()
    if (this.available) speechSynthesis.cancel()
  }
  /** Fala uma vez por chave. No iPhone a primeira fala precisa sair de um toque. */
  say(text: string, key = text): boolean {
    if (this.said.has(key)) return false
    this.said.add(key)
    if (!this.on || !this.available) return false
    const u = new SpeechSynthesisUtterance(text)
    u.lang = 'pt-BR'
    u.rate = 1.05
    const voice = speechSynthesis.getVoices().find((x) => x.lang.replace('_', '-') === 'pt-BR')
    if (voice) u.voice = voice
    speechSynthesis.speak(u)
    return true
  }
  hush() {
    if (this.available) speechSynthesis.cancel()
  }
}
