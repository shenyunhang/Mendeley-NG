/**
 * Which PDFs of one bounded batch actually need reading.
 *
 * `fulltext.ts` walks the library in small lanes. A build and an append both
 * do the same four things per batch: stat each file in parallel, drop the ones
 * that disappeared, drop the ones whose cached entry still describes the
 * file, then read the rest. The two loops had their own copy of that filter,
 * and only one of them used the stricter path rule an append needs; a future
 * edit to the cheap checks would have changed what one of the two indexes
 * believes without touching the other.
 *
 * The rule answers three lists in batch order so each caller can keep its own
 * bookkeeping: a build counts progress and records why a paper was skipped,
 * an append only wants the work. `sameIndexedFile` stays the single answer to
 * "has this file changed".
 *
 * Pure: no Electron, no filesystem, no clock, no promises.
 */
import { sameIndexedFile, type IndexedFileStamp } from './indexedFileRules'

/** The two fields the filter needs out of an `fs.Stats`. */
export interface BatchFileStamp {
  mtimeMs: number
  size: number
}

export interface BatchStat<D, S extends BatchFileStamp> {
  d: D
  st: S | null
}

export interface BatchPick<D, S extends BatchFileStamp> {
  /** Files to extract, in batch order, so the corpus offsets stay monotonic. */
  todo: { d: D; st: S }[]
  /** Files that are no longer where the library says they are. */
  missing: D[]
  /** Files whose cached entry still matches; no read is due. */
  unchanged: D[]
}

/**
 * `entries` is the index table the loop owns. `strictPath` is the append's
 * extra condition: a re-attached or renamed paper is a different file even
 * when its moment and size happen to agree, because its text is already in
 * the shared corpus under the old path.
 */
export function pickIndexBatch<
  D extends { id: string; localPdf?: string | null },
  S extends BatchFileStamp
>(
  stats: readonly BatchStat<D, S>[],
  entries: Readonly<Record<string, IndexedFileStamp | null | undefined>>,
  strictPath: boolean
): BatchPick<D, S> {
  const todo: { d: D; st: S }[] = []
  const missing: D[] = []
  const unchanged: D[] = []
  for (const { d, st } of stats) {
    if (!st) {
      missing.push(d)
      continue
    }
    const prev = entries[d.id]
    const file = strictPath ? (d.localPdf as string | undefined) : undefined
    if (sameIndexedFile(prev, Math.floor(st.mtimeMs), st.size, file)) {
      unchanged.push(d)
      continue
    }
    todo.push({ d, st })
  }
  return { todo, missing, unchanged }
}
