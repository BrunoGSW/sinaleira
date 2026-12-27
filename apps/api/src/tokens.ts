import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'

const mac = (secret: string, text: string) => createHmac('sha256', secret).update(text).digest('base64url').slice(0, 32)

/** Aparelho anônimo: sem nome, e-mail ou telefone. O servidor não guarda a lista. */
export function issueDevice(secret: string): string {
  const id = randomUUID()
  return `${id}.${mac(secret, `device:${id}`)}`
}

export function verifyDevice(secret: string, token: string | undefined): string | null {
  const [id, sig] = (token ?? '').split('.')
  if (!id || !sig) return null
  return same(sig, mac(secret, `device:${id}`)) ? id : null
}

export function contributorKey(secret: string, device: string, day: number): string {
  return mac(secret, `day:${day}:${device}`).slice(0, 16)
}

export function same(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}
