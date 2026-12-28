/**
 * A find-walk boundary is only a render when the answer changed.
 *
 * `shouldPublishFindHits` opens a publish slot every eight pages so a long
 * paper shows its first matches early. The walk used to fill that slot on
 * every boundary regardless of whether any page since the last one had a
 * hit: each slot copied the whole accumulated hit list and re-rendered the
 * reader, its per-page hit index and the continuous column. A term that
 * occurs on three pages of a thousand-page paper still paid 124 identical
 * answers, and a common term paid 124 copies of a growing array.
 *
 * Holding one dirty bit between boundaries keeps the ascending rhythm, the
 * first-hit bar opening and the final `finish` answer exactly where they
 * were. A boundary with no new hit publishes nothing, because the answer it
 * would publish is the one already on screen.
 *
 * Pure: no React, no pdf.js, no clock.
 */

import { FIND_PUBLISH_EVERY, shouldPublishFindHits } from './findPublish'
import { walkPageCount } from '../../shared/readingPage'

export function createFindPublishBeat() {
  let dirty = false
  return {
    note(count: number): void {
      if (count > 0) dirty = true
    },
    shouldPublish(boundary: boolean): boolean {
      if (!boundary || !dirty) return false
      dirty = false
      return true
    }
  }
}

/** A value-for-value comparison of the old and new publish counts over one
 *  walk, for tests and for reasoning about a long paper without pdf.js. */
export function countFindPublishes(
  lastPage: number,
  hitPages: ReadonlySet<number>,
  every = FIND_PUBLISH_EVERY
): { boundaries: number; changed: number } {
  const beat = createFindPublishBeat()
  let boundaries = 0
  let changed = 0
  for (let page = 1; page <= walkPageCount(lastPage); page++) {
    if (hitPages.has(page)) beat.note(1)
    const boundary = shouldPublishFindHits(page, lastPage, every)
    if (boundary) boundaries++
    if (beat.shouldPublish(boundary)) changed++
  }
  return { boundaries, changed }
}
