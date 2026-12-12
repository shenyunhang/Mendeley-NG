/**
 * Two clocks for the references entry table, because its two cached answers
 * go stale for different reasons.
 *
 * `sortedDocIds` caches only the key order: replacing the value of an id
 * leaves the order untouched, so a content write during a build need not
 * re-sort several thousand keys before the next keystroke can be answered.
 * `countIndexed` caches a number derived from values, so it must follow every
 * content write. Both clocks advance when a cache is adopted from disk or a
 * key is pruned, since those change the key set.
 *
 * Pure counters, so the interleaving can be tested without pdf.js or a disk.
 */

export function bumpForEntrySet(version: number, existed: boolean): number {
  return existed ? version : version + 1
}

export interface VersionedCount {
  version: number
  count: number
}

/** Return the count for this version, computing it only on a miss. The
 *  returned object is the cache to keep; on a hit it is the same object. */
export function cachedCount(
  cached: VersionedCount | null,
  version: number,
  compute: () => number
): VersionedCount {
  if (cached?.version === version) return cached
  return { version, count: compute() }
}
