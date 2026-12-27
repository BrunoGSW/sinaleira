/**
 * Desenha a fonte Overpass como glifos SDF para o MapLibre, sem depender de servidor de fontes.
 *   node tools/build-glyphs.ts
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { PbfWriter } from 'pbf'
import { chromium } from 'playwright-core'

const font = readFileSync('node_modules/@fontsource-variable/overpass/files/overpass-latin-wght-normal.woff2').toString('base64')
const sdf = readFileSync('node_modules/@mapbox/tiny-sdf/index.js', 'utf8').replace(/^export default class/m, 'window.TinySDF = class')
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] })
const page = await browser.newPage()
const out: Record<string, string> = {}
await page.setContent(`<style>@font-face{font-family:Mapa;font-weight:100 900;src:url(data:font/woff2;base64,${font})}</style><script>${sdf}</script>`)
for (const [name, weight] of [['Overpass Medium', '560'], ['Overpass Bold', '760']] as const) {
  const glyphs = await page.evaluate(async (w) => {
    await document.fonts.load(`${w} 24px Mapa`)
    // @ts-expect-error vem do pacote injetado acima
    const t = new window.TinySDF({ fontSize: 24, buffer: 3, radius: 8, cutoff: 0.25, fontFamily: 'Mapa', fontWeight: w })
    const out = []
    for (let id = 32; id < 256; id++) {
      if (id > 126 && id < 160) continue
      const g = t.draw(String.fromCharCode(id))
      out.push({ id, data: [...g.data], width: g.glyphWidth, height: g.glyphHeight, left: g.glyphLeft ?? 0, top: g.glyphTop, advance: g.glyphAdvance })
    }
    return out
  }, weight)
  const pbf = new PbfWriter()
  pbf.writeMessage(1, (_, p) => {
    p.writeStringField(1, name)
    p.writeStringField(2, '0-255')
    for (const g of glyphs)
      p.writeMessage(3, (_g, q) => {
        q.writeVarintField(1, g.id)
        if (g.width > 0) q.writeBytesField(2, new Uint8Array(g.data))
        q.writeVarintField(3, g.width)
        q.writeVarintField(4, g.height)
        q.writeSVarintField(5, Math.round(g.left))
        q.writeSVarintField(6, Math.round(g.top) - 27)
        q.writeVarintField(7, Math.round(g.advance))
      }, null)
  }, null)
  const bytes = pbf.finish()
  out[name] = Buffer.from(bytes).toString('base64')
  console.log(name, glyphs.length, 'letras', bytes.length, 'bytes')
}
writeFileSync('apps/web/public/glyphs.json', JSON.stringify(out))
await browser.close()
