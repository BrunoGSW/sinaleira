import 'maplibre-gl/dist/maplibre-gl.css'
import './styles.css'
import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { unpack, type Packed, type PackedRoad } from './area.ts'
import { prepareMap } from './map.ts'
import { LiveWorld } from './live.ts'
import FitWorker from './fit-worker.ts?worker'
import { SimWorld } from './sim.ts'
import { SoloWorld } from './solo.ts'

const demo = import.meta.env.MODE === 'demo' || location.hash === '#simulacao'
const load = <T,>(path: string): Promise<T | null> => fetch(new URL(path, document.baseURI)).then((r) => (r.ok ? (r.json() as Promise<T>) : null), () => null)
// Sem a estrada o app continua funcionando na cidade.
const [city, road, glyphs] = await Promise.all([load<Packed>('cidade/mapa.json'), load<PackedRoad>('estrada/estrada.json'), load<Record<string, string>>('glyphs.json')])
const area = city && unpack(city, road)
await prepareMap(glyphs ?? {}, area ? { cidade: area, ...(area.highway ? { estrada: area.highway } : {}) } : {})
// As placas do mapa são desenhadas com esta letra: precisa estar pronta antes.
await document.fonts.load("800 25px 'Overpass Variable'").catch(() => {})
const root = document.getElementById('root')!
const say = (text: string) => {
  const p = root.querySelector('p') ?? root.appendChild(document.createElement('p'))
  p.textContent = text
  p.style.padding = '24px'
}
if (!area) say('Não foi possível carregar o mapa. Confira a internet e recarregue a página.')
else if (!document.createElement('canvas').getContext('webgl2')) say('Este navegador está sem a parte gráfica que desenha o mapa. Atualize o navegador ou ligue a aceleração de hardware nas configurações dele.')
else createRoot(root).render(<App world={demo ? new SimWorld(area) : import.meta.env.MODE === 'solo' ? new SoloWorld(area, () => new FitWorker()) : new LiveWorld(area)} />)
if (import.meta.env.PROD && !demo) void navigator.serviceWorker?.register(new URL('sw.js', document.baseURI)).catch(() => {})
