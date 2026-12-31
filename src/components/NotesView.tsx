import { memo, useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react'
import { ignoreFailure, FAILURE } from '../../shared/failures'
import { boundedSkipSampleName } from '../../shared/skipSample'
import ResultCapHint from './ResultCapHint'
import type { Annotation, Doc } from '../../shared/types'
import { annotationDotColor } from '../lib/pdfgeom'
import { filterNoteRows, sortedNoteRows, type NoteRow } from '../lib/notesRows'
import { PANE_FILTER_CAP, clipPaneFilterText, paneFilterAtCap, shouldClearPaneFilter } from '../lib/paneFilterInput'
import { inputCapMessage } from '../lib/inputCeiling'
import {
  createNoteRowLabelCache,
  noteRowStaticLabels,
  type NoteRowLabels,
  type NoteRowStaticLabels
} from '../lib/noteRowLabels'
import { useI18n } from '../lib/i18nContext'
import { SHORTCUT_ACCESSIBLE_KEYS } from '../lib/shortcutHelp'
import { runAcknowledgedAction } from '../lib/openAction'
import { raceWithTimeout, unresponsiveIpcError } from '../lib/ipcTimeout'
import { IPC_STATUS_TIMEOUT_MS } from '../lib/timing'
import {
  RESULT_PAGE_SIZE,
  firstPage,
  nextPage,
  pagingKey,
  remainingCount,
  shownLimit,
  type ResultPage
} from '../lib/resultPaging'
import { useFlashMessage } from '../lib/hooks/useFlashMessage'
import { NO_IDS } from '../lib/emptyIds'
import { createClipboardGate } from '../lib/clipboardGate'

interface Props {
  /** Every annotation in the store, not just the open document's. */
  anns: Annotation[]
  /** The library's one id index, built in App and shared with the other
   *  result panes; grouping notes only needs one O(1) answer per mark. */
  docById: Map<string, Doc>
  onClose: () => void
  /** Select the document and open its reader at the page. */
  onOpen: (d: Doc, page: number) => void
  onDelete: (a: Annotation) => void
  /** A delete rewrites the whole annotation table, so a second press while
   *  one is in flight would resurrect the row the first one removed. */
  deleting: boolean
  /** Resolves to whether the clipboard accepted the text, so one press can
   *  answer "Copied" or tell the reader why it did not. */
  onCopy: (a: Annotation, d: Doc | undefined) => Promise<boolean>
  /** The window's one visible error line. */
  onErr?: (message: string) => void
}

/** Highlights whose text is known are quoted; the rest are described by what
 *  they are, because "高亮" repeated twenty times tells nobody anything.
 *
 *  The quoted text is the reader's own writing and must never be looked up
 *  as a dictionary key: a highlight that happens to say 设置 or 笔记 would
 *  come back as "Settings" or "Note" in an English interface. Only the
 *  fallback is an interface word, so it travels as `key` and the two are
 *  translated separately. */
interface AnnotationLabel {
  text: string
  key?: string
}
export function annotationLabel(a: Annotation): AnnotationLabel {
  const text = (a.note || a.text || '').replace(/\s+/g, ' ').trim()
  if (text) return { text }
  const key = a.type === 'note' ? '笔记' : '高亮'
  return { text: key, key }
}

/** What the row prints: the fallback in the interface language, the reader's
 *  own words exactly as written. */
export function shownAnnotationLabel(a: Annotation, tr: (s: string) => string): string {
  const l = annotationLabel(a)
  return l.key ? tr(l.key) : l.text
}

interface NoteRowProps {
  row: NoteRow
  /** The three sentences of this row, answered once by the pane's weak cache. */
  labels: NoteRowLabels
  staticLabels: NoteRowStaticLabels
  copying: boolean
  deleting: boolean
  onOpen: (d: Doc, page: number) => void
  onDelete: (a: Annotation) => void
  /** The pane owns the gate, the ceiling and the flash, so the row only has
   *  to say which mark was pressed. */
  onCopyRow: (a: Annotation, d: Doc | undefined) => void
}

/** One highlight in the cross-document list.
 *
 *  Every keystroke in the pane's filter, every copy flash, every "show more"
 *  press and every 300 ms progress ping elsewhere in App used to rebuild all
 *  of these composite rows: two accessible names, two tooltips, a colour dot,
 *  a page badge and three inline handlers per row. The pane's delegates and
 *  its answer arrays are stable, so a `memo` boundary here reduces those
 *  renders to the one row whose own props actually changed. */
const NoteRowView = memo(function NoteRowView({
  row,
  labels,
  staticLabels,
  copying,
  deleting,
  onOpen,
  onDelete,
  onCopyRow
}: NoteRowProps) {
  const { a, doc, page } = row
  // The button's `aria-label` hides every child from its accessible name;
  // the highlighted sentence is still read through a description outside it.
  const textHintId = useId()
  // The pane can show dozens of identical "复制" / "删除" buttons. The row's
  // open hint already names the paper and page; the first words of its own
  // highlight make the two action buttons say which row they belong to
  // without turning an opaque id into an accessible name. Clamp the quote so
  // a long highlight cannot make the name itself unbounded.
  const rowIdentity = `${labels.openHint} · ${labels.text.slice(0, 80)}`
  return (
    <div
      data-id={doc?.id ?? ''}
      className="notes-row"
      // An ARIA button makes its children presentational, so
      // 复制 and 删除 could not be reached by a screen reader.
      // The open press is a native button now: it owns
      // Enter/Space and the focus ring, while the whole row
      // still answers a mouse click.
      onClick={() => doc && onOpen(doc, page)}
    >
      <button
        type="button"
        className="notes-row-open"
        aria-label={labels.openHint}
        aria-describedby={textHintId}
        title={labels.openHint}
        onClick={(e) => {
          e.stopPropagation()
          if (doc) onOpen(doc, page)
        }}
      >
        <span className="ann-dot" style={{ background: annotationDotColor(a.color) }} />
        <span className="pg">p{page}</span>
        <span className="notes-text" title={labels.text}>
          {labels.text}
        </span>
        <span className="grow" />
      </button>
      <span id={textHintId} className="sr-only">{labels.text}</span>
      <button
        className="notes-act"
        title={labels.copyHint}
        aria-label={`${labels.copyHint} · ${rowIdentity}`}
        disabled={copying}
        aria-busy={copying}
        onClick={(e) => {
          e.stopPropagation()
          if (copying) return
          onCopyRow(a, doc)
        }}
      >
        {staticLabels.copyLabel}
      </button>
      <button
        className="notes-act danger"
        title={staticLabels.deleteHint}
        aria-label={`${staticLabels.deleteHint} · ${rowIdentity}`}
        disabled={deleting}
        aria-busy={deleting}
        onClick={(e) => {
          e.stopPropagation()
          onDelete(a)
        }}
      >
        {staticLabels.deleteLabel}
      </button>
    </div>
  )
})

/**
 * Every annotation in the library, across documents.
 *
 * The question this answers is "where did I underline that" — asked days
 * later, about a paper that is no longer open.  Per-document lists cannot
 * answer it, and the annotations live in a local store keyed by document id,
 * so a cross-document view is a join rather than a new data structure.
 */
function NotesView({
  anns,
  docById,
  onClose,
  onOpen,
  onDelete,
  deleting,
  onCopy,
  onErr
}: Props) {
  const tr = useI18n()
  const [q, setQ] = useState('')
  /** A pasted phrase that reaches the cap silently lost its tail. The box
   *  now says so in words, in the interface language. */
  const atCap = paneFilterAtCap(q)
  const capMessage = useMemo(() => inputCapMessage(tr, tr('筛选词'), PANE_FILTER_CAP), [tr])
  const [onlyNotes, setOnlyNotes] = useState(false)
  // A library can carry thousands of highlights. The typed character has to
  // land in the box on this frame; grouping and sorting the answer can wait
  // for the next one rather than blocking the key.
  const deferredQuery = useDeferredValue(q)
  const { message: copied, flash: flashCopied } = useFlashMessage()
  // The copy answers asynchronously. One press owns the button until it
  // lands, so a double click cannot fire two clipboard writes, and leaving
  // the view mid-write does not resurrect a state on an unmounted tree.
  const [copying, setCopying] = useState(false)
  /** The claim happens in the press handler, one turn before React commits
   *  `copying`. Without it two list presses in one tick both start a write. */
  const clipboardGate = useMemo(() => createClipboardGate(), [])
  const aliveRef = useRef(false)
  useEffect(() => {
    aliveRef.current = true
    return () => { aliveRef.current = false }
  }, [])

  // Sorting is a property of the annotation table, not of the word being
  // typed: split the one memo so a keystroke filters an already ordered list
  // instead of walking, rebuilding and re-sorting the whole library again.
  const sorted = useMemo(
    () => sortedNoteRows(anns, docById, onlyNotes),
    [anns, docById, onlyNotes]
  )
  const rows = useMemo(
    () => filterNoteRows(sorted, deferredQuery, (a) => shownAnnotationLabel(a, tr)),
    [sorted, deferredQuery, tr]
  )

  /** Grouped by document, so a paper with six highlights reads as one block
   *  instead of six unrelated lines. */
  /** Words that are fixed by the language, not by any row on the screen. */
  const staticLabels = useMemo(() => noteRowStaticLabels(tr), [tr])
  /** Row objects survive a keystroke until the deferred answer changes, so
   *  their three sentences are answered once and kept by identity. */
  const labelCache = useMemo(() => createNoteRowLabelCache(), [])
  const groups = useMemo(() => {
    const m = new Map<string, { doc: Doc | undefined; rows: NoteRow[] }>()
    for (const r of rows) {
      const key = r.doc?.id ?? r.a.docId ?? '?'
      const g = m.get(key)
      if (g) g.rows.push(r)
      else m.set(key, { doc: r.doc, rows: [r] })
    }
    // Carry the grouping key out with the group. The render used to name a
    // group without a document from its position in this length-sorted
    // window, so adding one highlight could shift every index:
    // the fold state and the React key then belonged to a different paper.
    return [...m.entries()]
      .map(([id, g]) => ({ id, ...g }))
      .sort((a, b) => b.rows.length - a.rows.length)
  }, [rows])

  /** One answer feeds the ellipsising status line and its tooltip, so the
   *  clipped text is always recoverable without widening the pane head. */
  const headStat = useMemo(
    () => tr('{n} 条 · {m} 篇', { n: rows.length, m: groups.length }),
    [tr, rows.length, groups.length]
  )

  // The same window the full-text and references panels use: a reader who
  // highlighted their way through five thousand papers should not pay for
  // five thousand groups of rows in one commit. The key covers both controls
  // that change the answer, so the window resets during render rather than
  // after one stale full-size paint.
  const key = pagingKey(deferredQuery, onlyNotes)
  const [page, setPage] = useState<ResultPage>(() => firstPage(key))
  const limit = shownLimit(page, key, groups.length)
  const more = nextPage(page, key, groups.length)

  /** The outer window bounds groups, not rows: one paper read cover to cover
   *  can hold hundreds of highlights and still put hundreds of composite
   *  rows in a single commit. Give each group the same window and one press
   *  to open it, with the answer keyed to the filter like the outer one. */
  const [expandedRows, setExpandedRows] = useState<{ key: string; ids: Set<string> }>(() => ({
    key: '',
    ids: new Set<string>()
  }))
  const rowIds = expandedRows.key === key ? expandedRows.ids : NO_IDS

  /** The clipboard gate, its ceiling and the flash are pane-wide. Keeping
   *  them here means the row boundary never has to hold a live ref or an
   *  async body, and leaving the pane mid-write still releases nothing on an
   *  unmounted tree. */
  const copyRow = useCallback((a: Annotation, doc: Doc | undefined) => {
    if (!clipboardGate.claim()) return
    setCopying(true)
    void runAcknowledgedAction(
      // `copying` disables every row's button, not just
      // this one. A clipboard channel that never answered
      // used to leave the whole pane disabled with no
      // failure line and no way to ask again.
      () => raceWithTimeout(
        onCopy(a, doc),
        IPC_STATUS_TIMEOUT_MS,
        () => unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS)
      ),
      '复制失败',
      tr,
      onErr
    ).then((ok) => {
      if (!aliveRef.current) return
      if (ok) flashCopied(tr('已复制'), 1800)
    }).finally(() => {
      // A failure must release the pane-wide gate too.
      clipboardGate.release()
      if (aliveRef.current) setCopying(false)
    }).catch((e: unknown) => ignoreFailure(FAILURE.clipboardAnswerTail, e))
  }, [clipboardGate, onCopy, tr, onErr, flashCopied])

  const clearFilters = useCallback(() => {
    setQ('')
    setOnlyNotes(false)
  }, [])

  return (
    <div className="pane pane-mid">
      <div className="pane-head">
        <span>{tr('全部标注')}</span>
        <span className="grow" />
        {/* The count changes on every keystroke of the pane filter. The whole
            sentence stays in the title and in the visible text; a polite live
            region here queued one announcement per key. */}
        <span className="pane-head-stat" title={headStat} role="status" aria-live="off">
          {headStat}
        </span>
        <button className="pane-head-btn" aria-keyshortcuts="Escape" onClick={onClose}>
          {tr('返回库')}
        </button>
      </div>
      <div className="notes-bar">
        <span className="notes-filter">
          <input
            aria-label={tr('在标注里筛选（笔记内容、篇名）')}
            placeholder={tr('在标注里筛选（笔记内容、篇名）')}
            value={q}
            maxLength={PANE_FILTER_CAP}
            aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.paneFilter}
            title={tr('按 Esc 清空筛选')}
            aria-describedby={atCap ? 'notes-filter-cap-hint' : undefined}
            onChange={(e) => setQ(clipPaneFilterText(e.target.value))}
            onKeyDown={(e) => {
              if (q && shouldClearPaneFilter(e)) {
                e.preventDefault()
                e.stopPropagation()
                setQ('')
              }
            }}
          />
          {atCap && (
            <span
              id="notes-filter-cap-hint"
              className="cap-hint search-cap-hint"
              aria-live="off"
              title={capMessage}
            >
              {tr('已达上限')}
              <span className="sr-only">{capMessage}</span>
            </span>
          )}
          {q && (
            <button
              className="search-clear"
              title={tr('清空搜索')}
              aria-label={tr('清空搜索')}
              onClick={() => setQ('')}
            >
              ×
            </button>
          )}
        </span>
        <label className="notes-only">
          <input
            type="checkbox"
            checked={onlyNotes}
            onChange={(e) => setOnlyNotes(e.target.checked)}
          />
          {tr('只看写了笔记的')}
        </label>
        <button
          className="pane-head-btn"
          title={tr('把当前筛选出来的标注文本复制到剪贴板')}
          disabled={copying || !rows.length}
          aria-busy={copying}
          onClick={() => {
            // `copying` is the whole pane's clipboard gate, and this press
            // has to claim it too. A press here while one row's copy was in
            // flight used to send a second clipboard write, and the list
            // press itself left every button enabled with no busy feedback
            // for the whole ceiling.
            if (!clipboardGate.claim()) return
            setCopying(true)
            void runAcknowledgedAction(
              () => raceWithTimeout(
                window.api.copyText(
                  rows
                    .map((r) => `${shownAnnotationLabel(r.a, tr)}\t${r.doc?.title ?? ''}\tp${r.page}`)
                    .join('\n')
                ),
                IPC_STATUS_TIMEOUT_MS,
                () => unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS)
              ),
              '复制列表失败',
              tr,
              onErr
            ).then((ok) => {
              if (aliveRef.current && ok) flashCopied(tr('已复制'), 1800)
            }).finally(() => {
              clipboardGate.release()
              if (aliveRef.current) setCopying(false)
            }).catch((e: unknown) => ignoreFailure(FAILURE.clipboardAnswerTail, e))
          }}
        >
          {copied ?? tr('复制列表')}
        </button>
        {/* The button's own label changes to 「已复制」 for 1.8 s, but a
            screen reader is not told about a label change on the element it
            already left. One quiet live region says the same sentence. */}
        <span className="sr-only" role="status" aria-live="polite">{copied ?? ''}</span>
      </div>
      <div className="notes-list">
        {!rows.length ? (
          <div className="empty" role="status">
            {anns.length ? tr('没有匹配的标注') : tr('还没有任何标注。在阅读器里选中文字即可高亮。')}
            {/* A filter with no answer is a dead end unless it names the way
                out. Both controls are cleared by the same press. */}
            {anns.length && (deferredQuery || onlyNotes) ? (
              <button className="ft-empty-action" onClick={clearFilters}>
                {tr('清空这些条件')}
              </button>
            ) : null}
          </div>
        ) : (
          groups.slice(0, limit).map((g) => {
            const groupId = g.id
            const open = rowIds.has(groupId)
            const shownRows = open ? g.rows.length : Math.min(RESULT_PAGE_SIZE, g.rows.length)
            return (
              <div key={groupId} className="notes-group">
                <div className="notes-doc" title={boundedSkipSampleName(g.doc?.title ?? staticLabels.missing)}>
                  <span className="notes-count">{g.rows.length}</span>
                  <span className="notes-title">{g.doc?.title ?? staticLabels.missing}</span>
                </div>
                {g.rows.slice(0, shownRows).map((r) => {
                  // One call for the three sentences this row repeats as an
                  // accessible name, a tooltip and visible text.
                  const labels = labelCache.labelsFor(r, tr, shownAnnotationLabel)
                  return (
                    <NoteRowView
                      key={r.a.id}
                      row={r}
                      labels={labels}
                      staticLabels={staticLabels}
                      copying={copying}
                      deleting={deleting}
                      onOpen={onOpen}
                      onDelete={onDelete}
                      onCopyRow={copyRow}
                    />
                  )
                })}
                {g.rows.length > RESULT_PAGE_SIZE && (
                  <button
                    className="ft-more"
                    aria-expanded={open}
                    onClick={() =>
                      setExpandedRows((prev) => {
                        const ids = new Set(prev.key === key ? prev.ids : [])
                        if (ids.has(groupId)) ids.delete(groupId)
                        else ids.add(groupId)
                        return { key, ids }
                      })
                    }
                  >
                    {open ? tr('收起') : tr('还有 {n} 处…', { n: g.rows.length - shownRows })}
                  </button>
                )}
              </div>
            )
          })
        )}
        {more && (
          <div className="ft-more-pager">
            <button className="ft-empty-action" onClick={() => setPage(more)}>
              {tr('再显示 {n} 篇…', { n: remainingCount(page, key, groups.length) })}
            </button>
          </div>
        )}
        <ResultCapHint total={groups.length} shown={limit} t={tr} />
      </div>
    </div>
  )
}

/** The answer only depends on the annotation table and the id index. The
 *  view used to take four inline arrow callbacks, so every keystroke in the
 *  library's search box rebuilt its grouped and sorted list as well. Its
 *  callbacks now come from the same stable delegates as the two hit panes. */
export default memo(NotesView)
