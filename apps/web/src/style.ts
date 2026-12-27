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
  return ['interpolate', ['exponential', 1.7], ['zoom'], 6, far(0.24), 9, far(0.36), 11, far(0.45), 13.4, far(1), 16, real(16, 1.3), 18, real(18, 1.08), 20, real(20, 1)]
}
const px = (z15: number, z18: number): E => ['interpolate', ['exponential', 1.8], ['zoom'], 15, z15, 18, z18, 20, z18 * 3]

export const ROUTE_WIDTH: E = ['interpolate', ['exponential', 1.7], ['zoom'], 7, 4, 12, 5, 15, 8, 17, 17, 19, 46]
const routeCasing: E = ['interpolate', ['exponential', 1.7], ['zoom'], 7, 6.5, 12, 8, 15, 12, 17, 23, 19, 56]
const bandWidth: E = ['interpolate', ['exponential', 1.7], ['zoom'], 12, 2.5, 15, 4.5, 17, 10, 19, 28]

function dynamic(t: Theme): LayerSpecification[] {
  const round = { 'line-cap': 'round', 'line-join': 'round' } as const
  return [
    { id: 'alt-borda', type: 'line', source: 'alt', layout: round, paint: { 'line-color': t.altEdge, 'line-width': routeCasing } },
    { id: 'alt', type: 'line', source: 'alt', layout: round, paint: { 'line-color': t.alt, 'line-width': ROUTE_WIDTH } },
    ...(['resto', 'rota'] as const).map((id): LayerSpecification => ({ id: `${id}-borda`, type: 'line', source: id, layout: round, paint: { 'line-color': t.routeEdge, 'line-width': routeCasing } })),
    ...(['resto', 'rota'] as const).map((id): LayerSpecification => ({ id, type: 'line', source: id, layout: round, paint: { 'line-color': t.route, 'line-width': ROUTE_WIDTH } })),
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

/** Nome da água: lugar, texto e a partir e até que zoom. */
const WATERS: [number, number, string, number, number][] = [
  ...([[-51.2336, -30.0258], [-51.2495, -30.0405], [-51.2585, -30.075], [-51.272, -30.112], [-51.262, -30.155], [-51.238, -30.2]] as const).map(([x, y]) => [x, y, 'Guaíba', 9.5, 24] as [number, number, string, number, number]),
  [-50.95, -30.75, 'Lagoa dos Patos', 7.2, 11], [-49.05, -29.35, 'Oceano Atlântico', 5, 9.5], [-48.2, -28.2, 'Oceano Atlântico', 7, 11], [-48.47, -27.4, 'Oceano Atlântico', 11, 15],
]
/** O que o app cobre fora da cidade, com folga. */
const FAR: [number, number, number, number] = [-51.7, -30.6, -48, -27.1]

export function buildStyle(theme: ThemeName, bounds: [number, number, number, number], flat: boolean): StyleSpecification {
  const t = THEMES[theme]
  const src = (layer: string, source = 'cidade') => ({ source, 'source-layer': layer }) as const
  const round = { 'line-cap': 'round', 'line-join': 'round' } as const
  const by = (id: string, test: E, color: string, casing: string, source: string): LayerSpecification[] => [
    { id: `${id}-borda`, type: 'line', ...src('rua', source), filter: test, layout: round, paint: { 'line-color': casing, 'line-width': roadWidth(2.6) } },
    { id, type: 'line', ...src('rua', source), filter: test, layout: round, paint: { 'line-color': color, 'line-width': roadWidth(0) } },
  ]
  const c = (n: number): E => ['==', ['get', 'c'], n]
  const classes = (pre: string, source: string) => [by(`${pre}servico`, c(1), t.service, t.casing, source), by(`${pre}local`, c(2), t.minor, t.casing, source), by(`${pre}coletora`, c(3), t.mid, t.casing, source), by(`${pre}avenida`, ['>=', ['get', 'c'], 4], t.major, t.majorCasing, source)]
  // As duas malhas têm as mesmas camadas. A da estrada vem por baixo.
  const layered = [...classes('estrada-', 'estrada'), ...classes('', 'cidade')]
  const offset: E = ['interpolate', ['exponential', 2], ['zoom'], 15, ['*', ['get', 'o'], 2 ** 15 / MPP0], 20, ['*', ['get', 'o'], 2 ** 20 / MPP0]]
  const named = (id: string, k: string, minzoom: number, maxzoom: number, color: string, size: E | number, source = 'cidade'): LayerSpecification => ({
    id, type: 'symbol', ...src('nome', source), minzoom, maxzoom, filter: ['==', ['get', 'k'], k],
    layout: { 'text-field': ['get', 'n'], 'text-font': ['Overpass Bold'], 'text-size': size, 'text-max-width': 8, 'text-line-height': 1.1, 'text-padding': 4 },
    paint: { 'text-color': color, 'text-halo-color': t.halo, 'text-halo-width': 2.2 },
  })
  /** Cidade tem um ponto no lugar certo, e o nome procura espaço em volta dele. */
  const beside = (l: LayerSpecification): LayerSpecification => ({ ...l, layout: { ...l.layout, 'text-variable-anchor': ['right', 'left', 'bottom', 'top'], 'text-radial-offset': 0.55, 'text-justify': 'auto', 'icon-image': 'ponto-cidade', 'symbol-sort-key': ['get', 'p'] } }) as LayerSpecification
  const geo = { type: 'geojson' as const, data: empty }
  const streets = (id: string, source: string): LayerSpecification => ({
    id, type: 'symbol', ...src('rua', source), minzoom: 12.6, filter: ['!=', ['get', 'n'], ''],
    layout: { 'symbol-placement': 'line', 'text-field': ['get', 'n'], 'text-font': ['Overpass Medium'], 'text-size': ['interpolate', ['linear'], ['zoom'], 12.6, 10.5, 14.2, 11.5, 17, 15, 19, 19], 'text-max-angle': 32, 'symbol-spacing': 320, 'text-padding': 6, 'symbol-sort-key': ['-', 5, ['get', 'c']] },
    paint: { 'text-color': t.label, 'text-halo-color': t.halo, 'text-halo-width': 2 },
  })
  return {
    version: 8,
    light: { anchor: 'viewport', color: '#ffffff', intensity: theme === 'day' ? 0.22 : 0.3, position: [1.3, 200, 35] },
    glyphs: 'letra://{fontstack}/{range}',
    sources: {
      cidade: { type: 'vector', tiles: ['bloco://cidade/{z}/{x}/{y}'], minzoom: 10, maxzoom: 14, bounds: [bounds[0] - 0.03, bounds[1] - 0.03, bounds[2] + 0.03, bounds[3] + 0.03] },
      estrada: { type: 'vector', tiles: ['bloco://estrada/{z}/{x}/{y}'], minzoom: 6, maxzoom: 14, bounds: FAR },
      lago: { type: 'geojson', data: { type: 'FeatureCollection', features: WATERS.map(([x, y, n, a, b]) => ({ type: 'Feature', properties: { n, a, b }, geometry: { type: 'Point', coordinates: [x, y] } })) } },
      mar: geo, sinaleiras: geo, precisao: geo, avisos: geo, rota: geo, resto: geo, alt: geo, onda: geo, aproximacao: geo,
    } satisfies Record<string, SourceSpecification>,
    layers: [
      { id: 'terra', type: 'background', paint: { 'background-color': t.land } },
      { id: 'mar', type: 'fill', source: 'mar', filter: ['any', ['!', ['get', 'city']], ['<', ['zoom'], 10]], paint: { 'fill-color': t.water } },
      { id: 'verde', type: 'fill', ...src('verde'), paint: { 'fill-color': t.park } },
      { id: 'agua', type: 'fill', ...src('agua'), paint: { 'fill-color': t.water } },
      { id: 'caminho', type: 'line', ...src('caminho'), minzoom: 15, layout: { 'line-cap': 'round' }, paint: { 'line-color': t.square, 'line-width': ['interpolate', ['exponential', 1.8], ['zoom'], 15, ['case', ['==', ['get', 'q'], 1], 2, 0.8], 19, ['case', ['==', ['get', 'q'], 1], 26, 8]] } },
      { id: 'predio-chao', type: 'fill', ...src('predio'), minzoom: 14.2, paint: { 'fill-color': t.building, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 14.2, 0, 14.8, 0.75] } },
      // Todas as bordas primeiro: assim os cruzamentos ficam abertos, sem linha cortando a pista.
      ...layered.map((l) => l[0]!),
      ...layered.map((l) => l[1]!),
      { id: 'divisoria', type: 'line', ...src('faixa'), minzoom: 16.2, paint: { 'line-color': ['case', ['==', ['get', 'mid'], 1], t.majorCasing, t.lane], 'line-width': px(0.4, 1.6), 'line-offset': offset, 'line-dasharray': [6, 7] } },
      ...(['estrada', 'cidade'] as const).map((from): LayerSpecification => ({ id: from === 'cidade' ? 'mao' : 'estrada-mao', type: 'symbol', ...src('rua', from), minzoom: 16.3, filter: ['==', ['get', 'one'], 1], layout: { 'symbol-placement': 'line', 'symbol-spacing': 130, 'icon-image': 'seta', 'icon-size': ['interpolate', ['linear'], ['zoom'], 16.3, 0.4, 19, 1], 'icon-rotation-alignment': 'map', 'icon-pitch-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true, 'icon-padding': 0 } })),
      { id: 'arvore', type: 'circle', ...src('arvore'), minzoom: 15.6, paint: { 'circle-radius': px(1.8, 9), 'circle-color': t.tree, 'circle-pitch-alignment': 'map', 'circle-opacity': 0.92 } },
      { id: 'copa', type: 'circle', ...src('arvore'), minzoom: 16, paint: { 'circle-radius': px(1, 5.4), 'circle-color': t.treeTop, 'circle-pitch-alignment': 'map', 'circle-translate': [-1.5, -1.5] } },
      // Antes da rota: ela aparece inteira mesmo atrás de um prédio.
      { id: 'predio', type: 'fill-extrusion', ...src('predio'), minzoom: 15, paint: { 'fill-extrusion-color': t.building, 'fill-extrusion-height': buildingHeight(flat), 'fill-extrusion-opacity': 0.88, 'fill-extrusion-vertical-gradient': true } },
      { id: 'precisao', type: 'fill', source: 'precisao', paint: { 'fill-color': t.route, 'fill-opacity': 0.13 } },
      { id: 'precisao-borda', type: 'line', source: 'precisao', paint: { 'line-color': t.route, 'line-width': 1.5, 'line-opacity': 0.6 } },
      ...dynamic(t),
      streets('estrada-nome', 'estrada'),
      streets('nome-rua', 'cidade'),
      { id: 'escudo', type: 'symbol', ...src('rua', 'estrada'), minzoom: 7.4, maxzoom: 13.5, filter: ['has', 'r'], layout: { 'symbol-placement': 'line', 'symbol-spacing': 260, 'text-field': ['get', 'r'], 'text-font': ['Overpass Bold'], 'text-size': 11, 'text-rotation-alignment': 'viewport', 'icon-rotation-alignment': 'viewport', 'icon-image': 'escudo', 'icon-text-fit': 'both', 'icon-text-fit-padding': [4, 5, 1, 5], 'text-padding': 30 }, paint: { 'text-color': '#18203a' } },
      { id: 'lago-nome', type: 'symbol', source: 'lago', filter: ['all', ['>=', ['zoom'], ['get', 'a']], ['<', ['zoom'], ['get', 'b']]], layout: { 'text-field': ['get', 'n'], 'text-max-width': 6, 'text-font': ['Overpass Bold'], 'text-size': ['interpolate', ['linear'], ['zoom'], 6, 14, 10, 20], 'text-letter-spacing': 0.06, 'text-padding': 70 }, paint: { 'text-color': theme === 'day' ? '#2f7fa6' : '#6fa9cf' } },
      beside(named('estrada-cidade', 'cidade', 5.6, 12.5, t.label, ['interpolate', ['linear'], ['zoom'], 6, 12, 12, 17], 'estrada')),
      named('estrada-bairro', 'bairro', 12, 15.2, t.label, ['interpolate', ['linear'], ['zoom'], 12, 11.5, 15, 15], 'estrada'),
      named('bairro', 'bairro', 12, 15.2, t.label, ['interpolate', ['linear'], ['zoom'], 12, 11.5, 15, 15]),
      named('lugar', 'lugar', 13.2, 24, t.place, ['interpolate', ['linear'], ['zoom'], 13.2, 11.5, 17, 15.5]),
      { id: 'aviso', type: 'symbol', source: 'avisos', minzoom: 8.2, filter: ['all', ['>', ['get', 'z'], 0], ['>=', ['zoom'], ['get', 'z']]], layout: { 'icon-image': ['get', 'icon'], 'icon-size': ['interpolate', ['linear'], ['zoom'], 8.2, 0.55, 13.2, 0.62, 16, 0.85, 18, 1], 'icon-allow-overlap': ['step', ['zoom'], false, 13.2, true], 'icon-ignore-placement': ['step', ['zoom'], false, 13.2, true], 'symbol-sort-key': ['get', 'rank'], 'icon-padding': 0 } },
      { id: 'pedagio', type: 'symbol', source: 'avisos', filter: ['==', ['get', 'z'], 0], layout: { 'icon-image': ['get', 'icon'], 'icon-anchor': 'bottom', 'icon-size': ['interpolate', ['linear'], ['zoom'], 6, 0.62, 9, 0.85, 14, 1.15], 'icon-allow-overlap': true, 'symbol-z-order': 'viewport-y', 'icon-padding': 0 } },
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
