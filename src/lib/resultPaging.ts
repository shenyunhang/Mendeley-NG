import { RESULT_MAX_SHOWN, capShownLimit } from './resultCap'
import { MAX_SEARCH_QUERY } from '../../shared/ipcInputCaps'

/**
 * A window over a long result list, as a pure rule.
 *
 * The full-text panel renders one row per paper plus up to four hit rows per
 * paper. A one-character query over a large library can match thousands of
 * papers, and mapping the whole answer in one commit put tens of thousands of
 * DOM nodes on the main thread; the catalogue itself is virtualised for the
 * same reason. This draws the first page and offers one press for the next.
 *
 * Resetting on a query change happens during render by comparing the key the
 * stored page was opened for: an effect would draw the whole old window once
 * before clearing it, which is precisely the stall this is meant to avoid.
 */

/** Rows of the answer drawn per press. Small enough for a fast first paint,
 *  large enough that the common answer needs no second click. */
export const RESULT_PAGE_SIZE = 40

/** The folder tree's own first window. A folder row is a name, a count and a
 *  twisty, unlike a result card with up to four snippets, so the tree can
 *  hold far more rows before the pager is worth showing. Kept separate from
 *  RESULT_PAGE_SIZE so changing the tree never widens the hit panes. */
export const FOLDER_PAGE_SIZE = 256

export interface ResultPage {
  /** The query this window answers. A different key means a fresh first page. */
  key: string
  limit: number
}

export function firstPage(key: string, size = RESULT_PAGE_SIZE): ResultPage {
  return { key, limit: size }
}

/** The identity of one answer, built from every control that changes it.
 *
 *  The full-text and references panels answer one query. The annotation,
 *  trash and duplicate panes answer a combination of a filter, a checkbox
 *  and a "show dismissed" switch; forgetting one of them leaves an expanded
 *  window open over a brand-new answer, which is both a stale first paint
 *  and the very stall the window exists to avoid. A separator the user can
 *  never type keeps two filters from composing into the same key. */
/** Ten panes build a key from at most five controls. The cap is only an
 *  allocation bound for a caller that spreads a whole answer into `parts`;
 *  no real call site comes near it. [推断] */
const MAX_PAGING_KEY_PARTS = 16

export function pagingKey(...parts: (string | number | boolean)[]): string {
  // `query`/`deferredFilter` are reader input, and `doc.id` is an answer
  // from the local table. Both already have their own domain upstream; this
  // keeps the identity string itself bounded and free of an injected
  // `NaN`/`Infinity` that would make two different answers compare equal.
  return parts.slice(0, MAX_PAGING_KEY_PARTS).map((p) => {
    if (typeof p === 'string') return p.slice(0, MAX_SEARCH_QUERY)
    if (typeof p === 'number') return Number.isFinite(p) ? String(p) : '?'
    return String(p)
  }).join('\u0000')
}

/** How many rows belong on screen, clamped to the answer and to the
 *  shared ceiling. Ten panes call this, so the cap lives in one rule. */
export function shownLimit(page: ResultPage, key: string, total: number, size = RESULT_PAGE_SIZE): number {
  const limit = page.key === key ? page.limit : size
  return capShownLimit(limit, total)
}

/** The next window, or null when the reader can see everything or has
 *  reached the ceiling. The pager's replacement is explained by the pane's
 *  own status line, not by a button that promises nothing. */
export function nextPage(page: ResultPage, key: string, total: number, size = RESULT_PAGE_SIZE): ResultPage | null {
  const shown = shownLimit(page, key, total, size)
  if (shown >= total || shown >= RESULT_MAX_SHOWN) return null
  return { key, limit: Math.min(total, shown + size, RESULT_MAX_SHOWN) }
}

/** What the "show more" press has to promise, without recomputing it at the
 *  call site (where it is easy to get off by one). At the ceiling this is
 *  zero, because no further press can reveal another row. */
export function remainingCount(page: ResultPage, key: string, total: number, size = RESULT_PAGE_SIZE): number {
  return Math.max(0, Math.min(total, RESULT_MAX_SHOWN) - shownLimit(page, key, total, size))
}
