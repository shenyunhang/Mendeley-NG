/**
 * One normalised copy of a reference-list entry, keyed by the row itself.
 *
 * The references cache used to store `text` and `hay = normaliseQuery(text)`
 * for every local PDF, which is the same prose twice in memory and twice in
 * every checkpoint of `references.json`. Dropping the stored copy would put
 * `normaliseQuery` back on the hot path: both the exact scan and the near
 * fallback walk every entry on every keystroke.
 *
 * Entries are replaced as whole objects by a build, never mutated in place,
 * so a WeakMap keyed by the entry is exactly the invalidation rule the cache
 * already has: a fresh row computes once, an unchanged row answers from the
 * map, and a replaced row releases its old answer to the collector. Caches
 * written before the stored copy was removed still carry `hay`; reading it
 * preserves their answers without a rebuild.
 *
 * The normaliser is injected so this rule stays independent of the search
 * scope and can be tested with a counting stub.
 */

export interface RefHayEntry {
  text: string
  /** Present only in caches written before the duplicate copy was retired. */
  hay?: string
}

export function createRefHay(normalise: (text: string) => string) {
  const answers = new WeakMap<object, string>()
  return (entry: RefHayEntry): string => {
    if (entry.hay !== undefined) return entry.hay
    const cached = answers.get(entry)
    if (cached !== undefined) return cached
    const value = normalise(entry.text)
    answers.set(entry, value)
    return value
  }
}
