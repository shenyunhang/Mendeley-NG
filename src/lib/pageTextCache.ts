/**
 * A bounded home for the text pulled out of a PDF while finding a word.
 *
 * `findInPage` caches the text runs of every page it has read, so a second
 * query never asks pdf.js for the same page twice. That cache used to be a
 * bare Map with no ceiling: one Ctrl+F over a thousand-page book kept a
 * TextRun object for every character of every page alive in the renderer
 * until the paper changed. A search is a one-pass walk in page order, so an
 * LRU window keeps the recent pages (and the pages the reader is looking at)
 * without holding the whole book.
 *
 * Two budgets are needed: a dense two-column page can hold far more runs than
 * ten ordinary ones, so a page count alone does not bound the memory. The
 * character cost is injected, which keeps this module free of pdf.js types
 * and lets the rule be checked in Node with plain strings.
 */

/** The shape a page reader needs. A plain Map still satisfies it. */
export interface PageTextStore<T> {
  get(page: number): T | undefined
  set(page: number, value: T): void
  clear(): void
}

/** A whole journal issue is scanned in one pass; 64 pages is already more
 *  than a reader can have on screen or revisit before the walk moves on. */
export const FIND_TEXT_CACHE_PAGES = 64

/** About 4 MB of UTF-16 text plus the run objects around it, which is the
 *  same order as one full-page bitmap in the neighbouring prefetch cache. */
export const FIND_TEXT_CACHE_CHARS = 2_000_000

import { normalizedAnswerCacheLimit } from '../../shared/workQueueCeiling'

/** An injected character budget is a byte-scale number, not a slot count, so
 *  the production budget itself is its only sensible ceiling. A non-finite
 *  value is worse than a large one: `cost > Infinity` and `chars > NaN` are
 *  both false, which turns the eviction loop below into a no-op. [推断] */
function normalizedTextCharBudget(raw: number): number {
  return Number.isFinite(raw) && (raw as number) > 0
    ? Math.min(FIND_TEXT_CACHE_CHARS, Math.floor(raw as number))
    : FIND_TEXT_CACHE_CHARS
}

/** Character count of one page's text runs, used as the memory cost. */
export function textRunChars(runs: readonly { str?: string }[]): number {
  let n = 0
  // pdf.js answers `str?: string`; the main-process indexers pass the same
  // items to this rule without filtering, so an absent run is a zero-cost
  // one rather than a TypeError on the joining path.
  for (const run of runs) n += run.str?.length ?? 0
  return n
}

export class BoundedPageTextCache<T> implements PageTextStore<T> {
  /** Map iteration order is insertion order: deleting and re-inserting a hit
   *  is the whole LRU rule, with no timestamps or second index to maintain. */
  private readonly pages = new Map<number, { value: T; cost: number }>()
  private chars = 0
  private retired = false
  private readonly maxPages: number
  private readonly maxChars: number

  constructor(
    private readonly costOf: (value: T) => number,
    maxPages: number = FIND_TEXT_CACHE_PAGES,
    maxChars: number = FIND_TEXT_CACHE_CHARS
  ) {
    // Both budgets are injected by the caller and are the only thing between
    // a Ctrl+F walk and the renderer's heap. Normalise them once, in the same
    // place every other answer cache does, so a finite-but-absurd `1e9` can
    // no longer turn this class's "bounded home" into a bare Map.
    this.maxPages = normalizedAnswerCacheLimit(maxPages, FIND_TEXT_CACHE_PAGES, 1)
    this.maxChars = normalizedTextCharBudget(maxChars)
  }

  get size(): number {
    return this.pages.size
  }

  get charCount(): number {
    return this.chars
  }

  get(page: number): T | undefined {
    const hit = this.pages.get(page)
    if (!hit) return undefined
    this.pages.delete(page)
    this.pages.set(page, hit)
    return hit.value
  }

  set(page: number, value: T): void {
    if (this.retired) return
    const measured = this.costOf(value)
    const cost = Math.max(0, Number.isFinite(measured) ? measured : 0)
    const old = this.pages.get(page)
    if (old) {
      this.chars -= old.cost
      this.pages.delete(page)
    }
    // One page larger than the whole budget must not evict every other page
    // and then still hold the book in memory. That page is simply re-read.
    if (cost > this.maxChars) return
    this.pages.set(page, { value, cost })
    this.chars += cost
    while (this.pages.size > Math.max(1, this.maxPages) || this.chars > this.maxChars) {
      const oldest = this.pages.keys().next()
      if (oldest.done) break
      const slot = this.pages.get(oldest.value)!
      this.pages.delete(oldest.value)
      this.chars -= slot.cost
    }
  }

  clear(): void {
    this.pages.clear()
    this.chars = 0
  }

  // 普通清空后仍可复用；离开文档后，在途的 getTextContent 也不能再填回缓存。
  retire(): void {
    this.retired = true
    this.clear()
  }
}
