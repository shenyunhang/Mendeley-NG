import { createCommandEpoch } from './commandEpoch'

/**
 * Which read of the notes table is allowed to replace the window's snapshot,
 * and which reads are worth starting at all.
 *
 * `DocumentNotes` answers `text()`, the notes haystack, the export menu and the
 * cross-document notes pane from one `saved` object. Three doors can write it:
 * the first read, the focus reload that picks up an edit made in another
 * window, and the local `save()` that updates the object as soon as the cloud
 * write is acknowledged. `notes:load` has no cancellation, so a slow focus
 * reload that started before a save can land *after* it and put the old table
 * back: the note the reader just wrote disappears from search, export and the
 * notes pane, even though it is on disk. Two focus events in quick succession
 * used to start two reads whose answers could arrive in either order, and a
 * failed old read still put 「正在读取本地笔记…」/ the retry banner over a
 * table that had since been rescued by a newer read.
 *
 * Claiming a generation when the read *starts* makes the newest read the only
 * one that may answer; a local save observes the counter because it is a real
 * publication, newer than any read in flight. This is the same
 * `createCommandEpoch` the annotation reads and the full-text status reads use:
 * one rule for "which fire-and-forget answer is current". The second rule is
 * about the *start*: with one read already in flight, another focus reload can
 * add no information, so it must not start a second IPC round trip or become
 * the answer that invalidates the first.
 *
 * Pure: no React, no IPC, no clock, no DOM.
 */

export type NotesStatus = 'idle' | 'loading' | 'ready' | 'error'

export interface NotesAnswerEpoch {
  /** A read is starting; only the newest claim may write state. */
  claim: () => number
  /** A local save landed; every pending read is old news. */
  observe: () => void
  isCurrent: (generation: number) => boolean
  /** The pane is gone; every in-flight answer belongs to nothing now. */
  invalidate: () => void
}

export function createNotesAnswerEpoch(): NotesAnswerEpoch {
  const epoch = createCommandEpoch()
  return {
    claim: () => epoch.send(),
    observe: () => epoch.observe(),
    isCurrent: (generation) => epoch.isCurrent(generation),
    invalidate: () => epoch.observe()
  }
}

/**
 * Whether a read should start. `showLoading` is the one-shot initialisation:
 * it must not run again after the table is ready, and it must not stack on a
 * focus reload already underway. A plain reload may start from `error` — that
 * is exactly how the retry button gets a second answer — but still coalesces
 * with an in-flight read.
 */
export function notesReadShouldStart(
  inFlight: boolean,
  status: NotesStatus,
  showLoading: boolean
): boolean {
  if (inFlight) return false
  if (showLoading && (status === 'loading' || status === 'ready')) return false
  return true
}

export type NotesReadPhase = 'answer' | 'failure'

export interface NotesReadDecision {
  /** Replace the saved snapshot with the read's answer. */
  applySnapshot: boolean
  /** A status write, if the answer is allowed to move it at all. */
  status: 'ready' | 'error' | null
  /** Wake the `useSyncExternalStore` subscribers. */
  notify: boolean
  /** Let the caller's `.catch` see the raw reason. */
  reportFailure: boolean
}

/**
 * One answer for what a read may do when it settles. A stale answer does
 * nothing at all: it neither replaces the snapshot, nor changes status, nor
 * notifies React (which would rebuild the whole notes haystack), nor raises a
 * banner for a read nobody is waiting for anymore. An identical snapshot is
 * not a reason to notify, and a failure is only reported by the read that is
 * still current.
 */
export function notesReadDecision(
  current: boolean,
  phase: NotesReadPhase,
  snapshotChanged: boolean,
  statusReady: boolean
): NotesReadDecision {
  if (!current) return { applySnapshot: false, status: null, notify: false, reportFailure: false }
  if (phase === 'failure') return { applySnapshot: false, status: 'error', notify: true, reportFailure: true }
  const status: 'ready' | null = statusReady ? null : 'ready'
  return {
    applySnapshot: snapshotChanged,
    status,
    notify: snapshotChanged || status !== null,
    reportFailure: false
  }
}
