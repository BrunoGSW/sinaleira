import { forecast, predict, type Forecast, type PlanModel, type Route } from '@sinaleira/engine'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { GpsState } from './gps.ts'
import type { Vehicle } from './area.ts'
import { Icon, Plate } from './parts.tsx'
import { Tolls } from './road.tsx'
import { searchPlaces, type Place } from './search.ts'
import { roadOnly, stopsOn } from './stops.ts'
import { short } from './style.ts'
import { DIRECTIONS, lightOf, meters, minutes, plural, waitText } from './words.ts'
import { modelFor, type World } from './world.ts'

/** Cobre o mapa enquanto as ruas são montadas. Sai sozinho se algo demorar demais. */
export function Loading() {
  const [late, setLate] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => setLate(true), 9000)
    return () => clearTimeout(t)
  }, [])
  return late ? null : <div className="loading" role="status"><Plate light={{ tone: 'red', text: '', title: '', line: '', left: 0 }} /><p>Montando Porto Alegre</p></div>
}

export type Goal = 'para' | 'de' | 'casa' | 'trabalho'
const ASK: Record<Goal, string> = { para: 'Rua e número, ou lugar', de: 'De onde você sai?', casa: 'Endereço de casa', trabalho: 'Endereço do trabalho' }

export interface Where { state: GpsState; accuracy: number; far: number }

/** Situação da localização, com o que fazer em cada caso. */
function Locate({ where, start, fix }: { where: Where; start: () => void; fix: () => void }) {
  const box = (title: string, text: string, action?: [string, () => void], main = false) => (
    <div className="locate" role="status">
      <p><b>{title}</b>{text && <span>{text}</span>}</p>
      {action && <button className={main ? 'primary' : ''} onClick={action[1]}>{action[0]}</button>}
    </div>
  )
  switch (where.state) {
    case 'off':
      return box('Onde você está?', 'Sua localização fica só neste aparelho.', ['Usar minha localização', start], true)
    case 'asking':
      return box('Procurando você', 'Se o navegador perguntar, toque em Permitir.')
    case 'searching':
      return box('Procurando você', 'Em lugar fechado pode demorar um pouco.')
    case 'denied':
      return box('Localização bloqueada', 'Toque no cadeado ao lado do endereço do site, libere a localização e tente de novo.', ['Tentar de novo', start])
    case 'blocked':
      return box('Aqui não dá para ver sua localização', 'O navegador só libera em página com https, aberta direto. Escolha de onde você sai.', ['Escolher', fix])
    case 'missing':
      return box('O aparelho não achou sua posição', 'Ligue a localização do sistema e o Wi-Fi, ou escolha de onde você sai.', ['Escolher', fix])
    default:
      if (where.far > 0) return box(`Você está a uns ${where.far} km de Porto Alegre`, 'O mapa cobre Porto Alegre e a estrada até Jurerê. Escolha de onde sair.', ['Escolher', fix])
      if (where.accuracy > 120) return box(`Posição aproximada, erro de até ${meters(where.accuracy)}`, 'É comum em computador, que não tem GPS. Dá para corrigir.', ['Corrigir', fix])
      return null
  }
}

export interface Saved { casa: Place | null; trabalho: Place | null; recentes: Place[] }

export function Home({ places, open, goal, ask, close, go, world, where, start, saved, free, other }: {
  places: Place[]; open: boolean; goal: Goal; ask: (g: Goal) => void; close: () => void; go: (p: Place, g: Goal) => void; world: World
  where: Where | null; start: () => void; saved: Saved; free: (() => void) | null; other: { text: string; go: () => void } | null
}) {
  const [q, setQ] = useState('')
  const input = useRef<HTMLInputElement>(null)
  // Abrir a busca já põe o cursor nela; escolher um lugar tira, para o teclado do celular sair.
  useLayoutEffect(() => {
    setQ('')
    if (open) input.current?.focus()
    else input.current?.blur()
  }, [open, goal])
  const known = places.filter((p) => p.kind === 'lugar')
  const trips = known.filter((p) => p.name === 'Jurerê Internacional')
  const list = q ? searchPlaces(world.area, places, q) : goal === 'para' || goal === 'de' ? [...saved.recentes, ...known.filter((p) => !saved.recentes.some((r) => r.name === p.name))] : saved.recentes
  const icon = (p: Place) => (!q && saved.recentes.includes(p) ? 'clock' : p.kind === 'rua' ? 'road' : 'pin')
  const mine = (['casa', 'trabalho'] as const).map((k) => ({ k, p: saved[k], label: k === 'casa' ? 'Casa' : 'Trabalho', icon: k === 'casa' ? 'home' : 'work' } as const))
  return (
    <section className="sheet home" data-open={open}>
      {!open && where && <Locate where={where} start={start} fix={() => ask('de')} />}
      <label className="search">
        <Icon name="search" />
        <input id="destino" ref={input} value={q} onFocus={() => !open && ask('para')} onChange={(e) => setQ(e.target.value)} placeholder={ASK[open ? goal : 'para']} autoComplete="off" enterKeyHint="search" aria-label={ASK[open ? goal : 'para']}
          onKeyDown={(e) => (e.key === 'Escape' ? close() : e.key === 'Enter' && open && list[0] && go(list[0], goal))} />
        {open && <button onClick={close} aria-label="Fechar busca"><Icon name="close" /></button>}
      </label>
      {open ? (
        <ul>
          {!q && goal === 'para' && mine.map((m) => (
            <li key={m.k} className="mine">
              <button onClick={() => (m.p ? go(m.p, 'para') : ask(m.k))}><Icon name={m.icon} /><span>{m.label}<small>{m.p ? m.p.name : 'Guardar endereço'}</small></span></button>
              {m.p && <button onClick={() => ask(m.k)} aria-label={`Mudar ${m.label}`}><Icon name="edit" /></button>}
            </li>
          ))}
          {list.map((p) => <li key={p.kind + p.name + (p.note ?? '')}><button onClick={() => go(p, goal)}><Icon name={icon(p)} /><span>{p.name}{p.note && <small>{p.note}</small>}</span></button></li>)}
          {q && !list.length && <li><p>Não achei em Porto Alegre nem no norte de Florianópolis. Tente só o nome da rua.</p></li>}
        </ul>
      ) : (
        <>
          <div className="chips">
            {mine.map((m) => <button key={m.k} onClick={() => (m.p ? go(m.p, 'para') : ask(m.k))}><Icon name={m.icon} />{m.label}</button>)}
            {[...trips, ...saved.recentes.slice(0, 3), ...known].filter((p, i, l) => l.findIndex((x) => x.name === p.name) === i).map((p) => <button key={p.name} onClick={() => go(p, 'para')}>{trips.includes(p) && <Icon name="road" />}{short(p.name)}</button>)}
          </div>
          {(free || other) && <div className="row">{free && <button onClick={free}>Dirigir sem rota</button>}{other && <button onClick={other.go}>{other.text}</button>}</div>}
        </>
      )}
    </section>
  )
}

export function Routes({ routes, chosen, choose, origin, dest, world, begin, beginLabel, from, back, swap, vehicle, change, road }: { vehicle: Vehicle; change: (v: Vehicle) => void; road: () => void; routes: Route[]; chosen: number; choose: (i: number) => void; origin: Place; dest: Place; world: World; begin: () => void; beginLabel: string; from: () => void; back: () => void; swap: (() => void) | null }) {
  const cast = useMemo(() => routes.map((r) => forecast(r, 0, world.now(), modelFor(world))), [routes, world])
  const stops = useMemo(() => roadOnly(stopsOn(routes[chosen]!, world.area.alerts)), [routes, chosen, world])
  const trip = world.area.highway && stops.some((x) => x.spot.toll) ? world.area.highway : null
  return (
    <section className="sheet">
      <header>
        <div className="ends"><button className="from" onClick={from} aria-label={`Saindo de ${origin.name}. Mudar`}><span>De {origin.name}</span><Icon name="edit" /></button><h1>{dest.name}</h1><p>{[meters(routes[chosen]!.length), dest.note].filter(Boolean).join(', ')}</p></div>
        {swap && <button className="close" onClick={swap} aria-label="Inverter início e destino"><Icon name="swap" /></button>}
        <button className="close" onClick={back} aria-label="Cancelar rota"><Icon name="close" /></button>
      </header>
      <div className="options" role="radiogroup" aria-label="Rotas">
        {routes.map((r, i) => {
          const f = cast[i]!
          const via = main(r)
          return (
            <button key={i} role="radio" aria-checked={i === chosen} onClick={() => choose(i)}>
              <b>{minutes(f.seconds)}</b>
              <span className="via">{via ? `pela ${short(via)}` : 'rota'}</span>
              {r.length <= 60_000 && <em data-best={i === 0}>{i === 0 ? 'mais rápida' : later(f.seconds - cast[0]!.seconds)}</em>}
              <span className="facts">{r.length > 60_000 ? 'No ritmo da via, sem contar filas nem paradas' : `${plural(r.signals.length, 'sinaleira', 'sinaleiras')}, ${waitOf(f)}`}</span>
              <span className="beads" hidden={r.length > 60_000} aria-hidden="true">{f.arrivals.map((a, k) => <i key={k} data-tone={a.state} />)}</span>
            </button>
          )
        })}
      </div>
      {trip && <Tolls stops={stops} length={routes[chosen]!.length} vehicle={vehicle} change={change} checked={trip.checked} />}
      <div className="actions">{stops.length > 0 && world.area.highway && <button onClick={road}>Ver a estrada</button>}<button className="primary" onClick={begin}>{beginLabel}</button></div>
    </section>
  )
}
/** Tempo parado só aparece quando quase todas as sinaleiras têm previsão. Senão, diz quantas têm. */
export const waitOf = (f: Forecast) => (!f.arrivals.length || f.known >= f.arrivals.length * 0.7 ? waitText(f.wait) : f.known ? `${f.known} com previsão` : 'sem previsão')
const later = (s: number) => (s < 8 ? 'quase igual' : s < 90 ? `+${Math.round(s / 10) * 10} s` : `+${Math.round(s / 60)} min`)
/** A via em que mais se anda, somando os trechos dela. */
function main(r: Route): string {
  const sum = new Map<string, number>()
  r.legs.forEach((l, i) => sum.set(l.street, (sum.get(l.street) ?? 0) + (r.legs[i + 1]?.s ?? r.length) - l.s))
  return [...sum].sort((a, b) => b[1] - a[1])[0]![0]
}

const TAPE = 120
export function Panel({ id, world, close }: { id: string; world: World; close: () => void }) {
  const [now, set] = useState(world.now())
  useEffect(() => {
    const t = setInterval(() => set(world.now()), 250)
    return () => clearInterval(t)
  }, [world])
  const list = world.approaches(id).map((a) => ({ a, ...world.known(id, a.heading) }))
  const empty = world.known(id, 0).note || 'Sem previsão neste cruzamento.'
  return (
    <section className="sheet">
      <header><h1>{world.nameOf(id)}</h1><button className="close" onClick={close} aria-label="Fechar painel"><Icon name="close" /></button></header>
      {list.length === 0 ? <p>{empty}</p> : (
        <ul className="ways">
          {list.map(({ a, model }) => {
            const l = lightOf(model, now)
            return (
              <li key={a.heading}>
                <Plate light={l} />
                <div>
                  <p><b>Para o {DIRECTIONS[Math.round((((a.heading % 360) + 360) % 360) / 45) % 8]}</b> {l.title === 'Sem previsão' ? 'sem previsão' : l.line.charAt(0).toLowerCase() + l.line.slice(1)}</p>
                  {model && <Tape model={model} now={now} />}
                </div>
              </li>
            )
          })}
        </ul>
      )}
      {list.some((x) => x.model) && <p className="hint">A fita mostra os próximos 2 minutos. {list.find((x) => x.note)?.note}.</p>}
    </section>
  )
}

/** Próximos dois minutos de um sentido, correndo da direita para a esquerda. */
function Tape({ model, now }: { model: PlanModel; now: number }) {
  const cells: { s: string; n: number }[] = []
  for (let i = 0; i < TAPE; i++) {
    const s = predict(model, now + i).state
    const last = cells.at(-1)
    if (last?.s === s) last.n++
    else cells.push({ s, n: 1 })
  }
  return <div className="tape" aria-hidden="true">{cells.map((c, i) => <i key={i} data-tone={c.s} style={{ flexGrow: c.n }} />)}</div>
}
