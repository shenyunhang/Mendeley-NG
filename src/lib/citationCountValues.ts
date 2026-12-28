import { primaryCitationCount, type CitationCountsTable } from '../../shared/types'
import { sameAnswerMap } from './documentIndexes'

/**
 * Keep the derived count Map still when the underlying answer did not say
 * anything new.
 *
 * The column and the `citation_count` sort need one number per document,
 * chosen by the shared source priority. A push carrying a new
 * `semantic-scholar` entry usually leaves that number alone, yet rebuilding
 * the Map changed its identity: `libraryOrder.sorted` re-walked 5763 rows,
 * the filtered index and `memo(DocTable)` all followed, and every visible
 * row recomputed its cell text. The comment on the original `useMemo`
 * promised a still identity; this is the value comparison that delivers it.
 *
 * The answer belongs to the table identity, not to one remembered table: a
 * strong `table` slot held the whole counts object (one row per document,
 * several sources each) after the reader had moved on to the next push. The
 * weak keys free each superseded table as soon as the renderer drops it,
 * while `lastAnswer` -- only the derived Map, not the table -- is the one
 * value-comparison slot the still-identity rule needs.
 *
 * Insertion order is part of the answer, so `sameAnswerMap` decides rather
 * than a plain key count. Pure: no React, no Electron, no clock; the caller
 * owns the one cache instance per window.
 */
export function createCitationCountValuesCache() {
  const answers = new WeakMap<CitationCountsTable, Map<string, number>>()
  let lastAnswer: Map<string, number> | null = null
  return {
    values(next: CitationCountsTable): Map<string, number> {
      const hit = answers.get(next)
      if (hit !== undefined) return hit
      const built = new Map<string, number>()
      // The read door admits at most 20,000 rows, but Object.entries()
      // materialises one tuple per row on every new table identity before
      // the value comparison can keep the old Map. Walk own keys directly:
      // same insertion order, same Map, no intermediate array.
      for (const id in next) {
        if (!Object.hasOwn(next, id)) continue
        const primary = primaryCitationCount(next[id])
        if (primary) built.set(id, primary.count)
      }
      if (lastAnswer && sameAnswerMap(lastAnswer, built)) {
        answers.set(next, lastAnswer)
        return lastAnswer
      }
      answers.set(next, built)
      lastAnswer = built
      return built
    }
  }
}
