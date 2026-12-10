/**
 * Which generation of the full-text corpus an asynchronous read belongs to.
 *
 * The corpus is a single lower-cased string, tens to hundreds of megabytes,
 * cached in the main process. Builds and appends append to `fulltext.dat`
 * and then drop the cache so the next search reads the file they just wrote.
 * A `fsp.readFile` that started before such a drop can settle afterwards:
 * caching its answer installs the *old* corpus over a fresh offset table,
 * whose entries now point past the end of the string. Every newly indexed
 * paper then stays invisible to search for the rest of the session, and the
 * stale string is never released.
 *
 * `metaGeneration` already did this for the offset table. This is the same
 * rule for the text it describes, kept pure so the interleaving can be
 * tested without a real corpus or a real thread pool.
 */
export interface CorpusGeneration {
  value: number
}

export function makeCorpusGeneration(): CorpusGeneration {
  return { value: 0 }
}

/** Called at every deliberate invalidation, before the cache is cleared. */
export function invalidateCorpusGeneration(g: CorpusGeneration): number {
  g.value++
  return g.value
}

/** Only a read that started in the current generation may fill the cache. */
export function corpusReadIsCurrent(g: CorpusGeneration, startedAt: number): boolean {
  return g.value === startedAt
}
