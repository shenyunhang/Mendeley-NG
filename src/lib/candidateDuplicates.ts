import type { Doc, MetaCandidate } from '../../shared/types'
import { normaliseQuery } from './searchScope'

/**
 * "Do I already have this paper?" as a lookup, not a scan.
 *
 * The identifier and title answers used to be produced by three `docs.some`
 * walks for every candidate. With a 200-query paste and a few thousand papers
 * that is millions of lower-casing, whitespace-folding and punctuation-
 * stripping operations, run once while resolving and again on every render
 * of the results — a checkbox that visibly hung on a large library.
 *
 * The library only changes when a paper is added, trashed or synced, so the
 * normalised answers can be built once into three sets. Nothing here imports
 * React: the index is a pure function of the docs, and the view owns the
 * `useMemo` that keeps it alive.
 */

export interface CandidateIndex {
  doi: Set<string>
  arxiv: Set<string>
  title: Set<string>
}

/** The same title folding the old comparison used, so the answer is unchanged. */
export function foldTitle(s: string): string {
  return (s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '')
}

function addNorm(set: Set<string>, value: string | undefined | null): void {
  const n = normaliseQuery(value ?? '')
  if (n) set.add(n)
}

export function buildCandidateIndex(docs: Doc[]): CandidateIndex {
  const doi = new Set<string>()
  const arxiv = new Set<string>()
  const title = new Set<string>()
  for (const d of docs) {
    addNorm(doi, d.identifiers?.doi ?? d.doi ?? '')
    addNorm(arxiv, d.identifiers?.arxiv ?? d.arxiv ?? '')
    const name = foldTitle(d.title ?? '')
    if (name) title.add(name)
  }
  return { doi, arxiv, title }
}

/** Identifier and title equality, both against the pre-built index. */
export function alreadyHave(c: MetaCandidate, index: CandidateIndex): boolean {
  const doi = c.patch.identifiers?.doi
  const arxiv = c.patch.identifiers?.arxiv
  if (doi) {
    const d = normaliseQuery(doi)
    if (d && index.doi.has(d)) return true
  }
  if (arxiv) {
    const a = normaliseQuery(arxiv)
    if (a && index.arxiv.has(a)) return true
  }
  const name = foldTitle(c.title ?? '')
  return !!name && index.title.has(name)
}
