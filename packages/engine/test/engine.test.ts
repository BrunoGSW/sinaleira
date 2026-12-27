import { describe, expect, it } from 'vitest'
import { assess, GATE, REASONS, expectedWait, fitPlan, predict, slotKey, wilsonLower, YELLOW, type PlanModel } from '../src/index.ts'
import { drive, makeSignal, MONDAY, rng } from './simulate.ts'

const NOW = MONDAY + 14 * 86400 + 6.5 * 3600

describe('regra fundamental: sem evidência, sem cor', () => {
  it('nada observado', () => {
    expect(assess([], NOW)).toMatchObject({ level: 'none', model: null })
  })
  it('poucas passagens fica aprendendo', () => {
    const a = assess(drive(makeSignal(1), 8, 4, 1), NOW)
    expect(a.level).toBe('learning')
    expect(a.model).toBeNull()
    expect(a.reasons).toContain(REASONS.few)
  })
  it('muitas passagens no mesmo dia ainda não bastam', () => {
    const a = assess(drive(makeSignal(1), 80, 1, 1), NOW)
    expect(a.model).toBeNull()
    expect(a.reasons).toContain(REASONS.days)
  })
  it.each(['adaptive', 'drifting'] as const)('recusa semáforo %s', (b) => {
    for (let i = 0; i < 6; i++) {
      const a = assess(drive(makeSignal(300 + i, b), 80, 10, i), NOW)
      expect(a.model).toBeNull()
      expect(a.level).toBe('rejected')
    }
  })
  it('dados velhos deixam de valer', () => {
    const obs = drive(makeSignal(5), 80, 10, 5)
    expect(assess(obs, NOW).level).toBe('predicted')
    const later = assess(obs, NOW + (GATE.maxAgeDays + 5) * 86400)
    expect(later.model).toBeNull()
    expect(later.reasons).toContain(REASONS.stale)
  })
  it('conversões não entram no modelo', () => {
    const obs = drive(makeSignal(5), 80, 10, 5).map((o) => ({ ...o, turn: 'right' as const }))
    expect(assess(obs, NOW).level).toBe('none')
  })
})

describe('ajuste', () => {
  it('recupera ciclo e abertura', () => {
    for (let i = 0; i < 6; i++) {
      const truth = makeSignal(40 + i)
      const m = fitPlan(drive(truth, 100, 10, i))!
      expect(m.cycle).toBe(truth.cycle)
      const p = predict(m, NOW)
      if (p.state === 'red') expect(Math.abs(NOW + p.changesIn! - truth.nextOpen(NOW))).toBeLessThan(4)
    }
  })
  it('acerta a cor em dia não visto', () => {
    const truth = makeSignal(77)
    const m = assess(drive(truth, 100, 10, 3), NOW).model!
    const r = rng(1)
    let ok = 0
    let shown = 0
    for (let i = 0; i < 500; i++) {
      const t = NOW + r.u() * 7000
      const p = predict(m, t)
      if (p.state === 'unsure') continue
      shown++
      if ((p.state === 'green') === truth.isOpen(t)) ok++
    }
    expect(shown).toBeGreaterThan(350)
    expect(ok / shown).toBeGreaterThan(0.97)
  })
})

describe('previsão', () => {
  const model = (over: Partial<PlanModel> = {}): PlanModel => ({
    cycle: 100, cycleMass: 1, pGreen: Array.from({ length: 100 }, (_, i) => (i < 40 ? 1 : 0)),
    open: { p10: -1, p50: 0, p90: 1 }, close: { p10: 39, p50: 40, p90: 41 },
    n: 60, days: 5, lastSeen: 0, backtest: { n: 60, hits: 60, lower: 0.95 }, ...over,
  })
  // 6h local = 21600 s, múltiplo exato de 100.
  const six = MONDAY + 6 * 3600
  it('vermelho conta até a abertura', () => {
    expect(predict(model(), six + 60)).toMatchObject({ state: 'red', changesIn: 40, margin: 1 })
  })
  it('verde fecha antes do amarelo', () => {
    expect(predict(model(), six + 10)).toMatchObject({ state: 'green', changesIn: 30 - YELLOW })
  })
  it('no fim do verde não afirma cor', () => {
    expect(predict(model(), six + 38).state).toBe('unsure')
  })
  it('fechamento incerto não vira contagem', () => {
    expect(predict(model({ close: { p10: 30, p50: 40, p90: 50 } }), six + 10)).toMatchObject({ state: 'green', changesIn: null })
  })
  it('não promete além da troca de faixa horária', () => {
    const end = MONDAY + 9 * 3600 - 10
    expect(predict(model(), end)).toMatchObject({ state: 'red', changesIn: null })
  })
  it('espera média de chegada aleatória', () => {
    // vermelho efetivo 64 s em ciclo de 100: 64² / 200
    expect(expectedWait(model())).toBeCloseTo(20.48)
  })
})

it('faixas usam a hora de Porto Alegre', () => {
  expect(slotKey(MONDAY + 7 * 3600)).toBe('weekday:1')
  expect(slotKey(MONDAY - 1)).toBe('sunday:6')
  expect(slotKey(MONDAY + 5 * 86400 + 12 * 3600)).toBe('saturday:3')
})

it('Wilson', () => {
  expect(wilsonLower(0, 0)).toBe(0)
  expect(wilsonLower(20, 20)).toBeCloseTo(0.8808, 3)
})
