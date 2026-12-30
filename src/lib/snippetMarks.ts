import { markAllTerms, type Part } from './match'
import { normaliseQuery } from './searchScope'

/**
 * The one rule behind the marked word in both result panes.
 *
 * The full-text panel and the references panel share their CSS on purpose, so
 * a reader does not have to learn a second list. They used to disagree about
 * the simplest thing in that list: an exact hit was marked in one pane and
 * left plain in the other, and the pane that marked it looked for the query
 * with `indexOf`, which finds the first occurrence rather than the one the
 * index matched. Context before a hit often repeats the same term, so the
 * wrong word was highlighted.
 *
 * The offset travels with the hit now, in the folded snippet's own
 * coordinates. Cached hits written before that field existed have no offset,
 * and the old guess is still the honest fallback for them.
 */

/** Mark the run the index matched, or fall back to the first occurrence. */
export function markSnippet(
  text: string,
  query: string,
  matchOffset?: number,
  matchLength?: number
): Part[] {
  // Cached hits may carry a non-finite or fractional offset. `typeof number`
  // lets Infinity through, where `slice(Infinity, len)` silently drops the
  // mark instead of reaching the honest indexOf fallback below.
  const offset = Number.isSafeInteger(matchOffset) ? matchOffset : undefined
  const length = Number.isSafeInteger(matchLength) ? matchLength : undefined
  if (offset !== undefined && offset >= 0 && length !== undefined && length > 0) {
    const end = Math.min(text.length, offset + length)
    if (end > offset) {
      const pieces: Part[] = []
      if (offset > 0) pieces.push({ t: text.slice(0, offset), hit: false })
      pieces.push({ t: text.slice(offset, end), hit: true })
      if (end < text.length) pieces.push({ t: text.slice(end), hit: false })
      return pieces
    }
  }
  // The IPC and the index use the same normalisation; the snippet itself is
  // already normalised. Using the raw query here would silently lose the mark
  // on a term typed with two spaces.
  const q = normaliseQuery(query)
  const i = q.length ? text.toLowerCase().indexOf(q) : -1
  if (i < 0) return [{ t: text, hit: false }]
  const pieces: Part[] = []
  if (i > 0) pieces.push({ t: text.slice(0, i), hit: false })
  pieces.push({ t: text.slice(i, i + q.length), hit: true })
  if (i + q.length < text.length) pieces.push({ t: text.slice(i + q.length), hit: false })
  return pieces
}

/** A near hit has no verbatim query inside its snippet, so the index sends
 *  the words that really occur and all of them get marked. */
export function markNearSnippet(text: string, terms: string[]): Part[] {
  return markAllTerms(text, terms)
}

/** Both panes render the same answer for the same hit. */
export function hitSnippetParts(
  text: string,
  query: string,
  near?: boolean,
  terms?: string[],
  matchOffset?: number,
  matchLength?: number
): Part[] {
  return near && terms?.length
    ? markNearSnippet(text, terms)
    : markSnippet(text, query, matchOffset, matchLength)
}
