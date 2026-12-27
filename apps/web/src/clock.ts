let offset = 0
let bestRtt = Infinity

/** Acerta o relógio pelo servidor. Um segundo errado aqui é um segundo errado na previsão. */
export function syncClock(serverTime: number, rttMs: number): void {
  if (rttMs > bestRtt * 1.5) return
  bestRtt = Math.min(bestRtt, rttMs)
  offset = serverTime + rttMs / 2000 - Date.now() / 1000
}
export const serverNow = () => Date.now() / 1000 + offset
export const toServer = (epochMs: number) => epochMs / 1000 + offset
