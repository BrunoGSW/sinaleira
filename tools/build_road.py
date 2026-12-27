#!/usr/bin/env python3
"""Monta a estrada de Porto Alegre a Jurerê Internacional: malha para rotas, desenho do mapa e o que há no caminho.

python3 tools/build_road.py --malha tiles/ --lugares places-rs.sqlite places-sc.sqlite --radares antt.csv --litoral basemap_data/

Precisa de: pip install pyvalhalla shapely numpy; apt install tippecanoe.
  malha    pacotes do Valhalla de RS e SC mais a base (github.com/murkiriel/andorinha), extraídos juntos
  lugares  places-br-rs e places-br-sc (github.com/mrocha-montes/valhalla-tiles-brasil)
  radares  "Dados dos Radares" da ANTT, em CSV
  litoral  pasta com gshhs_f.dat (pip download basemap-data-hires)
Os preços dos pedágios ficam em data/pedagios.json, com data e fonte.
"""
import argparse, base64, collections, csv, hashlib, json, math, re, shutil, sqlite3, subprocess, unicodedata
from multiprocessing import Pool
from pathlib import Path

import numpy as np
import valhalla
from shapely import STRtree, make_valid, points, prepare
from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import unary_union

p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
p.add_argument('--malha', required=True)
p.add_argument('--lugares', nargs='+', required=True)
p.add_argument('--radares', required=True)
p.add_argument('--litoral', required=True)
p.add_argument('--pedagios', default='data/pedagios.json')
p.add_argument('--destinos', default='data/destinos-estrada.json')
p.add_argument('--cidade', default='apps/web/public/cidade/mapa.json')
p.add_argument('--work', default='.data/estrada')
p.add_argument('--out', default='apps/web/public/estrada')
a = p.parse_args()

work, out = Path(a.work), Path(a.out)
work.mkdir(parents=True, exist_ok=True)
GOAL = (-48.4985, -27.4395)
ISLAND = (-48.61, -27.85, -48.36, -27.37)
NORTH = (-48.575, -27.485, -48.36, -27.37)  # aqui entram todas as ruas, não só as principais
MAINLAND = (-48.72, -27.72, -48.58, -27.44)
METRO = (-51.36, -30.28, -50.9, -29.86)
KX, KY = math.cos(math.radians(28.7)) * 111320, 111320
flat = lambda c: (c[0] * KX, c[1] * KY)
CLASS = {'motorway': 5, 'trunk': 5, 'primary': 4, 'secondary': 4, 'tertiary': 3, 'residential': 2, 'unclassified': 2, 'service_other': 1}
SKIP = {'driveway', 'parking_aisle', 'track', 'ferry', 'footway', 'cycleway', 'path', 'emergency_access', 'drive_through', 'alley'}


def actor():
    c = valhalla.get_config(tile_extract='', tile_dir=a.malha)
    c['loki']['use_connectivity'] = False
    c['mjolnir']['logging'] = {'type': ''}
    c['service_limits']['max_radius'] = 2000
    return valhalla.Actor(c)


def decode(s):
    out, la, lo, i = [], 0, 0, 0
    while i < len(s):
        r = []
        for _ in 0, 1:
            b = k = 0
            while True:
                c = ord(s[i]) - 63
                i += 1
                b |= (c & 31) << k
                k += 5
                if c < 32:
                    break
            r.append(~(b >> 1) if b & 1 else b >> 1)
        la, lo = la + r[0], lo + r[1]
        out.append((lo / 1e6, la / 1e6))
    return out


def plain(s):
    return ''.join(c for c in unicodedata.normalize('NFD', s.lower().strip()) if unicodedata.category(c) != 'Mn')


A = None


def around(spots):
    """Todos os trechos perto de cada ponto, com o que se sabe deles."""
    global A
    A = A or actor()
    edges, lights, states = {}, {}, {}
    for lon, lat, radius in spots:
        try:
            r = A.locate({'locations': [{'lat': lat, 'lon': lon, 'radius': radius}], 'costing': 'auto', 'verbose': True})[0]
        except valhalla.ValhallaError:
            continue
        for e in r['edges'] or []:
            d, i, c = e['edge'], e['edge_info'], e['edge']['classification']
            if d['access']['car'] and c['use'] not in SKIP and c['classification'] in CLASS:
                edges[e['edge_id']['value']] = (i['way_id'], tuple(i['names']), i['shape'], i.get('speed_limit') or 0, d['speeds']['default'], d['forward'], CLASS[c['classification']],
                                                c['link'] or c['use'] in ('ramp', 'turn_channel'), d['lane_count'], d['tunnel'], d['bridge'], d['geo_attributes']['length'], d['round_about'], d['destination_only'])
        for n in r['nodes'] or []:
            states[(n['lon'], n['lat'])] = n['administrative'].get('iso_3166-2')
            if n['traffic_signal']:
                lights[n['node_id']['value']] = (n['lon'], n['lat'])
    return edges, lights, states


def grid(b, step):
    dx, dy = step / KX, step / KY
    return [(x, y, step * 0.75) for x in np.arange(b[0], b[2], dx) for y in np.arange(b[1], b[3], dy)]


def route(o, d):
    r = actor().route({'locations': [{'lon': o[0], 'lat': o[1]}, {'lon': d[0], 'lat': d[1]}], 'costing': 'auto', 'directions_options': {'language': 'pt-BR'}})
    leg = r['trip']['legs'][0]
    return decode(leg['shape']), leg['maneuvers'], r['trip']['summary']


# Onde a malha da cidade acaba na Freeway: é ali que as duas se emendam.
town = json.load(open(a.cidade))
tx, ty = town['origin']
seams = {}
use, ends = collections.Counter(), []
for r in town['roads']:
    x, y, c = tx, ty, []
    for i in range(5, len(r), 2):
        x, y = x + r[i], y + r[i + 1]
        c.append((x / 1e6, y / 1e6))
    use.update(set(c))
    if town['names'][r[1]] == 'Freeway':
        ends.append(c)
for c in ends:
    if use[c[-1]] == 1 and c[-1][0] > -51.1:
        seams['ida'] = c[-1]
    if use[c[0]] == 1 and c[0][0] > -51.1:
        seams['volta'] = c[0]
assert len(seams) == 2, f'não achei as duas pontas da Freeway: {seams}'

go, go_steps, go_sum = route((seams['ida'][0] + 0.0006, seams['ida'][1]), GOAL)
back, back_steps, back_sum = route(GOAL, (seams['volta'][0] + 0.0006, seams['volta'][1]))
spots = []
for line in (go, back):
    left = 0
    for p0, p1 in zip(line, line[1:]):
        d = math.dist(flat(p0), flat(p1))
        for i in range(n := max(1, int(d / 90))):
            left -= d / n
            if left <= 0:
                spots.append((p0[0] + (p1[0] - p0[0]) * i / n, p0[1] + (p1[1] - p0[1]) * i / n, 330))
                left = 230
near_road = len(spots)
spots += grid(ISLAND, 420) + grid(MAINLAND, 420) + grid(METRO, 700)
edges, lights, states = {}, {}, {}
if __name__ == '__main__':
    with Pool() as pool:
        for e, n, st in pool.imap_unordered(around, [spots[i:i + 40] for i in range(0, len(spots), 40)]):
            edges.update(e)
            lights.update(n)
            states.update(st)

# ---------------------------------------------------------------- vias
NICK = ('Freeway', 'Via Expressa', 'Contorno Viário de Florianópolis')


def title(names):
    """Na placa vem o número da rodovia; nome de batismo só quando é o que se usa."""
    ref = next((n for n in names if re.match(r'(BR|SC|ERS|RS|RSC)-\d', n)), None)
    tunnel = next((n for n in names if n.startswith('Túnel')), None)
    nick = next((n for n in names if n in NICK), None)
    if tunnel or not ref:
        return tunnel or (names[0] if names else '')
    return f'{ref} {nick.replace(" de Florianópolis", "")}' if nick else ref


pairs = {}
for way, names, code, limit, default, forward, cls, link, lanes, tunnel, bridge, length, ring, dest in edges.values():
    pairs.setdefault((way, code), {'names': names, 'limit': limit, 'default': default, 'cls': 3 if link and cls > 2 else cls, 'link': link, 'lanes': lanes, 'tunnel': tunnel, 'bridge': bridge, 'dirs': set(), 'length': length})['dirs'].add(forward)

corridor = LineString([flat(c) for c in go]).union(LineString([flat(c) for c in back]))
prepare(corridor)
inside = lambda b, c: b[0] < c[0] < b[2] and b[1] < c[1] < b[3]
seam_x = max(seams['ida'][0], seams['volta'][0])
DEFAULT = {5: 80, 4: 60, 3: 40, 2: 30, 1: 20}
roads, draw = [], []
for (way, code), e in pairs.items():
    xy = decode(code)
    if e['dirs'] == {False}:
        xy.reverse()
    one = len(e['dirs']) == 1
    e.update(xy=xy, one=one, name=title(e['names']), speed=e['limit'] or min(DEFAULT[e['cls']], e['default'] or 99))
    draw.append(e)
    mid = xy[len(xy) // 2]
    if mid[0] < seam_x or e['cls'] < 2 or inside(METRO, mid) and corridor.distance(Point(flat(mid))) > 400:
        continue
    if e['cls'] == 2 and not inside(NORTH, mid) and not (mid[1] < -27.75 and corridor.distance(Point(flat(mid))) < 330):
        continue
    roads.append(e)

# Emenda: a Freeway daqui começa e termina no ponto exato em que a da cidade para.
for way, seam in seams.items():
    best = None
    for e in draw:
        if e['cls'] < 5 or not e['one'] or 'Freeway' not in e['name'] or abs(e['xy'][0][0] - seam[0]) > 0.03:
            continue
        east = e['xy'][-1][0] > e['xy'][0][0]
        if east != (way == 'ida'):
            continue
        g = LineString([flat(c) for c in e['xy']])
        d = g.distance(Point(flat(seam)))
        if best is None or d < best[0]:
            best = (d, e, g.project(Point(flat(seam))), g)
    d, e, s, g = best
    assert d < 25, f'emenda longe demais: {way} {d:.0f} m'
    rest = [c for c in e['xy'] if (g.project(Point(flat(c))) > s + 3) == (way == 'ida')]
    cut = {**e, 'xy': [seam, *rest] if way == 'ida' else [*rest, seam]}
    roads = [r for r in roads if r is not e] + [cut]
    print(f'emenda {way}: {d:.1f} m')

# Trechos seguidos da mesma via viram um só: o arquivo encolhe e a malha continua igual.
key = lambda e: (e['names'], e['cls'], e['speed'], e['lanes'], e['one'], e['tunnel'], e['link'])
heads = collections.defaultdict(list)
for e in roads:
    heads[(e['xy'][0], key(e))].append(e)
used, merged = set(), []
tails = {(e['xy'][-1], key(e)) for e in roads}
for start_pass in (True, False):
    for e in roads:
        if id(e) in used or (start_pass and (e['xy'][0], key(e)) in tails):
            continue
        used.add(id(e))
        xy = list(e['xy'])
        while len(xy) < 400:
            nxt = [n for n in heads[(xy[-1], key(e))] if id(n) not in used]
            if len(nxt) != 1:
                break
            used.add(id(nxt[0]))
            xy += nxt[0]['xy'][1:]
        merged.append({**e, 'xy': xy})

names, ids = [''], {'': 0}


def nid(n):
    if n not in ids:
        ids[n] = len(names)
        names.append(n)
    return ids[n]


origin = [round(ISLAND[0] * 1e6), round(ISLAND[1] * 1e6)]


def pack(pts):
    x, y = origin
    r = []
    for lon, lat in pts:
        nx, ny = round(lon * 1e6), round(lat * 1e6)
        r += [nx - x, ny - y]
        x, y = nx, ny
    return r


# ---------------------------------------------------------------- o que há na estrada
def heading(line, s):
    q, r = line.interpolate(max(0, s - 60)), line.interpolate(s + 60)
    return round(math.degrees(math.atan2(r.x - q.x, r.y - q.y)) % 360)


lines = {'ida': LineString([flat(c) for c in go]), 'volta': LineString([flat(c) for c in back])}
report = {}
prices = json.load(open(a.pedagios))
tolls = []
for t in prices['pracas']:
    q = Point(flat((t['lon'], t['lat'])))
    off = max(l.distance(q) for l in lines.values())
    assert off < 150, f"pedágio fora da estrada: {t['nome']} {off:.0f} m"
    tolls.append([t['nome'], t['rodovia'], t['km'], t['concessionaria'], t['carro'], t['moto'], *pack([(t['lon'], t['lat'])])])

number = lambda s: float(s.replace(',', '.') or 0)
radars, dropped = [], collections.Counter()
rows = [r for r in csv.DictReader(open(a.radares, encoding='latin-1'), delimiter=';') if r['rodovia'] in ('BR-101', 'BR-290') and r['uf'] in ('RS', 'SC') and r['situacao'] == 'Ativo']
for r in rows:
    c = (number(r['longitude']), number(r['latitude']))
    q = Point(flat(c))
    far = {k: l.distance(q) for k, l in lines.items()}
    if min(far.values()) > 45 or 'arginal' in r['tipo_de_pista']:
        dropped['fora da pista principal'] += 1
        continue
    # Na ida (norte e leste) o km diminui. Se o cadastro diz um lado e o mapa mostra o outro, avisa nos dois.
    said = 'ida' if r['sentido'].startswith('Decres') else 'volta'
    seen = min(far, key=far.get)
    clear = abs(far['ida'] - far['volta']) > 9
    way = said if (seen == said or not clear) and r['concessionaria'] != 'VIA SUL' else seen if r['concessionaria'] == 'VIA SUL' and clear else None
    limit = int(number(r['velocidade_leve']))
    if limit < 30:
        dropped['limite sem sentido'] += 1
        limit = 0
    h = heading(lines[way], lines[way].project(q)) if way else -1
    if any(abs(x[1] - c[0]) + abs(x[2] - c[1]) < 0.0003 and x[3] == h for x in radars):
        continue
    radars.append((limit, *c, h))

points_ = []
add = lambda kind, name, detail, c: points_.append([kind, name, detail, *pack([c])])
places = []
for f in a.lugares:
    db = sqlite3.connect(f'file:{f}?mode=ro', uri=True)
    places += [(n, k, (lo / 1e6, la / 1e6), hood) for n, k, la, lo, hood in db.execute('select name, kind, lat, lon, locality from places')]
seen_spots = []


def fresh(kind, c, reach):
    if any(k == kind and math.dist(flat(c), flat(d)) < reach for k, d in seen_spots):
        return False
    seen_spots.append((kind, c))
    return True


for n, k, c, _ in sorted(places, key=lambda x: (x[1], x[2])):
    d = corridor.distance(Point(flat(c)))
    low = n.lower()
    if d < 90 and k == 'police' and ('rodovi' in low or 'prf' in low):
        if fresh('prf', c, 600):
            add('prf', 'Polícia Militar Rodoviária' if 'militar' in low else 'Polícia Rodoviária Federal', '', c)
    elif d < 130 and k == 'fuel' and fresh('posto', c, 70):
        add('posto', n if re.search(r'posto|sim\b', low) else f'Posto {n}', '', c)
    elif d < 130 and k == 'charging_station' and fresh('eletro', c, 70):
        add('eletro', n if n else 'Eletroposto', '', c)
    elif d < 150 and 'base' in low and re.search(r'viasul|viacosteira|autopista litoral', low):
        add('base', 'Base da ViaSul' if 'viasul' in low else 'Base da ViaCosteira' if 'costeira' in low else 'Base da Arteris Litoral Sul', '', c)
# Túnel e ponte vêm da própria malha: comprimento medido, não digitado.
for kind, flag, least in (('tunel', 'tunnel', 250), ('ponte', 'bridge', 700)):
    for way, line in lines.items():
        parts = sorted((line.project(Point(flat(e['xy'][0]))), line.project(Point(flat(e['xy'][-1]))), e['name'], e['names']) for e in draw
                       if e[flag] and e['cls'] >= 4 and all(line.distance(Point(flat(q))) < 6 for q in (e['xy'][0], e['xy'][len(e['xy']) // 2], e['xy'][-1])))
        runs = []
        for s0, s1, name, full in parts:
            if s1 <= s0:
                continue
            if runs and s0 - runs[-1][1] < 60:
                runs[-1][1] = max(s1, runs[-1][1])
            else:
                runs.append([s0, s1, name, full])
        for s0, s1, name, full in runs:
            if s1 - s0 < least:
                continue
            q = line.interpolate(s0)
            c = (q.x / KX, q.y / KY)
            label = next((v for v in prices['nomes'] if v['tipo'] == kind and math.dist(flat((v['lon'], v['lat'])), flat(c)) < 3500), None)
            name = label['nome'] if label else name if name.startswith(('Túnel', 'Ponte', 'Elevado')) else 'Túnel' if kind == 'tunel' else 'Ponte'
            if kind == 'ponte' and not label and not name.startswith('Ponte '):
                continue
            points_.append([kind, name, f'{round((s1 - s0) / 100) / 10:.1f} km'.replace('.', ','), *pack([c]), heading(line, s0 + 60)])
for v in prices['nomes']:
    if v['tipo'] == 'atencao':
        add('atencao', v['nome'], v.get('detalhe', ''), (v['lon'], v['lat']))
# A divisa sai dos próprios nós da malha: o ponto entre o último do RS e o primeiro de SC.
along = {st: [lines['ida'].project(Point(flat(c))) for c, s in states.items() if s == st and lines['ida'].distance(Point(flat(c))) < 25] for st in ('RS', 'SC')}
q = lines['ida'].interpolate((max(along['RS']) + min(along['SC'])) / 2)
print(f"divisa: último RS {max(along['RS']) / 1000:.2f} km, primeiro SC {min(along['SC']) / 1000:.2f} km")
add('divisa', 'Divisa RS e SC', '', (q.x / KX, q.y / KY))
towns = [(n, c, int(k != 'city')) for n, k, c, _ in places if k in ('city', 'town') and corridor.distance(Point(flat(c))) < 9000]

exits = []
for way, steps in (('ida', go_steps), ('volta', back_steps)):
    (Path(a.work) / f'{way}.txt').write_text('\n'.join(f"{m['length']:7.1f} km  {m['instruction']}" for m in steps))
for steps, shape in ((go_steps, go), (back_steps, back)):
    for m in steps:
        s = m.get('sign') or {}
        num = '/'.join(x['text'] for x in s.get('exit_number_elements', []))
        to = '/'.join(x['text'] for x in s.get('exit_toward_elements', [])[:2])
        if num or to:
            i = m['begin_shape_index']
            q = [flat(c) for c in shape[max(0, i - 3):i + 1]]
            exits.append([num, to, *pack([shape[i]]), round(math.degrees(math.atan2(q[-1][0] - q[0][0], q[-1][1] - q[0][1])) % 360)])

# ---------------------------------------------------------------- desenho
layers = {n: open(work / f'{n}.jsonl', 'w') for n in ('rua', 'nome')}
r6 = lambda v: round(v, 6)


def emit(layer, kind, coords, props, z, top=14):
    layers[layer].write(json.dumps({'type': 'Feature', 'properties': {**props, 'z': z, 't': top}, 'geometry': {'type': kind, 'coordinates': coords}}, ensure_ascii=False, separators=(',', ':')) + '\n')


tb = town['bounds']
in_town = lambda c: tb[0] - 0.02 < c[0] < tb[2] + 0.02 and tb[1] - 0.02 < c[1] < tb[3] + 0.02
short = lambda n: re.sub(r'^Avenida ', 'Av. ', re.sub(r'^Rua ', 'R. ', re.sub(r'^Rodovia ', 'Rod. ', n)))
for e in draw:
    own = all(in_town(c) for c in e['xy'])
    if own and e['cls'] < 4:
        continue
    w = 4 if e['cls'] == 1 else round(max(1, e['lanes'] if e['one'] else max(2, e['lanes'])) * 3.3 + 1, 1)
    z = {5: 6, 4: 9, 3: 11, 2: 12, 1: 14}[e['cls']]
    # Dentro da cidade o mapa dela já desenha de perto; daqui só a vista de longe.
    emit('rua', 'LineString', [[r6(x), r6(y)] for x, y in e['xy']], {'c': e['cls'], 'w': w, 'n': short(e['name']) if not e['link'] else '', **({'r': ref[0]} if e['cls'] >= 4 and not e['link'] and (ref := re.match(r'(BR|SC|ERS|RS|RSC)-\d+', e['name'])) else {}), **({'one': 1} if e['one'] else {})}, z, 9 if own else 14)
for n, c, small in towns:
    emit('nome', 'Point', [r6(v) for v in c], {'n': n, 'k': 'cidade', 'p': small}, 6)
# O nome do bairro fica no meio dos endereços que o citam.
hoods = collections.defaultdict(list)
for n, k, c, hood in places:
    if hood and (inside(ISLAND, c) or inside(MAINLAND, c)):
        hoods[plain(hood)].append((hood, c))
for v in hoods.values():
    if len(v) >= 8:
        c = [float(np.median([x[1][i] for x in v])) for i in (0, 1)]
        emit('nome', 'Point', [r6(q) for q in c], {'n': collections.Counter(x[0] for x in v).most_common(1)[0][0], 'k': 'bairro'}, 12)
for f in layers.values():
    f.close()


def shore(b, tolerance):
    """Mar e lagoas dentro de uma caixa. O litoral livre erra uns 100 m: onde passa rua, é terra."""
    w, s, e, n = b
    folder, area = Path(a.litoral), box(*b)
    data, land, lakes = open(folder / 'gshhs_f.dat', 'rb'), [], []
    for row in open(folder / 'gshhsmeta_f.dat'):
        q = row.split()
        if float(q[4]) < s or float(q[3]) > n or int(q[0]) > 2:
            continue
        data.seek(int(q[5]))
        c = np.frombuffer(data.read(int(q[6])), '<f4').reshape(-1, 2).astype(float).copy()
        if c[:, 0].min() > 180:
            c[:, 0] -= 360
        if c[:, 0].max() < w or c[:, 0].min() > e:
            c[:, 0] -= 360
            if c[:, 0].max() < w or c[:, 0].min() > e:
                continue
        g = make_valid(Polygon(c)).intersection(area)
        if not g.is_empty:
            (land if q[0] == '1' else lakes).append(g)
    water = unary_union([area.difference(unary_union(land)), *lakes])
    m = 1 / KY
    if tolerance < 50:
        water = water.difference(dry).buffer(-12 * m).buffer(12 * m)
    return water.simplify(tolerance * m)


m = 1 / KY
dry = unary_union([LineString(e['xy']).buffer(75 * m, 4) for e in draw if not e['bridge'] and not all(in_town(c) for c in e['xy'])]).buffer(90 * m, 4).buffer(-80 * m, 4)
NEAR, WIDE = (-51.7, -30.6, -48.0, -27.1), (-56.0, -35.0, -44.0, -23.0)
own = box(tb[0] - 0.02, tb[1] - 0.02, tb[2] + 0.02, tb[3] + 0.02)
fine, coarse = shore(NEAR, 14), shore(WIDE, 350).difference(box(*NEAR))
# De perto, a água da cidade vem do mapa dela. De longe, daqui: por isso o pedaço dela vai marcado.
sea = [(k, g) for k, part, least in ((0, fine.difference(own), 3e-6), (1, fine.intersection(own), 3e-6), (0, coarse, 1e-3)) for g in getattr(part, 'geoms', [part]) if g.geom_type == 'Polygon' and g.area > least]

if out.exists():
    if any(out.iterdir()) and not (out / 'estrada.json').exists():
        raise SystemExit(f'{out} não parece uma pasta gerada por esta ferramenta. Nada foi apagado.')
    shutil.rmtree(out)
out.mkdir(parents=True)
tiles = work / 'tiles'
if tiles.exists():
    shutil.rmtree(tiles)
rule = ['all', ['any', *[['all', ['==', 'z', z], ['>=', '$zoom', z]] for z in range(6, 15)]], ['any', ['==', 't', 14], ['<=', '$zoom', 9]]]
subprocess.run(['tippecanoe', '-q', '-e', str(tiles), '-Z6', '-z14', '-r1', '--no-feature-limit', '--no-tile-size-limit', '--no-tile-compression', '--simplification=4', '--buffer=6', '-j', json.dumps({'*': rule}),
                *[x for n in layers for x in ('-L', f'{n}:{work}/{n}.jsonl')]], check=True)
curve = lambda x, y: sum(((x >> i & 1) << 2 * i) | ((y >> i & 1) << 2 * i + 1) for i in range(16))
packs, level, size = [], None, 0
for f in sorted(tiles.glob('*/*/*.pbf'), key=lambda f: (max(10, int(f.parts[-3])), int(f.parts[-3]) if int(f.parts[-3]) < 11 else 0, curve(int(f.parts[-2]), int(f.stem)))):
    z = max(10, int(f.parts[-3]))
    text = base64.b64encode(f.read_bytes()).decode()
    size += len(text)
    if z != level or sum(len(t) for _, t in packs[-1]) + len(text) > 400_000:
        packs.append([])
        level = z
    packs[-1].append((f'{f.parts[-3]}/{f.parts[-2]}/{f.stem}', text))
for n, q in enumerate(packs):
    (out / f'{n}.json').write_text(json.dumps([t for _, t in q]))

axis = LineString(go).simplify(0.002)
rows = {
    'names': names,
    'roads': [[e['cls'], nid(e['name'] if not e['link'] else ''), e['speed'], max(1, min(8, e['lanes'] if e['one'] else max(2, e['lanes']))), int(e['one']) + 2 * int(e['tunnel']) + 4 * int(inside(ISLAND, e['xy'][0]) and not e['link']), *pack(e['xy'])] for e in merged],
    'tolls': tolls, 'points': points_, 'exits': exits,
    'radars': [[limit, h, *pack([(lon, lat)])] for limit, lon, lat, h in radars],
    'lights': [pack([c]) for c in lights.values() if c[0] > seam_x and not in_town(c) and (corridor.distance(Point(flat(c))) < 60 or inside(NORTH, c))],
    'places': [[n, note, *pack([(lon, lat)])] for n, note, lon, lat in json.load(open(a.destinos))],
    'sea': [[k, pack(g.exterior.coords), *[pack(i.coords) for i in g.interiors if len(i.coords) > 5]] for k, g in sea],
}
mark = hashlib.sha256(''.join(t for q in packs for _, t in q).encode()).hexdigest()[:10]
head = {'versao': mark, 'origin': origin, 'conferido': prices['conferido'], 'telefones': prices['telefones'], 'blocos': [' '.join(k for k, _ in q) for q in packs], 'axis': pack(axis.coords)}
(out / 'estrada.json').write_text('{\n' + ',\n'.join([f'"{k}":{json.dumps(v, ensure_ascii=False)}' for k, v in head.items()] + [f'"{k}":[\n' + ',\n'.join(json.dumps(x, ensure_ascii=False, separators=(',', ':')) for x in v) + '\n]' for k, v in rows.items()]) + '\n}\n')
print(json.dumps({'ida_km': round(go_sum['length'], 1), 'volta_km': round(back_sum['length'], 1), 'trechos': len(edges), 'vias': len(merged), 'nomes': len(names), 'pedagios': len(tolls), 'radares': len(radars), 'radares_fora': dropped, 'pontos': collections.Counter(x[0] for x in points_),
                  'saidas': len(exits), 'sinaleiras': len(rows['lights']), 'cidades': len(towns), 'pacotes': len(packs), 'blocos_mb': round(size / 1e6, 1), 'mapa_kb': (out / 'estrada.json').stat().st_size // 1000, 'vertices_mar': sum(len(g.exterior.coords) for _, g in sea)}, ensure_ascii=False))
