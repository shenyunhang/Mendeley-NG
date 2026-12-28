/**
 * The indexed draft behind one batch of queued library edits.
 *
 * `library.json` holds about 5,700 rows. A batch of small edits used to give
 * every mutator a fresh copy of the whole docs array and then let it run its
 * own `findIndex`, so a hundred stars or field patches paid a hundred full
 * table scans plus a hundred array copies, all inside one synchronous block
 * on the main process event loop. Reads of the cache are already O(1) through
 * the renderer's `docsById`; writes were the last place still walking rows.
 *
 * The draft keeps one `id -> row number` Map for the whole batch and rebuilds
 * it only when the array identity changes (an ordering or shape edit), which
 * is exactly when it can no longer be trusted. `replaceDoc` writes one cell
 * in place and records an O(1) undo entry, so a mutator that throws halfway
 * still cannot leave a half-applied edit behind: `rollback` restores those
 * cells, and the queue restores the array references around them.
 *
 * This module is deliberately pure: no Electron, no filesystem, no clock.
 * The queue decides when to yield and when to persist; the draft only decides
 * where a row is and how to undo one edit.
 */

import { rowsIdentityChanged } from './rowIdentity'

export interface IndexedRow {
  id: string
}

export interface WriteLibraryLike<T extends IndexedRow> {
  docs: T[]
}

export interface LibraryWriteDraft<T extends IndexedRow> {
  /** -1 when absent, the same answer `docs.findIndex` used to give. */
  indexOfDoc(id: string): number
  hasDoc(id: string): boolean
  docById(id: string): T | undefined
  /** Replace one row in O(1); returns the new row, or undefined when absent. */
  replaceDoc(id: string, change: (row: T) => T): T | undefined
  /** Shape edit: copy the array, drop the row and invalidate the index. */
  removeDoc(id: string): boolean
  /** Append without invalidating the index: earlier positions do not move. */
  addDoc(row: T): void
  /** Failure isolation for one mutator. */
  begin(): void
  commit(): void
  rollback(): void
  /** Diagnostics and tests: how many O(rows) index builds the batch paid. */
  rebuilds(): number
  /** How many rows this batch actually wrote. A `replaceDoc` that hands back
   *  the same row is a no-op, and a whole batch of no-ops is not worth
   *  stringifying twelve megabytes for. */
  writes(): number
}

/** A batch lets queued IPC and progress events through every eight mutators. */
export const WRITE_BATCH_YIELD_EVERY = 8

/** How many event-loop turns a batch of `length` mutators needs. */
export function yieldsForBatch(length: number, every = WRITE_BATCH_YIELD_EVERY): number {
  if (!Number.isFinite(length) || length <= 0 || !Number.isFinite(every) || every <= 0) return 0
  // `writeYieldPoints` already stops describing gaps at MAX_WRITE_YIELD_POINTS.
  // The count has to agree with that description or a batch whose injected
  // length is enormous reports millions of turns it never takes.
  return Math.min(MAX_WRITE_YIELD_POINTS, Math.floor((length - 1) / every))
}

/**
 * Where a batch gives the event loop a turn.
 *
 * `yieldsForBatch` only counts the gaps between mutators. The batch's other
 * synchronous block is the write itself — `libraryForWrite()` parses the
 * table at the head of the queue and `atomicWriteLibraryAsync()` stringifies
 * it at the tail — so a longer batch added turns in between while the two
 * ends stayed exactly as long. A turn before the stringify lets the IPC and
 * progress events that arrived during the mutators settle first, and a turn
 * after the rename lets the next queued job start on a fresh event loop turn.
 *
 * Pure description, so the queue's shape can be checked without a filesystem.
 */
export type WriteYieldPoint =
  | { at: 'mutator'; index: number }
  | { at: 'before-write'; index: number }
  | { at: 'after-write'; index: number }

/** The two turns that bracket the write, on top of the mutator gaps. */
export const WRITE_PHASE_YIELDS = 2

/** `yieldsForBatch` is O(1) pure counting, but `writeYieldPoints` describes
 *  every gap as an object and `store.ts` then `.filter().map()`s those into a
 *  Set. A finite-but-absurd injected `length` made that description array the
 *  largest allocation in the write path. Real batches are shortlists of edits;
 *  the named ceiling keeps the pure description bounded without changing the
 *  write-phase indices or the O(1) count rule. [推断] */
export const MAX_WRITE_YIELD_POINTS = 4096

export function writeYieldPoints(
  length: number,
  every = WRITE_BATCH_YIELD_EVERY
): WriteYieldPoint[] {
  const out: WriteYieldPoint[] = []
  if (!Number.isFinite(length) || length <= 0 || !Number.isFinite(every) || every <= 0) return out
  const n = Math.floor(length)
  const step = Math.max(1, Math.floor(every))
  for (let i = step; i < n && out.length < MAX_WRITE_YIELD_POINTS; i += step) {
    out.push({ at: 'mutator', index: i })
  }
  out.push({ at: 'before-write', index: n }, { at: 'after-write', index: n })
  return out
}

/**
 * Whether one mutator really changed the library.
 *
 * Indexed edits write a single cell in place, so identity of the docs array
 * says nothing about them; `writes()` counts those. Older `(lib)` mutators
 * replace the array or the folders array — a `filter` for a trash id that is
 * already gone, a `map` whose rows all come back unchanged — so the *rows*
 * have to be compared rather than the array reference. Only a batch with at
 * least one of these writes needs the atomic disk write at its tail.
 */
export function libraryWriteChanged<T extends IndexedRow>(
  before: { docs: T[]; folders: unknown[] },
  lib: { docs: T[]; folders: unknown[] },
  beforeWrites: number,
  afterWrites: number
): boolean {
  return (
    rowsIdentityChanged(before.docs, lib.docs) ||
    rowsIdentityChanged(before.folders, lib.folders) ||
    afterWrites > beforeWrites
  )
}

export function createLibraryWriteDraft<T extends IndexedRow>(
  lib: WriteLibraryLike<T>
): LibraryWriteDraft<T> {
  let indexed: T[] | null = null
  let byId: Map<string, number> | null = null
  let builds = 0
  let writes = 0
  let writesAtBegin = 0
  let undo: { array: T[]; at: number; row: T }[] = []

  /** First occurrence wins, exactly like `findIndex` on duplicate ids. */
  const index = (): Map<string, number> => {
    if (indexed !== lib.docs || !byId) {
      const next = new Map<string, number>()
      for (let i = 0; i < lib.docs.length; i++) {
        const id = lib.docs[i]?.id
        if (id !== undefined && !next.has(id)) next.set(id, i)
      }
      byId = next
      indexed = lib.docs
      builds++
    }
    return byId
  }
  const invalidate = (): void => {
    indexed = null
    byId = null
  }

  const indexOfDoc = (id: string): number => index().get(id) ?? -1

  return {
    indexOfDoc,
    hasDoc: (id) => indexOfDoc(id) >= 0,
    docById: (id) => {
      const at = indexOfDoc(id)
      return at < 0 ? undefined : lib.docs[at]
    },
    replaceDoc: (id, change) => {
      const map = index()
      const at = map.get(id)
      if (at === undefined) return undefined
      const before = lib.docs[at]!
      const after = change(before)
      undo.push({ array: lib.docs, at, row: before })
      // The no-op answer is legitimate: `folder:add` returns the same row
      // when the paper is already in that folder. Writing the cell again is
      // harmless, but recording it as a change would rewrite the whole file.
      if (after !== before) writes++
      lib.docs[at] = after
      if (after.id !== id) {
        map.delete(id)
        if (!map.has(after.id)) map.set(after.id, at)
      }
      return after
    },
    removeDoc: (id) => {
      const at = indexOfDoc(id)
      if (at < 0) return false
      const next = lib.docs.slice()
      next.splice(at, 1)
      lib.docs = next
      writes++
      invalidate()
      return true
    },
    addDoc: (row) => {
      const map = index()
      const next = lib.docs.slice()
      next.push(row)
      lib.docs = next
      if (!map.has(row.id)) map.set(row.id, next.length - 1)
      indexed = next
      writes++
    },
    begin: () => {
      undo = []
      writesAtBegin = writes
    },
    commit: () => {
      undo = []
    },
    rollback: () => {
      for (let i = undo.length - 1; i >= 0; i--) {
        const step = undo[i]!
        step.array[step.at] = step.row
      }
      // A mutator that threw must not count as a write, including the cell
      // writes it made before throwing.
      writes = writesAtBegin
      undo = []
      invalidate()
    },
    rebuilds: () => builds,
    writes: () => writes
  }
}
