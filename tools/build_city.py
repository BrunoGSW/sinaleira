#!/usr/bin/env python3
"""Monta o mapa próprio de uma cidade: blocos vetoriais para o desenho e um pacote para rotas e busca.

python3 tools/build_city.py --osm metro.osm.pbf --limite limite.gpkg --paradas stops.json --work .data/cidade --out apps/web/public/cidade

Precisa de: pip install osmium shapely; apt install tippecanoe. O .osm.pbf pode vir do Geofabrik ou do BBBike.
"""
import argparse, base64, collections, hashlib, json, math, re, shutil, sqlite3, subprocess, unicodedata
from pathlib import Path

import osmium
from shapely import STRtree, from_wkb, prepare
from shapely.geometry import LineString, Point, box

p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
p.add_argument('--osm', required=True)
p.add_argument('--limite', required=True, help='GeoPackage com o polígono do município')
p.add_argument('--sinais', default='data/semaforos-eptc.geojson')
p.add_argument('--radares', default='data/radares-eptc.json')
p.add_argument('--paradas', help='JSON de paradas de ônibus: o nome traz rua e número')
p.add_argument('--lugares', default='data/lugares.json')
p.add_argument('--work', default='.data/cidade')
p.add_argument('--out', default='apps/web/public/cidade')
a = p.parse_args()
work, out = Path(a.work), Path(a.out)
work.mkdir(parents=True, exist_ok=True)

CLASS = {  # classe, km/h padrão do Código de Trânsito, faixas
    'motorway': (5, 80, 3), 'trunk': (5, 80, 3), 'primary': (4, 60, 3), 'secondary': (4, 60, 3), 'tertiary': (3, 40, 2),
    'motorway_link': (3, 40, 1), 'trunk_link': (3, 40, 1), 'primary_link': (3, 40, 1), 'secondary_link': (3, 40, 1), 'tertiary_link': (3, 40, 1),
    'residential': (2, 30, 2), 'unclassified': (2, 30, 2), 'living_street': (2, 20, 1), 'service': (1, 20, 1)}
LANE = 3.3
GREEN = {('leisure', x) for x in ('park', 'garden', 'golf_course', 'nature_reserve')} | {('landuse', x) for x in ('grass', 'forest', 'recreation_ground', 'meadow', 'cemetery', 'village_green')} | {('natural', x) for x in ('wood', 'scrub', 'grassland', 'heath', 'wetland')}


def number(text, default):
    m = re.match(r'\s*(\d+)', text or '')
    return int(m[1]) if m else default


def short(name):
    for full, abbr in (('Avenida ', 'Av. '), ('Rua ', 'R. '), ('Praça ', 'Pç. '), ('Travessa ', 'Tv. '), ('Viaduto ', 'Vd. '), ('Estrada ', 'Estr. ')):
        if name.startswith(full):
            name = abbr + name[len(full):]
            break
    for full, abbr in (('Presidente', 'Pres.'), ('General', 'Gen.'), ('Marechal', 'Mal.'), ('Coronel', 'Cel.'), ('Doutor', 'Dr.'), ('Senador', 'Sen.'), ('Desembargador', 'Des.'), ('Capitão', 'Cap.'), ('Professor', 'Prof.'), ('Engenheiro', 'Eng.')):
        name = re.sub(rf'\b{full}\b', abbr, name)
    return name


def plain(s):
    s = ''.join(c for c in unicodedata.normalize('NFD', s.lower()) if unicodedata.category(c) != 'Mn')
    return re.sub(r'[^a-z0-9 ]', ' ', s)


blob = sqlite3.connect(f'file:{a.limite}?mode=ro', uri=True)
table, column = blob.execute('select table_name, column_name from gpkg_geometry_columns').fetchone()
raw = blob.execute(f'select "{column}" from "{table}"').fetchone()[0]
city = from_wkb(raw[8 + [0, 32, 48, 48, 64][(raw[3] >> 1) & 7]:])
near = city.buffer(0.006).simplify(0.0008)
wide = box(*city.buffer(0.02).bounds)
for g in (city, near, wide):
    prepare(g)

files = {n: open(work / f'{n}.jsonl', 'w') for n in ('agua', 'verde', 'predio', 'rua', 'faixa', 'caminho', 'arvore', 'nome')}
count = collections.Counter()


def r6(v):
    return round(v, 6)


def emit(layer, kind, coords, props, z):
    count[layer] += 1
    files[layer].write(json.dumps({'type': 'Feature', 'properties': {**props, 'z': z}, 'geometry': {'type': kind, 'coordinates': coords}}, ensure_ascii=False, separators=(',', ':')) + '\n')


names, name_id = [''], {'': 0}


def nid(n):
    if n not in name_id:
        name_id[n] = len(names)
        names.append(n)
    return name_id[n]


roads, road_of, turns, addresses, pois, alerts, cameras = [], {}, [], [], {}, [], []
wkb = osmium.geom.WKBFactory()
keep = osmium.filter.KeyFilter('building', 'natural', 'leisure', 'landuse', 'waterway')
for o in osmium.FileProcessor(a.osm).with_locations().with_areas(keep):
    t = o.tags
    if o.is_node():
        if not len(t):
            continue
        c = (o.location.lon, o.location.lat)
        if t.get('natural') == 'tree' and near.contains(Point(c)):
            emit('arvore', 'Point', [r6(c[0]), r6(c[1])], {}, 14)
        if t.get('place') in ('suburb', 'neighbourhood', 'quarter', 'city', 'town') and 'name' in t and wide.contains(Point(c)):
            emit('nome', 'Point', [r6(c[0]), r6(c[1])], {'n': t['name'], 'k': 'cidade' if t['place'] in ('city', 'town') else 'bairro'}, 10 if t['place'] in ('city', 'town') else 12)
        if 'addr:street' in t and number(t.get('addr:housenumber'), 0):
            addresses.append((t['addr:street'], number(t['addr:housenumber'], 0), c))
        if 'name' in t:
            pois[f'node/{o.id}'] = c
        if t.get('traffic_calming') in ('hump', 'bump', 'table') and near.contains(Point(c)):
            alerts.append((c, 1, 0))
        if t.get('highway') == 'speed_camera' and near.contains(Point(c)):
            cameras.append((c, number(t.get('maxspeed'), 0)))
    elif o.is_way():
        line = [(n.lon, n.lat) for n in o.nodes if n.location.valid()]
        if len(line) < 2:
            continue
        if ('addr:street' in t and number(t.get('addr:housenumber'), 0)) or ('name' in t and 'highway' not in t):
            c = (sum(q[0] for q in line) / len(line), sum(q[1] for q in line) / len(line))
            pois[f'way/{o.id}'] = c
            if 'addr:street' in t and number(t.get('addr:housenumber'), 0):
                addresses.append((t['addr:street'], number(t['addr:housenumber'], 0), c))
        h = t.get('highway')
        if not h or t.get('area') == 'yes':
            continue
        g = LineString(line)
        if not wide.intersects(g):
            continue
        xy = [[r6(x), r6(y)] for x, y in line]
        if h not in CLASS:
            if h in ('footway', 'pedestrian', 'path', 'steps', 'cycleway') and 'footway' not in t and near.intersects(g):
                emit('caminho', 'LineString', xy, {'q': 1 if h == 'pedestrian' else 0}, 14)
            continue
        c, speed, lanes = CLASS[h]
        one = t.get('oneway') in ('yes', '1', 'true', '-1') or t.get('junction') == 'roundabout'
        if t.get('oneway') == '-1':
            xy.reverse()
        speed = number(t.get('maxspeed'), speed)
        lanes = min(8, number(t.get('lanes'), lanes if one or c == 2 else 2)) or 1
        name = t.get('name', '')
        emit('rua', 'LineString', xy, {'c': c, 'w': 4 if c == 1 else round(lanes * LANE + 1, 1), 'n': short(name), **({'one': 1} if one and c > 1 else {})}, {5: 10, 4: 10, 3: 11, 2: 12, 1: 14}[c])
        if c > 1 and lanes > 1:
            for i in range(1, lanes):
                emit('faixa', 'LineString', xy, {'o': round((i - lanes / 2) * LANE, 2), 'mid': 1 if not one and i * 2 == lanes else 0}, 14)
        car = next((t[k] for k in ('motor_vehicle', 'motorcar', 'vehicle', 'access') if k in t), '') not in ('no', 'private')
        if c > 1 and car and near.intersects(g):
            road_of[o.id] = len(roads)
            roads.append((c, nid(name), speed, lanes, 1 if one else 0, xy))
    elif o.is_relation():
        if t.get('type') == 'restriction' and 'restriction' in t:
            m = {x.role: x.ref for x in o.members if x.type == 'w'}
            turns.append((m.get('from'), m.get('to'), 1 if t['restriction'].startswith('only') else 0))
    elif o.is_area():
        try:
            g = from_wkb(bytes.fromhex(wkb.create_multipolygon(o)))
        except RuntimeError:
            continue
        if not wide.intersects(g):
            continue
        if 'building' in t:
            if t['building'] in ('roof', 'no') or not near.contains(g.representative_point()):
                continue
            height = number(t.get('height'), 0) or round(number(t.get('building:levels'), 0) * 3.1) or 5 + o.orig_id() % 4
            for q in g.geoms:
                emit('predio', 'Polygon', [[[r6(x), r6(y)] for x, y in q.exterior.coords]], {'h': height}, 14)
            continue
        water = t.get('natural') == 'water' or t.get('waterway') == 'riverbank'
        if not water and not any(t.get(k) == v for k, v in GREEN):
            continue
        g = g.intersection(wide)
        for q in getattr(g, 'geoms', [g]):
            if q.geom_type != 'Polygon' or q.area < 2e-9:
                continue
            z = 10 if q.area > 2e-5 else 12 if q.area > 1e-6 else 14
            emit('agua' if water else 'verde', 'Polygon', [[[r6(x), r6(y)] for x, y in r.coords] for r in (q.exterior, *q.interiors)], {}, z)

# Número de casa: endereços do mapa e paradas de ônibus, cujo nome oficial traz rua e número.
named = [(LineString(r[5]), r[1]) for r in roads if r[1]]
tree = STRtree([g for g, _ in named])
streets = {plain(n): i for i, n in enumerate(names) if n}
anchors = {}
for street, n, c in addresses:
    i = streets.get(plain(street))
    if i and near.contains(Point(c)):
        anchors[(i, n)] = c
from_map = len(anchors)
if a.paradas:
    for s in json.load(open(a.paradas))['stops']:
        m = re.match(r'(.*?)\s+(?:Df |Nn |Al )*(\d+)', s['name'])
        if not m:
            continue
        words = [w for w in plain(m[1]).split() if w not in ('df', 'nn', 'al')]
        here = Point(s['lon'], s['lat'])
        for k in sorted(tree.query(here.buffer(0.0005)), key=lambda k: named[k][0].distance(here)):
            have = plain(names[named[k][1]]).split()
            if words and all(any(h.startswith(w) or (w == 'dr' and h == 'doutor') or (w == 'prof' and h == 'professor') for h in have) for w in words):
                anchors.setdefault((named[k][1], int(m[2])), (s['lon'], s['lat']))
                break

bounds = city.bounds
origin = [round((bounds[0] - 0.02) * 1e6), round((bounds[1] - 0.02) * 1e6)]


def pack(pts):
    x, y = origin
    r = []
    for lon, lat in pts:
        nx, ny = round(lon * 1e6), round(lat * 1e6)
        r += [nx - x, ny - y]
        x, y = nx, ny
    return r


places = []
for ref, label in json.load(open(a.lugares)):
    if ref in pois:
        places.append([label, *pack([pois[ref]])])
        emit('nome', 'Point', [r6(v) for v in pois[ref]], {'n': label, 'k': 'lugar'}, 12)
    else:
        print('lugar fora do arquivo:', ref, label)
for f in files.values():
    f.close()

# Radar municipal vem do cadastro da EPTC. Do OpenStreetMap entram só os de rodovia, que não são da EPTC.
official = json.load(open(a.radares))['radares']
alerts += [((lon, lat), 0, limit) for _, _, limit, lon, lat in official]
fast = STRtree([LineString(r[5]) for r in roads if r[0] == 5])
for c, limit in cameras:
    if len(fast.query(Point(c).buffer(0.0002), predicate='intersects')) and all(math.hypot(c[0] - x[0][0], c[1] - x[0][1]) > 0.0006 for x in alerts if x[1] == 0):
        alerts.append((c, 0, limit))

signals = []
for f in json.load(open(a.sinais))['features']:
    q = f['properties']
    signals.append([q['code'], q['description'], 1 if q['kind'] == 'EXCLUSIVO' else 0, 1 if q['detector'] == 'SIM' else 0, *pack([f['geometry']['coordinates']])])

if out.exists():
    old = out / 'mapa.json'
    if not old.exists() and any(out.iterdir()):
        raise SystemExit(f'{out} não parece uma pasta gerada por esta ferramenta. Nada foi apagado.')
    shutil.rmtree(out)
out.mkdir(parents=True)
tiles = work / 'tiles'
if tiles.exists():
    shutil.rmtree(tiles)
# O campo minzoom do tippecanoe 2.49 descarta quase tudo: o filtro por zoom faz o mesmo papel.
rule = ['any', *[['all', ['==', 'z', z], ['>=', '$zoom', z]] for z in range(10, 15)]]
subprocess.run(['tippecanoe', '-q', '-e', str(tiles), '-Z10', '-z14', '-r1', '--no-feature-limit', '--no-tile-size-limit', '--no-tile-compression', '--simplification=3', '--buffer=6', '-j', json.dumps({'*': rule}),
                *[x for n in files for x in ('-L', f'{n}:{work}/{n}.jsonl')]], check=True)


def curve(x, y):
    """Ordem em Z: blocos vizinhos na rua ficam vizinhos no pacote."""
    return sum(((x >> i & 1) << 2 * i) | ((y >> i & 1) << 2 * i + 1) for i in range(16))


# Blocos vizinhos viajam juntos, em pacotes de cerca de 600 KB: menos pedidos no celular.
size, packs = [], []
found = sorted((max(11, int(f.parts[-3])), int(f.parts[-3]) if int(f.parts[-3]) < 12 else 0, curve(int(f.parts[-2]), int(f.stem)), f) for f in tiles.glob('*/*/*.pbf'))
level = None
for z, _, _, f in found:
    text = base64.b64encode(f.read_bytes()).decode()
    size.append(len(text))
    if z != level or sum(len(t) for _, t in packs[-1]) + len(text) > 640_000:
        packs.append([])
        level = z
    packs[-1].append((f'{f.parts[-3]}/{f.parts[-2]}/{f.stem}', text))
for n, p in enumerate(packs):
    (out / f'{n}.json').write_text(json.dumps([t for _, t in p]))
rows = {
    'names': names, 'roads': [[*r[:5], *pack(r[5])] for r in roads],
    'turns': [[road_of[f], road_of[t], o] for f, t, o in turns if f in road_of and t in road_of],
    'signals': signals, 'alerts': [[k, limit, *pack([c])] for c, k, limit in alerts], 'places': places, 'addresses': sorted([i, n, *pack([c])] for (i, n), c in anchors.items())}
mark = hashlib.sha256(''.join(t for p in packs for _, t in p).encode()).hexdigest()[:10]
head = {'versao': mark, 'origin': origin, 'blocos': [' '.join(k for k, _ in p) for p in packs], 'bounds': [r6(v) for v in bounds], 'credit': '© colaboradores do OpenStreetMap. Sinaleiras: EPTC'}
(out / 'mapa.json').write_text('{\n' + ',\n'.join([f'"{k}":{json.dumps(v, ensure_ascii=False)}' for k, v in head.items()] + [f'"{k}":[\n' + ',\n'.join(json.dumps(x, ensure_ascii=False, separators=(',', ':')) for x in v) + '\n]' for k, v in rows.items()]) + '\n}\n')

print(json.dumps({**count, 'vias_no_grafo': len(roads), 'conversoes': len(rows['turns']), 'nomes': len(names), 'enderecos_do_mapa': from_map, 'enderecos': len(anchors), 'blocos': len(size), 'pacotes': len(packs), 'radares': sum(1 for x in alerts if x[1] == 0), 'lombadas': sum(1 for x in alerts if x[1] == 1), 'blocos_mb': round(sum(size) / 1e6, 1), 'maior_kb': max(size) // 1000, 'mapa_kb': (out / 'mapa.json').stat().st_size // 1000}, ensure_ascii=False))
