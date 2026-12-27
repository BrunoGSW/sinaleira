import type { Kind } from './area.ts'
import { SIGN } from './theme.ts'
import type { Tone } from './words.ts'

/** Figuras da estrada, em 24 por 24, só com traço. Servem no mapa e nos painéis. */
export const ROAD_ICONS: Record<Exclude<Kind, 'radar' | 'lombada' | 'pedagio'>, string> = {
  prf: 'M12 3.500l7 2.500v5.500c0 4.500-3 7.500-7 9-4-1.500-7-4.500-7-9V6zM9 11.800l2.200 2.200L15 10',
  base: 'M4 10h11v7H4zM15 12.500h3.500L21 15v2h-6M7.500 17a1.700 1.700 0 1 0 0 3.400a1.700 1.700 0 1 0 0-3.400zM17 17a1.700 1.700 0 1 0 0 3.400a1.700 1.700 0 1 0 0-3.400zM9.500 4v3.500M7.800 5.700h3.500',
  posto: 'M5 20V5.500A1.500 1.500 0 0 1 6.500 4h5A1.500 1.500 0 0 1 13 5.500V20M3.500 20h11M5 10h8M13 12h2a1.500 1.500 0 0 1 1.500 1.500V16a1.500 1.500 0 0 0 3 0V9.500L17 7',
  eletro: 'M13 3L6 13.500h5L10 21l8-11h-5.500z',
  tunel: 'M4 20v-7a8 8 0 0 1 16 0v7M8.500 20v-6.500a3.500 3.500 0 0 1 7 0V20M2.500 20h19',
  ponte: 'M2.500 16h19M7 20V5M17 20V5M7 6c3 6 7 6 10 0M7 6c-1.500 3.500-2.500 5-4.500 6M17 6c1.500 3.500 2.500 5 4.500 6',
  atencao: 'M12 4L2.800 20h18.400zM12 10v4.500M12 17.200v.300',
  divisa: 'M6 21V4M6 5h11l-2.500 3.500L17 12H6',
}

/** Vermelho é octógono, como a placa Pare. Verde é círculo. Quem não distingue as cores distingue a forma. */
export const COLORS: Record<Tone, string> = { red: '#e5323b', green: '#12a865', amber: '#f2a100', unknown: '#7b8798' }
export const OCTAGON = 'M17.7 5h16.600L47 17.700v16.600L34.300 47H17.700L5 34.300V17.700z'
export const CIRCLE = 'M26 4.500a21.500 21.500 0 1 1 0 43a21.500 21.500 0 1 1 0-43z'
export const shapeOf = (t: Tone) => (t === 'red' ? OCTAGON : CIRCLE)

const RATIO = 3
function sign(x: CanvasRenderingContext2D, left: number, top: number, w: number, h: number, r: number, color: string) {
  x.beginPath()
  x.roundRect(left, top, w, h, r)
  x.fillStyle = color
  x.fill()
  x.strokeStyle = '#fff'
  x.lineWidth = 2.500
  x.stroke()
}
export const plateKey = (tone: Tone, text: string) => `placa|${tone}|${text}`

export function drawPlate(key: string): { data: ImageData; pixelRatio: number } | null {
  const [kind, tone, text] = key.split('|') as [string, Tone, string]
  const c = document.createElement('canvas')
  const x = c.getContext('2d')!
  if (kind === 'seta') {
    c.width = 16 * RATIO
    c.height = 16 * RATIO
    x.scale(RATIO, RATIO)
    x.strokeStyle = '#8d9bb0'
    x.lineWidth = 2.200
    x.lineCap = x.lineJoin = 'round'
    x.stroke(new Path2D('M2 8h11M9 4l4 4l-4 4'))
    return { data: x.getImageData(0, 0, c.width, c.height), pixelRatio: RATIO }
  }
  if (kind === 'radar' || kind === 'lombada') {
    c.width = c.height = 30 * RATIO
    x.scale(RATIO, RATIO)
    x.fillStyle = kind === 'radar' ? '#1b2a52' : '#f7c531'
    x.strokeStyle = '#fff'
    x.lineWidth = 2.5
    x.beginPath()
    if (kind === 'radar') x.roundRect(3, 3, 24, 24, 8)
    else for (const [i, [px, py]] of [[15, 2.5], [27.5, 15], [15, 27.5], [2.5, 15]].entries()) x[i ? 'lineTo' : 'moveTo'](px!, py!)
    x.closePath()
    x.fill()
    x.stroke()
    x.fillStyle = kind === 'radar' ? '#fff' : '#18203a'
    x.fill(new Path2D(kind === 'radar' ? 'M8 11.500h9.500a1.500 1.500 0 0 1 1.500 1.500v5a1.500 1.500 0 0 1-1.500 1.500H8a1.500 1.500 0 0 1-1.500-1.500v-5A1.500 1.500 0 0 1 8 11.500zM20 14.300l4-2v6.400l-4-2z' : 'M8 18.500c2.500 0 3-5 7-5s4.500 5 7 5z'))
    return { data: x.getImageData(0, 0, c.width, c.height), pixelRatio: RATIO }
  }
  if (kind === 'ponto-cidade') {
    c.width = c.height = 9 * RATIO
    x.scale(RATIO, RATIO)
    x.beginPath()
    x.arc(4.5, 4.5, 3, 0, 7)
    x.fillStyle = '#fff'
    x.fill()
    x.strokeStyle = '#18203a'
    x.lineWidth = 1.800
    x.stroke()
    return { data: x.getImageData(0, 0, c.width, c.height), pixelRatio: RATIO }
  }
  if (kind === 'escudo') {
    c.width = 22 * RATIO
    c.height = 20 * RATIO
    x.scale(RATIO, RATIO)
    x.fillStyle = '#fff'
    x.strokeStyle = '#18203a'
    x.lineWidth = 1.600
    x.beginPath()
    x.roundRect(1.5, 1.5, 19, 17, 5)
    x.fill()
    x.stroke()
    return { data: x.getImageData(0, 0, c.width, c.height), pixelRatio: RATIO }
  }
  if (kind === 'estrada') {
    // Quadrada e azul, como a placa de serviço auxiliar.
    c.width = c.height = 32 * RATIO
    x.scale(RATIO, RATIO)
    sign(x, 2, 2, 28, 28, 7, tone === ('atencao' as string) ? '#f7c531' : SIGN)
    x.translate(5, 5)
    x.scale(22 / 24, 22 / 24)
    x.strokeStyle = tone === ('atencao' as string) ? '#18203a' : '#fff'
    x.lineWidth = 2.300
    x.lineCap = x.lineJoin = 'round'
    x.stroke(new Path2D(ROAD_ICONS[tone as unknown as keyof typeof ROAD_ICONS]))
    return { data: x.getImageData(0, 0, c.width, c.height), pixelRatio: RATIO }
  }
  if (kind === 'pedagio') {
    // Placa de pedágio em pé, com o preço: é o que se quer ler de longe.
    c.width = 58 * RATIO
    c.height = 44 * RATIO
    x.scale(RATIO, RATIO)
    x.fillStyle = '#fff'
    x.fill(new Path2D('M22 30h14l-7 13z'))
    sign(x, 2.5, 2.5, 53, 30, 8, SIGN)
    x.fillStyle = '#fff'
    x.textAlign = 'center'
    x.font = "800 19px 'Overpass Variable', sans-serif"
    x.fillText(tone, 29, 24.5)
    return { data: x.getImageData(0, 0, c.width, c.height), pixelRatio: RATIO }
  }
  if (kind !== 'placa') return null
  c.width = 52 * RATIO
  c.height = 62 * RATIO
  x.scale(RATIO, RATIO)
  const shape = new Path2D(shapeOf(tone))
  x.lineJoin = 'round'
  x.fillStyle = 'rgba(15,22,38,.28)'
  x.beginPath()
  x.ellipse(26, 58.5, 8, 2.600, 0, 0, 7)
  x.fill()
  x.fillStyle = x.strokeStyle = '#fff'
  x.lineWidth = 6
  x.stroke(shape)
  x.fill(new Path2D('M18.500 45h15L26 58z'))
  x.fillStyle = COLORS[tone]
  x.fill(shape)
  x.fillStyle = '#fff'
  if (text) {
    x.font = `800 ${text.length > 2 ? 19 : 25}px 'Overpass Variable', sans-serif`
    x.textAlign = 'center'
    x.textBaseline = 'alphabetic'
    x.fillText(text, 26, text.length > 2 ? 32.5 : 34.5)
  } else if (tone === 'unknown') {
    for (const [i, y] of [16.500, 26, 35.500].entries()) {
      x.globalAlpha = i === 1 ? 1 : 0.7
      x.beginPath()
      x.arc(26, y, 3.600, 0, 7)
      x.fill()
    }
  } else
    for (const cx of [17, 26, 35]) {
      x.beginPath()
      x.arc(cx, 26, 3.200, 0, 7)
      x.fill()
    }
  return { data: x.getImageData(0, 0, c.width, c.height), pixelRatio: RATIO }
}
