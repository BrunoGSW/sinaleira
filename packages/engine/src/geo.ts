import type { SignalPoint } from './types.ts'

const R = 6_371_008.8
const rad = Math.PI / 180

/** Vetor em metros (leste, norte) de `a` até `b`. Válido para distâncias de bairro. */
export function offsetMeters(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const x = (b.lon - a.lon) * rad * R * Math.cos(((a.lat + b.lat) / 2) * rad)
  const y = (b.lat - a.lat) * rad * R
  return { x, y }
}

export function distance(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const { x, y } = offsetMeters(a, b)
  return Math.hypot(x, y)
}

export function bearing(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const { x, y } = offsetMeters(a, b)
  return ((Math.atan2(x, y) / rad) + 360) % 360
}

/** Diferença com sinal entre dois rumos, de -180 a 180. */
export function angleDiff(from: number, to: number): number {
  return ((to - from + 540) % 360) - 180
}

export function sectorOf(heading: number): number {
  return Math.round((((heading % 360) + 360) % 360) / 45) % 8
}

/** Ponto a `meters` de `from` no rumo dado. */
export function project(from: { lat: number; lon: number }, heading: number, meters: number) {
  const lat = from.lat + (Math.cos(heading * rad) * meters) / R / rad
  const lon = from.lon + (Math.sin(heading * rad) * meters) / (R * Math.cos(from.lat * rad)) / rad
  return { lat, lon }
}

/**
 * Junta focos do mesmo cruzamento. O OpenStreetMap marca um nó por aproximação,
 * então um cruzamento pode aparecer 2 a 8 vezes.
 */
export function clusterSignals<T extends SignalPoint>(points: T[], radius = 35): { lat: number; lon: number; members: T[] }[] {
  const sorted = [...points].sort((a, b) => (a.id < b.id ? -1 : 1))
  const cell = radius / 111_000
  const grid = new Map<string, number[]>()
  const key = (la: number, lo: number) => `${Math.floor(la / cell)}:${Math.floor(lo / cell)}`
  sorted.forEach((p, i) => {
    const k = key(p.lat, p.lon)
    grid.set(k, [...(grid.get(k) ?? []), i])
  })
  const seen = new Set<number>()
  const out: { lat: number; lon: number; members: T[] }[] = []
  for (let i = 0; i < sorted.length; i++) {
    if (seen.has(i)) continue
    seen.add(i)
    const members = [sorted[i]!]
    // Raio medido a partir do primeiro ponto: evita que uma avenida inteira vire um grupo só.
    const seed = sorted[i]!
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -2; dx <= 2; dx++)
        for (const j of grid.get(key(seed.lat + dy * cell, seed.lon + dx * cell)) ?? []) {
          if (seen.has(j) || distance(seed, sorted[j]!) > radius) continue
          seen.add(j)
          members.push(sorted[j]!)
        }
    out.push({
      lat: members.reduce((s, m) => s + m.lat, 0) / members.length,
      lon: members.reduce((s, m) => s + m.lon, 0) / members.length,
      members,
    })
  }
  return out
}
