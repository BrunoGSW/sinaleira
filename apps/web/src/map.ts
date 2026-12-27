import { angleDiff, type LngLat, type Route } from '@sinaleira/engine'
import { addProtocol, AttributionControl, LngLatBounds, Map as GlMap, Marker, setWorkerUrl, type GeoJSONSource } from 'maplibre-gl'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'
import type { Alert, Area, Drawing, Highway, Kind, Vehicle } from './area.ts'
import { COLORS, drawPlate, plateKey, shapeOf } from './plates.ts'
import { buildingHeight, buildStyle } from './style.ts'
import type { ThemeName } from './theme.ts'
import type { NextSignal } from './trip.ts'
import type { Light } from './words.ts'
import type { Sig } from './world.ts'

/** Letras e worker chegam junto com o app: nada depende de servidor de fontes. */
export async function prepareMap(glyphs: Record<string, string>, sets: Record<string, Drawing>): Promise<void> {
  const files = new Map(Object.entries(glyphs).map(([k, v]) => [k, Uint8Array.from(atob(v), (c) => c.charCodeAt(0))]))
  addProtocol('letra', async ({ url }) => {
    const [stack, range] = decodeURIComponent(url.replace('letra://', '')).split('/')
    const f = range === '0-255' ? files.get(stack!.split(',')[0]!) : undefined
    return { data: f ? f.slice().buffer : new ArrayBuffer(0) }
  })
  // Um pacote serve vários blocos vizinhos: pede uma vez e guarda os últimos.
  const packs = new Map<string, Promise<string[]>>()
  const far = new Set([...(sets.cidade?.blocks ?? [])].filter(([k]) => Number(k.split('/')[0]) < 12).map(([, at]) => `cidade/${at[0]}`))
  const pack = (id: string) => {
    const hit = packs.get(id) ?? fetch(new URL(`${id}.json${import.meta.env.MODE === 'demo' ? '' : `?v=${sets[id.split('/')[0]!]!.version}`}`, document.baseURI)).then((r) => (r.ok ? (r.json() as Promise<string[]>) : Promise.reject(new Error(`Pacote ${id}: ${r.status}`))))
    packs.delete(id)
    packs.set(id, hit)
    hit.catch(() => packs.delete(id))
    for (const k of packs.keys()) if (packs.size > 14 && !far.has(k)) packs.delete(k)
    return hit
  }
  // A vista de longe já fica pronta: a tela de rotas abre com o mapa inteiro.
  setTimeout(() => far.forEach((n) => void pack(n).catch(() => {})), 2500)
  addProtocol('bloco', async ({ url }) => {
    const [, set, key] = url.match(/^bloco:\/\/(\w+)\/(.+)$/) ?? []
    const at = sets[set!]?.blocks.get(key!)
    if (!at) return { data: new ArrayBuffer(0) }
    return { data: Uint8Array.from(atob((await pack(`${set}/${at[0]}`))[at[1]]!), (c) => c.charCodeAt(0)).buffer }
  })
  const url = new URL(workerUrl, document.baseURI).href
  // Dentro de um quadro isolado o worker só abre a partir de blob.
  if (import.meta.env.MODE === 'demo') setWorkerUrl(URL.createObjectURL(new Blob([await (await fetch(url)).text()], { type: 'text/javascript' })))
  else setWorkerUrl(url)
}

export type Box = [number, number, number, number]
type Source = 'mar' | 'sinaleiras' | 'rota' | 'resto' | 'alt' | 'onda' | 'aproximacao' | 'precisao' | 'avisos'
/** A partir de que zoom cada coisa aparece, e quem cede lugar quando aperta. Pedágio aparece sempre. */
const SHOWN: Record<Kind, [zoom: number, rank: number]> = { pedagio: [0, 0], atencao: [8.2, 1], divisa: [8.2, 2], tunel: [8.8, 3], ponte: [8.8, 4], prf: [8.2, 2], base: [10, 5], eletro: [10, 5], posto: [11, 7], radar: [13.2, 6], lombada: [16, 8] }
/** Quem pede menos movimento no sistema fica sem os voos de câmera, não sem o 3D. */
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches
const lines = (list: { coords: LngLat[]; s?: string }[]) => ({ type: 'FeatureCollection' as const, features: list.map((l) => ({ type: 'Feature' as const, properties: { s: l.s ?? '' }, geometry: { type: 'LineString' as const, coordinates: l.coords } })) })

export class MapView {
  readonly map: GlMap
  private theme: ThemeName
  private flat = false
  private readonly bounds: Area['bounds']
  private readonly data = new Map<Source, object>()
  private readonly car: Marker
  private pin: Marker | null = null
  private readonly plates = new Map<string, { marker: Marker; el: HTMLElement; key: string }>()
  private bubbles: Marker[] = []
  private following = false
  private bearing = 0
  private zoom = 17
  private ready = false

  constructor(el: HTMLElement, opts: { bounds: Area['bounds']; highway: Highway | null; theme: ThemeName; center: LngLat; tap: (p: LngLat, signal: string | null) => void; unfollow: () => void; moved: () => void; shown: () => void }) {
    this.bounds = opts.bounds
    this.theme = opts.theme
    const c = opts.bounds
    this.map = new GlMap({
      container: el, style: buildStyle(opts.theme, opts.bounds, false), center: opts.center, zoom: 15.75, pitch: 50, bearing: -14, minZoom: opts.highway ? 5.6 : 10, maxZoom: 19.6, maxPitch: 66,
      attributionControl: false, fadeDuration: 120, maxBounds: opts.highway ? [[-55, -34.5], [-45, -23.5]] : [[c[0] - 0.12, c[1] - 0.1], [c[2] + 0.12, c[3] + 0.1]],
    })
    this.map.addControl(new AttributionControl({ compact: true, customAttribution: `© colaboradores do OpenStreetMap, EPTC${opts.highway ? ', ANTT, GSHHG' : ''}` }), 'bottom-left')
    if (opts.highway) this.put('mar', { type: 'FeatureCollection', features: opts.highway.sea.map((x) => ({ type: 'Feature', properties: { city: x.city }, geometry: { type: 'Polygon', coordinates: x.rings } })) })
    const car = document.createElement('div')
    car.className = 'car'
    car.innerHTML = '<svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="29" class="car-halo"/><path d="M32 9 50 50 32 41z" class="car-right"/><path d="M32 9 14 50 32 41z" class="car-left"/><path d="M32 9 50 50 32 41 14 50z" class="car-edge"/><circle cx="32" cy="32" r="11" class="car-dot"/></svg>'
    this.car = new Marker({ element: car, rotationAlignment: 'map', pitchAlignment: 'map' })
    this.map.on('style.load', () => {
      this.ready = true
      this.image('seta')
      this.image('escudo')
      this.image('ponto-cidade')
      for (const [k, v] of this.data) this.put(k, v)
    })
    this.map.once('load', opts.shown)
    this.map.setMissingStyleImageResolver((id) => this.image(id))
    const free = (e: { originalEvent?: unknown }) => {
      if (!e.originalEvent) return
      this.following = false
      opts.unfollow()
    }
    this.map.on('dragstart', free)
    this.map.on('rotatestart', free)
    this.map.on('zoomstart', free)
    this.map.on('moveend', opts.moved)
    this.map.on('click', (e) => {
      const r = 20
      const layers = ['placa', 'ponto'].filter((l) => this.map.getLayer(l))
      const hit = this.map.queryRenderedFeatures([[e.point.x - r, e.point.y - r], [e.point.x + r, e.point.y + r]], { layers })
      opts.tap([e.lngLat.lng, e.lngLat.lat], hit[0] ? String(hit[0].properties.id) : null)
    })
    if (navigator.webdriver) (globalThis as { mapa?: GlMap }).mapa = this.map
  }

  private image(key: string) {
    if (this.map.hasImage(key)) return
    const p = drawPlate(key)
    if (p) this.map.addImage(key, p.data, { pixelRatio: p.pixelRatio })
  }
  private put(name: Source, data: object) {
    this.data.set(name, data)
    if (this.ready) this.map.getSource<GeoJSONSource>(name)?.setData(data as never)
  }
  private restyle() {
    this.ready = false
    this.map.setStyle(buildStyle(this.theme, this.bounds, this.flat), { diff: false })
  }
  setTheme(t: ThemeName) {
    if (t === this.theme) return
    this.theme = t
    this.restyle()
  }
  /** Prédios baixos ao dirigir: nada pode tapar a rota. */
  setFlat(flat: boolean) {
    if (flat === this.flat) return
    this.flat = flat
    if (this.map.getLayer('predio')) this.map.setPaintProperty('predio', 'fill-extrusion-height', buildingHeight(flat))
  }

  box(): Box {
    const b = this.map.getBounds()
    return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]
  }
  get close() {
    return this.map.getZoom() >= 15.3
  }

  /** Na escolha da rota, só as sinaleiras dela, com a cor que você deve encontrar ao chegar. */
  setArrivals(list: { sig: Sig; s: string }[]) {
    this.put('sinaleiras', { type: 'FeatureCollection', features: list.map(({ sig, s }) => ({ type: 'Feature', properties: { id: sig.id, s, big: 1, icon: plateKey(s === 'green' || s === 'red' ? s : s === 'unsure' ? 'amber' : 'unknown', '') }, geometry: { type: 'Point', coordinates: [sig.lon, sig.lat] } })) })
  }
  setSignals(list: { sig: Sig; light: Light; selected: boolean }[]) {
    if (this.ready) for (const { light } of list) this.image(plateKey(light.tone, light.text))
    this.put('sinaleiras', {
      type: 'FeatureCollection',
      features: list.filter((x) => !this.plates.has(x.sig.id)).map(({ sig, light }) => ({ type: 'Feature', properties: { id: sig.id, s: light.tone === 'amber' ? 'red' : light.tone, icon: plateKey(light.tone, light.text) }, geometry: { type: 'Point', coordinates: [sig.lon, sig.lat] } })),
    })
  }
  setStrips(list: { coords: LngLat[]; s: string }[]) {
    this.put('aproximacao', lines(list))
  }
  setRoute(coords: LngLat[] | null) {
    this.put('rota', lines(coords && coords.length > 1 ? [{ coords }] : []))
    this.setRest(0, null)
  }
  private edge = 0
  /** Rota comprida: o pedaço de longe só é refeito quando `from` muda. */
  setNear(r: { near: LngLat[]; from: number; far: () => LngLat[] }) {
    this.put('rota', lines(r.near.length > 1 ? [{ coords: r.near }] : []))
    if (r.from !== this.edge) this.setRest(r.from, r.far())
  }
  private setRest(from: number, coords: LngLat[] | null) {
    if (!coords?.length && !this.edge) return
    this.edge = coords?.length ? from : 0
    this.put('resto', lines(coords && coords.length > 1 ? [{ coords }] : []))
  }
  setAlternatives(routes: Route[]) {
    this.put('alt', lines(routes.map((r) => ({ coords: r.coords }))))
  }
  setWaves(list: { coords: LngLat[]; s: string }[]) {
    this.put('onda', lines(list))
  }

  /** Cronômetros das próximas sinaleiras, em pé no ponto exato da rua. */
  setNext(list: NextSignal[]) {
    const keep = new Set(list.map((n) => n.id))
    for (const [id, p] of this.plates) if (!keep.has(id)) {
      p.marker.remove()
      this.plates.delete(id)
    }
    list.forEach((n, i) => {
      let p = this.plates.get(n.id)
      if (!p) {
        const el = document.createElement('div')
        el.className = 'plate'
        el.innerHTML = '<div class="head"><svg viewBox="0 0 52 60" aria-hidden="true"><path class="tail" d="M18 44h16L26 58z"/><path class="rim"/><path class="face"/><path class="time" pathLength="100"/></svg><b></b></div>'
        p = { el, key: '', marker: new Marker({ element: el, anchor: 'bottom' }).setLngLat(n.at).addTo(this.map) }
        this.plates.set(n.id, p)
      }
      const { tone, text, left } = n.light
      p.el.dataset.rank = String(i)
      const key = `${tone}|${text}`
      const [rim, face, time] = [...p.el.querySelectorAll<SVGPathElement>('.rim,.face,.time')] as [SVGPathElement, SVGPathElement, SVGPathElement]
      if (key !== p.key) {
        p.key = key
        for (const q of [rim, face, time]) q.setAttribute('d', shapeOf(tone))
        face.style.fill = COLORS[tone]
        const b = p.el.querySelector('b')!
        if (text || tone === 'unknown') b.textContent = text || '?'
        else b.innerHTML = '<span class="dots"><i></i><i></i><i></i></span>'
        b.className = text.length > 2 ? 'long' : ''
      }
      time.style.strokeDasharray = `${(left * 100).toFixed(1)} 100`
    })
    // Duas sinaleiras coladas: a de trás ganha um poste mais alto.
    const size = [74, 58, 46, 46]
    let front: { x: number; top: number; w: number } | null = null
    list.forEach((n, i) => {
      const at = this.map.project(n.at)
      const w = size[i] ?? 46
      const lift = front && Math.abs(front.x - at.x) < (front.w + w) / 2 ? Math.min(150, Math.max(0, at.y - front.top + 4)) : 0
      this.plates.get(n.id)!.el.style.setProperty('--lift', `${Math.round(lift)}px`)
      front = { x: at.x, top: at.y - lift - w * 1.16, w }
    })
  }

  setBubbles(list: { at: LngLat; html: string; on: boolean; tap: () => void }[]) {
    for (const b of this.bubbles) b.remove()
    this.bubbles = list.map((x) => {
      const el = document.createElement('button')
      el.className = 'bubble'
      el.dataset.on = String(x.on)
      el.textContent = x.html
      el.onclick = (e) => {
        e.stopPropagation()
        x.tap()
      }
      return new Marker({ element: el, anchor: 'bottom' }).setLngLat(x.at).addTo(this.map)
    })
  }

  setPin(at: LngLat | null) {
    this.pin?.remove()
    this.pin = null
    if (!at) return
    const el = document.createElement('div')
    el.className = 'pin'
    el.innerHTML = '<svg viewBox="0 0 40 52" aria-hidden="true"><path d="M20 50C12 38 4 30 4 19a16 16 0 1 1 32 0c0 11-8 19-16 31z"/><circle cx="20" cy="19" r="6.500"/></svg>'
    this.pin = new Marker({ element: el, anchor: 'bottom' }).setLngLat(at).addTo(this.map)
  }

  /** Sem rumo conhecido vira um ponto: seta apontando para o lado errado engana. */
  setCar(at: LngLat, heading: number | null) {
    this.car.setLngLat(at).setRotation(heading ?? 0).addTo(this.map)
    this.car.getElement().dataset.dot = String(heading === null)
  }
  hideCar() {
    this.car.remove()
  }
  /** Círculo de onde o carro pode estar. Só aparece quando a dúvida é grande o bastante para importar. */
  setAccuracy(at: LngLat | null, meters = 0) {
    const ring = at ? Array.from({ length: 49 }, (_, i): LngLat => [at[0] + (Math.cos((i / 24) * Math.PI) * meters) / 96_380, at[1] + (Math.sin((i / 24) * Math.PI) * meters) / 111_320]) : null
    this.put('precisao', { type: 'FeatureCollection', features: ring ? [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } }] : [] })
  }
  setAlerts(list: Alert[], vehicle: Vehicle) {
    this.put('avisos', { type: 'FeatureCollection', features: list.map((a) => {
      const [z, rank] = SHOWN[a.kind]
      const icon = a.toll ? `pedagio|${a.toll.price[vehicle].toFixed(2).replace('.', ',')}` : a.kind === 'radar' || a.kind === 'lombada' ? a.kind : `estrada|${a.kind}`
      return { type: 'Feature', properties: { icon, z, rank }, geometry: { type: 'Point', coordinates: a.at } }
    }) })
  }
  zoomBy(d: number) {
    this.map.easeTo({ zoom: this.map.getZoom() + d, duration: calm() ? 0 : 220 })
  }
  /** Mostra onde o aparelho está. Com dúvida grande, abre até caber o círculo inteiro. */
  here(at: LngLat, meters: number, first: boolean) {
    const bottom = this.wide ? 0 : Math.min(200, this.map.getContainer().clientHeight * 0.3)
    const zoom = meters > 120 ? Math.min(15.6, Math.log2((40_075_016 * Math.cos((at[1] * Math.PI) / 180) * (this.map.getContainer().clientWidth * 0.36)) / (512 * meters * 1.15))) : first ? 16.6 : this.map.getZoom()
    this.map.easeTo({ center: at, zoom, padding: { top: 0, bottom, left: this.wide ? 300 : 0, right: 0 }, duration: calm() ? 0 : first ? 1100 : 950, easing: first ? (t) => 1 - (1 - t) ** 3 : (t) => t, ...(first ? { pitch: meters > 120 ? 0 : 50, bearing: 0 } : {}) })
  }

  follow(on: boolean, heading = 0) {
    this.following = on
    if (on) {
      this.credit()
      this.map.stop()
      this.bearing = this.map.getBearing()
      this.zoom = this.map.getZoom()
      if (Math.abs(angleDiff(this.bearing, heading)) > 150) this.bearing = heading
    }
  }
  /** Câmera por quadro: gira devagar, aproxima antes da curva. */
  camera(at: LngLat, heading: number, speed: number, toTurn: number, dt: number) {
    if (!this.following) return
    // Suave sempre: aqui o movimento é o do carro, e girar de uma vez enjoa mais.
    const k = (rate: number) => 1 - Math.exp(-dt * rate)
    this.bearing += angleDiff(this.bearing, heading) * k(2.4)
    const wish = toTurn < 90 ? 17.75 : speed > 14 ? 16.8 : speed > 10 ? 17.05 : 17.35
    this.zoom += (wish - this.zoom) * k(1.1)
    const pitch = this.map.getPitch()
    const h = this.map.getContainer().clientHeight
    this.map.jumpTo({ center: at, bearing: this.bearing, zoom: this.zoom, pitch: pitch + (60 - pitch) * k(1.6), padding: { top: h * 0.44, bottom: 0, left: this.wide ? 300 : 0, right: 0 } })
  }
  /** Em tela larga o painel fica à esquerda, não embaixo. */
  private get wide() {
    return this.map.getContainer().clientWidth >= 760
  }
  /** O crédito já foi visto na abertura: recolhe para o botão, que continua lá. */
  private credit() {
    this.map.getContainer().querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show')
  }
  fit(coords: LngLat[], bottom: number) {
    this.credit()
    this.map.stop()
    this.map.setPadding({ top: 0, bottom: 0, left: 0, right: 0 })
    const h = this.map.getContainer().clientHeight
    const b = new LngLatBounds(coords[0]!, coords[0]!)
    for (const c of coords) b.extend(c)
    // Inclinado, o enquadramento de uma rota longa erra e esconde o destino.
    const long = b.getNorthEast().distanceTo(b.getSouthWest()) > 3500
    this.map.fitBounds(b, { padding: this.wide ? { top: 90, left: 520, right: 90, bottom: 60 } : { top: Math.min(110, h * 0.14), left: 50, right: 50, bottom: Math.min(bottom + 44, h * 0.72) }, pitch: long ? 0 : 30, bearing: 0, duration: calm() ? 0 : 900 })
  }
  rest(center: LngLat | null) {
    this.following = false
    this.map.easeTo({ ...(center ? { center } : {}), zoom: 15.75, pitch: 50, bearing: -14, padding: { top: 0, bottom: Math.min(200, this.map.getContainer().clientHeight * 0.3), left: 0, right: 0 }, duration: calm() ? 0 : 900 })
  }
  look(at: LngLat, bottom: number) {
    this.map.easeTo({ center: at, zoom: Math.max(this.map.getZoom(), 17), padding: this.wide ? { top: 60, bottom: 0, left: 480, right: 0 } : { top: 60, bottom, left: 0, right: 0 }, duration: calm() ? 0 : 600 })
  }
  /** Mostra um ponto da estrada de cima, com o entorno. */
  spot(at: LngLat, bottom: number) {
    this.map.easeTo({ center: at, zoom: 14.6, pitch: 0, bearing: 0, padding: this.wide ? { top: 60, bottom: 0, left: 480, right: 0 } : { top: 40, bottom, left: 0, right: 0 }, duration: calm() ? 0 : 900 })
  }
  destroy() {
    this.map.remove()
  }
}
