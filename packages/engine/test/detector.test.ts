import { describe, expect, it } from 'vitest'
import { clusterSignals, CrossingDetector, distance, project, type DetectedObservation, type Fix, type SignalPoint } from '../src/index.ts'

const signal: SignalPoint = { id: 's1', lat: -30.04, lon: -51.2 }
const START = 1_780_000_000

/** Dirige em linha reta passando por `target`; `speedAt` recebe metros até o centro. */
function run(heading: number, plan: { t: number; speed: number }[], opts: { lateral?: number; accuracy?: number; exit?: number } = {}) {
  const out: DetectedObservation[] = []
  const det = new CrossingDetector(() => [signal], (o) => out.push(o))
  const base = opts.lateral ? project(signal, heading + 90, opts.lateral) : signal
  let along = 140
  let t = START
  let pos = project(base, heading + 180, along)
  let turned = false
  const fixes: Fix[] = []
  for (const seg of plan)
    for (let i = 0; i < seg.t; i++) {
      const h = turned ? heading + opts.exit! : heading
      fixes.push({ t, ...pos, speed: seg.speed, heading: seg.speed > 1 ? h : null, accuracy: opts.accuracy ?? 5 })
      pos = project(pos, h, seg.speed)
      along -= seg.speed
      if (opts.exit !== undefined && along <= 0) turned = true
      t++
    }
  fixes.forEach((f) => det.push(f))
  return out
}

describe('detector de cruzamento', () => {
  it('passagem direta', () => {
    const [o, ...rest] = run(90, [{ t: 30, speed: 12 }])
    expect(rest).toHaveLength(0)
    expect(o).toMatchObject({ kind: 'pass', signalId: 's1', sector: 2, turn: 'through' })
    // 140 m até o centro, 128 m até a retenção, 12 m/s
    expect(o!.t - START).toBeCloseTo(128 / 12, 0)
  })
  it('parada na primeira posição marca a abertura', () => {
    // 124 m andando, para a 4 m da retenção por 30 s, arranca
    const [o] = run(0, [{ t: 12, speed: 10 }, { t: 1, speed: 4 }, { t: 30, speed: 0 }, { t: 20, speed: 5 }])
    expect(o).toMatchObject({ kind: 'stop', sector: 0, turn: 'through' })
    expect(o!.stoppedFrom! - START).toBe(13)
    // arrancou em ~42,5 s; menos 2 s de reação e 0,8 s de fila
    expect(o!.t - START).toBeCloseTo(39.7, 0)
  })
  it('quem dobra é marcado e não alimenta o modelo', () => {
    const [o] = run(0, [{ t: 40, speed: 8 }], { exit: 90 })
    expect(o!.turn).toBe('right')
  })
  it('ignora via paralela', () => {
    expect(run(90, [{ t: 30, speed: 12 }], { lateral: 60 })).toHaveLength(0)
  })
  it('ignora GPS ruim', () => {
    expect(run(90, [{ t: 30, speed: 12 }], { accuracy: 80 })).toHaveLength(0)
  })
  it('evento não carrega coordenada', () => {
    const [o] = run(90, [{ t: 30, speed: 12 }])
    expect(Object.keys(o!).sort()).toEqual(['kind', 'sector', 'sigma', 'signalId', 't', 'turn'])
  })
})

it('agrupa focos do mesmo cruzamento e separa os vizinhos', () => {
  const near = [0, 90, 180, 270].map((h, i) => ({ id: `a${i}`, ...project(signal, h, 12) }))
  const far = { id: 'b', ...project(signal, 90, 120) }
  const groups = clusterSignals([...near, far])
  expect(groups.map((g) => g.members.length).sort()).toEqual([1, 4])
  expect(distance(groups.find((g) => g.members.length === 4)!, signal)).toBeLessThan(2)
})
