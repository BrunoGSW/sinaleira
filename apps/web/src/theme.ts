export type ThemeName = 'day' | 'night'

export interface Theme {
  land: string; block: string; water: string; park: string; square: string; tree: string; treeTop: string
  building: string; service: string; minor: string; mid: string; major: string; casing: string; majorCasing: string; lane: string; arrow: string; zebra: string
  label: string; halo: string; place: string; route: string; routeEdge: string; alt: string; altEdge: string
}

/** Verde e vermelho só aparecem em sinaleira. A rota é da cor do jacarandá. */
export const THEMES: Record<ThemeName, Theme> = {
  day: {
    land: '#e6eaf0', block: '#eef1f5', water: '#8ecbe8', park: '#b9dfa9', square: '#f3ede1', tree: '#8fc57d', treeTop: '#a9d698',
    building: '#d3dae4', service: '#f7f9fb', minor: '#ffffff', mid: '#ffffff', major: '#ffe7a3', casing: '#c3cddb', majorCasing: '#e2bd5c', lane: '#d5dce6', arrow: '#9aa7b9', zebra: '#ffffff',
    label: '#3d4a61', halo: '#ffffff', place: '#5b37b7', route: '#6a35e8', routeEdge: '#3f1a9e', alt: '#a99bd6', altEdge: '#7d6db4',
  },
  night: {
    land: '#1c2340', block: '#202942', water: '#114a78', park: '#1f4f42', square: '#303a5e', tree: '#2f6e55', treeTop: '#3d8568',
    building: '#343f69', service: '#465276', minor: '#5b688f', mid: '#6b79a3', major: '#b0935a', casing: '#12172a', majorCasing: '#12172a', lane: '#8793b8', arrow: '#8f9cbb', zebra: '#aab4ca',
    label: '#eef2fb', halo: '#1c2340', place: '#d9c8ff', route: '#a47bff', routeEdge: '#4d25b8', alt: '#6c62a0', altEdge: '#3d366b',
  },
}

export const SIGNAL = { green: '#12a865', red: '#e5323b', unknown: '#7b8798' } as const

/** Azul das placas de serviço da rodovia. Só o que é da estrada usa esta cor. */
export const SIGN = '#0f57b8'
