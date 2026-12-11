import { normaliseQuery } from './searchScope'
import { queryMatches } from './searchMatch'

/**
 * The one rule behind a saved search's name, its sidebar count and the list
 * it opens.
 *
 * The name used to be built from every checked filter while `addSearch` only
 * remembered the star, and the sidebar count only asked about the star. So a
 * search saved as "未读" reopened with no "未读" checked, showed an unfiltered
 * count and listed every paper. Same display-value / effective-value split as
 * 171, 178 and 190. One rule now decides membership for the count; the name
 * and the restored filters both come from the same `filters` array.
 */
interface SavedSearchQuery {
  query: string
  starred: boolean
  filters?: string[]
}

export function savedSearchMatches<
  T extends { id: string; starred?: boolean; folder_uuids?: string[] | null }
>(
  d: T,
  s: SavedSearchQuery,
  testFor: (key: string) => ((d: T) => boolean) | undefined,
  haystack: Map<string, string>,
  folderIds: Set<string> | null,
  options?: {
    foldedHay?: Map<string, string>
    allowNear?: boolean
    /** Both are pure accelerators: the corpus-wide word gate and the
     *  prebuilt space-free form let a saved query with no possible near hit
     *  answer without splitting every paper into words. */
    corpusWords?: ReadonlySet<string>
    compactFoldedHay?: Map<string, string>
    /** The normalised term, prepared once per saved search by the caller.
     *  Without it this predicate used to trim, lowercase and regex-collapse
     *  the same string once for every (paper, saved search) pair: with the
     *  saved-search cap that is hundreds of thousands of regex passes for a
     *  badge that only ever needed one answer. */
    q?: string
  }
): boolean {
  // A saved query must be compared with the same normalised term the live
  // search box uses, or its sidebar count disagrees with the list it opens.
  // `allowNear` is computed once by the caller for the whole haystack; doing
  // it here would rescan every paper once per paper.
  const q = options?.q ?? normaliseQuery(s.query)
  if (s.starred && !d.starred) return false
  for (const k of s.filters ?? []) {
    const test = testFor(k)
    if (test && !test(d)) return false
  }
  if (folderIds && !(d.folder_uuids ?? []).some((f) => folderIds.has(f))) return false
  if (q && !queryMatches(
    haystack.get(d.id) ?? '',
    q,
    options?.allowNear === true,
    options?.foldedHay?.get(d.id),
    options?.corpusWords,
    options?.compactFoldedHay?.get(d.id)
  )) {
    return false
  }
  return true
}
