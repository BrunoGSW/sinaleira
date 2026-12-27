/**
 * Abre a simulação compilada no Chrome, dirige sozinho e salva telas.
 *   npm run build:demo -w @sinaleira/web && node tools/shot-demo.ts --theme day --shots .data/demo
 */
import { createReadStream, existsSync, mkdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright-core'

const { values: v } = parseArgs({ options: { shots: { type: 'string', default: '.data/demo' }, theme: { type: 'string', default: 'day' }, to: { type: 'string', default: 'avenida otto niemeyer 1000' }, width: { type: 'string', default: '390' }, height: { type: 'string', default: '844' }, drive: { type: 'string', default: '6,16,30' }, dist: { type: 'string', default: 'apps/web/dist-demo' }, finish: { type: 'string', default: 'no' }, near: { type: 'string' }, swap: { type: 'string', default: 'no' }, calm: { type: 'string', default: 'no' } } })
mkdirSync(v.shots, { recursive: true })
const TYPE: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' }
const server = createServer((q, r) => {
  const f = join(v.dist, decodeURIComponent(new URL(q.url!, 'http://x').pathname).replace(/\/$/, '/index.html'))
  if (!existsSync(f)) return r.writeHead(404).end()
  r.writeHead(200, { 'content-type': TYPE[extname(f)] ?? 'application/octet-stream' })
  createReadStream(f).pipe(r)
}).listen(0)
const port = (server.address() as { port: number }).port
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
const page = await (await browser.newContext({ viewport: { width: Number(v.width), height: Number(v.height) }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, locale: 'pt-BR', reducedMotion: v.calm === 'yes' ? 'reduce' : 'no-preference' })).newPage()
const errors: string[] = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => ['error', 'warning'].includes(m.type()) && !/GPU stall|swiftshader|GL Driver/i.test(m.text()) && errors.push(m.text()))
page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`))
page.on('requestfailed', (r) => !/ERR_ABORTED/.test(r.failure()?.errorText ?? '') && errors.push(`${r.url()} ${r.failure()?.errorText}`))
const shot = (n: string) => page.screenshot({ path: `${v.shots}/${v.theme}-${n}.png` })
await page.addInitScript((t) => localStorage.setItem('sinaleira:theme', t), v.theme)
await page.goto(`http://127.0.0.1:${port}/`)
await page.locator('.home').waitFor({ timeout: 30_000 })
await page.waitForTimeout(5000)
await shot('1-inicio')
const size = page.viewportSize()!
await page.evaluate(() => {
  const m = (globalThis as unknown as { mapa: { jumpTo(o: object): void } }).mapa
  m.jumpTo({ center: [-51.25405, -30.1155], zoom: 16.4 })
})
await page.waitForTimeout(1500)
for (const [x, y] of [[0.5, 0.42], [0.5, 0.36], [0.45, 0.3], [0.5, 0.48], [0.4, 0.4]] as const) {
  if (await page.locator('.ways').count()) break
  await page.mouse.click(size.width * x, size.height * y)
  await page.waitForTimeout(900)
  const close = page.getByRole('button', { name: 'Cancelar rota' })
  if (await close.count()) await close.click()
}
await page.waitForTimeout(1200)
await shot('1b-painel')
const shut = page.getByRole('button', { name: 'Fechar painel' })
if (await shut.count()) await shut.click()
if (v.near) {
  await page.evaluate((c) => (globalThis as unknown as { mapa: { jumpTo(o: object): void } }).mapa.jumpTo({ center: c, zoom: 16.9, pitch: 50, bearing: -20 }), v.near.split(',').map(Number))
  await page.waitForTimeout(4000)
  await shot('1c-perto')
}
await page.locator('#destino').click()
await page.locator('#destino').fill(v.to)
await page.waitForTimeout(400)
await shot('2-busca')
await page.locator('.home li button').first().click()
await page.locator('.options').waitFor()
await page.waitForTimeout(3500)
await shot('3-rotas')
if (v.swap === 'yes') {
  await page.getByRole('button', { name: 'Inverter início e destino' }).click()
  await page.waitForTimeout(2500)
  await shot('3b-volta')
}
await page.getByRole('button', { name: 'Iniciar' }).click()
let last = 0
for (const s of v.drive.split(',').map(Number)) {
  await page.waitForTimeout((s - last) * 1000)
  last = s
  await shot(`4-dirigindo-${String(s).padStart(2, '0')}`)
}
if (v.finish === 'yes') {
  const fast = page.getByRole('button', { name: /Velocidade da simulação/ })
  await fast.click()
  await fast.click()
  await page.getByText('Você chegou').waitFor({ timeout: 240_000 })
  await page.waitForTimeout(800)
  await shot('5-chegada')
  console.log(await page.locator('.sheet').innerText())
}
console.log(errors.length ? [...new Set(errors)].slice(0, 12) : 'sem erro no navegador')
await browser.close()
server.close()
