import type { Translator } from './i18n'

/**
 * A hard ceiling for every "show more" window, on top of the page size.
 *
 * `resultPaging` clamped `limit` to `total`, so ten panes could be pressed
 * until the entire answer was on screen: five thousand full-text groups with
 * up to four snippets each in one commit, thousands of folder rows, and the
 * same unbounded growth in the panes' expanded-id sets. The window was built
 * to prevent exactly that stall. A shared cap keeps one rule for all ten
 * callers instead of ten local ceilings.
 *
 * The cap is a rule about numbers only, so `resultPaging` can import it
 * without a cycle and the panes can ask the same question for their hint.
 */

/** Ten result pages, and two folder-tree windows, before a pane stops growing. */
export const RESULT_MAX_SHOWN = 512

/** How many rows belong on screen, with the shared ceiling applied last. */
export function capShownLimit(limit: number, total: number, cap = RESULT_MAX_SHOWN): number {
  const ceiling = Number.isFinite(cap) && cap > 0 ? Math.floor(cap) : 0
  const rows = Number.isFinite(total) ? Math.max(0, total) : 0
  const want = Math.max(0, Math.min(Number.isFinite(limit) ? limit : 0, rows))
  return ceiling > 0 ? Math.min(want, ceiling) : want
}

/** Whether there is more to see but the shared ceiling says no. */
export function resultCapReached(total: number, shown: number, cap = RESULT_MAX_SHOWN): boolean {
  const ceiling = Number.isFinite(cap) && cap > 0 ? Math.floor(cap) : 0
  return ceiling > 0 && total > ceiling && shown >= ceiling
}

/** One whole dictionary key, shown as a status line where the pager ends. */
export function resultCapLine(t: Translator, cap = RESULT_MAX_SHOWN): string {
  return t('一次最多显示 {n} 条，收窄条件能看得更全', { n: cap })
}

/** The reader sidebar and the import preview have no filter to narrow, so
 *  promising 「收窄条件」 there sends them looking for a control that does
 *  not exist. The ceiling is the same; only the advice is gone. */
export function resultCapNeutralLine(t: Translator, cap = RESULT_MAX_SHOWN): string {
  return t('一次最多显示 {n} 条', { n: cap })
}
