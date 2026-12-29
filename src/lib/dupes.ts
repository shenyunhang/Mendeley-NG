import type { Doc } from '../../shared/types'
import { norm, ratio } from '../../shared/text'

export interface DupeGroup {
  key: string
  reason: 'doi' | 'arxiv' | 'title'
  docs: Doc[]
}

/** The similarity two titles must reach before they are called the same
 *  paper. Kept beside the bound below because the bound is derived from it. */
export const FUZZY_TITLE_THRESHOLD = 0.9

/** `canReachTitleRatio` turns almost every pair into a cheap integer
 *  comparison, but a library whose titles are all the same length still
 *  passes the prune and builds an LCS table for each of O(n^2) pairs on the
 *  main thread. Cap the expensive evaluations, not the cheap ones, so a
 *  normal library's answer is byte-for-byte unchanged and a damaged or
 *  generated one takes a bounded prefix. [推断] */
const MAX_FUZZY_TITLE_COMPARISONS = 200_000

/**
 * Whether two normalised title lengths could possibly reach the threshold.
 *
 * `ratio` is `2 * LCS(A,B) / (|A|+|B|)` and `LCS` cannot exceed the shorter
 * string, so `2 * min / (min + max)` is a strict upper bound on the answer.
 * A pair whose lengths differ by more than about a fifth can never match at
 * 0.9, however similar their words look. Asking that before building the
 * rolling LCS table turns the fuzzy pass from O(pairs * |title|^2) into
 * O(pairs) cheap integer comparisons plus the few pairs that survive, with
 * exactly the same groups at the end.
 */
export function canReachTitleRatio(
  aLen: number,
  bLen: number,
  threshold = FUZZY_TITLE_THRESHOLD
): boolean {
  if (aLen <= 0 || bLen <= 0) return false
  const short = Math.min(aLen, bLen)
  const long = Math.max(aLen, bLen)
  return 2 * short >= threshold * (short + long)
}

const completeness = (d: Doc) =>
  [
    d.title,
    d.abstract,
    d.source,
    d.year,
    d.doi ?? d.identifiers?.doi,
    d.publisher,
    d.volume,
    d.issue,
    d.pages,
    d.citation_key,
    d.authors?.length ? 1 : 0,
    d.keywords?.length ? 1 : 0
  ].filter((x) => x !== undefined && x !== null && x !== '').length

/** Which one to keep: most complete record wins, and having the PDF on disk
 *  breaks ties, because that is the copy worth reading. */
export function pickKeeper(docs: Doc[]): Doc | undefined {
  return [...docs].sort((a, b) => {
    const c = completeness(b) - completeness(a)
    if (c) return c
    return (b.localPdf ? 1 : 0) - (a.localPdf ? 1 : 0)
  })[0]
}

/**
 * Group duplicates.  DOI and arXiv ids are exact and therefore conclusive;
 * titles are grouped by the same rule the metadata lookup uses, so a pair the
 * lookup would refuse to match never shows up here either.
 */
export function findDuplicates(docs: Doc[]): DupeGroup[] {
  const groups = new Map<string, DupeGroup>()
  const add = (key: string, reason: DupeGroup['reason'], d: Doc) => {
    const g = groups.get(key)
    if (g) g.docs.push(d)
    else groups.set(key, { key, reason, docs: [d] })
  }
  for (const d of docs) {
    const doi = (d.identifiers?.doi ?? d.doi ?? '').trim().toLowerCase()
    const arxiv = (d.identifiers?.arxiv ?? d.arxiv ?? '').trim().toLowerCase()
    if (doi) add('doi:' + doi, 'doi', d)
    else if (arxiv) add('arxiv:' + arxiv, 'arxiv', d)
    else if (d.title) add('title:' + norm(d.title), 'title', d)
  }
  // exact keys first, then fuzzy titles within the same year, which catches
  // the "same paper, punctuation differs" case
  const exact = [...groups.values()].filter((g) => g.docs.length > 1)
  const titled = [...groups.values()].filter((g) => g.reason === 'title' && g.docs.length === 1)
  const byYear = new Map<number, Doc[]>()
  for (const g of titled) {
    const d = g.docs[0]
    const y = d.year ?? 0
    const arr = byYear.get(y) ?? []
    arr.push(d)
    byYear.set(y, arr)
  }
  const fuzzy: DupeGroup[] = []
  let comparisons = 0
  let atCeiling = false
  for (const [year, list] of byYear) {
    if (atCeiling) break
    // `ratio` normalises both titles before measuring them, so these are the
    // very lengths the LCS table would be sized to.
    const lengths = list.map((d) => norm(d.title ?? '').length)
    const used = new Set<string>()
    for (let i = 0; i < list.length; i++) {
      if (used.has(list[i].id)) continue
      const cluster = [list[i]]
      used.add(list[i].id)
      for (let j = i + 1; j < list.length; j++) {
        if (used.has(list[j].id)) continue
        if (!canReachTitleRatio(lengths[i]!, lengths[j]!)) continue
        if (++comparisons > MAX_FUZZY_TITLE_COMPARISONS) { atCeiling = true; break }
        if (ratio(list[i].title ?? '', list[j].title ?? '') >= FUZZY_TITLE_THRESHOLD) {
          cluster.push(list[j])
          used.add(list[j].id)
        }
      }
      // A cluster cut in half by the ceiling is not an answer; stop before
      // publishing it and leave the bounded prefix already collected.
      if (atCeiling) break
      if (cluster.length > 1) {
        fuzzy.push({ key: `fuzzy:${norm(cluster[0].title ?? '')}:${year}`, reason: 'title', docs: cluster })
      }
    }
  }
  return [...exact, ...fuzzy].sort((a, b) => b.docs.length - a.docs.length)
}
