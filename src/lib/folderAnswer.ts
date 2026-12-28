import { normalizedAnswerCacheLimit } from '../../shared/workQueueCeiling'

/**
 * Which folder toggle is still allowed to write its row edit.
 *
 * The details pane owns the busy flag and a 60-second ceiling on
 * `onToggleFolder`. When the ceiling fires, the chips unlock and the pane
 * shows a retryable line, but the invoke in App cannot be cancelled: it may
 * still answer a minute later. A second press on the same chip in the meantime
 * sends the opposite request. If the first answer lands last, App used to
 * apply the first toggle to the row after the second one had already been
 * written to the cache, so the chip and the folder tree said different things.
 *
 * A selection epoch is not the right gate here: the library edit is real
 * whatever is on screen, and a reader who switched papers and came back
 * should still see the folder change that really landed. Only another press
 * on the same paper-and-folder pair supersedes an in-flight one. A missing
 * key means no press ever claimed it, so an answer without a claim never
 * writes the row.
 *
 * Pure: no React, no IPC, no clock.
 */

/** How many distinct paper-and-folder pairs keep their last press number.
 *  App owns one epoch for its whole life, and a Map of `(docId, folderId)`
 *  keys would otherwise grow with every chip the reader ever pressed. Map
 *  iterates in insertion order, so the oldest entry is the least recently
 *  claimed pair; an answer for an evicted pair is stale by definition and
 *  must not write its row. */
export const FOLDER_PRESS_EPOCH_KEYS = 256

export interface FolderPressEpoch {
  claim: (docId: string, folderId: string) => number
  isCurrent: (docId: string, folderId: string, at: number) => boolean
}

function pressKey(docId: string, folderId: string): string {
  return JSON.stringify([docId, folderId])
}

export function createFolderPressEpoch(
  cap = FOLDER_PRESS_EPOCH_KEYS
): FolderPressEpoch {
  const latest = new Map<string, number>()
  let seq = 0
  return {
    claim: (docId, folderId) => {
      seq += 1
      const key = pressKey(docId, folderId)
      // Re-claiming a pair moves it to the end, so a long-lived chip does
      // not get evicted just because other chips were pressed since.
      latest.delete(key)
      latest.set(key, seq)
      // A finite-but-absurd cap would undo the bounded window this Map exists
      // for; the shared answer-cache ceiling keeps injected test values small.
      // A non-finite cap used to answer 0, which skipped eviction entirely
      // and left the table unbounded, so it falls back to the named default.
      const room = normalizedAnswerCacheLimit(cap, FOLDER_PRESS_EPOCH_KEYS, 1)
      if (room > 0 && latest.size > room) {
        const oldest = latest.keys().next()
        if (!oldest.done) latest.delete(oldest.value)
      }
      return seq
    },
    isCurrent: (docId, folderId, at) => latest.get(pressKey(docId, folderId)) === at
  }
}
