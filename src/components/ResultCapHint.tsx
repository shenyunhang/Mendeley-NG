import type { Translator } from '../lib/i18n'
import { resultCapLine, resultCapNeutralLine, resultCapReached } from '../lib/resultCap'

interface Props {
  /** Rows in the whole answer, before the window was sliced. */
  total: number
  /** Rows actually drawn. */
  shown: number
  t: Translator
  /** `none` for a pane with no filter to narrow; the default keeps the
   *  advice that the eight search and tree windows can act on. */
  advice?: 'filter' | 'none'
}

/**
 * The sentence that replaces the "show more" press at the shared ceiling.
 *
 * Ten panes use `resultPaging`; all of them end their pager at the same
 * ceiling, so all of them owe the same explanation. A status line outside
 * the pager keeps the button count, the touch targets and the pane's layout
 * untouched, and announces the cap once when the reader reaches it.
 */
export default function ResultCapHint({ total, shown, t, advice }: Props) {
  if (!resultCapReached(total, shown)) return null
  return (
    <span className="cap-hint ft-cap-hint" role="status">
      {advice === 'none' ? resultCapNeutralLine(t) : resultCapLine(t)}
    </span>
  )
}
