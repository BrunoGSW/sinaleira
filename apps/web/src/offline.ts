import type { Highway } from './area.ts'

/**
 * Baixa todos os pacotes de desenho da estrada. Quem guarda é o service worker, porque o endereço
 * tem a versão: na hora sem sinal, o mapa sai do aparelho.
 */
async function download(h: Highway, tell: (part: number) => void): Promise<boolean> {
  const at = (path: string) => new URL(path, document.baseURI).href
  // Na primeira visita a página veio antes do service worker: sem ela guardada, nada abre sem sinal.
  const own = performance.getEntriesByType('resource').map((x) => x.name).filter((u) => u.startsWith(at('.')) && !u.includes('/v1/'))
  const packs = [...new Set([document.baseURI, at('cidade/mapa.json'), at('estrada/estrada.json'), at('glyphs.json'), ...own, ...[...h.blocks.values()].map(([n]) => at(`estrada/${n}.json?v=${h.version}`))])]
  let done = 0
  let ok = true
  const next = async () => {
    for (let u = packs.shift(); u !== undefined; u = packs.shift()) {
      const r = await fetch(u).catch(() => null)
      // O corpo precisa ser lido até o fim para a cópia guardada ficar inteira.
      if (r?.ok) await r.arrayBuffer()
      else ok = false
      tell(++done / total)
    }
  }
  const total = packs.length
  await Promise.all([next(), next(), next()])
  return ok
}
/** `null` enquanto não há quem guarde: primeira visita, simulação ou navegador antigo. */
export const keepRoad = () => (navigator.serviceWorker?.controller ? download : null)
