import {
  reconcileSyncWrite,
  reconcileTrashIds
} from '../../shared/libraryReconcile'
import type { Doc, Folder, Library } from '../../shared/types'

/**
 * Which answer a full-library cache read is allowed to put on screen.
 *
 * Three actions in the app end with "read the whole library back": renaming
 * local PDFs and the two undo paths of a batch edit. While that invoke is in
 * flight the reader can star a paper, restore one from the trash or toggle a
 * folder, all of which edit the in-memory table directly. The old code ended
 * those chains with `setLib(res)`, a whole-table replacement taken from a
 * snapshot the main process read before the local edit was made. The star came
 * back unstarred, the restored paper disappeared, and the screen disagreed
 * with `library.json` until the next full read.
 *
 * A pull already answers this with the same three-way rule the main process
 * uses (`applyPull` in useLibrary). A plain cache read is the same shape:
 * `started` is the table when the read was sent, `proposed` is the file the
 * main process answered with, `current` is what is on screen now. Only when
 * a local write actually happened do we need to walk both tables at all;
 * otherwise the answer can be used as-is, which is the common case.
 *
 * Pure: no React, no IPC, no clock.
 */

export interface SnapshotTables {
  docs: readonly Doc[]
  folders: readonly Folder[]
}

export interface SnapshotRead {
  /** The ordinal of the last local write at the moment the read was sent. */
  writes: number
}

export interface LibrarySnapshotReads {
  claim: () => SnapshotRead
  localWrite: () => void
  needsReconcile: (claim: SnapshotRead) => boolean
  mayApply: (claim: SnapshotRead) => boolean
  dispose: () => void
  /** StrictMode mounts, cleans up and mounts the same hook instance again. */
  revive: () => void
}

/**
 * One controller per hook instance. `mayApply` covers the lifetime of the
 * hook, not the ordering of reads: two overlapping reads both reconcile
 * against the table as it is when they land, so the last answer wins only on
 * fields the reader did not touch, which is what either answer deserves.
 * A read that outlives its hook must not write into a tree that has gone.
 */
export function createLibrarySnapshotReads(): LibrarySnapshotReads {
  let writes = 0
  let alive = true
  return {
    claim: () => ({ writes }),
    localWrite: () => { writes++ },
    needsReconcile: (claim) => writes !== claim.writes,
    mayApply: () => alive,
    dispose: () => { alive = false },
    revive: () => { alive = true }
  }
}

/**
 * A row missing from the answered file is a deletion on the disk side, not a
 * signal to resurrect the local row. `reconcileTrashIds` derives that set from
 * the two tables so a cache read never has to ask GET /trash.
 */
export function snapshotDocsAnswer(
  started: readonly Doc[],
  proposed: readonly Doc[],
  current: readonly Doc[] | null
): Doc[] {
  return reconcileSyncWrite({
    started: [...started],
    proposed: [...proposed],
    current: current ? [...current] : null,
    trashedIds: reconcileTrashIds(proposed, started)
  })
}

export function snapshotFoldersAnswer(
  started: readonly Folder[],
  proposed: readonly Folder[],
  current: readonly Folder[] | null
): Folder[] {
  return reconcileSyncWrite({
    started: [...started],
    proposed: [...proposed],
    current: current ? [...current] : null,
    trashedIds: new Set<string>()
  })
}

/** Both tables answer the same question, and only the reconciled side owns
 *  the new `syncedAt`: the reader's local edits have no timestamp of their
 *  own, while the file does. */
export function snapshotLibraryAnswer(
  started: SnapshotTables | null,
  proposed: Library,
  current: SnapshotTables | null
): Library {
  return {
    docs: snapshotDocsAnswer(started?.docs ?? [], proposed.docs, current?.docs ?? null),
    folders: snapshotFoldersAnswer(
      started?.folders ?? [], proposed.folders, current?.folders ?? null
    ),
    syncedAt: proposed.syncedAt
  }
}

/**
 * Cheap enough to ask on every horizontal scroll event. A scroll event can
 * arrive more than once per frame, and writing the header's `scrollLeft`
 * forces a layout even when the number did not change. Keep the answer
 * synchronous: the header has to be above the rows in the same frame the
 * reader scrolled, not one animation frame later.
 */
export function shouldSyncHorizontalScroll(follower: number, source: number): boolean {
  return Number.isFinite(source) && follower !== source
}
