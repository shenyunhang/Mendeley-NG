/**
 * Keep the offset-sorted entry table alive while a full-text build appends.
 *
 * `appendEntry` writes each paper's text at the end of the corpus, so its
 * `start` offset is monotonically non-decreasing and its id is new. Dropping
 * the sorted lookup on every paper meant that each 300 ms progress ping and
 * each keystroke during a six-minute build paid `Object.keys` plus an
 * O(N log N) sort of thousands of entries. Extending the cached array is
 * O(1); anything that breaks the invariant (a replacement, a rewind, a
 * foreign meta object) still has to invalidate it.
 *
 * Pure state rules: no disk, no timers, no Electron.
 */

export interface SortedEntryCache<E> {
  owner: object
  count: number
  list: [string, E][]
  /** Membership by id, so an append never walks the list to look for itself. */
  ids: Set<string>
}

export function makeSortedEntryCache<E>(
  owner: object,
  list: [string, E][]
): SortedEntryCache<E> {
  return { owner, count: list.length, list, ids: new Set(list.map(([id]) => id)) }
}

/** Extend in place and say whether the cache stayed valid. A false answer
 *  tells the caller to drop the cache and rebuild it on the next read. */
export function extendSortedEntryCache<E extends { start: number }>(
  cache: SortedEntryCache<E>,
  owner: object,
  id: string,
  entry: E
): boolean {
  if (cache.owner !== owner || cache.ids.has(id)) return false
  if (!Number.isFinite(entry.start)) return false
  const tail = cache.list[cache.list.length - 1]
  if (tail && entry.start < tail[1].start) return false
  cache.list.push([id, entry])
  cache.ids.add(id)
  cache.count += 1
  return true
}
