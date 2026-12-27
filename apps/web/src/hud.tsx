import type { Vehicle } from './area.ts'
import { Arrow, Figure, Plate, Sign } from './parts.tsx'
import { money, pick } from './stops.ts'
import { short } from './style.ts'
import type { TripView } from './trip.ts'
import { meters } from './words.ts'
import type { World } from './world.ts'

const BRIEF = { prf: 'Polícia', base: 'Base', tunel: 'Túnel', ponte: 'Ponte', atencao: 'Atenção', divisa: 'Divisa', eletro: 'Recarga' } as const

export function Guide({ view, world, vehicle, open }: { view: TripView; world: World; vehicle: Vehicle; open: () => void }) {
  const s = view.step
  // Sinaleira perto manda. Longe dela, o espaço é do que vem na estrada.
  const road = view.next.length ? [] : pick(view.road, 'principais').slice(0, 4)
  return (
    <aside className="guide">
      {s && (
        <div className="step">
          <Arrow turn={s.turn} />
          <p><b>{meters(s.meters)}</b><span>{s.turn === 'arrive' ? 'até o destino' : short(s.street) || 'próxima rua'}</span>{s.sign && (s.sign.number || s.sign.to) && <small>{s.sign.number ? `Saída ${s.sign.number}` : `Placa: ${s.sign.to}`}</small>}</p>
          {view.then && s.meters < 400 && <div className="then"><span>depois</span><Arrow turn={view.then.turn} /></div>}
        </div>
      )}
      {view.next.length > 0 && (
        <ol className="next" aria-label="Próximas sinaleiras">
          {view.next.map((n, i) => (
            <li key={n.id + i} data-first={i === 0}>
              <Plate light={n.light} />
              <span>{meters(n.meters)}</span>
              {n.arrival.text && n.arrival.tone !== 'unknown' && <em data-tone={n.arrival.tone}>{n.arrival.text}</em>}
              <span className="sr">{world.nameOf(n.id)}, {n.light.title}, {n.light.line}</span>
            </li>
          ))}
        </ol>
      )}
      {road.length > 0 && (
        <button className="next ahead" onClick={open} aria-label="Ver tudo o que vem na estrada">
          {road.map((x, i) => (
            <span key={x.spot.id} data-first={i === 0}>
              <Sign kind={x.spot.kind} />
              <span>{meters(x.meters)}</span>
              <em>{x.spot.toll ? money(x.spot.toll.price[vehicle]) : BRIEF[x.spot.kind as keyof typeof BRIEF]}</em>
            </span>
          ))}
        </button>
      )}
      {world.kind === 'sim' && <p className="sim">Simulação, tempos inventados</p>}
    </aside>
  )
}

export function Speed({ view, vehicle }: { view: TripView; vehicle: Vehicle }) {
  const a = view.advice
  const v = view.alert
  return (
    <div className="speedo">
      <p className="speed" data-over={view.limit > 0 && view.speed > view.limit + 2}><b>{view.speed}</b><span>km/h</span></p>
      {view.limit > 0 && <p className="limit" aria-label={`Limite ${view.limit} km/h`}>{view.limit}</p>}
      {v ? (
        <p className="warn" data-kind={v.spot.kind} data-over={v.spot.kind === 'radar' && v.spot.limit > 0 && view.speed > v.spot.limit + 2}><Figure kind={v.spot.kind} /><b>{meters(v.meters)}</b><span>{say(v.spot, vehicle)}</span></p>
      ) : a && a.count >= 2 && <p className="wave"><b>{a.speed} km/h</b><span>pega as próximas {a.count} abertas</span></p>}
    </div>
  )
}

const say = (a: NonNullable<TripView['alert']>['spot'], v: Vehicle) =>
  a.kind === 'radar' ? `radar${a.limit ? ` de ${a.limit} km/h` : ''}` : a.kind === 'lombada' ? 'quebra-molas' : a.toll ? `pedágio, ${money(a.toll.price[v])}` : a.kind === 'prf' ? 'polícia rodoviária' : (a.name ?? '')
