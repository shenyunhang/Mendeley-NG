import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { Doc } from '../../shared/types'
import {
  COL_BY_KEY,
  MAX_PX,
  MIN_PX,
  clampColWidth,
  gridTemplate,
  type ColKey,
  type ColumnDef,
  type SortKey
} from '../lib/columns'
import { READ_ON_DOUBLE_CLICK_PROPS } from '../lib/doubleClickRead'
import { isListBlank } from '../lib/listBlank'
import { useDragX } from '../lib/useDragX'
import { useI18n } from '../lib/i18nContext'
import { isContextMenuKey, rowMenuAnchorFor, type RowMenuAnchor } from '../lib/contextMenuKey'
import { isActivationKey } from '../lib/keyboardScope'
import { resetKeyEventAction } from '../lib/resetPress'
import { columnHeadLabelTable } from '../lib/columnHeadLabels'
import { selectionScrollTarget } from '../lib/virtualSelection'
import type { Translator } from '../lib/i18n'
import {
  boundedVirtualCssPx,
  dragIdsForRow,
  selectionClassNames,
  virtualTotalCssPx
} from '../lib/listRowFacts'
import { shouldSyncHorizontalScroll } from '../lib/librarySnapshot'
import { boundedSkipSampleName } from '../../shared/skipSample'

interface Props {
  twoLines?: boolean
  docs: Doc[]
  /** The same id -> position map App uses for arrow keys. Both panes used to
   *  build an identical Map from `docs` on every keystroke; the caller owns
   *  the one derivation and hands it down. */
  indexById: Map<string, number>
  sort: { key: string; dir: 1 | -1 }
  onSort: (k: SortKey) => void
  selectedId: string | null
  /** `index` is the position in the sorted, filtered list, which is what a
   *  shift-click range has to span. */
  onSelect: (d: Doc, index: number, mod: { shift: boolean; add: boolean }) => void
  /** A click on the empty part of the list, below or beside the rows. */
  onClearSelection: () => void
  onToggleStar: (d: Doc) => void
  /** Right click.  The raw event is passed through so the caller can put the
   *  menu where the pointer actually is. */
  onContextMenu?: (d: Doc, e: RowMenuAnchor) => void
  /** ids of every row in the current multi-selection */
  multi: string[]
  /** base UI font size; the row height follows it, so the virtualiser has to
   *  re-measure whenever it changes */
  fontSize: number
  /** which columns to show, in order */
  cols: ColKey[]
  /** Preferred local citation counts by document id. This is not on `Doc`:
   *  the citation-count column reads it instead of the cached cloud row. */
  citationCounts?: ReadonlyMap<string, number>
  /** Widths the reader has dragged to, in CSS px, keyed by column.  Only the
   *  columns that were dragged are in here; the rest keep the track their
   *  definition gives them. */
  colWidths?: Record<string, number>
  /** A width for one column, or null to hand it back to its default track.
   *  Called as the drag goes, so there is one source of truth; the caller is
   *  the one that decides when that is worth writing down. */
  onColWidth?: (key: ColKey, width: number | null) => void
  /**
   * Move one column to a new position.  `toIndex` is a gap between columns in
   * the order as it is now, 0 being before the first and `cols.length` being
   * after the last, so the caller does not have to know whether the column
   * being dragged is before or after where it is going.
   */
  onColMove?: (key: ColKey, toIndex: number) => void
  /**
   * What to show when there is nothing to list.  Passed in rather than
   * decided here because the table only knows that `docs` is empty, not
   * why: an empty library and a filter that excluded everything are the
   * same thing from down here and opposite things to the reader.
   */
  empty?: React.ReactNode
}

const SUMMARY_COLUMNS: ColKey[] = ['star', 'pdf', 'title', 'year']

interface RowProps {
  twoLines: boolean
  d: Doc
  defs: ColumnDef[]
  /** The grid template string the header was drawn with. */
  COLS: string
  index: number
  size: number
  start: number
  selected: boolean
  picked: boolean
  multi: string[]
  t: Translator
  citationCounts?: ReadonlyMap<string, number>
  onSelect: (d: Doc, index: number, mod: { shift: boolean; add: boolean }) => void
  onContextMenu?: (d: Doc, e: RowMenuAnchor) => void
  onToggleStar: (d: Doc) => void
}

/**
 * One catalogue row has its own render boundary.
 *
 * `DocTable` is memoised, but every App-level render that changes one of its
 * inputs still mapped the whole visible window: each row ran `c.text` for
 * every column and rebuilt a gridcell tree. Arrow-key selection is exactly
 * such a render: it changes only `selectedId`, so just two rows differ. A
 * cloud sync replaces `docs` and legitimately reaches every row. The parent
 * now answers `selected` and `picked` per row and passes primitives, so React
 * skips the rest; the style object is built inside the boundary for the same
 * reason.
 */
const DocRow = memo(function DocRow({
  d, defs, COLS, index, size, start, selected, picked, multi, t, citationCounts, twoLines,
  onSelect, onContextMenu, onToggleStar
}: RowProps) {
  return (
    <div
      className={selectionClassNames('row doc-row', selected, picked)}
      // The window's global keyboard handler owns row navigation;
      // this row is only made focusable and announced as a row.
      // No Enter/Space action is added here on purpose, so the
      // two never fight over the same key. The right-click menu
      // is announced by aria-haspopup (see RowMenu).
      role="row"
      aria-rowindex={index + 2}
      aria-selected={selected || picked}
      tabIndex={0}
      aria-haspopup="menu"
      aria-keyshortcuts="Shift+F10 ContextMenu"
      // A double click on a row asks to read this paper in the
      // whole window; the window-level handler owns the gesture.
      {...READ_ON_DOUBLE_CLICK_PROPS}
      // which document this row is.  The row is only ever reachable
      // by index in the DOM, and a virtualised list means the index
      // means nothing: what is on screen is a window over five
      // thousand rows, so anything that wants to check a row
      // against the document it came from has to be told which one.
      data-id={d.id}
      draggable
      onDragStart={(e) => {
        // What travels is the selection, not this row: dragging one
        // of ten selected papers and getting one paper in the
        // folder is the sort of thing that makes the whole gesture
        // look broken.  A row that is not part of the selection
        // travels on its own.
        const ids = dragIdsForRow(d.id, picked, multi)
        e.dataTransfer.setData('text/doc-ids', JSON.stringify(ids))
        // kept so that a drop target written for one document
        // still works
        e.dataTransfer.setData('text/doc-id', d.id)
        e.dataTransfer.effectAllowed = 'copy'
      }}
      onClick={(e) =>
        onSelect(d, index, { shift: e.shiftKey, add: e.ctrlKey || e.metaKey })
      }
      onContextMenu={(e) => {
        // a right click on an unselected row is a request to act on
        // that row, so it selects first: otherwise the menu would
        // describe one document while the pane showed another
        if (!picked) {
          onSelect(d, index, { shift: false, add: false })
        }
        onContextMenu?.(d, e)
      }}
      onKeyDown={(e) => {
        // `aria-haspopup="menu"` is a promise. Chromium does not
        // synthesise `onContextMenu` from the context-menu key or
        // Shift+F10, so without this branch a keyboard reader
        // could never reach the copy / star / folder / delete
        // actions the row advertises. The row's focus is also
        // what RowMenu remembers as its opener.
        if (!isContextMenuKey(e)) return
        e.preventDefault()
        e.stopPropagation()
        if (!picked) {
          onSelect(d, index, { shift: false, add: false })
        }
        onContextMenu?.(d, rowMenuAnchorFor(e.currentTarget))
      }}
      // Only the three values the virtualiser owns stay inline;
      // the static chrome is .doc-row, so the type scale comes
      // from --fs-base like the header and the rest of the app.
      style={{
        // The catalogue row receives the same DOM measurements as the
        // result card, so it reads the same pixel domain before React
        // writes `height` and `translateY` into inline style.
        height: boundedVirtualCssPx(size, true),
        transform: `translateY(${boundedVirtualCssPx(start, false)}px)`,
        gridTemplateColumns: COLS
      }}
    >
      {defs.map((c, ci) => {
        const text = c.text(d, t, citationCounts)
        // The cell's visible text keeps the whole field; only the hover and
        // accessible names read the same one-line room the header labels,
        // row labels and detail tooltips already use. A hand-edited library
        // can carry a 256 KiB title or a 1024-item tag join. [推断]
        const shownText = boundedSkipSampleName(text)
        const cellRole = { role: 'gridcell' as const, 'aria-colindex': ci + 1 }
        if (c.kind === 'star') {
          // One label for the visible tooltip and the accessible
          // name, so the two can never describe different actions.
          const label = t(d.starred ? '取消星标' : '加星标')
          return (
            <div key={c.key} {...cellRole} className="star-cell" style={{ paddingLeft: 8 }}>
              <button
                type="button"
                className="star"
                style={{ color: d.starred ? 'var(--star-on)' : 'var(--star-off)' }}
                title={label}
                aria-label={label}
                aria-pressed={!!d.starred}
                onClick={(e) => {
                  // without this the click also selects the row,
                  // and a star toggle is not a request to open it
                  e.stopPropagation()
                  onToggleStar(d)
                }}
              >
                {d.starred ? '★' : '☆'}
              </button>
            </div>
          )
        }
        if (c.kind === 'pdf') {
          // Three answers, not two.  "There is a PDF somewhere"
          // and "there is a PDF on this machine" are different
          // things to somebody about to read one, and the old dot
          // painted both the same green — the reader had to open
          // the row to find out which it was.
          return (
            <div key={c.key} {...cellRole} style={{ paddingLeft: 8 }}>
              <span
                className={
                  'pdf-dot' + (d.localPdf ? '' : d.file_attached ? ' cloud' : ' no-pdf')
                }
                role="img"
                aria-label={shownText}
                title={shownText}
              />
            </div>
          )
        }
        if (twoLines && c.key === 'title') {
          const author = COL_BY_KEY.get('authors')?.text(d, t)
          const byline = [author, d.source].filter(Boolean).map(value => boundedSkipSampleName(value ?? '')).join(' · ')
          return (
            <div key={c.key} {...cellRole} className="paper-summary">
              <span className="summary-title" data-unread={d.read === false} title={shownText}>{text}</span>
              {byline && <span className="summary-byline" title={byline}>{byline}</span>}
            </div>
          )
        }
        return (
          <div
            key={c.key}
            {...cellRole}
            style={{
              padding: '0 8px',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              // unread stands out the way an unread mail does
              fontWeight:
                c.key === 'title' && d.read === false ? 600 : undefined,
              color: c.key === 'citation_key' ? 'var(--fg-dim)' : undefined
            }}
            title={shownText}
          >
            {text}
          </div>
        )
      })}
    </div>
  )
})

export default memo(function DocTable({
  docs,
  indexById,
  sort,
  onSort,
  selectedId,
  onSelect,
  onClearSelection,
  onToggleStar,
  onContextMenu,
  multi,
  fontSize,
  cols: configuredColumns,
  citationCounts,
  colWidths: configuredWidths,
  onColWidth,
  onColMove,
  twoLines = false,
  empty
}: Props) {
  const cols = twoLines ? SUMMARY_COLUMNS : configuredColumns
  const savedWidths = twoLines ? undefined : configuredWidths
  const t = useI18n()
  const parentRef = useRef<HTMLDivElement>(null)
  const headRef = useRef<HTMLDivElement>(null)
  // Membership is checked once per visible row. With Ctrl+A the array can hold
  // the whole library, so a linear includes() here is quadratic in the list.
  const multiSet = useMemo(() => new Set(multi), [multi])

  // 根字号在父组件的 effect 中更新；监听实际尺寸也能捕获指针模式切换。
  const [{ rowH: lineHeight, starMin }, setMetrics] = useState({ rowH: fontSize * 2, starMin: 0 })
  const rowH = twoLines ? Math.max(lineHeight, Math.ceil(fontSize * 3.8)) : lineHeight
  useLayoutEffect(() => {
    const probe = document.createElement('div')
    probe.style.cssText = 'position:fixed;visibility:hidden;height:var(--row-h);width:var(--star-col-min, 0px)'
    document.body.appendChild(probe)
    const measure = () => {
      const rowH = probe.offsetHeight
      if (!rowH) return
      const starMin = probe.offsetWidth
      setMetrics(prev => prev.rowH === rowH && prev.starMin === starMin ? prev : { rowH, starMin })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(probe)
    return () => {
      observer.disconnect()
      probe.remove()
    }
  }, [])

  const v = useVirtualizer({
    count: docs.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => rowH,
    overscan: 24
  })

  useLayoutEffect(() => {
    v.measure()
  }, [rowH, v])

  // Arrow keys move the selection through rows that are not on screen, so the
  // list has to follow it; without this, arrowing past the fold looks exactly
  // like nothing happened.  `align: 'auto'` leaves a row alone when it is
  // already visible, so a mouse click never causes a jump.
  useEffect(() => {
    const i = selectionScrollTarget(indexById, selectedId)
    if (i !== null) v.scrollToIndex(i, { align: 'auto' })
  }, [selectedId, indexById, v])

  const defs = useMemo(
    () =>
      cols
        .map((k) => COL_BY_KEY.get(k))
        .filter((c): c is NonNullable<typeof c> => Boolean(c))
        .map(c => starMin && c.kind === 'star' ? { ...c, min: starMin } : c),
    [cols, starMin]
  )
  // 仅调整显示宽度，列头、行和分隔条共享同一值，不改写鼠标布局。
  const colWidths = useMemo<Props['colWidths']>(() => {
    const star = starMin && defs.find(c => c.kind === 'star')
    if (!star) return savedWidths
    return { ...savedWidths, star: clampColWidth(star, savedWidths?.star ?? starMin) }
  }, [defs, savedWidths, starMin])
  const COLS = useMemo(() => gridTemplate(cols, colWidths), [cols, colWidths])
  // The header's four sentences depend on the column definitions and the
  // interface language, not on the rows or the App-level progress ticks.
  const headLabels = useMemo(() => columnHeadLabelTable(defs, t), [defs, t])

  // What a width drag starts from.  A column's default is a fraction, not a
  // number of pixels, so the width has to be measured off the header rather
  // than read out of the definition — otherwise the first move jumps.
  const dragFrom = useRef<{ column: ColumnDef; x0: number; w0: number } | null>(null)
  const [dragKey, setDragKey] = useState<ColKey | null>(null)
  const { on: dragging, start } = useDragX((x) => {
    const d = dragFrom.current
    if (!d) return
    onColWidth?.(d.column.key, clampColWidth(d.column, d.w0 + (x - d.x0)))
  })
  useEffect(() => {
    if (!dragging) setDragKey(null)
  }, [dragging])

  const startColDrag = (e: React.PointerEvent, c: ColumnDef) => {
    const cell = (e.currentTarget as HTMLElement).parentElement
    dragFrom.current = {
      column: c,
      x0: e.clientX,
      w0: cell?.getBoundingClientRect().width ?? 100
    }
    setDragKey(c.key)
    start(e)
  }

  /**
   * Reordering by dragging the header itself.
   *
   * The header is also the sort control, so a press is not a drag until the
   * pointer has actually travelled: otherwise every click that lands a pixel
   * off would reorder a column instead of sorting by it.  `movedRef` is read
   * by the click handler and cleared there, because the click arrives after
   * the mouse is already up and there is no other point at which to ask.
   *
   * Where it will land is a gap between two columns, chosen by which side of
   * a column's midline the pointer is on.  Half a column is the honest
   * boundary: it is where a reader aiming at "after 年份" puts the pointer.
   */
  const movedRef = useRef(false)
  const moveFrom = useRef<{ x0: number } | null>(null)
  const [moveKey, setMoveKey] = useState<ColKey | null>(null)
  const [dropAt, setDropAt] = useState<number | null>(null)
  /** The finish effect reads the last drop target without listing `dropAt`
   *  as a dependency: dragging updates it many times while `moveKey` stays
   *  put, and a stale closure would move the column to an old slot. */
  const dropAtRef = useRef<number | null>(null)
  const [dropX, setDropX] = useState(0)
  const { on: moving, start: startMove } = useDragX((x) => {
    const head = headRef.current
    if (!head || !moveKey) return
    if (!movedRef.current && Math.abs(x - (moveFrom.current?.x0 ?? x)) > 4) {
      movedRef.current = true
    }
    const cells = Array.from(head.children).filter(
      (el): el is HTMLElement => el instanceof HTMLElement && el.dataset.col != null
    )
    if (!cells.length) return
    let target = cells.length
    for (let i = 0; i < cells.length; i++) {
      const r = cells[i].getBoundingClientRect()
      if (x < r.left + r.width / 2) {
        target = i
        break
      }
    }
    dropAtRef.current = target
    setDropAt(target)
    const last = cells[cells.length - 1]
    setDropX(target < cells.length ? cells[target].offsetLeft : last.offsetLeft + last.offsetWidth)
  })
  useEffect(() => {
    if (moving || !moveKey) return
    const at = dropAtRef.current
    if (at != null) onColMove?.(moveKey, at)
    dropAtRef.current = null
    setMoveKey(null)
    setDropAt(null)
  }, [moving, moveKey, onColMove])

  const startColMove = (e: React.PointerEvent, c: ColumnDef) => {
    if (twoLines) return
    movedRef.current = false
    moveFrom.current = { x0: e.clientX }
    dropAtRef.current = null
    setMoveKey(c.key)
    startMove(e)
  }

  // Only the column template is dynamic. The rest of the header chrome lives
  // in table.css, where the font-size and colour tokens can reach it.
  return (
    // `role="grid"` gives the header's columnheaders and the virtual rows a
    // real table context. Two scroll boxes cannot be one grid, so the header
    // is a row and the body is a rowgroup; `.doc-grid` only carries the role
    // and the flex layout those two already had. aria-rowcount says how many
    // rows the virtualised list stands for, not how many are in the DOM.
    <div
      className="doc-grid"
      data-layout={twoLines ? 'summary' : 'table'}
      role="grid"
      aria-multiselectable="true"
      aria-label={t('文献列表')}
      aria-colcount={defs.length}
      aria-rowcount={docs.length + 1}
    >
      <div
        className="col-head"
        role="row"
        aria-rowindex={1}
        ref={headRef}
        style={{ gridTemplateColumns: COLS }}
      >
        {defs.map((c) => {
          const labels = headLabels.get(c.key)
          return (
          <div
            key={c.key}
            data-col={c.key}
            className={
              (moveKey === c.key ? 'col-moving' : '') +
              (c.sort && sort.key === c.sort ? ' col-sorted' : '')
            }
            role="columnheader"
            aria-sort={c.sort && sort.key === c.sort ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}
            // The shared `[tabindex]:focus-visible` ring in base.css is an
            // outline-shadow. An inline `boxShadow: none` used to beat it,
            // so a keyboard reader landing on a sortable header saw only the
            // same faint hover wash as a mouse. The sorted underline now
            // lives in a class and the focus rule keeps both signals.
            tabIndex={c.sort ? 0 : undefined}
            aria-keyshortcuts={c.sort ? 'Enter Space' : undefined}
            onKeyDown={(e) => {
              // The global handler leaves keys to [role="columnheader"], but
              // a held Enter/Space still arrived here at the OS repeat rate:
              // every flip re-sorted the virtualised window. The shared
              // activation rule owns both the target and the repeat check.
              if (!c.sort || !isActivationKey(e)) return
              e.preventDefault()
              onSort(c.sort)
            }}
            onPointerDown={(e) => startColMove(e, c)}
            onClick={() => {
              // a press that travelled was a drag, and the click that follows
              // it is not a request to sort
              if (movedRef.current) {
                movedRef.current = false
                return
              }
              if (c.sort) onSort(c.sort)
            }}
            style={{
              // The active column's label is text, not a ring: --accent-text
              // keeps it above WCAG AA on the light header wells, while the
              // underline below stays the brighter --accent border colour.
              color: sort.key === c.sort ? 'var(--accent-text)' : 'var(--fg-dim)',
              // the sorted column's quiet underline is .col-sorted in
              // table.css, so the shared focus ring is never overwritten
              cursor: c.sort ? 'pointer' : 'default'
            }}
            title={labels?.title ?? ''}
          >
            <span className="col-head-label">
              {labels?.label ?? t(c.label)}
              {c.sort && sort.key === c.sort ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
            </span>
            {!twoLines && <span
              className={'col-grip' + (dragKey === c.key ? ' on' : '')}
              title={labels?.gripTitle ?? ''}
              role="separator"
              aria-orientation="vertical"
              aria-label={labels?.gripLabel ?? ''}
              aria-keyshortcuts="ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight Home Enter"
              aria-valuemin={c.min ?? MIN_PX}
              aria-valuemax={MAX_PX}
              // A column the reader has not dragged yet keeps its fractional
              // track, so there is no pixel value to announce until the
              // first press. Once there is one, announce the same clamped
              // value the grid paints: an old config's out-of-range width
              // used to give the separator a value below aria-valuemin.
              aria-valuenow={colWidths?.[c.key] === undefined
                ? undefined
                : clampColWidth(c, colWidths?.[c.key] ?? MIN_PX)}
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return
                // The separator's key rule was written for both handles but
                // only the splitter used it. On the grip, Enter confirming an
                // IME candidate reset the width, and a held Home repeated the
                // reset at the OS repeat rate; arrow repeats stay live because
                // holding an arrow is how the edge is moved.
                const action = resetKeyEventAction(e)
                if (!action) return
                e.preventDefault()
                e.stopPropagation()
                if (action === 'reset') {
                  onColWidth?.(c.key, null)
                  return
                }
                const cell = e.currentTarget.parentElement
                const now = colWidths?.[c.key] ?? cell?.getBoundingClientRect().width ?? 100
                const step = e.shiftKey ? 48 : 16
                onColWidth?.(c.key, clampColWidth(
                  c, now + (action === 'nudge-right' ? step : -step)
                ))
              }}
              onPointerDown={(e) => {
                // without this the press also lands on the header, which
                // would start a reorder drag on top of the width one
                e.stopPropagation()
                startColDrag(e, c)
              }}
              // a press on the handle is not a request to sort
              onClick={(e) => e.stopPropagation()}
              onDoubleClick={(e) => {
                e.stopPropagation()
                onColWidth?.(c.key, null)
              }}
            />}
          </div>
          )
        })}
        {/* where the column would land.  Drawn on the header rather than on a
            cell, because a gap after the last column has no cell to draw on. */}
        {moveKey && dropAt != null && <div className="col-drop" style={{ left: boundedVirtualCssPx(dropX, false) }} />}
      </div>

      <div
        className="table-wrap"
        ref={parentRef}
        onClick={(e) => {
          // row clicks bubble up here, so ask the target which list it came
          // from rather than treating every click on the container as blank
          if (isListBlank(e.target, 'row')) onClearSelection()
        }}
        onScroll={(e) => {
          // A frame can deliver several scroll events, and each assignment
          // to the header's scrollLeft forces layout on top of the
          // virtualiser's own work. Only a changed value is worth a write,
          // and the answer stays synchronous so the labels remain above the
          // values in the frame the reader scrolled.
          const h = headRef.current
          const left = e.currentTarget.scrollLeft
          if (h && shouldSyncHorizontalScroll(h.scrollLeft, left)) h.scrollLeft = left
        }}
      >
        {!docs.length ? (
          (empty ?? <div className="empty">{t('没有匹配的文献')}</div>)
        ) : (
          <div role="rowgroup" style={{ height: virtualTotalCssPx(v.getTotalSize()), position: 'relative' }}>
            {v.getVirtualItems().map((vi) => {
              const d = docs[vi.index]
              return (
                <DocRow
                  key={d.id}
                  d={d}
                  twoLines={twoLines}
                  defs={defs}
                  COLS={COLS}
                  index={vi.index}
                  size={vi.size}
                  start={vi.start}
                  // Two booleans instead of the whole selection state:
                  // an arrow key now changes exactly two rows.
                  selected={selectedId === d.id}
                  picked={multiSet.has(d.id)}
                  multi={multi}
                  t={t}
                  citationCounts={citationCounts}
                  onSelect={onSelect}
                  onContextMenu={onContextMenu}
                  onToggleStar={onToggleStar}
                />
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
})
