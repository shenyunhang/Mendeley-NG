import { useMemo, useRef, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react'
import { COLUMNS, DEFAULT_COLS, type ColKey } from '../lib/columns'
import { columnPickerIndex, savedViewTitles } from '../lib/columnPickerFacts'
import { columnPickerLabels } from '../lib/pickerLabels'
import { usePopSpot } from '../lib/popspot'
import { usePopoverFocus } from '../lib/hooks/usePopoverFocus'
import { usePopoverDismiss } from '../lib/hooks/usePopoverDismiss'
import { useI18n } from '../lib/i18nContext'
import { isCaptureEscapePress } from '../lib/compositionKey'
import { boundedSkipSampleName } from '../../shared/skipSample'
import type { SavedView } from '../../shared/types'

interface Props {
  /** The button it hangs from; see `spotFor` for why it cannot be placed by
   *  CSS any more. */
  anchor: RefObject<HTMLElement>
  cols: ColKey[]
  onChange: (cols: ColKey[]) => void
  views: SavedView[]
  onSaveView: () => void
  onApplyView: (v: SavedView) => void
  onDeleteView: (id: string) => void
  onClose: () => void
}

/**
 * Which columns the table shows, and in what order.  Kept as a floating card
 * rather than a modal: the point is to see the table change underneath while
 * boxes are ticked, which a modal would hide.
 */
export default function ColumnPicker({
  anchor,
  cols,
  onChange,
  views,
  onSaveView,
  onApplyView,
  onDeleteView,
  onClose
}: Props) {
  const t = useI18n()
  const card = useRef<HTMLDivElement>(null)
  const spot = usePopSpot(anchor, card)
  usePopoverFocus(anchor, card)
  const onCardLeave = usePopoverDismiss(anchor, card, onClose)
  // The toolbar re-renders this card on every search keystroke. Neither the
  // visible order nor the saved-view tooltips can change in that render, so
  // both are answered once per `cols` / `views` / language instead of once
  // per column row and once per view row.
  const colIndex = useMemo(() => columnPickerIndex(cols), [cols])
  const viewTitles = useMemo(() => savedViewTitles(views, t), [views, t])
  // `savedViewTitle` bounds the name for the row tooltip. The button's
  // accessible name, the visible label and the delete button's name are
  // three more exits of that same config field; bound it once at the head
  // of the window so every exit reads the same one-line answer. [推断]
  const shownViews = useMemo(
    () => views.map((v) => ({ ...v, name: boundedSkipSampleName(v.name) })),
    [views]
  )
  // Every static sentence in this card is a function of the language alone.
  // A search keystroke re-renders the card but cannot change any of them.
  const labels = useMemo(() => columnPickerLabels(t), [t])
  const toggle = (k: ColKey) => {
    // the last column cannot be switched off: a table with no columns is not
    // a view of anything
    if (cols.includes(k)) {
      if (cols.length === 1) return
      onChange(cols.filter((c) => c !== k))
    } else {
      onChange([...cols, k])
    }
  }

  const move = (i: number, d: -1 | 1) => {
    const j = i + d
    if (j < 0 || j >= cols.length) return
    const next = [...cols]
    ;[next[i], next[j]] = [next[j], next[i]]
    onChange(next)
  }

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
      className="col-picker"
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
        {COLUMNS.map((c) => {
          const i = colIndex.get(c.key) ?? -1
          const on = i >= 0
          // The last column cannot be switched off. A checkbox that silently
          // refuses a click reads as a broken control; a disabled one says
          // what the boundary is, and the label explains why on hover.
          const lastOne = on && cols.length === 1
          return (
            <div key={c.key} className="col-row">
              <label title={lastOne ? labels.lastOne : undefined}>
                <input
                  type="checkbox"
                  checked={on}
                  disabled={lastOne}
                  title={lastOne ? labels.lastOne : undefined}
                  onChange={() => toggle(c.key)}
                />
                <span>{labels.columns.get(c.key)}</span>
              </label>
              <span className="col-move">
                <button
                  className="mini"
                  disabled={!on || i <= 0}
                  title={labels.up} aria-label={`${labels.up} ${labels.columns.get(c.key) ?? ''}`}
                  onClick={() => move(i, -1)}
                >
                  ↑
                </button>
                <button
                  className="mini"
                  disabled={!on || i < 0 || i >= cols.length - 1}
                  title={labels.down} aria-label={`${labels.down} ${labels.columns.get(c.key) ?? ''}`}
                  onClick={() => move(i, 1)}
                >
                  ↓
                </button>
              </span>
            </div>
          )
        })}
      </div>

      <div className="col-picker-foot">
        <button onClick={onSaveView}>{labels.saveView}</button>
        <span className="grow" />
        <button onClick={() => onChange([...DEFAULT_COLS])} title={labels.resetHint}>
          {labels.restoreDefault}
        </button>
      </div>

      {/* A reader who just pressed 保存为视图… needs to see where the answer
          will land. With no views the whole section used to disappear, so the
          card gave a save command with no visible destination. */}
      {!shownViews.length && (
        <div className="col-views col-views-empty" role="status">
          <div className="group-head">{labels.views}</div>
          <div className="col-views-hint">{labels.emptyViews}</div>
        </div>
      )}

      {!!shownViews.length && (
        <div className="col-views">
          <div className="group-head">{labels.views}</div>
          {shownViews.map((v) => (
            <div
              key={v.id}
              className="ol-row"
              // An ARIA button makes its children presentational: the 删除
              // button inside could not be reached by a screen reader at all.
              // The apply press is a real button now, while the whole row
              // still answers a mouse click.
              onClick={() => onApplyView(v)}
              title={viewTitles.get(v.id)}
            >
              <button
                type="button"
                className="ol-row-open"
                aria-label={v.name}
                onClick={(e) => {
                  e.stopPropagation()
                  onApplyView(v)
                }}
              >
                <span className="name" title={v.name}>{v.name}</span>
              </button>
              <span className="acts">
                <button
                  className="mini"
                  title={labels.deleteView} aria-label={`${labels.deleteView} ${v.name}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    onDeleteView(v.id)
                  }}
                >
                  ✕
                </button>
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
