/**
 * How often a page-by-page find walk may publish its answer.
 *
 * A find scan walks every page of the open paper and reports hits as it goes,
 * so a long document shows its first matches before the walk is over. The old
 * loop published on *every* page that had a hit, copying the whole accumulated
 * list each time. A common word in a thousand-page paper therefore copied a
 * growing array a thousand times and re-rendered the reader, its per-page hit
 * index and the continuous column a thousand times.
 *
 * The other two page-by-page walks in the reader already publish a screenful
 * at a time (`PAGE_BATCH_SIZE`); this rule lets the find walk share that
 * rhythm. The last page is left out on purpose: `finish` publishes the final
 * answer and opens the bar, so publishing there would be a duplicate render.
 * Opening the bar on the first hit stays with the caller — that is what gives
 * the blue boxes a name while the rest of the paper is still being read.
 *
 * Pure: no React, no pdf.js, no clock.
 */
import { PAGE_BATCH_SIZE } from './pageWalk'
import { walkPageCount } from '../../shared/readingPage'

export const FIND_PUBLISH_EVERY = PAGE_BATCH_SIZE

/** The single rule for a publish step. The lane planner (`findWalkBatches`),
 *  the beat counter (`countFindPublishes`) and the reader's walk all consume
 *  the same `every` value, so one non-finite or zero answer must not give the
 *  three of them different batch boundaries. An unusable step falls back to
 *  the shared constant, exactly as `createPageWalk` does for an unusable end. */
export function findStep(every: number = FIND_PUBLISH_EVERY): number {
  return Number.isFinite(every) && every > 0 ? Math.max(1, Math.floor(every)) : FIND_PUBLISH_EVERY
}

/** True when page `page` closes a publishable batch of the `1..lastPage` walk. */
export function shouldPublishFindHits(
  page: number,
  lastPage: number,
  every = FIND_PUBLISH_EVERY
): boolean {
  const step = findStep(every)
  return page > 0 && page < walkPageCount(lastPage) && page % step === 0
}
