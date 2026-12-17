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

export interface FolderPressEpoch {
  claim: (docId: string, folderId: string) => number
  isCurrent: (docId: string, folderId: string, at: number) => boolean
}

function pressKey(docId: string, folderId: string): string {
  return JSON.stringify([docId, folderId])
}

export function createFolderPressEpoch(): FolderPressEpoch {
  const latest = new Map<string, number>()
  let seq = 0
  return {
    claim: (docId, folderId) => {
      seq += 1
      latest.set(pressKey(docId, folderId), seq)
      return seq
    },
    isCurrent: (docId, folderId, at) => latest.get(pressKey(docId, folderId)) === at
  }
}
