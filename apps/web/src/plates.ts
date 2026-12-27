import type { Tone } from './words.ts'

/** Vermelho é octógono, como a placa Pare. Verde é círculo. Quem não distingue as cores distingue a forma. */
export const COLORS: Record<Tone, string> = { red: '#e5323b', green: '#12a865', amber: '#f2a100', unknown: '#7b8798' }
export const OCTAGON = 'M17.7 5h16.600L47 17.700v16.600L34.300 47H17.700L5 34.300V17.700z'
export const CIRCLE = 'M26 4.500a21.500 21.500 0 1 1 0 43a21.500 21.500 0 1 1 0-43z'
export const shapeOf = (t: Tone) => (t === 'red' ? OCTAGON : CIRCLE)

const RATIO = 3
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
