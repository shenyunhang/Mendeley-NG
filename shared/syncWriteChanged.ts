/**
 * Does a completed pull actually need to rewrite `library.json`?
 *
 * The default start-up sync is incremental and usually finds no cloud change.
 * It still runs the three-way reconcile at the head of the write queue — that
 * part must stay, because a local edit made while the network calls were in
 * flight has to survive. But the reconcile always answers with fresh arrays,
 * so `saveLibraryFromSync` could not tell "the same rows in a new array" from
 * a real edit and paid the full twelve-megabyte write, cache refill and IPC
 * answer every single launch.
 *
 * Only the rows decide. `syncedAt` is the watermark the next pull starts
 * from; leaving it where it is when nothing changed is safe because an
 * incremental pull already asks with a sixty-second overlap. A skipped write
 * returns the current rows, so the status line, the renderer reconcile and
 * the trash id set still see exactly what is on disk.
 *
 * Pure: no Electron, no filesystem, no clock.
 */

import { rowsIdentityChanged } from './rowIdentity'

export interface SyncWriteRows<T> {
  docs: readonly T[]
  folders: readonly unknown[]
}

export function syncAnswerChanged<T>(
  current: SyncWriteRows<T>,
  answer: SyncWriteRows<T>
): boolean {
  return (
    rowsIdentityChanged(current.docs, answer.docs) ||
    rowsIdentityChanged(current.folders, answer.folders)
  )
}
