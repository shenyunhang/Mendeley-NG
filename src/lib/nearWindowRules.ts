/**
 * Find a near-match phrase without tokenising a whole paper.
 *
 * The full-text corpus and the references cache both keep a folded string
 * per document and both need offsets into that exact string. Asking
 * `wordSpans` over a tens-of-thousands-character bibliography for every
 * paper on one keystroke is hundreds of milliseconds of synchronous work,
 * so each index cuts a small neighbourhood around an exact anchor word and
 * puts the offsets back afterwards. The two copies of that window rule were
 * verbatim, including their three constants; a change to the window size in
 * one index would make the same query answer differently in the other.
 *
 * The anchors are chosen by the caller on purpose: the corpus anchors on the
 * document slices of the whole corpus and rejects two-letter anchors, while
 * the references cache is bounded by the per-document window cap and allows
 * them.
 *
 * Pure: no Electron, no filesystem, no clock.
 */
import { nearSpans, wordSpans, type WordSpan } from './searchMatch'

/** Characters kept before the anchor, after it, and windows tried per anchor. */
export const NEAR_WINDOW_BEFORE = 160
export const NEAR_WINDOW_AFTER = 200
export const MAX_NEAR_WINDOWS_PER_DOC = 12

/**
 * The spans of the first window that contains the near phrase, or null.
 * A window already tried from another anchor is not tokenised twice; the
 * cap is per anchor, the same answer the two inline rules gave.
 */
export function nearSpansInWindows(
  text: string,
  anchors: readonly string[],
  needle: string
): WordSpan[] | null {
  const tried = new Set<number>()
  for (const a of anchors) {
    let from = 0
    let used = 0
    for (;;) {
      const i = text.indexOf(a, from)
      if (i < 0 || used >= MAX_NEAR_WINDOWS_PER_DOC) break
      used++
      from = i + Math.max(1, a.length)
      const windowFrom = Math.max(0, i - NEAR_WINDOW_BEFORE)
      if (tried.has(windowFrom)) continue
      tried.add(windowFrom)
      const windowTo = Math.min(text.length, i + NEAR_WINDOW_AFTER)
      const spans = wordSpans(text.slice(windowFrom, windowTo)).map((s) => ({
        ...s,
        at: s.at + windowFrom
      }))
      const near = nearSpans(spans, needle)
      if (near?.length) return near
    }
  }
  return null
}
