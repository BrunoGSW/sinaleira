import type { DetectedObservation, LngLat, PlanModel, Route, RouteSignal } from '@sinaleira/engine'
import type { Area } from './area.ts'

export interface Sig { id: string; lat: number; lon: number; exact?: boolean }
export interface Approach { heading: number; strip: LngLat[] }
export interface Known { model: PlanModel | null; note: string }

/** De onde vêm hora, sinaleiras e previsões. O app é o mesmo na rua e na simulação. */
export interface World {
  kind: 'sim' | 'live'
  /** As passagens medidas saem do aparelho? Então precisa de consentimento. */
  shares: boolean
  record?(o: DetectedObservation): void
  area: Area
  now(): number
  signals(): Sig[]
  nameOf(id: string): string
  /** Sentidos que chegam neste cruzamento, o principal primeiro. */
  approaches(id: string): Approach[]
  known(id: string, heading: number): Known
  onChange(fn: () => void): () => void
}

export const modelFor = (w: World) => (s: RouteSignal): PlanModel | null => w.known(s.id, s.heading).model
export type { Route }
