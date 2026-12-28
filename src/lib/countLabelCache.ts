/**
 * One bounded table of interpolated count sentences.
 *
 * The hit catalogues and the duplicate pane each hold a `useMemo` factory
 * keyed on the translator alone. Inside those factories the phrases that
 * depend on a number -- "还有 {n} 处…", "{n} 条", "再显示 {n} 组…" --
 * were kept in bare `Map<number, string>` tables so that forty rows sharing
 * two or three counts pay for two or three dictionary lookups instead of
 * forty. Seven such tables exist across `hitRowLabels` and `dupeRowLabels`.
 *
 * Their lifetime was the problem: the factory's answer lives as long as the
 * interface language, while the numbers on screen change with every query,
 * every page turn and every merge. A long session could add one entry per
 * distinct count to each table with no ceiling and no expiry. The sentences
 * themselves are cheap to build, so a small least-recently-used window keeps
 * the whole benefit of the cache and puts a fixed bound on it.
 *
 * Map iteration order is insertion order, so delete-and-reinsert on a hit is
 * the whole LRU rule: no timestamps, no second index. Same convention as
 * `pageTextCache.ts` and `shared/lookupFlights.ts`.
 *
 * Pure: no React, no DOM, no clock, no Electron.
 */
import type { Translator } from './i18n'
import { normalizedAnswerCacheLimit } from '../../shared/workQueueCeiling'

/** One screenful offers a few distinct counts; 64 covers a whole shortlist
 *  of pager sizes, group sizes and snippet leftovers with room to spare. */
export const COUNT_LABEL_CACHE_LIMIT = 64

export interface CountLabel {
  (n: number): string
  /** How many answers are held, for tests and audits. Not a live view. */
  size(): number
}

export function createCountLabelCache(
  t: Translator,
  key: string,
  limit: number = COUNT_LABEL_CACHE_LIMIT
): CountLabel {
  const cap = normalizedAnswerCacheLimit(limit, 1, 1)
  const answers = new Map<number, string>()
  const line = (n: number): string => {
    const hit = answers.get(n)
    if (hit !== undefined) {
      answers.delete(n)
      answers.set(n, hit)
      return hit
    }
    const made = t(key, { n })
    answers.set(n, made)
    while (answers.size > cap) {
      const oldest = answers.keys().next()
      if (oldest.done) break
      answers.delete(oldest.value)
    }
    return made
  }
  return Object.assign(line, { size: () => answers.size })
}
