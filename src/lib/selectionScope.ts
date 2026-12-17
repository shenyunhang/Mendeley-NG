/**
 * The row a details-pane action started under, and what its late answer may
 * still say about it.
 *
 * `createDocumentScope` already answers "is the document that started this
 * still the one shown?" for the panel's own async actions. App's two cloud
 * actions start under the same row but live outside the panel, so they were
 * the only two without an epoch. A trash confirm closes before the cloud
 * invoke is sent, which leaves up to `IPC_CLOUD_ACTION_TIMEOUT_MS` where the
 * table is clickable again: select paper B while `trashDoc(A)` is in flight
 * and A's answer used to call `setSelId(null)`, closing B's details pane.
 * Its failure line said "this item is still in your library" while B was on
 * screen, so the reader could not tell which paper had failed.
 *
 * Two separate questions, deliberately not one boolean: the library edit is
 * real whatever happened on screen, while clearing the selection and naming
 * "this item" are statements about the *current* row. A pure epoch, not a
 * value comparison, because A -> B -> A must not look like never having
 * left A. `switchTo` is called during render for the same reason as the
 * panel's scope: an effect-updated ref is one commit behind every promise
 * that resolves in that commit.
 *
 * Pure: no React, no IPC, no clock.
 */
import { createDocumentScope } from './documentScope'

export interface SelectionScope {
  switchTo: (selId: string | null) => void
  isCurrent: (selId: string, epoch: number) => boolean
  current: () => string | null
  epoch: () => number
}

export function createSelectionScope(): SelectionScope {
  const scope = createDocumentScope('')
  return {
    switchTo: (id) => scope.switchTo(id ?? ''),
    isCurrent: (id, at) => scope.isCurrent(id, at),
    current: () => scope.current() || null,
    epoch: () => scope.epoch()
  }
}

export interface SelectionAnswer {
  /** The answer may dismiss the details pane because the row is still shown. */
  clearSelection: boolean
  /** The answer may say "this item" instead of a selection-free error line. */
  mentionThis: boolean
}

/**
 * `at` is `epoch()` captured before the first await. Both rights are lost
 * together: a stale answer can still apply its row edit, but it cannot speak
 * for the row the reader is looking at now.
 */
export function selectionAnswer(
  id: string,
  at: number,
  currentId: string | null,
  currentEpoch: number
): SelectionAnswer {
  const stillHere = currentId === id && at === currentEpoch
  return { clearSelection: stillHere, mentionThis: stillHere }
}
