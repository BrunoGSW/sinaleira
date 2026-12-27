import { Tracker, bearing, distance, type Fix, type Graph, type Located } from '@sinaleira/engine'
import { toServer } from './clock.ts'

/** `blocked`: a página não pode pedir localização (sem https, ou dentro de outra página). */
export type GpsState = 'off' | 'asking' | 'searching' | 'on' | 'denied' | 'blocked' | 'missing'

/** Completa velocidade e rumo quando o aparelho não informa. */
export function toFix(p: Pick<GeolocationPosition, 'coords' | 'timestamp'>, prev: Fix | null, arrived = Date.now()): Fix {
  const c = p.coords
  // Alguns aparelhos mandam hora errada na leitura: aí vale a hora em que ela chegou.
  const time = Math.abs(p.timestamp - arrived) < 10_000 ? p.timestamp : arrived
  const fix: Fix = { t: toServer(time), lat: c.latitude, lon: c.longitude, speed: c.speed ?? NaN, heading: Number.isFinite(c.heading) ? c.heading : null, accuracy: Math.max(3, c.accuracy) }
  if (prev && fix.t > prev.t) {
    const d = distance(prev, fix)
    const sure = d > Math.max(4, (fix.accuracy + prev.accuracy) * 0.4)
    if (!Number.isFinite(fix.speed)) fix.speed = sure ? Math.min(45, d / (fix.t - prev.t)) : 0
    if (fix.heading === null) fix.heading = sure ? bearing(prev, fix) : prev.heading
  }
  if (!Number.isFinite(fix.speed)) fix.speed = 0
  return fix
}

type Compass = DeviceOrientationEvent & { webkitCompassHeading?: number }

/** Localização ao vivo: pede permissão, filtra, encaixa na rua e avisa quem escuta. */
export class Gps {
  state: GpsState = 'off'
  last: Fix | null = null
  readonly tracker: Tracker
  /** Rumo da bússola, para a seta certa com o carro parado. */
  compass: number | null = null
  private id: number | null = null
  private lock: WakeLockSentinel | null = null
  private wantLock = false
  private readonly listeners = new Set<(f: Fix | null) => void>()

  constructor(g: Graph) {
    this.tracker = new Tracker(g)
    document.addEventListener('visibilitychange', () => this.keepAwake(this.wantLock))
  }

  on(fn: (f: Fix | null) => void) {
    this.listeners.add(fn)
    return () => void this.listeners.delete(fn)
  }
  private tell(f: Fix | null) {
    for (const l of this.listeners) l(f)
  }
  private set(s: GpsState) {
    this.state = s
    this.tell(null)
  }

  /** O navegador já autorizou antes? Então dá para começar sem perguntar. */
  async allowed(): Promise<boolean> {
    try {
      return (await navigator.permissions.query({ name: 'geolocation' })).state === 'granted'
    } catch {
      return false
    }
  }

  start() {
    if (this.id !== null) return
    const policy = (document as { featurePolicy?: { allowsFeature(f: string): boolean } }).featurePolicy
    if (!window.isSecureContext || !navigator.geolocation || policy?.allowsFeature('geolocation') === false) return this.set('blocked')
    this.set(this.last ? 'searching' : 'asking')
    this.id = navigator.geolocation.watchPosition(
      (p) => {
        const f = toFix(p, this.last)
        if (this.last && f.t <= this.last.t) return
        if (!this.tracker.push(f)) return
        this.last = f
        this.state = 'on'
        this.tell(f)
      },
      (e) => {
        if (e.code === e.PERMISSION_DENIED) {
          this.stop()
          this.set('denied')
        } else if (e.code === e.POSITION_UNAVAILABLE && !this.last) this.set('missing')
        else if (!this.last) this.set('searching')
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20_000 },
    )
    const turn = (e: Compass) => {
      const h = e.webkitCompassHeading ?? (e.absolute && e.alpha !== null ? 360 - e.alpha : null)
      if (h !== null && Number.isFinite(h)) this.compass = (h + (screen.orientation?.angle ?? 0)) % 360
    }
    const ask = (DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> } | undefined)?.requestPermission
    if (ask) ask.call(DeviceOrientationEvent).then((r) => r === 'granted' && addEventListener('deviceorientation', turn as EventListener), () => {})
    else addEventListener('deviceorientationabsolute', turn as EventListener)
  }
  stop() {
    if (this.id !== null) navigator.geolocation.clearWatch(this.id)
    this.id = null
  }

  /** Tela acesa durante a viagem. */
  keepAwake(on: boolean) {
    this.wantLock = on
    if (!on) {
      void this.lock?.release().catch(() => {})
      this.lock = null
    } else if (document.visibilityState === 'visible') navigator.wakeLock?.request('screen').then((l) => (this.lock = l), () => {})
  }

  at(t: number): Located | null {
    return this.tracker.at(t)
  }
}
