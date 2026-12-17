import type { SyncStatus } from '../../shared/types'

/**
 * How often a pull is allowed to repaint the whole window with a count.
 *
 * `sync:status` is not one answer per pull. `collectPaged` calls `onPage`
 * after every page, and the Mendeley API answers 100 documents per page, so
 * a full pull of a few thousand papers publishes a few dozen statuses that
 * differ only in `done`. Each one reaches `setStatus` in `useLibrary`, which
 * lives in App: the whole five-thousand-line component body, its memo
 * dependency checks and every child's render decision run again for a
 * number the reader cannot act on. The start-up pull is quiet but takes the
 * same path, so the cost is paid on every launch with a large library.
 *
 * The count side of long runs already has one rule in
 * `shared/progressSteps.ts`, but that rule needs a known total and a caller
 * that decides when to push. This channel has neither: `total` is 0 for
 * document pages and the main process decides when to send. So the ceiling
 * belongs at the *receiving* end, and the answer has to be a predicate over
 * the last status that actually reached React, not over the last IPC message.
 *
 * Everything except the counting phase is published as before: the phase
 * changes are the reader's only progress through folders, PDF matching and
 * the final summary, the `done` phase owns the 12-second retirement timer,
 * and `error` clears the row. Within `documents`, the first positive count
 * is worth one push (an incremental pull may never reach a whole step),
 * a restarted or backwards count is worth one push, and after that only
 * crossing a step boundary is. Dropping a push also means not clearing or
 * re-arming a retirement timer, which only the `done` phase installs.
 *
 * Pure: no React, no IPC, no clock.
 */

/** 500 documents is five API pages. A 5,691-paper pull publishes about a
 *  dozen counts instead of 57, and a 500-paper incremental pull still moves
 *  the line once. */
export const SYNC_STATUS_COUNT_STEP = 500

function countOf(value: number | null | undefined): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value as number)) : 0
}

/** Whether `next` says something the reader has not already been shown. */
export function syncStatusShouldPublish(
  previous: SyncStatus | null,
  next: SyncStatus
): boolean {
  if (previous === null) return true
  if (previous.phase !== next.phase) return true
  if (next.phase !== 'documents') return true
  if ((previous.message ?? '') !== (next.message ?? '')) return true
  const before = countOf(previous.done)
  const after = countOf(next.done)
  // A status from an older build that carries no count is not a count of
  // zero: publishing it would put 「正在拉取文献…」 back over a real number.
  if (!Number.isFinite(next.done)) return false
  if (after === before) return false
  // The first count, a new run starting over, and a count that went
  // backwards are all changes to the sentence, not just to the number.
  if (before === 0 || after < before) return true
  return Math.floor(after / SYNC_STATUS_COUNT_STEP) !==
    Math.floor(before / SYNC_STATUS_COUNT_STEP)
}

export interface SyncStatusPublisher {
  /** Answers once, and remembers the answer only when it was published. */
  shouldPublish: (next: SyncStatus) => boolean
  /** A new subscription starts with no earlier status to compare against. */
  reset: () => void
}

/** One publisher per hook instance. The ref that owns it survives the
 *  renders caused by the statuses it lets through. */
export function createSyncStatusPublisher(): SyncStatusPublisher {
  let last: SyncStatus | null = null
  return {
    shouldPublish: (next) => {
      if (!syncStatusShouldPublish(last, next)) return false
      last = next
      return true
    },
    reset: () => { last = null }
  }
}
