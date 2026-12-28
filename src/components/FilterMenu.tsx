import { useMemo, useRef, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react'
import type { ListFilter } from '../lib/filters'
import { FILTER_ITEMS, filterMenuLabels } from '../lib/pickerLabels'
import { usePopSpot } from '../lib/popspot'
import { usePopoverFocus } from '../lib/hooks/usePopoverFocus'
import { usePopoverDismiss } from '../lib/hooks/usePopoverDismiss'
import { useI18n } from '../lib/i18nContext'
import { isCaptureEscapePress } from '../lib/compositionKey'

interface Props {
  /** The button it hangs from.  It is placed against this rather than against
   *  its own parent, because a bar that can scroll sideways clips a card that
   *  reaches below it. */
  anchor: RefObject<HTMLElement>
  on: ListFilter[]
  /** How many papers each switch would leave, counted before the switch is
   *  thrown.  A number answers "is this worth pressing" without pressing. */
  counts: Record<ListFilter, number>
  onToggle: (k: ListFilter) => void
  onClear: () => void
  onClose: () => void
}

/**
 * The conditions that narrow the list.  Kept as a floating card rather than a
 * modal, for the same reason the column picker is: the point is to watch the
 * table change underneath while boxes are ticked.
 *
 * The counts are what make this worth opening at all — "没有本地 PDF" is the
 * question behind downloading a batch, and knowing beforehand that it is four
 * papers rather than four hundred decides whether it is worth doing now.
 */
export default function FilterMenu({
  anchor,
  on,
  counts,
  onToggle,
  onClear,
  onClose
}: Props) {
  const t = useI18n()
  const card = useRef<HTMLDivElement>(null)
  const spot = usePopSpot(anchor, card)
  usePopoverFocus(anchor, card)
  const onCardLeave = usePopoverDismiss(anchor, card, onClose)
  // Nothing in these sentences changes on a search keystroke. The five
  // counts are the only input that can, and the card's `counts` object is
  // rebuilt with the whole search answer every time: keying the memo on the
  // numbers themselves keeps a new object with the same answers free.
  const labels = useMemo(
    () => filterMenuLabels(counts, t),
    [counts.star, counts.unread, counts.nopdf, counts.cloud, counts.unfiled, t]
  )
  /** Escape answers this card, not two layers at once, and gives the focus
   *  back to the button that opened it rather than dropping it on the body. */
  const onCardKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    // A real press bubbles from a checkbox or button inside the card, so this
    // cannot demand target === currentTarget; the capture rule still owns the
    // repeat and IME checks that a bare key comparison used to miss.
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
        <b>{labels.title}</b>
        <span className="grow" />
        <button className="mini" title={labels.close} aria-label={labels.close} onClick={onClose}>
          ✕
        </button>
      </div>
      <div className="col-list">
        {FILTER_ITEMS.map((it) => {
          // The number decides whether the card is worth opening. A screen
          // reader used to hear only 「星标, checkbox」; describing the
          // checkbox with the count as a whole sentence gives it the same
          // decision without changing the visible number the smoke run reads.
          // `aria-label` on a plain <span> is ignored (ARIA forbids naming a
          // generic), so the described-by element is its own sr-only sibling
          // holding the whole sentence; the visible number is aria-hidden so
          // it is not read twice. The sr-only span sits before the number,
          // where it is neither the row's last child nor a flex item that can
          // change the one-line layout.
          const countId = `filter-count-${it.key}`
          const row = labels.items.get(it.key)!
          return (
            <div className="col-row" key={it.key}>
              <label title={row.title}>
                <input
                  type="checkbox"
                  aria-describedby={countId}
                  checked={on.includes(it.key)}
                  onChange={() => onToggle(it.key)}
                />
                {row.label}
              </label>
              <span className="grow" />
              <span className="sr-only" id={countId}>{row.count}</span>
              <span className="dim-text" aria-hidden="true">{counts[it.key]}</span>
            </div>
          )
        })}
      </div>
      <div className="col-picker-foot">
        <button className="mini" disabled={!on.length} onClick={onClear}>
          {labels.clear}
        </button>
      </div>
    </div>
  )
}
