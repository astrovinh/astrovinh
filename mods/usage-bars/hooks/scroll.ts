/** The desktop app can answer a move down with an instant move back to the top; that one is not the person's. */
export type Moved = { at: number; offset: number }
const INSTANT_MS = 60

export function isSnapBack(last: Moved | null, e: { by: number; offset: number }, now: number): boolean {
  return last !== null && last.offset > 0 && e.offset === 0 && e.by === -last.offset && now - last.at < INSTANT_MS
}
