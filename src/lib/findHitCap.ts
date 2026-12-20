import type { Translator } from './i18n'

/**
 * One ceiling for the hits a paper-wide find will hold and draw.
 *
 * `usePdfFind` accumulated every hit in `all`, published `[...all]` on each
 * batch boundary and handed the same array to `finish`. A common word in a
 * long paper therefore grew the only unbounded array in the renderer, copied
 * it once per eight pages, rebuilt `findHitsByPage` on every publish and put
 * one highlight rectangle per hit on the mounted pages. The full-text index
 * has had a `MAX_HITS` for years; the find bar had none.
 *
 * The rule is deliberately about appending, not about the scan: the page
 * walk, its lanes, the publish beat and `finish(all)` keep their shapes, so
 * the caret, the count and the first-hit behaviour are unchanged. Only the
 * array stops growing. The count line owns the honesty half of the deal: a
 * capped answer says it is showing the first N matches instead of claiming
 * that N is the whole paper.
 */

/** Enough for any realistic reading session, far below the DOM cliff. */
export const MAX_FIND_HITS = 2000

/**
 * Append at most what is left. A loop rather than `push(...hits)` so one
 * enormous page answer cannot turn into a spread with a million arguments.
 * Returns the number actually appended, and never mutates `hits`.
 */
export function appendFindHits<T>(target: T[], hits: readonly T[]): number {
  const room = Math.max(0, MAX_FIND_HITS - target.length)
  const take = Math.min(room, hits.length)
  for (let i = 0; i < take; i++) target.push(hits[i])
  return take
}

/** Whether the answer has reached the ceiling, for the visible count line. */
export function findHitsAtCap(total: number): boolean {
  return Number.isFinite(total) && total >= MAX_FIND_HITS
}

/** The whole sentence in the find bar, in either interface language. */
export function findCountLine(t: Translator, at: number, total: number): string {
  if (findHitsAtCap(total)) {
    return t('第 {at} 个匹配 · 只显示前 {n} 个', { at, n: MAX_FIND_HITS })
  }
  return t('第 {at} 个匹配 · 共 {total} 个', { at, total })
}
