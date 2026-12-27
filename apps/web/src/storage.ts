/** Armazenamento pode falhar em aba privada: nunca derruba o app. */
const key = (k: string) => `sinaleira:${k}`
export function read(k: string): string | null {
  try {
    return localStorage.getItem(key(k))
  } catch {
    return null
  }
}
export function write(k: string, v: string): void {
  try {
    localStorage.setItem(key(k), v)
  } catch {
    // segue sem guardar
  }
}
export function remove(k: string): void {
  try {
    localStorage.removeItem(key(k))
  } catch {
    // segue sem guardar
  }
}
