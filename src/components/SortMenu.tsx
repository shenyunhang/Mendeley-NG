import { useMemo, useRef, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react'
import type { SortKey } from '../lib/columns'
import { sortMenuLabels } from '../lib/pickerLabels'
import { usePopSpot } from '../lib/popspot'
import { usePopoverFocus } from '../lib/hooks/usePopoverFocus'
import { usePopoverDismiss } from '../lib/hooks/usePopoverDismiss'
import { useI18n } from '../lib/i18nContext'
import { isCaptureEscapePress } from '../lib/compositionKey'

interface Props {
  /** The button it hangs from, rather than its own parent: a bar that can
   *  scroll sideways clips a card that reaches below it. */
  anchor: RefObject<HTMLElement>
  sort: { key: SortKey; dir: 1 | -1 }
  onPick: (k: SortKey) => void
  onClose: () => void
}

/**
 * How the list is ordered, as a card rather than as column headers.
 *
 * The headers can only sort a column that is on screen, and the moment there
 * is a word in the search box there are no headers at all: the results come
 * back as cards, and a card has nowhere to put an arrow.  Sorting is a
 * question about the list, not about one column, so it also has to be
 * askable from somewhere that is not a column.
 *
 * The direction is written out rather than left as an arrow.  "年份 ↓" is a
 * convention the reader has to decode, and getting it backwards means reading
 * the whole list from the wrong end before noticing.
 */
export default function SortMenu({ anchor, sort, onPick, onClose }: Props) {
  const t = useI18n()
  const card = useRef<HTMLDivElement>(null)
  const spot = usePopSpot(anchor, card)
  usePopoverFocus(anchor, card)
  const onCardLeave = usePopoverDismiss(anchor, card, onClose)
  // The card is re-rendered on every search keystroke while it is open, but
  // its seven labels, seven tooltips and written direction can only change
  // with the language or with the sort itself.
  const labels = useMemo(() => sortMenuLabels(sort, t), [sort, t])
  /** Escape answers this card, not two layers at once, and gives the focus
   *  back to the button that opened it rather than dropping it on the body. */
  const onCardKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    // A real press bubbles from a control inside the card, so this cannot
    // demand target === currentTarget; the capture rule still owns the repeat
    // and IME checks that a bare key comparison used to miss.
    if (!isCaptureEscapePress(e)) return
    e.preventDefault()
    e.stopPropagation()
    anchor.current?.focus()
    onClose()
  }

  return (
    <div
      className="col-picker filter-menu"
      ref={card}
      role="dialog"
      aria-label={labels.title}
      aria-keyshortcuts="Escape"
      tabIndex={-1}
      style={spot ?? undefined}
      onMouseLeave={onCardLeave}
      onKeyDown={onCardKey}
    >
      <div className="col-picker-head">
        <b id="sort-card-title">{labels.title}</b>
        <span className="grow" />
        <button className="mini" title={labels.close} aria-label={labels.close} onClick={onClose}>
          ✕
        </button>
      </div>
      {/* One mutually exclusive set. `aria-pressed` says which row is the
          active sort; the arrows are decoration, while the written direction
          already sits in the active button's accessible name. */}
      <div className="col-list" role="group" aria-labelledby="sort-card-title">
        {[...labels.rows].map(([k, row]) => {
          const mine = sort.key === k
          return (
            <div className="col-row" key={k}>
              <button
                className="sort-pick"
                data-sort={k}
                aria-pressed={mine}
                title={row.title}
                onClick={() => onPick(k)}
              >
                <span className="sort-arrow" aria-hidden="true">
                  {mine ? (sort.dir === 1 ? '▲' : '▼') : ''}
                </span>
                {row.label}
                <span className="grow" />
                {mine && <span className="sort-dir">{labels.dirText}</span>}
              </button>
            </div>
          )
        })}
      </div>
    </div>
  )
}
