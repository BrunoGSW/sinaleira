import { useMemo, useState } from 'react'
import type { Alert, Highway, Vehicle } from './area.ts'
import { Icon, Sign } from './parts.tsx'
import { dayOf, money, pick, tollsOf, type Filter, type Stop } from './stops.ts'
import { clock, meters, plural } from './words.ts'

const LABEL: Record<Vehicle, string> = { carro: 'Carro', moto: 'Moto' }

/** Quanto custa e onde: a régua põe cada pedágio na posição real do caminho. */
export function Tolls({ stops, length, vehicle, change, checked }: { stops: Stop[]; length: number; vehicle: Vehicle; change: (v: Vehicle) => void; checked: string }) {
  const t = tollsOf(stops, vehicle)
  const border = stops.find((x) => x.spot.kind === 'divisa')
  // A ida vai do RS para SC; na volta as siglas trocam de lado.
  const south = border && t.list[0] ? t.list[0].spot.toll!.company === 'ViaSul' : true
  return (
    <div className="tolls">
      <div className="sum">
        <p><b>{money(t.total)}</b><span>{plural(t.count, 'pedágio', 'pedágios')} neste sentido</span></p>
        <div className="pair" role="radiogroup" aria-label="Veículo">
          {(['carro', 'moto'] as const).map((v) => <button key={v} role="radio" aria-checked={v === vehicle} onClick={() => change(v)}>{LABEL[v]}</button>)}
        </div>
      </div>
      <div className="ruler" aria-hidden="true">
        {border && <i className="line" style={{ left: `${(border.s / length) * 100}%` }}><span>{south ? 'RS' : 'SC'}</span><span>{south ? 'SC' : 'RS'}</span></i>}
        {t.list.map((x) => <i key={x.spot.id} style={{ left: `${(x.s / length) * 100}%` }} />)}
      </div>
      <p className="when">Valores conferidos em {dayOf(checked)}. Podem mudar.</p>
    </div>
  )
}

const FILTERS: [Filter, string][] = [['principais', 'Principais'], ['pedagio', 'Pedágios'], ['posto', 'Postos'], ['radar', 'Radares']]
const nameOf = (a: Alert) => (a.kind === 'radar' ? (a.limit ? `Radar de ${a.limit} km/h` : 'Radar') : a.name || 'Ponto da estrada')
const lineOf = (a: Alert) => (a.toll ? `${a.toll.road} km ${a.toll.km}, ${a.toll.company}` : (a.detail ?? ''))

/** A estrada inteira, em ordem, como uma faixa de asfalto com os quilômetros ao lado. */
export function RoadList({ keep, stops, from, eta, highway, vehicle, title, show, close }: {
  /** Baixa o desenho da estrada para usar sem sinal. `null` quando o navegador não guarda. */
  keep: ((h: Highway, tell: (part: number) => void) => Promise<boolean>) | null
  stops: Stop[]; from: number; eta: (s: number) => number; highway: Highway; vehicle: Vehicle; title: string; show: (s: Stop) => void; close: () => void
}) {
  const [f, set] = useState<Filter>('principais')
  const list = useMemo(() => pick(stops, f), [stops, f])
  return (
    <section className="sheet road" aria-label="Na estrada">
      <header><div className="ends"><h1>Na estrada</h1><p>{title}</p></div><button className="close" onClick={close} aria-label="Fechar lista"><Icon name="close" /></button></header>
      <div className="chips" role="radiogroup" aria-label="O que mostrar">
        {FILTERS.map(([k, label]) => <button key={k} role="radio" aria-checked={k === f} onClick={() => set(k)}>{label}<small>{pick(stops, k).length}</small></button>)}
      </div>
      <div className="scroll">
        {f === 'posto' && <p className="hint first">Só os postos do seu lado da pista.</p>}
        <ol>
          {list.map((x) => (
            <li key={x.spot.id}>
              <button onClick={() => show(x)}>
                <span className="km"><b>{meters(x.s - from)}</b><small>{clock(eta(x.s))}</small></span>
                <Sign kind={x.spot.kind} />
                <span className="what"><b>{nameOf(x.spot)}</b>{lineOf(x.spot) && <small>{lineOf(x.spot)}</small>}</span>
                {x.spot.toll && <strong>{money(x.spot.toll.price[vehicle])}</strong>}
              </button>
            </li>
          ))}
          {!list.length && <li className="none">Nada disso no que falta do caminho.</li>}
        </ol>
        {keep && <Offline keep={(tell) => keep(highway, tell)} />}
        <h2>Socorro</h2>
        <ul className="phones">
          {highway.phones.map(([number, name, where]) => <li key={number}><a href={`tel:${number.replace(/\s/g, '')}`}><Icon name="phone" /><span><b>{number}</b><small>{name}. {where}</small></span></a></li>)}
        </ul>
        <p className="hint">Preços conferidos em {dayOf(highway.checked)}. Radares: cadastro da ANTT. Postos e polícia: OpenStreetMap. O app não vê fila, obra nem acidente.</p>
      </div>
    </section>
  )
}

/** Tem trecho de serra sem sinal de celular: aqui dá para levar o mapa junto. */
function Offline({ keep }: { keep: (tell: (part: number) => void) => Promise<boolean> }) {
  const [part, tell] = useState<number | null>(null)
  const [end, finish] = useState<'ok' | 'erro' | null>(null)
  const start = () => {
    finish(null)
    tell(0)
    void keep(tell).then((ok) => {
      tell(null)
      finish(ok ? 'ok' : 'erro')
    })
  }
  if (end === 'ok') return <p className="offline" role="status">Mapa da estrada guardado. Ele abre sem sinal.</p>
  return (
    <div className="offline">
      <p>{end ? 'Não baixou tudo. Confira a internet.' : 'Pode faltar sinal de celular no caminho.'}</p>
      <button onClick={start} disabled={part !== null}>{part === null ? 'Guardar o mapa (6 MB)' : `Guardando, ${Math.round(part * 100)}%`}</button>
    </div>
  )
}
