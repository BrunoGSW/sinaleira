import type { Step } from '@sinaleira/engine'
import type { Kind } from './area.ts'
import { COLORS, ROAD_ICONS, shapeOf } from './plates.ts'
import type { Light } from './words.ts'

export function Plate({ light }: { light: Light }) {
  return (
    <span className="mini" data-tone={light.tone} aria-hidden="true">
      <svg viewBox="0 0 52 52"><path className="rim" d={shapeOf(light.tone)} /><path d={shapeOf(light.tone)} fill={COLORS[light.tone]} /></svg>
      <b>{light.text || (light.tone === 'unknown' ? '?' : <span className="dots"><i /><i /><i /></span>)}</b>
    </span>
  )
}

const ICONS = {
  ...ROAD_ICONS,
  phone: 'M7 4l3 4.500-2 2a11 11 0 0 0 5.500 5.500l2-2L20 17c-.500 2.500-2 3.500-4 3-6.500-1.500-10.500-5.500-12-12-.500-2 .500-3.500 3-4z',
  moon: 'M20 14.500A8.500 8.500 0 0 1 9.500 4a8.500 8.500 0 1 0 10.500 10.500z',
  sun: 'M12 7.500a4.500 4.500 0 1 0 0 9a4.500 4.500 0 1 0 0-9zM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.500 1.500M17.500 17.500L19 19M19 5l-1.500 1.500M6.500 17.500L5 19',
  center: 'M12 3L19 20L12 16.500L5 20z',
  close: 'M6 6l12 12M18 6L6 18',
  search: 'M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14zM16 16l5 5',
  pin: 'M12 21c-4-5-7-8-7-12a7 7 0 1 1 14 0c0 4-3 7-7 12zM12 7a2.300 2.300 0 1 0 0 4.600a2.300 2.300 0 1 0 0-4.600z',
  swap: 'M8 4v15M4 15l4 4l4-4M16 20V5M12 9l4-4l4 4',
  home: 'M4 11l8-7l8 7M6 9.500V20h12V9.500',
  work: 'M4 8h16v11H4zM9 8V5h6v3M4 13h16',
  clock: 'M12 4a8 8 0 1 0 0 16a8 8 0 1 0 0-16zM12 8v4.500l3 2',
  sound: 'M4 10v4h3.500L12 18V6L7.500 10zM15.500 9a4.500 4.500 0 0 1 0 6M18 6.500a8 8 0 0 1 0 11',
  mute: 'M4 10v4h3.500L12 18V6L7.500 10zM16 9.500l5 5M21 9.500l-5 5',
  edit: 'M5 19l1-4L16 5l3 3L9 18zM14 7l3 3',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  locate: 'M12 6.500a5.500 5.500 0 1 0 0 11a5.500 5.500 0 1 0 0-11zM12 2v4M12 18v4M2 12h4M18 12h4',
  camera: 'M4 8.500h10v7H4zM14 11l6-3v8l-6-3',
  bump: 'M3 17h18M5 17c4 0 3.500-8 7-8s3 8 7 8',
  road: 'M8 3L4 21M16 3l4 18M12 4v3M12 10.500v3M12 17v3',
} as const
export const Icon = ({ name }: { name: keyof typeof ICONS }) => <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS[name]} /></svg>

const TURNS: Record<Step['turn'], string> = {
  left: 'M42 54V30a8 8 0 0 0-8-8H14M25 9L12 22l13 13',
  right: 'M22 54V30a8 8 0 0 1 8-8h20M39 9l13 13l-13 13',
  'slight-left': 'M40 54V38L18 16M18 34V14h20',
  'slight-right': 'M24 54V38l22-22M46 34V14H26',
  arrive: 'M18 56V10h30l-7 11l7 11H18',
}
export const Arrow = ({ turn }: { turn: Step['turn'] }) => <svg className="arrow" viewBox="0 0 64 64" role="img" aria-label={{ left: 'Vire à esquerda', right: 'Vire à direita', 'slight-left': 'Mantenha à esquerda', 'slight-right': 'Mantenha à direita', arrive: 'Destino' }[turn]}><path d={TURNS[turn]} /></svg>

/** Figura de cada coisa da estrada. Pedágio não tem: ali vai "R$". */
export const Figure = ({ kind }: { kind: Kind }) => (kind === 'pedagio' ? <i>R$</i> : <Icon name={kind === 'radar' ? 'camera' : kind === 'lombada' ? 'bump' : kind} />)

/** Quadrado azul com a figura, igual ao que aparece no mapa. */
export const Sign = ({ kind }: { kind: Kind }) => <span className="sign" data-kind={kind} aria-hidden="true"><Figure kind={kind} /></span>
