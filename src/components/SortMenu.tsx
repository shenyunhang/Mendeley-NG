import { useRef, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react'
import {
  SORT_KEYS,
  SORT_LABEL,
  SORT_DIR_TEXT,
  type SortKey
} from '../lib/columns'
import { usePopSpot } from '../lib/popspot'
import { usePopoverFocus } from '../lib/hooks/usePopoverFocus'
import { useI18n } from '../lib/i18nContext'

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
  /** Escape answers this card, not two layers at once, and gives the focus
   *  back to the button that opened it rather than dropping it on the body. */
  const onCardKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Escape') return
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
      aria-label={t('排序')}
      tabIndex={-1}
      style={spot ?? undefined}
      onMouseLeave={onClose}
      onKeyDown={onCardKey}
    >
      <div className="col-picker-head">
        <b id="sort-card-title">{t('排序')}</b>
        <span className="grow" />
        <button className="mini" title={t('关闭')} aria-label={t('关闭')} onClick={onClose}>
          ✕
        </button>
      </div>
      {/* One mutually exclusive set. `aria-pressed` says which row is the
          active sort; the arrows are decoration, while the written direction
          already sits in the active button's accessible name. */}
      <div className="col-list" role="group" aria-labelledby="sort-card-title">
        {SORT_KEYS.map((k) => {
          const mine = sort.key === k
          const [up, down] = SORT_DIR_TEXT[k]
          const dirText = t(sort.dir === 1 ? up : down)
          return (
            <div className="col-row" key={k}>
              <button
                className="sort-pick"
                data-sort={k}
                aria-pressed={mine}
                title={
                  mine
                    ? t('{dir}　·　点一下反过来', { dir: dirText })
                    : t('按{label}排', { label: t(SORT_LABEL[k]) })
                }
                onClick={() => onPick(k)}
              >
                <span className="sort-arrow" aria-hidden="true">
                  {mine ? (sort.dir === 1 ? '▲' : '▼') : ''}
                </span>
                {t(SORT_LABEL[k])}
                <span className="grow" />
                {mine && <span className="sort-dir">{dirText}</span>}
              </button>
            </div>
          )
        })}
      </div>
    </div>
  )
}
