import { useMemo, useState } from 'react'
import type { Annotation, Doc } from '../../shared/types'
import { normaliseQuery } from '../lib/searchScope'
import { queryMatches } from '../lib/searchMatch'
import { useI18n } from '../lib/i18nContext'
import { friendlyError } from '../lib/actionFailure'
import { useFlashMessage } from '../lib/hooks/useFlashMessage'

interface Props {
  /** Every annotation in the store, not just the open document's. */
  anns: Annotation[]
  docs: Doc[]
  onClose: () => void
  /** Select the document and open its reader at the page. */
  onOpen: (d: Doc, page: number) => void
  onDelete: (id: string) => void
  onCopy: (a: Annotation, d: Doc | undefined) => void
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
export default function NotesView({
  anns,
  docs,
  onClose,
  onOpen,
  onDelete,
  onCopy,
  onErr
}: Props) {
  const tr = useI18n()
  const [q, setQ] = useState('')
  const [onlyNotes, setOnlyNotes] = useState(false)
  const { message: copied, flash: flashCopied } = useFlashMessage()

  const byId = useMemo(() => {
    const m = new Map<string, Doc>()
    for (const d of docs) m.set(d.id, d)
    return m
  }, [docs])

  const rows = useMemo<Row[]>(() => {
    const s = normaliseQuery(q)
    const out: Row[] = []
    for (const a of anns) {
      const doc = byId.get(a.docId)
      const page = a.pos?.[0]?.page ?? a.page ?? 1
      if (onlyNotes && !(a.note || a.text)) continue
      if (s) {
        const hay = normaliseQuery(
          [annotationLabel(a).text, a.note ?? '', a.text ?? '', doc?.title ?? '', doc?.source ?? ''].join(' ')
        )
        if (!queryMatches(hay, s, true)) continue
      }
      out.push({ a, doc, page })
    }
    // newest first: "what did I just mark" is asked more often than "what did
    // I mark two years ago"
    return out.sort((x, y) => String(y.a.created ?? '').localeCompare(String(x.a.created ?? '')))
  }, [anns, byId, q, onlyNotes])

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

  return (
    <div className="pane pane-mid">
      <div className="pane-head">
        <span>{tr('全部标注')}</span>
        <span className="grow" />
        <span style={{ color: 'var(--fg-dim)' }}>
          {tr('{n} 条 · {m} 篇', { n: rows.length, m: groups.length })}
        </span>
        <button style={{ padding: '2px 6px', fontSize: '0.733rem' }} onClick={onClose}>
          {tr('返回库')}
        </button>
      </div>
      <div className="notes-bar">
        <input
          style={{ flex: 1 }}
          placeholder={tr('在标注里筛选（笔记内容、篇名）')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <label className="notes-only">
          <input
            type="checkbox"
            checked={onlyNotes}
            onChange={(e) => setOnlyNotes(e.target.checked)}
          />
          {tr('只看写了笔记的')}
        </label>
        <button
          title={tr('把当前筛选出来的标注文本复制到剪贴板')}
          disabled={!rows.length}
          onClick={() =>
            void window.api.copyText(
              rows.map((r) => `${annotationLabel(r.a).text}\t${r.doc?.title ?? ''}\tp${r.page}`).join('\n')
            ).then((ok) => {
              if (ok) flashCopied(tr('已复制'), 1800)
              else onErr?.(friendlyError(null, tr('复制列表失败'), tr))
            }).catch((e) => onErr?.(friendlyError(e, tr('复制列表失败'), tr)))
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
          groups.map((g, i) => (
            <div key={g.doc?.id ?? i} className="notes-group">
              <div className="notes-doc" title={g.doc?.title ?? tr('(已不在库中)')}>
                <span className="notes-count">{g.rows.length}</span>
                {g.doc?.title ?? tr('(已不在库中)')}
              </div>
              {g.rows.map(({ a, doc, page }) => (
                <div
                  key={a.id}
                  data-id={doc?.id ?? ''}
                  className="notes-row"
                  role="button"
                  tabIndex={0}
                  title={
                    doc
                      ? tr('打开 {title} 第 {page} 页', { title: doc.title ?? '', page })
                      : tr('这篇已不在库中')
                  }
                  onClick={() => doc && onOpen(doc, page)}
                  onKeyDown={(e) => {
                    // The copy/delete buttons inside own their own keys; only
                    // answer Enter/Space when the row itself holds focus.
                    if (e.target !== e.currentTarget) return
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      if (doc) onOpen(doc, page)
                    }
                  }}
                >
                  <span className="ann-dot" style={{ background: a.color }} />
                  <span className="pg">p{page}</span>
                  <span className="notes-text" title={shownAnnotationLabel(a, tr)}>
                    {shownAnnotationLabel(a, tr)}
                  </span>
                  <span className="grow" />
                  <button
                    className="notes-act"
                    title={tr('复制这条标注的文本')}
                    onClick={(e) => {
                      e.stopPropagation()
                      onCopy(a, doc)
                    }}
                  >
                    {tr('复制')}
                  </button>
                  <button
                    className="notes-act danger"
                    title={tr('删除这条标注')}
                    onClick={(e) => {
                      e.stopPropagation()
                      onDelete(a.id)
                    }}
                  >
                    {tr('删除')}
                  </button>
                </div>
              ))}
            </div>
          ))
        )}
      </div>
    </div>
  )
}
