import {
  CITATION_COUNT_SOURCES,
  type CitationCountSource,
  type CitationCountsTable
} from './types'

/**
 * A full-library refresh is a bounded background job, not a start-up pull.
 *
 * The three anonymous services rate-limit shared callers, so the pool stays
 * as narrow as the other three-lane batches. A source that already answered
 * for a document is not asked again; a missing source is "not looked up",
 * never zero, so those are the only rows a refresh can add. The document
 * ceiling keeps a large library from turning one press into an unbounded
 * sequence of requests.
 *
 * This module is pure: the main process owns the DOI validation and the
 * network calls, and the window owns the progress bar.
 */

export const CITATION_REFRESH_LANES = 3
export const CITATION_REFRESH_MAX_DOCUMENTS = 6000

export interface CitationRefreshDocument {
  id: string
  doi?: string | null
}

export interface CitationRefreshTarget {
  documentId: string
  doi: string
  missingSources: readonly CitationCountSource[]
}

export function citationRefreshTargets(
  documents: readonly CitationRefreshDocument[],
  counts: CitationCountsTable
): CitationRefreshTarget[] {
  const targets: CitationRefreshTarget[] = []
  for (const document of documents) {
    if (!document.doi) continue
    const answers = counts[document.id] ?? {}
    const missingSources = CITATION_COUNT_SOURCES.filter((source) => !answers[source])
    if (!missingSources.length) continue
    targets.push({ documentId: document.id, doi: document.doi, missingSources })
    if (targets.length >= CITATION_REFRESH_MAX_DOCUMENTS) break
  }
  return targets
}
