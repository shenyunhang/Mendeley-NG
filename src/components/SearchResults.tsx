import { memo, useEffect, useMemo, useRef } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { Doc } from '../../shared/types'
import { isListBlank } from '../lib/listBlank'
import { matchDoc, partsToPlainText, type DocMatch, type Part } from '../lib/match'
import { normaliseQuery } from '../lib/searchScope'
import { useI18n } from '../lib/i18nContext'
import { READ_ON_DOUBLE_CLICK_PROPS } from '../lib/doubleClickRead'
import { isContextMenuKey, rowMenuAnchorFor, type RowMenuAnchor } from '../lib/contextMenuKey'
import { isActivationKey } from '../lib/keyboardScope'
import { createSelectionFollower } from '../lib/virtualSelection'
import type { Translator } from '../lib/i18n'
import { dragIdsForRow, resultCardStyle, selectionClassNames, virtualTotalCssPx } from '../lib/listRowFacts'
import { boundedSkipSampleName } from '../../shared/skipSample'

/** One screenful holds a couple of dozen cards. A bounded least-recently-used
 *  window keeps a long scroll from turning the per-card match cache into a
 *  second copy of the whole library's rendered labels. */
const MATCH_CACHE_LIMIT = 512

interface Props {
  docs: Doc[]
  /** The same id -> position map App uses for arrow keys. It belongs to the
   *  filtered answer, so the caller builds it once for either pane. */
  indexById: Map<string, number>
  /** What is being searched for.  The same list is drawn without any marks
   *  when this is empty, which is why the caller only shows this pane while
   *  there is something in the box. */
  query: string
  /** Words that actually occur in a near match, keyed by document id. */
  nearTerms?: Map<string, string[]>
  noteMap: Record<string, string>
  selectedId: string | null
  onSelect: (d: Doc, index: number, mod: { shift: boolean; add: boolean }) => void
  /** A click on the empty part of the result list. */
  onClearSelection: () => void
  onContextMenu?: (d: Doc, e: RowMenuAnchor) => void
  multi: string[]
  /** base UI font size; the card height follows it */
  fontSize: number
  /** The deferred query is still settling: the cards on screen are the
   *  previous answer. Say so on the listbox instead of only on the toolbar
   *  badge, which a screen reader never reaches while reading the list. */
  searching?: boolean
  empty?: React.ReactNode
}

/** Draw one run of text, marking the part that matched. */
function Runs({ parts }: { parts: Part[] }) {
  return (
    <>
      {parts.map((p, i) =>
        p.hit ? <mark key={i}>{p.t}</mark> : <span key={i}>{p.t}</span>
      )}
    </>
  )
}

interface CardProps {
  d: Doc
  /** The cached match for this one card. Its identity survives a selection
   *  change, so marking the title and the two snippets is not repeated. */
  m: DocMatch
  index: number
  size: number
  start: number
  setSize: number
  selected: boolean
  picked: boolean
  near: boolean
  /** The whole multi-selection, needed only when a drag starts on one of
   *  its rows. The original array, not a Set: the drag payload is that array
   *  itself, while membership is already answered by `picked`. */
  multi: string[]
  t: Translator
  onSelect: (d: Doc, index: number, mod: { shift: boolean; add: boolean }) => void
  onContextMenu?: (d: Doc, e: RowMenuAnchor) => void
}

/**
 * One result card has its own render boundary.
 *
 * The pane is memoised too, but a memoised pane still redraws every card it
 * maps over whenever one of its own inputs changes. Arrow keys change the
 * selected id, the deferred-query badge changes `searching`, a font-size
 * shortcut changes `fontSize`, a language switch changes the translator:
 * each of those used to rebuild about thirty cards, their titles, up to two
 * field snippets and five tooltips.
 * Now the pane answers those two booleans once per card and only the cards
 * whose answer changed render.
 *
 * The props are primitives, the cached match, the document and the stable
 * delegates from App. The style object is built here, inside the boundary:
 * building it in the parent's map would hand every card a new object.
 */
const ResultCard = memo(function ResultCard({
  d, m, index, size, start, setSize, selected, picked, near, multi, t,
  onSelect, onContextMenu
}: CardProps) {
  // The Runs children and the source span keep the whole answer; only the
  // three hover strings read the one-line room. A matched title, an author
  // join and a field snippet all come from local library fields. [推断]
  const shownTitle = boundedSkipSampleName(partsToPlainText(m.title))
  const shownAuthors = boundedSkipSampleName(
    partsToPlainText(m.authors) + (m.source ? ` · ${m.source}` : '')
  )
  return (
    <div
      // which paper a card is cannot be read from where it sits:
      // the list is virtual, so the third card on screen is the
      // third of the matches and not the third of the library.  The
      // table rows carry it for the same reason, and a search is
      // exactly the case where a check needs to name one paper.
      data-id={d.id}
      // Searching is the most common way to reach a paper, so the same
      // double click that reads a table row reads a result card. The
      // window-level handler owns the gesture.
      {...READ_ON_DOUBLE_CLICK_PROPS}
      className={selectionClassNames('res-row', selected, picked)}
      role="option"
      // The selected / multi-selected answer is otherwise only a
      // background colour and an inset rule, neither of which is
      // in the accessibility tree. It also decides which ids a
      // drag carries, so the state has to be nameable. `aria-selected`
      // is the option's own state; `aria-pressed` described a toggle
      // that did not exist.
      aria-selected={selected || picked}
      // Only the visible window is in the DOM, so the option has
      // to say its own place and the size of the whole list;
      // otherwise a screen reader announces twenty papers as the
      // entire answer to the search.
      aria-posinset={index + 1}
      aria-setsize={setSize}
      aria-haspopup="menu"
      aria-keyshortcuts="Shift+F10 ContextMenu"
      tabIndex={0}
      draggable
      onDragStart={(e) => {
        // the gesture means the selection, not the card it started
        // on, so a card that is part of it travels with the rest
        const ids = dragIdsForRow(d.id, picked, multi)
        e.dataTransfer.setData('text/doc-ids', JSON.stringify(ids))
        e.dataTransfer.setData('text/doc-id', d.id)
        e.dataTransfer.effectAllowed = 'copy'
      }}
      onClick={(e) =>
        onSelect(d, index, { shift: e.shiftKey, add: e.ctrlKey || e.metaKey })
      }
      onKeyDown={(e) => {
        // The result card has its own row menu: announce it and
        // give the keyboard the same way in as the table row.
        if (isContextMenuKey(e)) {
          e.preventDefault()
          e.stopPropagation()
          if (!picked) onSelect(d, index, { shift: false, add: false })
          onContextMenu?.(d, rowMenuAnchorFor(e.currentTarget))
          return
        }
        // A held Enter/Space is one press, not a stream of
        // selections; the window's global keys already have this
        // guard, a focused option has to answer it for itself.
        if (!isActivationKey(e)) return
        e.preventDefault()
        onSelect(d, index, { shift: e.shiftKey, add: e.ctrlKey || e.metaKey })
      }}
      onContextMenu={(e) => {
        if (!picked) onSelect(d, index, { shift: false, add: false })
        onContextMenu?.(d, e)
      }}
      style={resultCardStyle(size, start)}
    >
      <div className="res-head">
        <span className="res-title" title={shownTitle}>
          <Runs parts={m.title} />
        </span>
        {near ? (
          <span className="res-near" title={t('没有完全匹配的结果，这是按词形相近找到的')}>
            {t('相近')}
          </span>
        ) : null}
        {m.year ? <span className="res-year">{m.year}</span> : null}
      </div>
      {m.authors.length ? (
        <div
          className="res-authors"
          title={shownAuthors}
        >
          <Runs parts={m.authors} />
          {m.source ? <span className="res-src"> · {m.source}</span> : null}
        </div>
      ) : null}
      {/* only the fields the query is in, and at most two of them:
          a card that grows to fit every match stops being scannable,
          and the rest are one click away in the details pane */}
      {m.fields.slice(0, 2).map((f) => (
        <div
          className="res-field"
          key={f.label}
          title={`${f.label} ${boundedSkipSampleName(partsToPlainText(f.parts))}`}
        >
          <span className="res-label">{f.label}</span>
          <Runs parts={f.parts} />
        </div>
      ))}
    </div>
  )
})

/**
 * The library as search results rather than as a table.
 *
 * A table can say that a paper matched.  It cannot say why, and "why" is the
 * whole reason somebody reads a list of results instead of just opening the
 * one they wanted: the same fifty papers come back for a word that is in the
 * title and for a word that appears once in the abstract, and only the second
 * one is worth opening.
 *
 * So the fields that matched are shown as a snippet around the match, and the
 * ones that did not match are not shown at all — a paper wrapped in all of
 * its metadata buries the one line that explains why it is on the list.
 *
 * The pane is a list of cards rather than a second mode of the table because
 * the two want incompatible things: a table is for comparing one column
 * across many papers, and these are for reading one paper at a time.  It is
 * only drawn while there is a query.
 */
export default memo(function SearchResults({
  docs,
  indexById,
  query,
  nearTerms,
  noteMap,
  selectedId,
  onSelect,
  onClearSelection,
  onContextMenu,
  multi,
  fontSize,
  searching,
  empty
}: Props) {
  const t = useI18n()
  const parentRef = useRef<HTMLDivElement>(null)
  // One membership test per result card; a full-library Ctrl+A makes a linear
  // scan of the id array quadratic in the number of hits.
  const multiSet = useMemo(() => new Set(multi), [multi])

  // read back from CSS rather than hard-coding it, so a card that the reader
  // has made taller by scaling the UI is not measured at the old height
  const cardH = useMemo(() => {
    const probe = document.createElement('div')
    probe.style.cssText = 'position:absolute;visibility:hidden;height:var(--res-h)'
    document.body.appendChild(probe)
    const h = probe.offsetHeight
    probe.remove()
    return h || 76
  }, [fontSize])

  const v = useVirtualizer({
    count: docs.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => cardH,
    overscan: 12
  })

  useEffect(() => {
    v.measure()
  }, [cardH, v])

  // The same arrow keys that step through the table step through these cards,
  // and only the window plus twelve overscan cards are mounted. Without a
  // scroll to the selected index, holding Down past the fold leaves the
  // highlight, `aria-selected` and every visible card unchanged — the key
  // looks broken even though the details pane is moving through papers.
  // Seeded with the id present when the pane mounted; only the first value of
  // a useRef is kept, so a later render does not move the baseline.
  const follower = useRef(createSelectionFollower(selectedId))
  useEffect(() => {
    // Only a new selected paper scrolls. A new query rebuilds `indexById` but
    // must leave the top of the answer where the reader is looking.
    const i = follower.current(indexById, selectedId)
    if (i !== null) v.scrollToIndex(i, { align: 'auto' })
  }, [selectedId, indexById, v])

  /**
   * The match for one card, built the first time that card is asked for.
   *
   * Building all of them up front is the obvious way to write this and the
   * expensive one: a card costs a pass over every searchable field, abstract
   * included, and only the twenty-odd on screen are ever drawn.  Building
   * them per card makes a scroll free after the first pass, because the
   * cache outlives the render that filled it.
   */
  // The list is filtered with normaliseQuery, which folds whitespace. Passing
  // the raw trimmed query here made a term typed with two spaces match the
  // list but leave every card without a <mark> or a field snippet. Matching
  // and marking must be driven by the same normalised query as the filter.
  const q = normaliseQuery(query)
  const matchAt = useMemo(() => {
    const cache = new Map<string, DocMatch>()
    return (i: number): DocMatch => {
      const d = docs[i]
      const hit = cache.get(d.id)
      if (hit) {
        // Map iteration order is insertion order, so delete-and-reinsert on
        // a hit is the whole LRU rule (same convention as countLabelCache).
        cache.delete(d.id)
        cache.set(d.id, hit)
        return hit
      }
      const made = matchDoc(d, q, noteMap[d.id], nearTerms?.get(d.id), t)
      cache.set(d.id, made)
      while (cache.size > MATCH_CACHE_LIMIT) {
        const oldest = cache.keys().next()
        if (oldest.done) break
        cache.delete(oldest.value)
      }
      return made
    }
    // The cache holds rendered labels, so a language switch has to rebuild it.
  }, [docs, q, noteMap, nearTerms, t])

  return (
    <div
      className="res-wrap"
      ref={parentRef}
      // The cards are a selection list, not a column of toggle buttons. A
      // listbox also says how many papers the virtualised window stands for,
      // while `aria-pressed` on each card used to claim a pressed/unpressed
      // toggle that never toggled anything.
      role="listbox"
      aria-label={t('文献列表')}
      aria-multiselectable="true"
      aria-busy={searching || undefined}
      onClick={(e) => {
        if (isListBlank(e.target, 'res-row')) onClearSelection()
      }}
    >
      {!docs.length ? (
        (empty ?? <div className="empty">{t('没有匹配的文献')}</div>)
      ) : (
        // The virtualiser needs one positioned spacer. Presentation takes it
        // out of the accessibility tree so the options stay children of the
        // listbox instead of children of an unnamed container.
        <div role="presentation" style={{ height: virtualTotalCssPx(v.getTotalSize()), position: 'relative' }}>
          {v.getVirtualItems().map((vi) => {
            const d = docs[vi.index]
            return (
              <ResultCard
                key={d.id}
                d={d}
                // The cache outlives the render that filled it, so a
                // selection change hands the same match back to a card.
                m={matchAt(vi.index)}
                index={vi.index}
                size={vi.size}
                start={vi.start}
                setSize={docs.length}
                // Two booleans instead of the whole selection state: an
                // arrow key now changes exactly two cards.
                selected={selectedId === d.id}
                picked={multiSet.has(d.id)}
                near={nearTerms?.has(d.id) ?? false}
                multi={multi}
                t={t}
                onSelect={onSelect}
                onContextMenu={onContextMenu}
              />
            )
          })}
        </div>
      )}
    </div>
  )
})
