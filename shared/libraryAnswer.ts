/**
 * Does a whole-library answer actually say something new?
 *
 * `syncAnswerChanged` can compare document references in the main process:
 * an incremental pull retains unchanged document rows. Folders are fetched
 * afresh and use the value gate here on both sides. A renderer answer has crossed
 * structured clone, so every row is a fresh object and a reference gate would
 * answer "changed" on every launch. `sameJsonValue` asks the question the
 * disk would ask instead, one row at a time, without building the 12 MB
 * string either.
 *
 * Two full-library reads reach React this way: the quiet start-up pull, which
 * usually finds nothing, and the read-back after a rename or an undo. Both
 * used to build fresh `docs` / `folders` arrays and a fresh `Library`, which
 * invalidated every memo App derives from `lib`: the id map, the four search
 * haystacks, the folder tree, the sort order, the filtered index and the
 * selected row. A value-identical answer can leave the object on screen
 * alone; `syncedAt` has no reader in the renderer and the main process keeps
 * its own watermark for the next incremental pull.
 *
 * The comparison is deliberately per row and bounded. An unexpectedly deep or
 * exotic row answers "changed" and takes the old always-reconcile path, so a
 * heuristic can never silently swallow a real edit. Pure: no React, no IPC,
 * no clock.
 */

import { sameJsonValue } from './jsonValue'
import type { Library } from './types'

export interface LibraryTables {
  docs: readonly unknown[]
  folders: readonly unknown[]
}

/** A document's authors and identifiers are arrays of small objects. */
const DOC_ROW_DEPTH = 8
const FOLDER_ROW_DEPTH = 4

function rowsChanged(current: readonly unknown[], answer: readonly unknown[], depth: number): boolean {
  if (current === answer) return false
  if (current.length !== answer.length) return true
  for (let i = 0; i < current.length; i++) {
    if (!sameJsonValue(current[i], answer[i], depth)) return true
  }
  return false
}

/** `null` current means the first read of the session, which is always news. */
export function libraryAnswerChanged(
  current: LibraryTables | null | undefined,
  answer: LibraryTables
): boolean {
  if (!current) return true
  return (
    rowsChanged(current.docs, answer.docs, DOC_ROW_DEPTH) ||
    rowsChanged(current.folders, answer.folders, FOLDER_ROW_DEPTH)
  )
}

/** The rows to show for an answer that was already reconciled. */
export function libraryAnswerOrCurrent<T extends Library | null>(
  current: T | undefined,
  answer: Library
): Library {
  return !libraryAnswerChanged(current, answer) && current ? current : answer
}

/**
 * The folder list has a second React state of its own, so the gate above is
 * not enough: App edits `folders` in place and can legitimately be one folder
 * ahead of `lib.folders`. A quiet launch, a manual sync, a local cache read
 * back and a rename's read-back all used to hand that state a fresh array of
 * the very same folder rows. Eight memos key off `folders` or the tree built
 * from it, including two O(5,700) full-library counts, so an unchanged answer
 * repainted the entire window for no reason.
 *
 * The updater form matters: only the state that React actually holds can be
 * handed back to bail out of a render. The reconcile still runs in front of
 * this gate, and a value-different answer is taken verbatim, so a local edit
 * made while the read was in flight keeps its old priority.
 */
export function folderAnswerChanged<T>(
  current: readonly T[],
  answer: readonly T[]
): boolean {
  return rowsChanged(current, answer, FOLDER_ROW_DEPTH)
}

/** The folder rows to show for a value-identical answer. */
export function folderAnswerOrCurrent<T>(current: T[], answer: T[]): T[] {
  return folderAnswerChanged(current, answer) ? answer : current
}
