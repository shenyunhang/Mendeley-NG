/**
 * Which rows the cross-document notes pane opens with.
 *
 * Four doors read the whole annotation table: the mount read, the debounced
 * refresh after a burst of writes, the read that opens the notes pane, and
 * the re-read after a delete whose write may or may not have landed. The
 * epoch makes only the newest claim allowed to write the export menu's
 * shallow `anns` snapshot, but `openNotes` used its own captured `all` to
 * open the pane in both cases. A highlight drawn while the pane's read was
 * in flight reached the newer snapshot first, then the older answer opened
 * the pane with the highlight missing and deleted marks still on screen, and
 * that stale table stayed there until the pane was opened again.
 *
 * The rule is: a current answer owns both surfaces, a late one still opens
 * the pane but takes the rows the epoch winner already published. The pane
 * must open either way, because the press itself is not allowed to vanish.
 *
 * Pure: no React, no IPC, no clock.
 */
import { annotationRowsOrCurrent } from './annotationRowsAnswer'

/** A snapshot of the newest table the epoch allowed to land, kept outside
 *  React so a late answer can see it before the next commit runs. It also
 *  remembers the last identity handed to React, so four doors reading the
 *  same table on a quiet launch cannot repaint the whole window four times. */
export interface NotesPaneSnapshot<T> {
  publish: (rows: T[]) => T[]
  read: () => T[]
}

export function createNotesPaneSnapshot<T>(initial: T[]): NotesPaneSnapshot<T> {
  let rows = initial
  return {
    publish: (next) => { rows = annotationRowsOrCurrent(rows, next); return rows },
    read: () => rows
  }
}

export interface NotesPaneAnswer<T> {
  rows: T[]
  maySetAnns: boolean
}

export function notesPaneAnswer<T>(
  isCurrent: boolean,
  answer: T[],
  published: T[]
): NotesPaneAnswer<T> {
  return isCurrent
    ? { rows: answer, maySetAnns: true }
    : { rows: published, maySetAnns: false }
}
