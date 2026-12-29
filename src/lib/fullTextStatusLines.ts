import { DEFAULT_FT_PAGES, FULL_TEXT_ALL_PAGES, type FtStatus } from '../../shared/types'
import { clampFullTextPages, isFullTextAllPages } from '../../shared/fullTextPages'
import type { Translator } from './i18n'

/**
 * The three long sentences the full-text pane can put in its head and empty
 * state, as pure answers to `status` and the language.
 *
 * The pane re-renders on a query keystroke, a paging press and a 300ms index
 * progress message. All three sentences were answered unconditionally at the
 * top of the render body, including two with interpolated `{from}` / `{to}` /
 * `{budget}` phrases, even though most renders need only the head stat. One
 * memoised object over `[status, t]` gives every consumer the same wording
 * and keeps translation out of the render body.
 *
 * Pure: no React, no Electron, no filesystem, no clock.
 */

/** How far the index read, as a phrase that follows 每篇: the all-pages
 *  default has to read as an answer, not as a zero. `status.pages` and
 *  `status.voidedPages` cross IPC, and the config they come from can be hand
 *  edited. The builder already reads the budget through the shared clamp, so
 *  the sentence has to describe that same number rather than the raw one. */
export function budgetWords(budget: number, t: Translator): string {
  const pages = clampFullTextPages(budget)
  return isFullTextAllPages(pages) ? t('全文') : t('前 {budget} 页', { budget: pages })
}

/** The explanation for an index that is missing or cannot be read. One
 *  answer per cause, in the interface language. */
export function fullTextIndexReason(status: FtStatus | null, t: Translator): string {
  return status?.voided === 'budget'
    ? t('「每篇索引页数」从「{from}」改成了「{to}」：按旧范围读出来的索引对不上新的范围，所以作废了。不是更新弄丢的，是你刚改的——把设置改回去，或者重建一遍。', {
      from: budgetWords(status.voidedPages ?? FULL_TEXT_ALL_PAGES, t),
      to: budgetWords(status.pages, t)
    })
    : status?.legacy
      ? t('这次更新改进了索引的存放方式，中途停下半次还能接着建，不用从头再来。旧索引读不了，重建一遍就好。')
      : t('建索引会读一遍本地 PDF 的正文，几千篇要几分钟——中途可以停，下次会接着读。')
}

/** Both counters arrive over IPC and go straight into a translated sentence
 *  that is also the clipped head's tooltip and a `role="status"` line. The
 *  percentage rule in `hitRowLabels` has the same normalisation; a non-finite
 *  or negative one must not print 「已索引 NaN / undefined 篇」. */
function indexCount(value: number | undefined): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0
}

/** The head is the one line that can be clipped on a narrow pane. Its
 *  tooltip is the whole string, not a shorter paraphrase. */
export function fullTextIndexStat(status: FtStatus | null, t: Translator): string {
  return status
    ? t('已索引 {indexed} / {total} 篇 · 每篇{budget}', {
      indexed: indexCount(status.indexed),
      total: indexCount(status.total),
      budget: budgetWords(status.pages, t)
    })
    : t('索引状态还没读到')
}

/** Why a search may miss a word when the budget is not all pages. */
export function fullTextBudgetReason(
  status: FtStatus | null,
  everyPage: boolean,
  t: Translator
): string {
  return everyPage
    ? t('默认读完整篇 PDF，正文、参考文献和附录都在搜索范围内。')
    : t('当前只取每篇的{budget}：标题、作者、摘要和引言开头，正文后面的部分还读不到。要搜整篇，去「设置 ▸ 全文检索」把「每篇索引页数」填「全部」。', {
      budget: budgetWords(status?.pages ?? DEFAULT_FT_PAGES, t)
    })
}

/** One object so the pane has a single memo to hang on `[status, t]`. */
export function fullTextStatusLines(status: FtStatus | null, t: Translator) {
  const everyPage = isFullTextAllPages(status?.pages ?? FULL_TEXT_ALL_PAGES)
  return {
    everyPage,
    indexReason: fullTextIndexReason(status, t),
    indexStat: fullTextIndexStat(status, t),
    budgetReason: fullTextBudgetReason(status, everyPage, t)
  }
}
