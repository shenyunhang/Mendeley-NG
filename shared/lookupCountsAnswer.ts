/**
 * The counts a metadata lookup produced, kept apart from its candidate list.
 *
 * `createLookupFlights` caches the candidates so opening a details pane again
 * does not re-ask Crossref and arXiv. The citation counts are *not* part of
 * that answer: they are a local write, and the pane shows when they were read.
 * But the write has to stay reachable on a cache hit. A disk error, a 429 or
 * a closed window during the first lookup already had its candidates cached;
 * returning them early froze the "never queried" line until the entry fell out
 * of the LRU, and the retry button had no way to repair it.
 *
 * This small LRU holds the exact answers the lookup computed, including the
 * original `fetchedAt`, so every call to the handler can offer the same rows
 * to `recordCitationCounts`. `changedCitationSlots` makes the normal repeat
 * a no-op write, while a first attempt that never landed is retried with the
 * very timestamp the pane will display. No new network work, no new clock.
 *
 * Pure: no Electron, no network, no filesystem, no clock. The caller owns
 * the queue, the push and the failure sentence.
 */

import { normalizedAnswerCacheLimit } from './workQueueCeiling'

/** A little longer than the candidate LRU, so a cached candidate list never
 *  outlives the count rows that belong to it. */
export const LOOKUP_COUNTS_ANSWER_LIMIT = 32

export interface LookupCountsAnswers<A> {
  /** Insert or replace the answer for a key and make it most recently used. */
  remember: (key: string, answer: A) => void
  /** Read an answer and make it most recently used, or null when evicted. */
  for: (key: string) => A | null
  /** How many answers are held. */
  size: () => number
}

export function createLookupCountsAnswers<A>(
  limit: number = LOOKUP_COUNTS_ANSWER_LIMIT
): LookupCountsAnswers<A> {
  // `while (answers.size > cap)` is the only ceiling on this LRU; an injected
  // finite-but-absurd `limit` used to leave it unbounded in practice.
  const cap = normalizedAnswerCacheLimit(limit, 0)
  // Map iteration order is insertion order: delete-and-reinsert on a hit is
  // the whole LRU rule, with no timestamps or second index to maintain.
  const answers = new Map<string, A>()
  return {
    remember: (key, answer) => {
      if (cap === 0) return
      answers.delete(key)
      answers.set(key, answer)
      while (answers.size > cap) {
        const oldest = answers.keys().next()
        if (oldest.done) break
        answers.delete(oldest.value)
      }
    },
    for: (key) => {
      const hit = answers.get(key)
      if (hit === undefined) return null
      answers.delete(key)
      answers.set(key, hit)
      return hit
    },
    size: () => answers.size
  }
}
