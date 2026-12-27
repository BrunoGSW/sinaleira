/**
 * Hora local de Porto Alegre. UTC-3 o ano todo: o Brasil não usa horário de verão desde 2019.
 */
export const UTC_OFFSET = -3 * 3600

export type DayType = 'weekday' | 'saturday' | 'sunday'

/**
 * Faixas em que se supõe um único plano semafórico.
 * SUPOSIÇÃO: os horários reais de troca de plano são da EPTC e não são públicos.
 * Se uma faixa misturar dois planos, o ajuste falha e nada é mostrado.
 */
export const SLOT_STARTS = [0, 6, 9, 11.5, 14, 17, 20].map((h) => h * 3600)

export function localSeconds(t: number): number {
  return (((t + UTC_OFFSET) % 86400) + 86400) % 86400
}

export function localDay(t: number): number {
  return Math.floor((t + UTC_OFFSET) / 86400)
}

export function dayType(t: number): DayType {
  const dow = (localDay(t) + 4) % 7 // 1/1/1970 foi quinta-feira
  return dow === 0 ? 'sunday' : dow === 6 ? 'saturday' : 'weekday'
}

export function slotIndex(t: number): number {
  const s = localSeconds(t)
  let i = SLOT_STARTS.length - 1
  while (SLOT_STARTS[i]! > s) i--
  return i
}

export function slotKey(t: number): string {
  return `${dayType(t)}:${slotIndex(t)}`
}

/** Segundos até a faixa atual acabar. Previsão não atravessa essa fronteira. */
export function secondsToSlotEnd(t: number): number {
  const next = SLOT_STARTS[slotIndex(t) + 1] ?? 86400
  return next - localSeconds(t)
}
