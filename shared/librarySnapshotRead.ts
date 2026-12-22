import type { Library } from './types'

/**
 * The two answers a cached library read needs, in one pure place.
 *
 * `library.json` is over twelve megabytes. Its synchronous reader and the
 * libuv reader added for the cold IPC path must agree on exactly which bytes
 * are a library, and on when a read that started before an await is still
 * allowed to fill the cache. Two copies of that rule would let a hand edit
 * be accepted on one channel and refused on the other, or let a stale read
 * overwrite the rows a queued write has just put on disk.
 *
 * Pure: no Electron, no filesystem, no clock.
 */

/** The shape gate both doors use. `undefined` is a first run; a corrupt or
 *  half-written table is never an empty library we may replace. */
export function librarySnapshotFromRaw(raw: unknown): Library | null {
  if (raw === undefined || raw === null || typeof raw !== 'object') return null
  const lib = raw as Library
  // `folders: null` used to pass and then throw in every handler that maps
  // or filters it; the bad value was even written straight back, keeping
  // itself alive.
  if (!Array.isArray(lib.docs) || !Array.isArray(lib.folders)) return null
  if (lib.syncedAt !== undefined && typeof lib.syncedAt !== 'string') return null
  return lib
}

/**
 * A read takes the stamp before the bytes arrive. Only when the file still
 * carries that stamp afterwards may those bytes become `libCache`: a queued
 * write, a second window or a hand edit during the await must win instead.
 * The caller may still answer the rows it read, exactly as the synchronous
 * door answers the rows it found, but the shared cache stays clean.
 */
export function snapshotStampStillCurrent(
  before: string | null,
  after: string | null
): boolean {
  return before !== null && after === before
}
