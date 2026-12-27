import { mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>
  exec(sql: string): Promise<void>
  close(): Promise<void>
}

/** Com URL usa Postgres + PostGIS. Sem URL usa o PGlite embutido, bom para testar sem instalar nada. */
export async function openDb(opts: { url?: string; dir?: string } = {}): Promise<Db> {
  if (opts.url) {
    const { default: pg } = await import('pg')
    const pool = new pg.Pool({ connectionString: opts.url, max: 10 })
    return {
      query: async <T>(sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows as T[],
      exec: async (sql) => void (await pool.query(sql)),
      close: () => pool.end(),
    }
  }
  const { PGlite } = await import('@electric-sql/pglite')
  const { postgis } = await import('@electric-sql/pglite-postgis')
  if (opts.dir) mkdirSync(opts.dir, { recursive: true })
  const lite = new PGlite({ ...(opts.dir ? { dataDir: opts.dir } : {}), extensions: { postgis } })
  return {
    query: async <T>(sql: string, params: unknown[] = []) => (await lite.query<T>(sql, params)).rows,
    exec: async (sql) => void (await lite.exec(sql)),
    close: () => lite.close(),
  }
}

export async function migrate(db: Db): Promise<string[]> {
  const dir = fileURLToPath(new URL('../migrations/', import.meta.url))
  await db.exec('create table if not exists migrations (name text primary key, at timestamptz not null default now())')
  const done = new Set((await db.query<{ name: string }>('select name from migrations')).map((r) => r.name))
  const ran: string[] = []
  for (const name of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (done.has(name)) continue
    await db.exec(`begin;\n${readFileSync(dir + name, 'utf8')}\ninsert into migrations (name) values ('${name}');\ncommit;`)
    ran.push(name)
  }
  return ran
}
