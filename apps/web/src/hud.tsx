import { Arrow, Icon, Plate } from './parts.tsx'
import { short } from './style.ts'
import type { TripView } from './trip.ts'
import { meters } from './words.ts'
import type { World } from './world.ts'

export function Guide({ view, world }: { view: TripView; world: World }) {
  const s = view.step
  return (
    <aside className="guide">
      {s && (
        <div className="step">
          <Arrow turn={s.turn} />
          <p><b>{meters(s.meters)}</b><span>{s.turn === 'arrive' ? 'até o destino' : short(s.street) || 'próxima rua'}</span></p>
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
      {world.kind === 'sim' && <p className="sim">Simulação, tempos inventados</p>}
    </aside>
  )
}

export function Speed({ view }: { view: TripView }) {
  const a = view.advice
  const v = view.alert
  return (
    <div className="speedo">
      <p className="speed" data-over={view.limit > 0 && view.speed > view.limit + 2}><b>{view.speed}</b><span>km/h</span></p>
      {view.limit > 0 && <p className="limit" aria-label={`Limite ${view.limit} km/h`}>{view.limit}</p>}
      {v ? (
        <p className="warn" data-kind={v.kind} data-over={v.kind === 'radar' && v.limit > 0 && view.speed > v.limit + 2}><Icon name={v.kind === 'radar' ? 'camera' : 'bump'} /><b>{meters(v.meters)}</b><span>{v.kind === 'radar' ? `radar${v.limit ? ` de ${v.limit} km/h` : ''}` : 'quebra-molas'}</span></p>
      ) : a && a.count >= 2 && <p className="wave"><b>{a.speed} km/h</b><span>pega as próximas {a.count} abertas</span></p>}
    </div>
  )
}

