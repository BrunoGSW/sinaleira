import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const api = process.env.API_URL ?? 'http://127.0.0.1:8787'
export default defineConfig(({ mode }) => ({
  root: import.meta.dirname,
  plugins: [
    react(),
    // A simulação roda dentro de outra página: sem manifesto nem ícones de instalação.
    { name: 'demo-html', transformIndexHtml: (html: string) => (mode === 'demo' ? html.replace(/\s*<link rel="(manifest|icon|apple-touch-icon)"[^>]*>/g, '').replace(/\s*<meta name="apple-[^>]*>/g, '').replace('<title>Sinaleira</title>', '<title>Sinaleira, simulação de Porto Alegre</title>\n    <meta name="claude:search" content="Simulação interativa de um app de navegação na cidade inteira de Porto Alegre, parecido com o Waze. Mostra ruas e prédios reais em 3D, busca por rua e número, um cronômetro em cada sinaleira, rotas comparadas e um carro que dirige sozinho. Os tempos das sinaleiras são inventados." />') : html) },
  ],
  server: { host: true, proxy: { '/v1': { target: api, ws: true } } },
  worker: { format: 'es' },
  build: { chunkSizeWarningLimit: 1500, assetsInlineLimit: 60_000 },
}))
