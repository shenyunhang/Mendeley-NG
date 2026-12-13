import { memo, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import type { Annotation, Doc } from '../../shared/types'
import { normaliseQuery } from '../lib/searchScope'
import { queryMatches } from '../lib/searchMatch'
import { useI18n } from '../lib/i18nContext'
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

interface Props {
  /** Every annotation in the store, not just the open document's. */
  anns: Annotation[]
  /** The library's one id index, built in App and shared with the other
   *  result panes; grouping notes only needs one O(1) answer per mark. */
  docById: Map<string, Doc>
  onClose: () => void
  /** Select the document and open its reader at the page. */
  onOpen: (d: Doc, page: number) => void
  onDelete: (id: string) => void
  /** A delete rewrites the whole annotation table, so a second press while
   *  one is in flight would resurrect the row the first one removed. */
  deleting: boolean
  /** Resolves to whether the clipboard accepted the text, so one press can
   *  answer "Copied" or tell the reader why it did not. */
  onCopy: (a: Annotation, d: Doc | undefined) => Promise<boolean>
  /** The window's one visible error line. */
  onErr?: (message: string) => void
}

interface Row {
  a: Annotation
  doc: Doc | undefined
  page: number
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
  const aliveRef = useRef(false)
  useEffect(() => {
    aliveRef.current = true
    return () => { aliveRef.current = false }
  }, [])

  const rows = useMemo<Row[]>(() => {
    const s = normaliseQuery(deferredQuery)
    const out: Row[] = []
    for (const a of anns) {
      const doc = docById.get(a.docId)
      const page = a.pos?.[0]?.page ?? a.page ?? 1
      if (onlyNotes && !(a.note || a.text)) continue
      if (s) {
        const hay = normaliseQuery(
          [shownAnnotationLabel(a, tr), a.note ?? '', a.text ?? '', doc?.title ?? '', doc?.source ?? ''].join(' ')
        )
        if (!queryMatches(hay, s, true)) continue
      }
      out.push({ a, doc, page })
    }
    // newest first: "what did I just mark" is asked more often than "what did
    // I mark two years ago". `created` is an ISO timestamp, so its codepoint
    // order is its chronological order; `localeCompare` here built a fresh
    // collator for every one of the O(A log A) comparisons.
    return out.sort((x, y) => {
      const a = String(y.a.created ?? '')
      const b = String(x.a.created ?? '')
      return a < b ? -1 : a > b ? 1 : 0
    })
  }, [anns, docById, deferredQuery, onlyNotes, tr])

  /** Grouped by document, so a paper with six highlights reads as one block
   *  instead of six unrelated lines. */
  const groups = useMemo(() => {
    const m = new Map<string, { doc: Doc | undefined; rows: Row[] }>()
    for (const r of rows) {
      const key = r.doc?.id ?? r.a.docId ?? '?'
      const g = m.get(key)
      if (g) g.rows.push(r)
      else m.set(key, { doc: r.doc, rows: [r] })
    }
    return [...m.values()].sort((a, b) => b.rows.length - a.rows.length)
  }, [rows])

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

  return (
    <div className="pane pane-mid">
      <div className="pane-head">
        <span>{tr('全部标注')}</span>
        <span className="grow" />
        <span className="pane-head-stat">
          {tr('{n} 条 · {m} 篇', { n: rows.length, m: groups.length })}
        </span>
        <button className="pane-head-btn" onClick={onClose}>
          {tr('返回库')}
        </button>
      </div>
      <div className="notes-bar">
        <span className="notes-filter">
          <input
            aria-label={tr('在标注里筛选（笔记内容、篇名）')}
            placeholder={tr('在标注里筛选（笔记内容、篇名）')}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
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
          disabled={!rows.length}
          onClick={() =>
            void runAcknowledgedAction(
              () =>
                window.api.copyText(
                  rows
                    .map((r) => `${shownAnnotationLabel(r.a, tr)}\t${r.doc?.title ?? ''}\tp${r.page}`)
                    .join('\n')
                ),
              '复制列表失败',
              tr,
              onErr
            ).then((ok) => {
              if (aliveRef.current && ok) flashCopied(tr('已复制'), 1800)
            })
          }
        >
          {copied ?? tr('复制列表')}
        </button>
      </div>
      <div className="notes-list">
        {!rows.length ? (
          <div className="empty">
            {anns.length ? tr('没有匹配的标注') : tr('还没有任何标注。在阅读器里选中文字即可高亮。')}
          </div>
        ) : (
          groups.slice(0, limit).map((g, i) => {
            const groupId = g.doc?.id ?? `missing-${i}`
            const open = rowIds.has(groupId)
            const shownRows = open ? g.rows.length : Math.min(RESULT_PAGE_SIZE, g.rows.length)
            return (
              <div key={groupId} className="notes-group">
                <div className="notes-doc" title={g.doc?.title ?? tr('(已不在库中)')}>
                  <span className="notes-count">{g.rows.length}</span>
                  <span className="notes-title">{g.doc?.title ?? tr('(已不在库中)')}</span>
                </div>
                {g.rows.slice(0, shownRows).map(({ a, doc, page }) => (
                  <div
                    key={a.id}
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
                      aria-label={
                        doc
                          ? tr('打开 {title} 第 {page} 页', { title: doc.title ?? '', page })
                          : tr('这篇已不在库中')
                      }
                      title={
                        doc
                          ? tr('打开 {title} 第 {page} 页', { title: doc.title ?? '', page })
                          : tr('这篇已不在库中')
                      }
                      onClick={(e) => {
                        e.stopPropagation()
                        if (doc) onOpen(doc, page)
                      }}
                    >
                      <span className="ann-dot" style={{ background: a.color }} />
                      <span className="pg">p{page}</span>
                      <span className="notes-text" title={shownAnnotationLabel(a, tr)}>
                        {shownAnnotationLabel(a, tr)}
                      </span>
                      <span className="grow" />
                    </button>
                    <button
                      className="notes-act"
                      title={tr('复制这条标注的文本')}
                      aria-label={tr('复制这条标注的文本')}
                      disabled={copying}
                      aria-busy={copying}
                      onClick={(e) => {
                        e.stopPropagation()
                        if (copying) return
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
                          if (aliveRef.current) setCopying(false)
                        })
                      }}
                    >
                      {tr('复制')}
                    </button>
                    <button
                      className="notes-act danger"
                      title={tr('删除这条标注')}
                      aria-label={tr('删除这条标注')}
                      disabled={deleting}
                      aria-busy={deleting}
                      onClick={(e) => {
                        e.stopPropagation()
                        onDelete(a.id)
                      }}
                    >
                      {tr('删除')}
                    </button>
                  </div>
                ))}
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
      </div>
    </div>
  )
}

/** The answer only depends on the annotation table and the id index. The
 *  view used to take four inline arrow callbacks, so every keystroke in the
 *  library's search box rebuilt its grouped and sorted list as well. Its
 *  callbacks now come from the same stable delegates as the two hit panes. */
export default memo(NotesView)
