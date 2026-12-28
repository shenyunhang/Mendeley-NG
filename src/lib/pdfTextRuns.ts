/**
 * Join the text runs pdf.js hands back for one page into one searchable line.
 *
 * pdf.js gives a page one run at a time in the order they sit on it, so a word
 * broken across two lines arrives as `genera-` then `tive`. Putting a space
 * between them is what turns "generative" into two words nobody can search
 * for — the single most common way a paper that is indexed still cannot be
 * found. A run ending in a hyphen is that line break, so it is joined without
 * a space. A real compound such as "state-of-the-art" stays inside one run,
 * and a continuation starting with a capital is left alone, so names split
 * across lines keep their hyphen.
 *
 * Pure: the indexer can ask several pages at once and still assemble their
 * text in page order, because nothing here depends on the previous page.
 */
import { FIND_TEXT_CACHE_CHARS, textRunChars } from './pageTextCache'

/** A run count alone does not bound the synchronous join: 100_000 runs can
 *  each carry a megabyte of `str`. The renderer's find/refs/meta consumers
 *  already charge the character cost of the same pdf.js answer against this
 *  budget; the two main-process indexers ask the same rule before they start
 *  concatenating, because their twenty-second parse clock cannot interrupt
 *  a synchronous loop. */
export function pageTextCharsAllowed(items: readonly { str?: string }[]): boolean {
  return textRunChars(items) <= FIND_TEXT_CACHE_CHARS
}

export function pageTextFromRuns(items: readonly { str?: string }[]): string {
  let page = ''
  for (const it of items) {
    const s = it.str
    if (!s) continue
    if (page.endsWith('- ') && /^[a-z]/.test(s)) page = page.slice(0, -2) + s + ' '
    else page += s + ' '
  }
  return page
}
