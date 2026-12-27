import type { ExpressionSpecification, LayerSpecification, SourceSpecification, StyleSpecification } from 'maplibre-gl'
import { SIGNAL, THEMES, type Theme, type ThemeName } from './theme.ts'

type E = ExpressionSpecification
const LANE = 3.3
/** Metros por pixel no zoom 0, na latitude de Porto Alegre. */
const MPP0 = 67_765
const empty = { type: 'FeatureCollection' as const, features: [] }

/** Largura real da pista de perto; de longe, engrossa para continuar legível. */
function roadWidth(extra: number, scale = 1): E {
  const real = (z: number, k: number): E => ['+', ['*', ['get', 'w'], (k * scale * 2 ** z) / MPP0], extra]
  const far = (k: number): E => ['+', ['*', ['match', ['get', 'c'], 5, 5.4, 4, 5, 3, 3.4, 2, 2.1, 0.9], k * scale], extra * 0.7]
  return ['interpolate', ['exponential', 1.7], ['zoom'], 11, far(0.45), 13.4, far(1), 16, real(16, 1.3), 18, real(18, 1.08), 20, real(20, 1)]
}
const px = (z15: number, z18: number): E => ['interpolate', ['exponential', 1.8], ['zoom'], 15, z15, 18, z18, 20, z18 * 3]

export const ROUTE_WIDTH: E = ['interpolate', ['exponential', 1.7], ['zoom'], 12, 5, 15, 8, 17, 17, 19, 46]
const routeCasing: E = ['interpolate', ['exponential', 1.7], ['zoom'], 12, 8, 15, 12, 17, 23, 19, 56]
const bandWidth: E = ['interpolate', ['exponential', 1.7], ['zoom'], 12, 2.5, 15, 4.5, 17, 10, 19, 28]

function dynamic(t: Theme): LayerSpecification[] {
  const round = { 'line-cap': 'round', 'line-join': 'round' } as const
  return [
    { id: 'alt-borda', type: 'line', source: 'alt', layout: round, paint: { 'line-color': t.altEdge, 'line-width': routeCasing } },
    { id: 'alt', type: 'line', source: 'alt', layout: round, paint: { 'line-color': t.alt, 'line-width': ROUTE_WIDTH } },
    { id: 'rota-borda', type: 'line', source: 'rota', layout: round, paint: { 'line-color': t.routeEdge, 'line-width': routeCasing } },
    { id: 'rota', type: 'line', source: 'rota', layout: round, paint: { 'line-color': t.route, 'line-width': ROUTE_WIDTH } },
    { id: 'onda', type: 'line', source: 'onda', layout: { 'line-cap': 'butt', 'line-join': 'round' }, paint: { 'line-color': ['match', ['get', 's'], 'green', '#3df59a', '#ff5a5f'], 'line-width': bandWidth } },
    { id: 'aproximacao', type: 'line', source: 'aproximacao', minzoom: 15.6, layout: { 'line-cap': 'round' }, paint: { 'line-color': ['match', ['get', 's'], 'green', SIGNAL.green, SIGNAL.red], 'line-width': px(2.4, 11), 'line-opacity': ['interpolate', ['linear'], ['zoom'], 15.6, 0, 16.1, 0.9] } },
  ]
}

function pins(): LayerSpecification[] {
  const color: E = ['match', ['get', 's'], 'green', SIGNAL.green, 'red', SIGNAL.red, 'unsure', '#f2a100', SIGNAL.unknown]
  const big = (n: number): E => ['+', n, ['case', ['has', 'big'], 1.8, 0]]
  return [
    { id: 'ponto', type: 'circle', source: 'sinaleiras', maxzoom: 15.4, paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 10.5, big(1.7), 12, big(2.4), 14, big(4.6), 15.4, 7], 'circle-color': color, 'circle-stroke-color': '#ffffff', 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 11, 0.6, 15, 2], 'circle-pitch-alignment': 'map' } },
    { id: 'placa', type: 'symbol', source: 'sinaleiras', minzoom: 15.4, layout: { 'icon-image': ['get', 'icon'], 'icon-anchor': 'bottom', 'icon-size': ['interpolate', ['linear'], ['zoom'], 15.4, 0.52, 17, 0.78, 18.5, 1], 'icon-allow-overlap': true, 'icon-ignore-placement': true, 'symbol-z-order': 'viewport-y', 'icon-padding': 0 } },
  ]
}

const LAKE: [number, number][] = [[-51.2336, -30.0258], [-51.2495, -30.0405], [-51.2585, -30.075], [-51.272, -30.112], [-51.262, -30.155], [-51.238, -30.2]]

export function buildStyle(theme: ThemeName, bounds: [number, number, number, number], flat: boolean): StyleSpecification {
  const t = THEMES[theme]
  const src = (layer: string) => ({ source: 'cidade', 'source-layer': layer }) as const
  const round = { 'line-cap': 'round', 'line-join': 'round' } as const
  const by = (id: string, test: E, color: string, casing: string): LayerSpecification[] => [
    { id: `${id}-borda`, type: 'line', ...src('rua'), filter: test, layout: round, paint: { 'line-color': casing, 'line-width': roadWidth(2.6) } },
    { id, type: 'line', ...src('rua'), filter: test, layout: round, paint: { 'line-color': color, 'line-width': roadWidth(0) } },
  ]
  const c = (n: number): E => ['==', ['get', 'c'], n]
  const layered = [by('servico', c(1), t.service, t.casing), by('local', c(2), t.minor, t.casing), by('coletora', c(3), t.mid, t.casing), by('avenida', ['>=', ['get', 'c'], 4], t.major, t.majorCasing)]
  const offset: E = ['interpolate', ['exponential', 2], ['zoom'], 15, ['*', ['get', 'o'], 2 ** 15 / MPP0], 20, ['*', ['get', 'o'], 2 ** 20 / MPP0]]
  const named = (id: string, k: string, minzoom: number, maxzoom: number, color: string, size: E | number): LayerSpecification => ({
    id, type: 'symbol', ...src('nome'), minzoom, maxzoom, filter: ['==', ['get', 'k'], k],
    layout: { 'text-field': ['get', 'n'], 'text-font': ['Overpass Bold'], 'text-size': size, 'text-max-width': 8, 'text-line-height': 1.1, 'text-padding': 4 },
    paint: { 'text-color': color, 'text-halo-color': t.halo, 'text-halo-width': 2.2 },
  })
  const geo = { type: 'geojson' as const, data: empty }
  return {
    version: 8,
    light: { anchor: 'viewport', color: '#ffffff', intensity: theme === 'day' ? 0.22 : 0.3, position: [1.3, 200, 35] },
    glyphs: 'letra://{fontstack}/{range}',
    sources: {
      cidade: { type: 'vector', tiles: ['bloco://{z}/{x}/{y}'], minzoom: 10, maxzoom: 14, bounds: [bounds[0] - 0.03, bounds[1] - 0.03, bounds[2] + 0.03, bounds[3] + 0.03] },
      lago: { type: 'geojson', data: { type: 'FeatureCollection', features: LAKE.map((coordinates) => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates } })) } },
      sinaleiras: geo, precisao: geo, avisos: geo, rota: geo, alt: geo, onda: geo, aproximacao: geo,
    } satisfies Record<string, SourceSpecification>,
    layers: [
      { id: 'terra', type: 'background', paint: { 'background-color': t.land } },
      { id: 'verde', type: 'fill', ...src('verde'), paint: { 'fill-color': t.park } },
      { id: 'agua', type: 'fill', ...src('agua'), paint: { 'fill-color': t.water } },
      { id: 'caminho', type: 'line', ...src('caminho'), minzoom: 15, layout: { 'line-cap': 'round' }, paint: { 'line-color': t.square, 'line-width': ['interpolate', ['exponential', 1.8], ['zoom'], 15, ['case', ['==', ['get', 'q'], 1], 2, 0.8], 19, ['case', ['==', ['get', 'q'], 1], 26, 8]] } },
      { id: 'predio-chao', type: 'fill', ...src('predio'), minzoom: 14.2, paint: { 'fill-color': t.building, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 14.2, 0, 14.8, 0.75] } },
      // Todas as bordas primeiro: assim os cruzamentos ficam abertos, sem linha cortando a pista.
      ...layered.map((l) => l[0]!),
      ...layered.map((l) => l[1]!),
      { id: 'divisoria', type: 'line', ...src('faixa'), minzoom: 16.2, paint: { 'line-color': ['case', ['==', ['get', 'mid'], 1], t.majorCasing, t.lane], 'line-width': px(0.4, 1.6), 'line-offset': offset, 'line-dasharray': [6, 7] } },
      { id: 'mao', type: 'symbol', ...src('rua'), minzoom: 16.3, filter: ['==', ['get', 'one'], 1], layout: { 'symbol-placement': 'line', 'symbol-spacing': 130, 'icon-image': 'seta', 'icon-size': ['interpolate', ['linear'], ['zoom'], 16.3, 0.4, 19, 1], 'icon-rotation-alignment': 'map', 'icon-pitch-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true, 'icon-padding': 0 } },
      { id: 'arvore', type: 'circle', ...src('arvore'), minzoom: 15.6, paint: { 'circle-radius': px(1.8, 9), 'circle-color': t.tree, 'circle-pitch-alignment': 'map', 'circle-opacity': 0.92 } },
      { id: 'copa', type: 'circle', ...src('arvore'), minzoom: 16, paint: { 'circle-radius': px(1, 5.4), 'circle-color': t.treeTop, 'circle-pitch-alignment': 'map', 'circle-translate': [-1.5, -1.5] } },
      // Antes da rota: ela aparece inteira mesmo atrás de um prédio.
      { id: 'predio', type: 'fill-extrusion', ...src('predio'), minzoom: 15, paint: { 'fill-extrusion-color': t.building, 'fill-extrusion-height': buildingHeight(flat), 'fill-extrusion-opacity': 0.88, 'fill-extrusion-vertical-gradient': true } },
      { id: 'precisao', type: 'fill', source: 'precisao', paint: { 'fill-color': t.route, 'fill-opacity': 0.13 } },
      { id: 'precisao-borda', type: 'line', source: 'precisao', paint: { 'line-color': t.route, 'line-width': 1.5, 'line-opacity': 0.6 } },
      ...dynamic(t),
      {
        id: 'nome-rua', type: 'symbol', ...src('rua'), minzoom: 12.6, filter: ['!=', ['get', 'n'], ''],
        layout: { 'symbol-placement': 'line', 'text-field': ['get', 'n'], 'text-font': ['Overpass Medium'], 'text-size': ['interpolate', ['linear'], ['zoom'], 12.6, 10.5, 14.2, 11.5, 17, 15, 19, 19], 'text-max-angle': 32, 'symbol-spacing': 320, 'text-padding': 6, 'symbol-sort-key': ['-', 5, ['get', 'c']] },
        paint: { 'text-color': t.label, 'text-halo-color': t.halo, 'text-halo-width': 2 },
      },
      { id: 'lago-nome', type: 'symbol', source: 'lago', layout: { 'text-field': 'Guaíba', 'text-font': ['Overpass Bold'], 'text-size': 20, 'text-letter-spacing': 0.06, 'text-padding': 70 }, paint: { 'text-color': theme === 'day' ? '#2f7fa6' : '#6fa9cf' } },
      named('bairro', 'bairro', 12, 15.2, t.label, ['interpolate', ['linear'], ['zoom'], 12, 11.5, 15, 15]),
      named('lugar', 'lugar', 13.2, 24, t.place, ['interpolate', ['linear'], ['zoom'], 13.2, 11.5, 17, 15.5]),
      { id: 'aviso', type: 'symbol', source: 'avisos', minzoom: 13.2, filter: ['any', ['==', ['get', 'k'], 'radar'], ['>=', ['zoom'], 16]], layout: { 'icon-image': ['get', 'icon'], 'icon-size': ['interpolate', ['linear'], ['zoom'], 13.2, 0.5, 16, 0.8, 18, 1], 'icon-allow-overlap': true, 'icon-ignore-placement': true, 'icon-padding': 0 } },
      ...pins(),
    ],
  }
}

export const buildingHeight = (flat: boolean): E => ['interpolate', ['linear'], ['zoom'], 15, 0, 15.8, ['min', ['*', ['get', 'h'], flat ? 0.16 : 0.5], flat ? 4.5 : 22]]

/** Avenida vira Av., Rua vira R.: cabe na rua e é como está na placa. */
export function short(name: string): string {
  return name.replace(/^Avenida /, 'Av. ').replace(/^Rua /, 'R. ').replace(/^Praça /, 'Pç. ').replace(/^Travessa /, 'Tv. ').replace(/^Viaduto /, 'Vd. ')
    .replace(/\bPresidente\b/, 'Pres.').replace(/\bGeneral\b/, 'Gen.').replace(/\bMarechal\b/, 'Mal.').replace(/\bCoronel\b/, 'Cel.').replace(/\bDoutor\b/, 'Dr.').replace(/\bSenador\b/, 'Sen.').replace(/\bDesembargador\b/, 'Des.').replace(/\bCapitão\b/, 'Cap.')
}
