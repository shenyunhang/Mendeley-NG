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
 * Insertion order is part of the answer, so `sameAnswerMap` decides rather
 * than a plain key count. Pure: no React, no Electron, no clock; the caller
 * owns the one cache instance per window.
 */
export function createCitationCountValuesCache() {
  let table: CitationCountsTable | null = null
  let answer: Map<string, number> | null = null
  return {
    values(next: CitationCountsTable): Map<string, number> {
      if (answer && table && table === next) return answer
      const built = new Map<string, number>()
      for (const [id, counts] of Object.entries(next)) {
        const primary = primaryCitationCount(counts)
        if (primary) built.set(id, primary.count)
      }
      table = next
      if (answer && sameAnswerMap(answer, built)) return answer
      answer = built
      return built
    }
  }
}
