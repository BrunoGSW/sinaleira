/**
 * Mede o motor contra semáforos simulados com gabarito. Não usa dado real.
 * node tools/validate-engine.ts --signals 100 --out .data/validation.json
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { parseArgs } from 'node:util'
import { assess, predict } from '../packages/engine/src/index.ts'
import { drive, makeSignal, MONDAY, rng, type Behavior } from '../packages/engine/test/simulate.ts'

const { values } = parseArgs({ options: { signals: { type: 'string', default: '100' }, days: { type: 'string', default: '10' }, counts: { type: 'string', default: '12,20,30,40,60,100' }, out: { type: 'string', default: '.data/validation.json' } } })
const signals = Number(values.signals)
const days = Number(values.days)
const counts = values.counts.split(',').map(Number)

const rows: Record<string, number | string>[] = []
for (const behavior of ['fixed', 'adaptive', 'drifting'] as Behavior[])
  for (const count of counts) {
    let published = 0
    let shown = 0
    let asked = 0
    let right = 0
    let inside = 0
    let timed = 0
    const errors: number[] = []
    for (let i = 0; i < signals; i++) {
      const truth = makeSignal(1000 + i, behavior)
      const obs = drive(truth, count, days, 50_000 + i * 131 + count)
      // Testa em dia que o motor nunca viu.
      const test = MONDAY + 14 * 86400
      const a = assess(obs, test)
      if (a.level !== 'predicted' || !a.model) continue
      published++
      const r = rng(i + 9)
      for (let k = 0; k < 200; k++) {
        const now = test + 6 * 3600 + 300 + r.u() * (3 * 3600 - 900)
        const p = predict(a.model, now)
        asked++
        if (p.state === 'unsure') continue
        shown++
        if ((p.state === 'green') === truth.isOpen(now)) right++
        if (p.state === 'red' && p.changesIn !== null && !truth.isOpen(now)) {
          const e = Math.abs(now + p.changesIn - truth.nextOpen(now))
          errors.push(e)
          timed++
          if (e <= p.margin! + 1) inside++
        }
      }
    }
    errors.sort((a, b) => a - b)
    const pct = (a: number, b: number) => (b ? Math.round((1000 * a) / b) / 10 : null)
    rows.push({
      tipo: behavior, passagens: count,
      publicados_pct: pct(published, signals)!,
      cor_certa_pct: pct(right, shown) ?? '-',
      cor_mostrada_pct: pct(shown, asked) ?? '-',
      erro_abertura_p50_s: errors.length ? Math.round(errors[Math.floor(errors.length / 2)]! * 10) / 10 : '-',
      erro_abertura_p95_s: errors.length ? Math.round(errors[Math.floor(errors.length * 0.95)]! * 10) / 10 : '-',
      dentro_da_margem_pct: pct(inside, timed) ?? '-',
    })
  }
mkdirSync(dirname(values.out), { recursive: true })
writeFileSync(values.out, JSON.stringify({ aviso: 'Semáforos simulados. Não é medição de rua.', signals, days, rows }, null, 2))
console.table(rows)
