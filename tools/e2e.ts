/**
 * Abre o app compilado no Chrome com cadastro real da EPTC e GPS simulado, com erro, sobre a rota.
 *   npm run build && node tools/e2e.ts                                      com servidor
 *   npm run build:solo -w @sinaleira/web && node tools/e2e.ts --app solo    só o site, sem servidor
 *   (com --only estrada, só a viagem até Jurerê)
 * As passagens semeadas e os tempos daqui são cenário de teste, não Porto Alegre.
 */
import { createReadStream, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { chromium, type Page } from 'playwright-core'
import { buildApp } from '../apps/api/src/app.ts'
import { migrate, openDb } from '../apps/api/src/db.ts'
import { unpack } from '../apps/web/src/area.ts'
import { SoloWorld } from '../apps/web/src/solo.ts'
import { stopsOn } from '../apps/web/src/stops.ts'
import { short } from '../apps/web/src/style.ts'
import { findRoutes, headingAt, localDay, pointAt, projectOn, sectorOf, slotKey, type LngLat, type Route } from '../packages/engine/src/index.ts'
import { drive, makeSignal, MONDAY, rng, type Truth } from '../packages/engine/test/simulate.ts'
import { parseGeoJson, store } from './import-signals.ts'

const { values: v } = parseArgs({ options: { app: { type: 'string', default: 'api' }, shots: { type: 'string', default: '.data/e2e' }, to: { type: 'string', default: 'Usina do Gasômetro' }, chrome: { type: 'string', default: '/usr/bin/google-chrome' }, only: { type: 'string', default: '' } } })
mkdirSync(v.shots, { recursive: true })
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url))
const json = (p: string) => JSON.parse(readFileSync(here(p), 'utf8'))
const fail = (m: string): never => { throw new Error(m) }
const check = (ok: unknown, m: string) => (ok ? console.log(`ok    ${m}`) : fail(`FALHA ${m}`))

const area = unpack(json('../apps/web/public/cidade/mapa.json'), json('../apps/web/public/estrada/estrada.json'))
const place = (n: string) => area.places.find((p) => p.name === n)?.at ?? fail(`Lugar fora da lista: ${n}`)
const start = place('Mercado Público')
const browser = await chromium.launch({ executablePath: v.chrome, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
const errors: string[] = []
const outside: string[] = []

interface Pos { lat: number; lon: number; accuracy: number; speed?: number; heading?: number }
/** Aba nova. Guarda o que a voz diz e deixa pôr a posição com velocidade e rumo, como um celular. */
async function open(url: string, opts: { width?: number; height?: number; gps: Pos | null; worker?: boolean }) {
  const phone = (opts.width ?? 390) < 760
  const context = await browser.newContext({ viewport: { width: opts.width ?? 390, height: opts.height ?? 844 }, deviceScaleFactor: 1, hasTouch: phone, isMobile: phone, locale: 'pt-BR', permissions: opts.gps ? ['geolocation'] : [], serviceWorkers: opts.worker ? 'allow' : 'block' })
  await context.addInitScript(() => {
    const said: string[] = []
    Object.assign(globalThis, { said })
    speechSynthesis.speak = (u) => void said.push(u.text)
  })
  const page = await context.newPage()
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  page.on('request', (r) => !/^(blob|data):/.test(r.url()) && !r.url().startsWith(new URL(url).origin) && outside.push(r.url()))
  const cdp = await context.newCDPSession(page)
  const move = (p: Pos) => cdp.send('Emulation.setGeolocationOverride', { latitude: p.lat, longitude: p.lon, accuracy: p.accuracy, ...(p.speed === undefined ? {} : { speed: p.speed }), ...(p.heading === undefined ? {} : { heading: p.heading }) } as never)
  if (opts.gps) await move(opts.gps)
  await page.goto(url)
  await page.locator('#destino').waitFor({ timeout: 30_000 })
  await page.locator('.loading').waitFor({ state: 'detached', timeout: 40_000 })
  return { page, move, context, text: (sel: string) => page.locator(sel).innerText(), said: () => page.evaluate(() => (globalThis as unknown as { said: string[] }).said), shot: (n: string) => page.screenshot({ path: `${v.shots}/${n}.png` }) }
}

try {
  if (v.app === 'solo') await solo(v.only)
  else await api()
  check(outside.length === 0, `nenhum pedido para fora do app ${outside.slice(0, 3).join(' ')}`)
  check(errors.length === 0, `sem erro no navegador ${errors.join(' | ')}`)
} catch (e) {
  for (const c of browser.contexts()) for (const p of c.pages()) await p.screenshot({ path: `${v.shots}/falha.png` })
  console.error(errors)
  throw e
} finally {
  await browser.close()
}

/** Escolhe na tela a rota que o GPS vai seguir, seja qual for a ordem. */
async function pick(page: Page, r: Route) {
  const via = [...r.legs].map((l, i) => ({ street: l.street, len: (r.legs[i + 1]?.s ?? r.length) - l.s })).sort((a, b) => b.len - a.len)[0]!.street
  for (const o of await page.locator('.options button').all()) {
    await o.click()
    if (Math.abs(parseFloat((await page.locator('.ends').innerText()).match(/([\d,]+) km/)?.[1]?.replace(',', '.') ?? '0') * 1000 - r.length) < 160 && (await o.innerText()).includes(short(via))) return
  }
}

/** Só o site: localização de verdade, sem inventar tempo de sinaleira, aprendendo no aparelho. */
async function solo(only: string) {
  const TYPE: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.png': 'image/png' }
  const dist = here('../apps/web/dist-solo')
  // As mesmas regras de segurança do site no ar: se uma delas quebrar o app, quebra aqui primeiro.
  const rules = Object.fromEntries((json('../vercel.json').headers[0].headers as { key: string; value: string }[]).map((h) => [h.key, h.value]))
  const server = createServer((q, r) => {
    const f = join(dist, new URL(q.url!, 'http://x').pathname.replace('/app/', '/').replace(/\/$/, '/index.html'))
    if (!existsSync(f)) return r.writeHead(404).end()
    r.writeHead(200, { ...rules, 'content-type': TYPE[extname(f)] ?? 'application/octet-stream' })
    createReadStream(f).pipe(r)
  }).listen(0)
  // Em subpasta, como em um endereço do tipo nome.github.io/app.
  const url = `http://localhost:${(server.address() as { port: number }).port}/app/`
  const clusters = new SoloWorld(area, null).signals()
  const u = rng(8)
  const noisy = (p: LngLat, heading: number, speed: number): Pos => ({ lat: p[1] + (u.normal() * 3.5) / 111_320, lon: p[0] + (u.normal() * 3.5) / 96_380, accuracy: 6, speed, heading: (heading + u.normal() * 4 + 360) % 360 })
  try {
    if (only === 'estrada') return await road(url, clusters, noisy)
    const ask = await open(url, { gps: null })
    check((await ask.text('.locate')).includes('Onde você está?'), 'sem permissão, o app pergunta antes de usar a localização')
    await ask.shot('solo-1-pergunta')
    await ask.page.getByRole('button', { name: 'Usar minha localização' }).click()
    await ask.page.getByText('Localização bloqueada').waitFor({ timeout: 8000 })
    check(true, 'permissão negada explica como liberar')
    await ask.context.close()

    const far = await open(url, { gps: { lat: -23.55, lon: -46.63, accuracy: 900 } })
    await far.page.getByText(/km de Porto Alegre/).waitFor({ timeout: 8000 })
    check(true, 'longe da cidade o app diz, em vez de mostrar lugar errado')
    await far.context.close()

    const home = place('Shopping Iguatemi')
    const pc = await open(url, { width: 1280, height: 760, gps: { lat: home[1], lon: home[0], accuracy: 850 } })
    await pc.page.getByText(/Posição aproximada/).waitFor({ timeout: 8000 })
    await pc.page.waitForTimeout(2500)
    await pc.shot('solo-2-pc')
    await pc.page.getByRole('button', { name: 'Corrigir' }).click()
    await pc.page.locator('#destino').fill('avenida otto niemeyer 1000')
    await pc.page.waitForTimeout(300)
    await pc.page.keyboard.press('Enter')
    await pc.page.waitForTimeout(1500)
    await pc.page.locator('#destino').click()
    await pc.page.locator('#destino').fill('mercado publico')
    await pc.page.waitForTimeout(300)
    await pc.page.keyboard.press('Enter')
    await pc.page.locator('.options').waitFor()
    check((await pc.text('.ends')).includes('De Avenida Otto Niemeyer, 1000'), 'no computador dá para corrigir a saída à mão')
    await pc.page.waitForTimeout(2500)
    await pc.shot('solo-3-pc-rota')
    await pc.context.close()

    // Celular: anda pela rota com erro de GPS, erra uma rua de propósito e deixa o app refazer.
    const [r] = findRoutes(area.graph, start, place(v.to), clusters, 1)
    const [wrong] = findRoutes(area.graph, start, place('Rodoviária'), clusters, 1)
    if (!r || !wrong) return fail('Sem rota.')
    const cel = await open(url, { gps: noisy(start, 0, 0) })
    await cel.page.waitForTimeout(3000)
    check((await cel.page.locator('.locate').count()) === 0 && (await cel.page.locator('.car').count()) === 1, 'com permissão, abre já mostrando onde você está')
    await cel.shot('solo-4-celular')
    await cel.page.locator('#destino').click()
    await cel.page.locator('#destino').fill(v.to)
    await cel.page.waitForTimeout(300)
    await cel.page.locator('.home li button').first().click()
    await cel.page.locator('.options').waitFor()
    check((await cel.text('.ends')).includes('De sua localização'), 'a rota sai da sua localização')
    await pick(cel.page, r)
    await cel.page.getByRole('button', { name: 'Iniciar' }).click()
    let colors = 0
    const until = Math.min(r.length - 40, 900)
    for (let s = 0; s < until; s += 11) {
      await cel.move(noisy(pointAt(r, s), headingAt(r, s), 11))
      await cel.page.waitForTimeout(1000)
      colors += await cel.page.locator('.next .mini:not([data-tone=unknown])').count()
      if (s === 220) await cel.shot('solo-5-dirigindo')
    }
    check(colors === 0, 'sem passagem medida, nenhuma sinaleira aparece com cor')
    const said = await cel.said()
    check(said.some((x) => /^Em \d+ metros, (vire|mantenha)/.test(x)) && said.some((x) => /^(Vire|Mantenha)/.test(x)), `a voz avisa longe e perto: ${said.slice(0, 4).join(' ')}`)
    const learned = await cel.page.evaluate(() => (JSON.parse(localStorage.getItem('sinaleira:passagens') ?? '[]') as unknown[]).length)
    check(learned > 0, `passagens guardadas no próprio aparelho: ${learned}`)
    // Sai da rota: pega outra rua a partir daqui.
    const near = Array.from({ length: 30 }, (_, i) => pointAt(r, until - i * 8))
    const off = [...area.graph.edges.keys()].find((i) => {
      const e = area.graph.edges[i]!
      const k = near.findIndex((p) => Math.hypot((p[0] - e.coords[0]![0]) * 96_380, (p[1] - e.coords[0]![1]) * 111_320) < 14)
      if (k < 0 || r.edges.includes(i) || e.length < 90 || area.graph.roads[e.road]!.cls < 2) return false
      const turn = Math.abs(((e.start - headingAt(r, until - k * 8) + 540) % 360) - 180)
      return turn > 50 && turn < 130
    })
    if (off === undefined) return fail('Sem rua para errar.')
    const path = area.graph.edges[off]!
    const cum = [0]
    for (let i = 1; i < path.coords.length; i++) cum.push(cum[i - 1]! + Math.hypot((path.coords[i]![0] - path.coords[i - 1]![0]) * 96_380, (path.coords[i]![1] - path.coords[i - 1]![1]) * 111_320))
    const side = { coords: path.coords, cum }
    for (let s = 5; s < Math.min(path.length, 130); s += 8) {
      await cel.move(noisy(pointAt(side, s), headingAt(side, s), 8))
      await cel.page.waitForTimeout(1000)
      if ((await cel.said()).includes('Recalculando a rota.')) break
    }
    check((await cel.said()).includes('Recalculando a rota.'), 'saiu da rota: o app refaz sozinho e avisa')
    await cel.page.waitForTimeout(1200)
    await cel.shot('solo-6-refeita')
    await cel.page.getByRole('button', { name: 'Sair' }).click()
    await cel.page.reload()
    await cel.page.locator('#destino').waitFor({ timeout: 30_000 })
    check((await cel.page.evaluate(() => (JSON.parse(localStorage.getItem('sinaleira:passagens') ?? '[]') as unknown[]).length)) >= learned, 'o que aprendeu continua depois de fechar')
    check((await cel.text('.chips')).includes(short(v.to)), 'destino recente aparece na tela inicial')
    await cel.context.close()

    // Sem rota, chegando em um radar da EPTC acima do limite.
    const [long] = findRoutes(area.graph, place('Arena do Grêmio'), place('BarraShoppingSul'), clusters, 1)
    const hit = long && area.alerts.filter((a) => a.kind === 'radar' && a.limit > 0).map((a) => ({ a, p: projectOn(long.coords, a.at) })).find((x) => x.p.off < 8 && x.p.along > 500)
    if (!long || !hit) return fail('Sem radar na rota de teste.')
    const from = hit.p.along - 420
    const drive = await open(url, { gps: noisy(pointAt(long, from), headingAt(long, from), 20) })
    await drive.page.getByRole('button', { name: 'Dirigir sem rota' }).click()
    let warned = ''
    for (let s = from; s < hit.p.along - 60; s += 20) {
      await drive.move(noisy(pointAt(long, s), headingAt(long, s), 20))
      await drive.page.waitForTimeout(1000)
      if (await drive.page.locator('.warn[data-kind=radar]').count()) warned = await drive.text('.warn')
      if (warned && s < hit.p.along - 180 && s > hit.p.along - 210) await drive.shot('solo-7-radar')
    }
    check(warned.includes(`radar de ${hit.a.limit} km/h`), `sem rota, avisa o radar à frente: ${warned.replace(/\s+/g, ' ')}`)
    check((await drive.said()).some((x) => x.startsWith('Radar em')), 'a voz também avisa o radar')
    await drive.context.close()
    await road(url, clusters, noisy)
  } finally {
    server.close()
  }
}

/** Viagem até Jurerê: custo, lista, aviso de pedágio com o GPS na Freeway e mapa sem internet. */
async function road(url: string, signals: { id: string; lat: number; lon: number }[], noisy: (p: LngLat, heading: number, speed: number) => Pos) {
  const all = findRoutes(area.graph, start, place('Jurerê Internacional'), signals, 1)[0] ?? fail('Sem rota até Jurerê.')
  const toll = stopsOn(all, area.alerts).find((x) => x.spot.toll) ?? fail('Sem pedágio na rota.')
  const from = toll.s - 1000
  const cel = await open(url, { gps: noisy(pointAt(all, from), headingAt(all, from), 28), worker: true })
  await cel.page.waitForTimeout(2500)
  check((await cel.page.locator('.locate').count()) === 0, 'na Freeway, fora de Porto Alegre, o app sabe onde você está')
  await cel.page.getByRole('button', { name: 'Jurerê Internacional' }).click()
  await cel.page.locator('.tolls').waitFor({ timeout: 20_000 })
  await cel.page.waitForTimeout(2500)
  const card = await cel.text('.sheet')
  check(card.includes('R$ 38,60') && card.includes('8 pedágios'), 'a rota mostra 8 pedágios e R$ 38,60')
  await cel.shot('estrada-1-rota')
  await cel.page.getByRole('radio', { name: 'Moto' }).click()
  check((await cel.text('.tolls')).includes('R$ 19,30'), 'de moto o total cai pela metade')
  await cel.page.getByRole('radio', { name: 'Carro' }).click()
  await cel.page.getByRole('button', { name: 'Ver a estrada' }).click()
  const list = await cel.text('.road ol')
  check(['Gravataí', 'Túnel do Morro Alto', 'Divisa RS e SC', 'Ponte Anita Garibaldi', 'Morro dos Cavalos', 'Polícia Rodoviária Federal'].every((x) => list.includes(x)), 'a lista traz pedágio, túnel, divisa, ponte, polícia e trecho de atenção')
  check((await cel.page.locator('.phones a').first().getAttribute('href')) === 'tel:191', 'telefone de socorro liga com um toque')
  const keep = cel.page.getByRole('button', { name: /Guardar o mapa/ })
  await keep.click()
  await cel.page.getByText('Mapa da estrada guardado').waitFor({ timeout: 60_000 })
  await cel.shot('estrada-2-lista')
  await cel.page.getByRole('button', { name: 'Fechar lista' }).click()
  await cel.page.getByRole('button', { name: 'Iniciar' }).click()
  let warned = ''
  for (let s = from; s < toll.s + 200; s += 28) {
    await cel.move(noisy(pointAt(all, s), headingAt(all, s), 28))
    await cel.page.waitForTimeout(1000)
    if (!warned && s > toll.s - 600 && (await cel.page.locator('.warn[data-kind=pedagio]').count())) {
      warned = (await cel.text('.warn')).replace(/\s+/g, ' ')
      await cel.shot('estrada-3-pedagio')
    }
  }
  const said = await cel.said()
  check(warned.includes('pedágio, R$ 6,90') && said.some((x) => /^Pedágio em .*6 reais e 90 centavos/.test(x)), `avisa o pedágio na tela e na voz: ${warned}`)
  check((await cel.text('.bar')).includes('R$ 31,70 de pedágio'), 'depois de passar, o que falta pagar diminui')
  check(!said.includes('Recalculando a rota.'), 'na rodovia não recalcula à toa')
  // Sem internet: o app abre de novo e desenha um trecho que ainda não tinha sido visto.
  await cel.context.setOffline(true)
  const before = errors.length
  await cel.page.reload()
  await cel.page.locator('#destino').waitFor({ timeout: 30_000 })
  await cel.page.waitForTimeout(2000)
  const roads = await cel.page.evaluate(async () => {
    const m = (globalThis as unknown as { mapa: { jumpTo(o: object): void; queryRenderedFeatures(o: object): unknown[] } }).mapa
    m.jumpTo({ center: [-49.04, -28.487], zoom: 13.5, pitch: 0 })
    await new Promise((r) => setTimeout(r, 4000))
    return m.queryRenderedFeatures({ layers: ['estrada-avenida'] }).length
  })
  check(roads > 0, 'sem internet, o mapa guardado aparece em Tubarão')
  await cel.shot('estrada-4-sem-internet')
  errors.length = before
  await cel.context.close()
}

async function api() {
  // Relógio do servidor numa segunda-feira às 7h; o app precisa acompanhar por conta própria.
  const shift = MONDAY + 14 * 86400 + 7 * 3600 - Date.now() / 1000
  const now = () => Date.now() / 1000 + shift

  const db = await openDb()
  await migrate(db)
  const stored = await store(db, parseGeoJson(json('../data/semaforos-eptc.geojson'), 'eptc'), 'eptc')
  const { app, fitter } = await buildApp({ db, secret: 'teste', adminToken: 'adm', now, webDir: here('../apps/web/dist') })
  const url = await app.listen({ port: 0, host: '127.0.0.1' })

  // A mesma rota que o app vai calcular: serve para dirigir o GPS e para semear passagens no sentido certo.
  const b = area.bounds
  const list = (await (await fetch(`${url}/v1/intersections?bbox=${b.map((n) => n.toFixed(5)).join(',')}`)).json()) as { intersections?: { id: string; lat: number; lon: number }[] } | { id: string; lat: number; lon: number }[]
  const signals = Array.isArray(list) ? list : (list.intersections ?? fail('A API não devolveu cruzamentos.'))
  const route = findRoutes(area.graph, start, place(v.to), signals)[0] ?? fail('Sem rota.')
  const [first, second, third] = route.signals
  if (!first || !second || !third) fail('A rota precisa de três sinaleiras.')
  const seed = async (id: string, heading: number, truth: Truth, count: number, days: number) => {
    for (const o of drive(truth, count, days, 3))
      await db.query('insert into observations (intersection_id, sector, slot, kind, t, sigma, stopped_from, turn, contributor, local_day) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [id, sectorOf(heading), slotKey(o.t), o.kind, o.t, o.sigma, o.stoppedFrom ?? null, o.turn, 'teste', localDay(o.t)])
    fitter.add({ intersectionId: id, sector: sectorOf(heading), slot: slotKey(now()) })
  }
  const truth = makeSignal(77)
  await seed(first!.id, first!.heading, truth, 100, 10)
  await seed(second!.id, second!.heading, makeSignal(79), 8, 2)
  await fitter.flush()

  const mine = () => db.query<{ intersection_id: string; sector: number; kind: string; turn: string }>(`select intersection_id, sector, kind, turn from observations where contributor <> 'teste'`)

  try {
    const { page, move, text, shot } = await open(url, { gps: { lat: start[1], lon: start[0], accuracy: 5 } })
    await page.waitForTimeout(2500)
    check(stored.intersections > 1200 && signals.length === stored.intersections, `cadastro da EPTC no app: ${signals.length} cruzamentos`)
    check((await page.locator('.tag').count()) === 0, 'fora da simulação não há aviso de tempo inventado')
    await shot('1-mapa')

    await page.locator('#destino').click()
    await page.locator('#destino').fill('avenida otto niemeyer 1000')
    await page.waitForTimeout(300)
    const found = await page.locator('.home li button').first().innerText()
    check(found.includes('Avenida Otto Niemeyer, 1000') && found.includes('aproximada'), 'busca acha Avenida Otto Niemeyer, 1000 e avisa que a posição é aproximada')
    await page.locator('#destino').fill(v.to)
    await page.waitForTimeout(300)
    await page.locator('.home li button').first().click()
    await page.locator('.options').waitFor()
    await page.waitForTimeout(1500)
    await shot('2-rotas')
    await pick(page, route)
    await page.getByRole('button', { name: 'Iniciar' }).click()
    await page.getByText('Ajudar a prever').waitFor()
    await shot('3-consentimento')
    check((await mine()).length === 0, 'nada é enviado antes do consentimento')
    await page.getByRole('button', { name: 'Ajudar', exact: true }).click()

    let same = 0
    let seen = 0
    const until = Math.min(route.length - 30, first!.s + 130)
    for (let s = 0; s < until; s += 9) {
      const [lon, lat] = pointAt(route, s)
      await move({ lat, lon, accuracy: 5, speed: 9, heading: headingAt(route, s) })
      await page.waitForTimeout(1000)
      const next = page.locator('.next li')
      if (!(await next.count())) continue
      if (s > 15 && s < first!.s - 25) {
        const t = await next.first().locator('.sr').innerText()
        const open = truth.isOpen(now())
        seen++
        if ((/Fechada|Quase abrindo/.test(t) && !open) || (/Aberta|Vai fechar/.test(t) && open) || /Vai mudar/.test(t)) same++
        if (seen === 2) {
          await shot('4-dirigindo')
          const dark = await page.locator('.next li').nth(1).locator('.sr').innerText()
          check(dark.includes('Sem previsão'), 'sinaleira com poucas passagens mostra "Sem previsão", sem cor')
        }
      }
    }
    await shot('5-depois')
    check(seen >= 3 && same === seen, `cor da próxima sinaleira bate com o gabarito em ${same} de ${seen} leituras`)
    check(sectorOf(headingAt(route, first!.s - 5)) === sectorOf(first!.heading), 'sentido semeado é o sentido da rota')
    await page.getByRole('button', { name: 'Sair' }).click()
    await page.waitForTimeout(1500)
    const rows = await mine()
    check(rows.some((r) => r.intersection_id === first!.id && r.sector === sectorOf(first!.heading) && r.kind === 'pass'), `a passagem chegou ao banco com cruzamento, sentido e tipo certos (${rows.length} no total)`)
  } finally {
    await app.close()
    await db.close()
  }
}
