/**
 * The fixed sentences the two hit catalogues share.
 *
 * `FullTextView` and `RefsView` draw the same CSS and the same row shape.
 * Each visible page is up to forty papers with four snippets each, so the
 * static words in a row — the near badge, the missing-paper note, the page
 * tooltip and the untitled fallback — were translated about two hundred
 * times on a query keystroke. Both panels also computed their own progress
 * percentage and carried four verbatim copies of the Enter/Space handler;
 * the handler now goes through `isActivationKey` in `keyboardScope.ts`, so a
 * held Enter cannot keep opening the same paper.
 *
 * The answer hangs on the translator alone. The two interpolated phrases
 * depend on a count, and the handful of distinct counts on one page are
 * cached so an unchanged page does not translate them again.
 *
 * Pure: no React, no DOM, no Electron, no clock.
 */
import type { Translator } from './i18n'

export interface HitRowLabels {
  near: string
  nearTitle: string
  gone: string
  goneTitle: string
  rebuild: string
  untitled: string
  openPage: string
  /** Rest of one paper's snippets; varies with the number left. */
  moreHits(n: number): string
  /** Rest of the catalogue's papers; varies with the window size. */
  morePapers(n: number): string
}

/** The percentage shown while an index is being built. Zero when there is
 *  nothing to divide by, the same answer both panels used inline. */
export function hitPercent(done: number | undefined, total: number | undefined): number {
  return total ? Math.round(((done ?? 0) / total) * 100) : 0
}

export function hitRowLabels(t: Translator): HitRowLabels {
  const hits = new Map<number, string>()
  const papers = new Map<number, string>()
  const counted = (table: Map<number, string>, key: string, n: number): string => {
    const hit = table.get(n)
    if (hit !== undefined) return hit
    const made = t(key, { n })
    table.set(n, made)
    return made
  }
  return {
    near: t('相近'),
    nearTitle: t('没有完全匹配的结果，这是按词形相近找到的'),
    gone: t('这篇已不在库中'),
    goneTitle: t('索引里还有这篇，库里已经没有；重建索引能清掉这些旧结果'),
    rebuild: t('重建索引'),
    untitled: t('(无标题)'),
    openPage: t('打开这一页'),
    moreHits: (n) => counted(hits, '还有 {n} 处…', n),
    morePapers: (n) => counted(papers, '再显示 {n} 篇…', n)
  }
}
