import { CrossingDetector, findRoutes, forecast, pace, pointAt, predict, snap, type Fix, type LngLat, type Located, type Route } from '@sinaleira/engine'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { away, signalAhead } from './ahead.ts'
import { sendQueue } from './api.ts'
import { covers, type Vehicle } from './area.ts'
import { Gps } from './gps.ts'
import { Guide, Speed } from './hud.tsx'
import type { LiveWorld } from './live.ts'
import { MapView } from './map.ts'
import { keepRoad } from './offline.ts'
import { Icon } from './parts.tsx'
import { RoadList } from './road.tsx'
import { placesOf, type Place } from './search.ts'
import { Home, Loading, Panel, Routes, waitOf, type Goal, type Saved, type Where } from './sheets.tsx'
import type { SimWorld } from './sim.ts'
import type { SoloWorld } from './solo.ts'
import { money, roadOnly, spotAhead, stopsOn, tollsOf, type Stop } from './stops.ts'
import { read, write } from './storage.ts'
import { short } from './style.ts'
import type { ThemeName } from './theme.ts'
import { Trip, type TripView } from './trip.ts'
import { phrase, Speaker } from './voice.ts'
import { clock, lightOf, meters, minutes, plural, waitText } from './words.ts'
import { modelFor } from './world.ts'

type Mode = 'home' | 'search' | 'routes' | 'drive' | 'arrived' | 'consent'

const HOME: LngLat = [-51.2283, -30.0277]
const byHour = (t: number): ThemeName => {
  const h = new Date((t - 3 * 3600) * 1000).getUTCHours()
  return h >= 6 && h < 19 ? 'day' : 'night'
}
const stored = <T,>(k: string, or: T): T => {
  try {
    return (JSON.parse(read(k) ?? 'null') as T | null) ?? or
  } catch {
    return or
  }
}
const EMPTY = { seconds: 0, wait: 0, known: 0, arrivals: [] }

export function App({ world }: { world: SimWorld | LiveWorld | SoloWorld }) {
  const sim = world.kind === 'sim' ? world : null
  const el = useRef<HTMLDivElement>(null)
  const map = useRef<MapView | null>(null)
  const trip = useRef<Trip | null>(null)
  const inside = useCallback((p: LngLat) => covers(world.area, p), [world])
  const first = useMemo((): Place => {
    const last = stored<LngLat | null>('ultimo', null)
    if (last && inside(last)) return { name: 'Sua última localização', at: last, kind: 'lugar' }
    const market = world.area.places.find((p) => p.name === 'Mercado Público')
    return { name: 'Mercado Público', at: market?.at ?? HOME, kind: 'lugar' }
  }, [world, inside])
  const here = useRef<LngLat>(first.at)
  /** Saída escolhida à mão. `null` = localização do aparelho. */
  const [origin, setOrigin] = useState<Place | null>(sim ? first : null)
  const originRef = useRef(origin)
  originRef.current = origin
  const gps = useMemo(() => (sim ? null : new Gps(world.area.graph)), [world, sim])
  const speaker = useMemo(() => new Speaker(read('voz') !== 'nao'), [])
  const [voice, setVoice] = useState(speaker.on)
  const [where, setWhere] = useState<Where | null>(gps && { state: 'off', accuracy: 0, far: 0 })
  const [theme, setTheme] = useState<ThemeName>(() => (read('theme') as ThemeName | null) ?? (sim ? 'day' : byHour(world.now())))
  const [mode, setMode] = useState<Mode>('home')
  const [goal, setGoal] = useState<Goal>('para')
  const [panel, setPanel] = useState<string | null>(null)
  const [routes, setRoutes] = useState<Route[]>([])
  const [chosen, setChosen] = useState(0)
  const [dest, setDest] = useState<Place | null>(null)
  const destRef = useRef(dest)
  destRef.current = dest
  const [saved, setSaved] = useState<Saved>(() => ({ casa: stored('casa', null), trabalho: stored('trabalho', null), recentes: stored('recentes', []) }))
  const [view, setView] = useState<TripView | null>(null)
  const [following, setFollowing] = useState(true)
  const followRef = useRef(true)
  followRef.current = following
  const [rate, setRate] = useState(1)
  const [vehicle, setVehicle] = useState<Vehicle>(() => (read('veiculo') === 'moto' ? 'moto' : 'carro'))
  const vehicleRef = useRef(vehicle)
  vehicleRef.current = vehicle
  /** Lista do que há na estrada, por cima da rota ou da navegação. */
  const [list, setList] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const [coach, setCoach] = useState(false)
  const [shown, setShown] = useState(false)
  const pending = useRef<Place | null>(null)
  const state = useRef({ mode, panel, view })
  state.current = { mode, panel, view }

  const places = useMemo(() => placesOf(world.area), [world])

  const remember = (p: Place) =>
    setSaved((s) => {
      const recentes = [p, ...s.recentes.filter((x) => x.name !== p.name)].slice(0, 6)
      write('recentes', JSON.stringify(recentes))
      return { ...s, recentes }
    })

  /** Traça até `to`. Sem `from`, sai de onde o aparelho está. */
  const plan = useCallback((to: Place, from: Place | null = originRef.current, told = false) => {
    const now = world.now()
    let at: LngLat
    let start: { edge: number; along: number } | undefined
    if (from) at = from.at
    else {
      const l = gps?.at(now)
      if (!l) {
        pending.current = to
        gps?.start()
        setMode('home')
        return setNotice(gps?.state === 'blocked' || gps?.state === 'denied' ? 'Sem sua localização. Escolha de onde você sai.' : 'Procurando você para traçar a rota.')
      }
      if (!inside(l.raw)) return setNotice('Você está fora do mapa. Escolha de onde sair.')
      at = l.edge !== null ? l.point : l.raw
      if (l.edge !== null && l.speed > 2) start = { edge: l.edge, along: l.along }
    }
    pending.current = null
    // Viagem longa leva um instante para calcular: primeiro avisa, depois calcula.
    if (!told && away(at, to.at) > 40_000) {
      setNotice('Traçando a viagem inteira.')
      setTimeout(() => plan(to, from, true), 60)
      return
    }
    setOrigin(from)
    if (from) {
      here.current = from.at
      map.current?.setCar(from.at, null)
      map.current?.setAccuracy(null)
    }
    const found = findRoutes(world.area.graph, at, to.at, world.signals(), 3, start)
    if (!found.length) return setNotice('Não achei caminho de carro até aí.')
    setNotice(null)
    found.sort((a, b) => forecast(a, 0, now, modelFor(world)).seconds - forecast(b, 0, now, modelFor(world)).seconds)
    remember(to)
    setDest(to)
    setRoutes(found)
    setChosen(0)
    setPanel(null)
    setList(false)
    setMode('routes')
  }, [world, gps, inside])

  const go = (p: Place, g: Goal) => {
    if (g === 'para') return plan(p)
    if (g === 'de') {
      if (dest) return plan(dest, p)
      setOrigin(p)
      here.current = p.at
      map.current?.setCar(p.at, null)
      map.current?.setAccuracy(null)
      map.current?.here(p.at, 0, true)
      setFollowing(false)
      if (pending.current) return plan(pending.current, p)
      return setMode('home')
    }
    const keep = { ...p, name: p.name }
    write(g, JSON.stringify(keep))
    setSaved((s) => ({ ...s, [g]: keep }))
    setNotice(`${g === 'casa' ? 'Casa' : 'Trabalho'} guardado neste aparelho.`)
    setMode('home')
  }

  useEffect(() => {
    const view = new MapView(el.current!, {
      bounds: world.area.bounds, highway: world.area.highway, theme, center: here.current,
      unfollow: () => setFollowing(false),
      shown: () => setShown(true),
      moved: () => {},
      tap: (p, signal) => {
        const m = state.current.mode
        if (m === 'drive' || m === 'arrived' || m === 'consent') return
        if (signal) return setPanel(signal)
        if (state.current.panel) return setPanel(null)
        const area = world.area
        const s = snap(area.graph, p)[0]
        if (s && s.off < 60) plan({ name: short(area.graph.roads[area.graph.edges[s.edge]!.road]!.name) || 'Ponto no mapa', at: s.point, kind: 'rua' })
      },
    })
    map.current = view
    view.setAlerts(world.area.alerts, vehicleRef.current)
    if (sim) view.setCar(here.current, 60)
    view.rest([here.current[0] - 0.0012, here.current[1] - 0.0022])
    const off = world.onChange(() => setTick((t) => t + 1))
    return () => {
      off()
      view.destroy()
    }
    // O mapa nasce uma vez; tema e modo mudam por fora.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [world, plan])

  useEffect(() => map.current?.setTheme(theme), [theme])
  useEffect(() => map.current?.setAlerts(world.area.alerts, vehicle), [vehicle, world])

  /** Troca a rota em andamento por outra que sai de onde o carro está. */
  const reroute = useCallback((l: Located) => {
    const to = destRef.current
    if (!to) return
    const [again] = findRoutes(world.area.graph, l.point, to.at, world.signals(), 1, l.edge !== null ? { edge: l.edge, along: l.along } : undefined)
    if (!again) return
    const old = trip.current
    trip.current = new Trip(world, again, old)
    gps?.tracker.setRoute(again.edges)
    speaker.reset()
    speaker.say('Recalculando a rota.')
    setNotice('Rota recalculada.')
    setTimeout(() => setNotice((n) => (n === 'Rota recalculada.' ? null : n)), 3500)
  }, [world, gps, speaker])

  // Localização do aparelho.
  useEffect(() => {
    if (!gps) return
    let found = false
    let when = 0
    const near = (f: Fix) => world.signals().filter((s) => Math.abs(s.lat - f.lat) < 0.0025 && Math.abs(s.lon - f.lon) < 0.003)
    // Só mede sinaleira com o carro andando. Para fora do aparelho, só com consentimento.
    const detector = new CrossingDetector(near, (o) => {
      if (!world.shares || (state.current.mode === 'drive' && read('share') === 'yes')) (world as LiveWorld | SoloWorld).record(o)
    })
    const off = gps.on((f) => {
      const l = f && gps.at(f.t)
      const far = l && !inside(l.raw) ? Math.max(1, Math.round(away(l.raw, [-51.2, -30.08]) / 1000)) : 0
      setWhere({ state: gps.state, accuracy: f?.accuracy ?? gps.last?.accuracy ?? 0, far })
      if (!f || !l) return
      write('gps', '1')
      detector.push(l.edge !== null ? { ...f, lon: l.point[0], lat: l.point[1], heading: f.speed > 1.5 ? l.heading : f.heading } : f)
      const m = state.current.mode
      const r = trip.current
      if (m === 'drive' && r && r.check(l) && f.t - when > 6) {
        when = f.t
        reroute(l)
      }
      if (far) {
        map.current?.hideCar()
        return
      }
      if (m !== 'drive' && !originRef.current) {
        const at = l.speed > 1.5 && l.edge !== null ? l.point : l.raw
        map.current?.setAccuracy(at, f.accuracy > 14 ? f.accuracy : 0)
        if (m === 'home' && !state.current.panel && followRef.current) map.current?.here(at, f.accuracy, !found)
        if (Math.random() < 0.1 || !found) write('ultimo', JSON.stringify(at.map((n) => Math.round(n * 1e5) / 1e5)))
      } else map.current?.setAccuracy(null)
      found = true
      const to = pending.current
      if (to) plan(to, null)
    })
    void gps.allowed().then((ok) => (ok || read('gps') === '1') && gps.start())
    return () => {
      off()
      gps.stop()
    }
  }, [gps, world, plan, inside, reroute])

  // Quadro a quadro: carro e câmera.
  useEffect(() => {
    let id = 0
    let last = performance.now()
    let soft: LngLat | null = null
    const frame = (t: number) => {
      const dt = Math.min(0.1, (t - last) / 1000)
      last = t
      const r = trip.current
      const driving = state.current.mode === 'drive'
      const l = gps?.at(world.now()) ?? null
      if (r && driving) {
        if (sim) for (let k = 0; k < sim.rate; k++) r.step(dt)
        else if (l) r.follow(l, dt)
        const turn = r.route.steps.find((x) => x.s > r.s)
        map.current?.setCar(r.position, r.heading)
        map.current?.camera(r.position, r.heading, r.v, turn ? turn.s - r.s : 999, dt)
        here.current = r.position
        soft = null
      } else if (l && !originRef.current && inside(l.raw)) {
        const free = driving || (l.speed > 1.5 && l.edge !== null)
        const goalAt = free ? l.point : l.raw
        // Leitura nova não puxa a seta de uma vez: ela desliza.
        const k = 1 - Math.exp(-dt * 5)
        soft = !soft || away(soft, goalAt) > 90 ? goalAt : [soft[0] + (goalAt[0] - soft[0]) * k, soft[1] + (goalAt[1] - soft[1]) * k]
        here.current = soft
        const heading = l.speed < 1 && gps?.compass != null ? gps.compass : l.heading
        map.current?.setCar(soft, heading)
        if (driving) map.current?.camera(soft, heading ?? 0, l.speed, 999, dt)
      }
      id = requestAnimationFrame(frame)
    }
    id = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(id)
  }, [world, gps, sim, inside])

  // Quatro vezes por segundo: cronômetros, painel e voz.
  useEffect(() => {
    let last = ''
    let turn = 0
    const beat = () => {
      const m = map.current
      if (!m || document.visibilityState === 'hidden') return
      const now = world.now()
      const driving = state.current.mode === 'drive'
      const r = trip.current
      const l = gps?.at(now) ?? null
      if (driving && r) {
        const v = r.view()
        setView(v)
        m.setNext(v.next)
        m.setWaves(r.waves())
        m.setNear(r.rest())
        if (!sim || sim.rate <= 2) for (const x of phrase(v, vehicleRef.current)) speaker.say(x.text, x.key)
        if (v.done) {
          speaker.say('Você chegou ao destino.')
          setMode('arrived')
          m.setNext([])
          m.setWaves([])
          m.setRoute(null)
        }
      } else if (driving && l) {
        const a = signalAhead(l, world.signals())
        const next = a ? [{ id: a.sig.id, meters: a.meters, at: [a.sig.lon, a.sig.lat] as LngLat, light: lightOf(world.known(a.sig.id, l.heading ?? 0).model, now), arrival: { tone: 'unknown' as const, text: '' } }] : []
        const spot = spotAhead(l, world.area.alerts)
        const v: TripView = { speed: Math.round(l.speed * 3.6), limit: l.limit, street: l.street, step: null, then: null, alert: spot, next, road: [], meters: 0, forecast: EMPTY, advice: null, stops: 0, waited: 0, done: false }
        m.setNext(next)
        setView(v)
        for (const x of phrase(v, vehicleRef.current)) speaker.say(x.text, x.key)
      }
      if (state.current.mode === 'routes') {
        last = ''
        return
      }
      // De longe são mais de mil pontos sem número: uma vez por segundo basta.
      if (!m.close && turn++ % 4) return
      const box = m.box()
      const seen = driving && r ? [] : world.signals().filter((s) => !m.close || (s.lon > box[0] && s.lon < box[2] && s.lat > box[1] && s.lat < box[3]))
      const list = seen.map((sig) => {
        const a = world.approaches(sig.id)[0]
        return { sig, light: lightOf(a ? world.known(sig.id, a.heading).model : null, now), selected: sig.id === state.current.panel }
      })
      const key = `${driving}${m.close}${box.map((n) => n.toFixed(4))}${list.map((x) => x.light.tone[0] + x.light.text)}`
      if (key !== last) {
        last = key
        m.setSignals(list)
        m.setStrips(!m.close ? [] : seen.flatMap((s) => world.approaches(s.id).flatMap((a) => {
          const model = world.known(s.id, a.heading).model
          const p = model && predict(model, now)
          return p && p.state !== 'unsure' ? [{ coords: a.strip, s: p.state }] : []
        })))
      }
    }
    beat()
    const id = setInterval(beat, 250)
    return () => clearInterval(id)
  }, [world, gps, sim, speaker, tick, mode])

  // Escolha de rota no mapa.
  useEffect(() => {
    const m = map.current
    if (!m) return
    if (mode !== 'routes') {
      m.setBubbles([])
      m.setAlternatives([])
      return
    }
    const now = world.now()
    m.setPin(dest!.at)
    m.setAccuracy(null)
    m.setRoute(routes[chosen]!.coords)
    m.setAlternatives(routes.filter((_, i) => i !== chosen))
    m.setStrips([])
    const byId = new Map(world.signals().map((s) => [s.id, s]))
    const spots = apart(routes)
    m.setArrivals(forecast(routes[chosen]!, 0, now, modelFor(world)).arrivals.flatMap((a) => {
      const sig = byId.get(a.signal.id)
      return sig ? [{ sig, s: a.state }] : []
    }))
    // Uma rota só: o tempo já está no painel, e a etiqueta taparia os preços.
    m.setBubbles(routes.length < 2 ? [] : routes.map((r, i) => ({ at: spots[i]!, html: minutes(forecast(r, 0, now, modelFor(world)).seconds), on: i === chosen, tap: () => setChosen(i) })))
  }, [mode, routes, chosen, dest, world])
  useEffect(() => {
    if (mode === 'routes') map.current?.fit(routes.flatMap((r) => r.coords), document.querySelector<HTMLElement>('.sheet')?.offsetHeight ?? 330)
  }, [mode, routes])
  useEffect(() => {
    const s = panel && world.signals().find((x) => x.id === panel)
    if (s) map.current?.look([s.lon, s.lat], 330)
  }, [panel, world])

  const enter = (r: Trip | null) => {
    trip.current = r
    if (navigator.webdriver) (globalThis as { viagem?: Trip | null }).viagem = r
    gps?.tracker.setRoute(r?.route.edges ?? null)
    gps?.keepAwake(true)
    speaker.reset()
    // Dentro do toque: no iPhone, sem isso a voz não sai depois.
    speaker.say(r ? 'Vamos lá.' : 'Navegação livre.')
    map.current?.setAccuracy(null)
    map.current?.setFlat(true)
    map.current?.follow(true, r?.heading ?? gps?.at(world.now())?.heading ?? 0)
    setFollowing(true)
    setView(r?.view() ?? null)
    setPanel(null)
    setList(false)
    setMode(world.shares && read('share') === null ? 'consent' : 'drive')
  }
  const begin = () => {
    // Saída escolhida à mão serve para olhar o caminho. Para dirigir, vale onde o aparelho está.
    if (gps && origin) return plan(dest!, null)
    enter(new Trip(world, routes[chosen]!))
    if (!read('coach')) {
      write('coach', '1')
      setCoach(true)
      setTimeout(() => setCoach(false), 11_000)
    }
  }
  const leave = () => {
    const r = trip.current
    if (sim && r && dest) setOrigin(mode === 'arrived' ? dest : { name: 'Onde você parou', at: r.position, kind: 'rua' })
    trip.current = null
    gps?.tracker.setRoute(null)
    gps?.keepAwake(false)
    speaker.reset()
    const m = map.current
    m?.setNext([])
    m?.setWaves([])
    m?.setRoute(null)
    m?.setPin(null)
    m?.setFlat(false)
    m?.rest(here.current)
    setView(null)
    setList(false)
    setDest(null)
    setRoutes([])
    setFollowing(true)
    setMode('home')
  }

  // Com servidor, manda as passagens de tempos em tempos.
  const sending = world.shares && mode === 'drive'
  useEffect(() => {
    if (!sending) return
    const send = setInterval(() => void sendQueue(), 30_000)
    return () => {
      clearInterval(send)
      void sendQueue()
    }
  }, [sending])

  const flip = () => {
    const t = theme === 'day' ? 'night' : 'day'
    setTheme(t)
    write('theme', t)
  }
  const talk = () => {
    speaker.on = !speaker.on
    speaker.hush()
    write('voz', speaker.on ? 'sim' : 'nao')
    setVoice(speaker.on)
    if (speaker.on) speaker.say('Voz ligada.', `voz${Date.now()}`)
  }
  const center = () => {
    setFollowing(true)
    if (mode === 'drive') return map.current?.follow(true, trip.current?.heading ?? gps?.at(world.now())?.heading ?? 0)
    if (!gps) return map.current?.rest([here.current[0], here.current[1] - 0.0012])
    setOrigin(null)
    gps.start()
    const l = gps.at(world.now())
    if (l && inside(l.raw)) map.current?.here(l.raw, l.accuracy, true)
  }
  const change = (v: Vehicle) => {
    setVehicle(v)
    write('veiculo', v)
  }
  const other = import.meta.env.MODE === 'demo' ? null : sim
    ? { text: 'Usar minha localização', go: () => { write('gps', '1'); location.hash = ''; location.reload() } }
    : { text: 'Ver simulação', go: () => { location.hash = 'simulacao'; location.reload() } }

  const driving = mode === 'drive'
  const route = driving ? trip.current?.route : mode === 'routes' ? routes[chosen] : undefined
  const stops = useMemo(() => (route && list ? roadOnly(stopsOn(route, world.area.alerts)) : []), [route, list, world])
  const cost = driving && view ? tollsOf(view.road, vehicle) : null
  /** Hora de passar em cada ponto, pelo mesmo cálculo da chegada. */
  const eta = useMemo(() => {
    const from = driving && trip.current ? trip.current.s : 0
    const now = world.now()
    return (s: number) => now + (route ? secondsTo(route, from, s) : 0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route, list, world])
  const look = (x: Stop) => {
    setFollowing(false)
    map.current?.follow(false)
    map.current?.spot(x.spot.at, document.querySelector<HTMLElement>('.sheet')?.offsetHeight ?? 420)
  }
  const cut = world.kind === 'live' && 'status' in world && world.status === 'error'
  return (
    <main data-theme={theme} data-mode={mode}>
      <div ref={el} className="map" role="application" aria-label="Mapa de Porto Alegre e da estrada até Jurerê" />
      {!shown && <Loading />}

      {driving && view && <Guide view={view} world={world} vehicle={vehicle} open={() => setList(true)} />}
      {sim && !driving && <p className="tag">Simulação: ruas reais, tempos inventados</p>}
      {notice && <p className="notice" role="status">{notice}<button onClick={() => setNotice(null)} aria-label="Fechar aviso"><Icon name="close" /></button></p>}

      <div className="tools">
        {!driving && <button onClick={flip} aria-label={theme === 'day' ? 'Usar mapa escuro' : 'Usar mapa claro'}><Icon name={theme === 'day' ? 'moon' : 'sun'} /></button>}
        {driving && speaker.available && <button onClick={talk} aria-label={voice ? 'Desligar a voz' : 'Ligar a voz'} aria-pressed={voice}><Icon name={voice ? 'sound' : 'mute'} /></button>}
        <button onClick={center} aria-label={gps && !driving ? 'Ir para minha localização' : 'Centralizar no carro'} data-on={(driving && !following) || (!driving && where?.state === 'on' && following && !origin)}><Icon name={gps && !driving ? 'locate' : 'center'} /></button>
        <button className="wide" onClick={() => map.current?.zoomBy(1)} aria-label="Aproximar"><Icon name="plus" /></button>
        <button className="wide" onClick={() => map.current?.zoomBy(-1)} aria-label="Afastar"><Icon name="minus" /></button>
        {driving && sim && <button className="rate" onClick={() => { const n = rate >= ((trip.current?.route.length ?? 0) > 60_000 ? 64 : 8) ? 1 : rate * 2; sim.setRate(n); setRate(n) }} aria-label={`Velocidade da simulação: ${rate} vezes`}>{rate}×</button>}
      </div>

      {driving && coach && !list && view && view.next.length > 0 && <button className="coach" onClick={() => setCoach(false)}><span><i data-tone="green" />Faixa verde: você chega com ela aberta</span><span><i data-tone="red" />Faixa vermelha: chega com ela fechada</span></button>}
      {driving && view && following && view.street && <p className="street">{short(view.street)}</p>}
      {driving && view && <Speed view={view} vehicle={vehicle} />}

      {list && route && world.area.highway ? (
        <RoadList stops={driving ? stops.filter((x) => x.s > (trip.current?.s ?? 0)) : stops} from={driving ? (trip.current?.s ?? 0) : 0} eta={eta} highway={world.area.highway} keep={keepRoad()} vehicle={vehicle} title={`${meters(driving ? (view?.meters ?? 0) : route.length)} até ${dest?.name ?? 'o destino'}`} show={look} close={() => { setList(false); if (driving) center(); else map.current?.fit(route.coords, 420) }} />
      ) : driving ? (
        <section className="sheet bar">
          {trip.current ? <><p><b>{minutes(view?.forecast.seconds ?? 0)}</b><span>chega às {clock(world.now() + (view?.forecast.seconds ?? 0))}</span></p><p><b>{meters(view?.meters ?? 0)}</b><span>{cost?.count ? `${money(cost.total)} de pedágio` : view && view.meters > 30_000 && !view.next.length ? 'sem pedágio à frente' : view ? (view.forecast.known ? waitOf(view.forecast) : plural(view.forecast.arrivals.length, 'sinaleira', 'sinaleiras')) : ''}</span></p></> : <p><b>Sem rota</b><span>{where?.state === 'on' ? 'avisa sinaleira e radar à frente' : 'procurando o GPS'}</span></p>}
          <button onClick={leave}>Sair</button>
        </section>
      ) : panel ? (
        <Panel id={panel} world={world} close={() => setPanel(null)} />
      ) : mode === 'consent' ? (
        <section className="sheet">
          <h1>Ajudar a prever as sinaleiras?</h1>
          <p>Quando você passa ou para em uma sinaleira, o app envia só esse evento: qual cruzamento, sentido e hora. O trajeto fica no seu celular e não há cadastro.</p>
          <div className="actions">
            <button className="primary" onClick={() => { write('share', 'yes'); setMode('drive') }}>Ajudar</button>
            <button onClick={() => { write('share', 'no'); setMode('drive') }}>Só usar o mapa</button>
          </div>
        </section>
      ) : mode === 'arrived' && view ? (
        <section className="sheet">
          <h1>Você chegou: {dest?.name}</h1>
          {sim && <p>{view.stops === 0 ? `Pegou as ${routes[chosen]!.signals.length} sinaleiras abertas.` : `Parou em ${view.stops} de ${plural(routes[chosen]!.signals.length, 'sinaleira', 'sinaleiras')}, ${waitText(view.waited)}.`}</p>}
          <div className="actions"><button className="primary" onClick={leave}>Nova rota</button></div>
        </section>
      ) : mode === 'routes' && dest ? (
        <Routes routes={routes} chosen={chosen} choose={setChosen} origin={origin ?? { name: 'sua localização', at: here.current, kind: 'lugar' }} dest={dest} world={world} begin={begin} beginLabel={gps && origin ? 'Ir de onde estou' : 'Iniciar'} from={() => { setGoal('de'); setMode('search') }} back={leave} swap={origin ? () => plan(origin, dest) : null} vehicle={vehicle} change={change} road={() => setList(true)} />
      ) : (
        <>
          <Home places={places} open={mode === 'search'} goal={goal} ask={(g) => { setGoal(g); setMode('search') }} close={() => setMode(dest ? 'routes' : 'home')} go={go} world={world} where={origin ? null : where} start={() => gps?.start()} saved={saved} free={where?.state === 'on' && !where.far && !origin ? () => enter(null) : null} other={other} />
          {cut && <p className="notice">Sem conexão com o servidor: o mapa funciona, as previsões não.</p>}
        </>
      )}
    </main>
  )
}

/** Segundos de um ponto a outro da rota, no ritmo de cada trecho, sem contar sinaleira. */
function secondsTo(r: Route, from: number, to: number): number {
  let t = 0
  r.legs.forEach((l, i) => {
    const a = Math.max(from, l.s)
    const b = Math.min(to, r.legs[i + 1]?.s ?? r.length)
    if (b > a) t += (b - a) / pace(l.speed)
  })
  return t
}

/** Etiquetas de tempo: cada uma no trecho só dela e longe das vizinhas. */
function apart(all: Route[]): LngLat[] {
  const marks = (x: Route, n: number) => Array.from({ length: n }, (_, i) => pointAt(x, x.length * (0.12 + (0.76 * i) / (n - 1))))
  const near = (p: LngLat, list: LngLat[]) => Math.min(1, ...list.map((o) => Math.hypot((o[0] - p[0]) * 0.866, o[1] - p[1])))
  const cloud = all.map((r) => marks(r, 60))
  const span = Math.max(...all.map((r) => near(r.coords[0]!, [r.coords.at(-1)!])))
  const placed: LngLat[] = []
  for (const [i, r] of all.entries()) {
    const others = cloud.filter((_, k) => k !== i).flat()
    const score = (p: LngLat) => Math.min(near(p, others), span * 0.05) + Math.min(near(p, placed), span * 0.35)
    placed.push(marks(r, 30).reduce((a, b) => (score(b) > score(a) ? b : a)))
  }
  return placed
}
