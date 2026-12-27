import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { buildApp } from './app.ts'
import { migrate, openDb } from './db.ts'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const env = process.env
const production = env.NODE_ENV === 'production'

/** Fora de produção cria um segredo local. Em produção ele é obrigatório. */
function secret(): string {
  if (env.APP_SECRET) return env.APP_SECRET
  if (production) throw new Error('Defina APP_SECRET.')
  const file = `${root}.data/secret`
  if (!existsSync(file)) {
    mkdirSync(`${root}.data`, { recursive: true })
    writeFileSync(file, randomBytes(32).toString('hex'), { mode: 0o600 })
  }
  return readFileSync(file, 'utf8')
}

if (production && !env.DATABASE_URL) throw new Error('Defina DATABASE_URL.')
const db = await openDb(env.DATABASE_URL ? { url: env.DATABASE_URL } : { dir: `${root}.data/db` })
await migrate(db)
const { app } = await buildApp({
  db,
  secret: secret(),
  ...(env.ADMIN_TOKEN ? { adminToken: env.ADMIN_TOKEN } : {}),
  webDir: `${root}apps/web/dist`,
  ...(env.WEB_ORIGINS ? { origins: env.WEB_ORIGINS.split(',') } : {}),
  logger: true,
})
await app.listen({ port: Number(env.PORT ?? 8787), host: env.HOST ?? '0.0.0.0' })
for (const s of ['SIGINT', 'SIGTERM'] as const) process.once(s, () => void app.close().then(() => db.close()).then(() => process.exit(0)))
