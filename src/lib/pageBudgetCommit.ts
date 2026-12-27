import {
  clampFullTextPages,
  formatFullTextPageBudget,
  FULL_TEXT_MIN_PAGES
} from '../../shared/fullTextPages'
import { DEFAULT_FT_PAGES, FULL_TEXT_ALL_PAGES } from '../../shared/types'

/**
 * What the Settings sheet does when the full-text page budget is committed.
 *
 * The field is applied on blur rather than per keystroke, because every
 * change drops the index. It used to clamp with literals of its own and to
 * write the field back only for an unusable value: typing `100` wrote `50`
 * into the config, rebuilt the index against 50, and left `100` on screen.
 * The panel and the index were then describing one setting with two
 * different numbers. 170 documented the page budget as a single shared rule;
 * this was the call site still carrying a second one.
 *
 * The field takes a word as well as a number now. Whole documents are the
 * default, and showing a bare 0 for them would read like a broken setting.
 * The word is handed in by the caller so this rule stays language free; the
 * `Number.isFinite` check is not a second bound, it is what this field
 * accepts. The bounds and the default still come from `shared/`.
 */
interface PageBudgetCommit {
  shown: string
  applied: number
}

/** Words the field accepts for the all-pages budget, in either language.
 *  The English entries cover the label the English UI puts in the field. */
const ALL_PAGES_WORDS = new Set(['全部', 'all', 'whole', 'full', 'all pages'])

/** The field holds a short word or a two-digit page count. It was the last
 *  text setting with no ceiling, and `pendingBudgetChange` trims, parses and
 *  lowercases `raw` on every render: an unbounded paste put a linear walk in
 *  front of every unrelated sheet state change. */
export const PAGE_BUDGET_FIELD_CAP = 32

export function commitPageBudget(
  raw: string,
  allPagesLabel = '全部'
): PageBudgetCommit {
  const trimmed = raw.trim()
  const n = Number(trimmed)
  const asksForAll =
    trimmed === String(FULL_TEXT_ALL_PAGES) ||
    ALL_PAGES_WORDS.has(trimmed.toLowerCase())
  const applied =
    asksForAll || !Number.isFinite(n) || n < FULL_TEXT_MIN_PAGES
      ? DEFAULT_FT_PAGES
      : clampFullTextPages(n)
  return {
    shown: formatFullTextPageBudget(applied, allPagesLabel),
    applied
  }
}

/**
 * Whether the field is holding a change that has not been applied yet.
 *
 * The sheet commits on blur rather than on every keystroke because each
 * change drops the index. A close that does not blur the field — Escape, or
 * a button that closes the sheet in the same commit — used to throw the
 * typed value away with no sign that anything had been lost. Comparing the
 * same shared rule against the applied budget also gives the sheet one
 * honest sentence to show while a change is pending. A typed value that
 * clamps back to the applied number is not a pending change, so no phantom
 * hint and no second index rebuild.
 */
export function pendingBudgetChange(
  raw: string,
  applied: number,
  allPagesLabel = '全部'
): PageBudgetCommit & { changed: boolean } {
  const next = commitPageBudget(raw, allPagesLabel)
  return { ...next, changed: next.applied !== applied }
}
