/**
 * One haystack walk per haystack identity, instead of one per badge count.
 *
 * `prepareRules` has to know which normalised saved queries appear nowhere
 * in the whole corpus before it can allow a near match. That answer depends
 * on exactly two things: the haystack Map and the distinct set of queries.
 * The Map is already an identity-cached derivation, so a folder rename, a
 * saved-search edit, a scope switch or a star toggle leaves its identity
 * alone while `createSavedCountCounter` is asked for counts again. Without
 * this cache every one of those clicks rescanned a few thousand long search
 * strings once per still-possible query, only to reach the same booleans.
 *
 * The reference walk stays exported and is used by `countSavedSearches`, the
 * byte-for-byte model the counter's tests compare against. The cache only
 * decides when that walk has to run again.
 */

/** The distinct normalised queries with a non-empty haystack query. */
export function distinctQueries(queries: readonly string[]): string[] {
  return [...new Set(queries.filter((q) => !!q))]
}

/** A stable shape for the query set, in the order the rules were prepared. */
export function allowNearShape(queries: readonly string[]): string {
  return distinctQueries(queries).join('\u0001')
}

/** The queries that appear in no hay at all, so a near match is allowed. */
export function scanPendingQueries(
  haystack: ReadonlyMap<string, string>,
  queries: readonly string[]
): Set<string> {
  const pending = new Set(distinctQueries(queries))
  for (const hay of haystack.values()) {
    if (!pending.size) break
    for (const q of pending) if (hay.includes(q)) pending.delete(q)
  }
  return pending
}

export interface AllowNearCache {
  pendingFor(haystack: ReadonlyMap<string, string>, queries: readonly string[]): ReadonlySet<string>
  /** Number of full corpus walks actually performed. */
  scans(): number
}

/**
 * Remember the answer for one haystack object and one query shape. Nothing
 * holds a row or a Doc: the haystack Map is itself the freshness rule, so an
 * import or a note edit that rebuilds it is a miss on the next count.
 */
export function createAllowNearCache(): AllowNearCache {
  let lastHay: ReadonlyMap<string, string> | null = null
  let lastShape: string | null = null
  let lastPending: ReadonlySet<string> = new Set<string>()
  let walks = 0
  return {
    pendingFor(haystack, queries) {
      const shape = allowNearShape(queries)
      if (lastHay === haystack && lastShape === shape) return lastPending
      walks += 1
      lastPending = scanPendingQueries(haystack, queries)
      lastHay = haystack
      lastShape = shape
      return lastPending
    },
    scans() {
      return walks
    }
  }
}
