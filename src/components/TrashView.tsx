import { useDeferredValue, useMemo, useState } from 'react'
import type { Doc } from '../../shared/types'
import { normaliseQuery } from '../lib/searchScope'
import { queryMatches } from '../lib/searchMatch'
import { useI18n } from '../lib/i18nContext'
import {
  firstPage,
  nextPage,
  remainingCount,
  shownLimit,
  type ResultPage
} from '../lib/resultPaging'

interface Props {
  docs: Doc[]
  onClose: () => void
  onRestore: (id: string) => void
  /** A restore is a cloud call. Name the row being restored so its button
   *  can say so, and hold the other rows while the answer is out. */
  restoringId?: string | null
  onPurge?: (id: string) => void
  /** Empty the whole bin in one press. Optional for the same reason as
   *  `onPurge`: a caller with no destructive path should not have to invent
   *  one, and the button simply does not appear. */
  onPurgeAll?: () => void
  /** Open one of the trashed papers.
   *
   *  The bin is a list of names, but "do I want this back" is a question
   *  about the paper, and a name is not enough to answer it.  Without this
   *  the reader has to restore a document they cannot see, go find it in
   *  five thousand, and come back — or more likely decide from the title
   *  alone, which is how a wrong restore happens. */
  onOpen: (d: Doc) => void
  /** Which paper the right pane is showing.  Several deleted entries can
   *  share a title, so the one being looked at has to say so. */
  openId?: string | null
}

/**
 * Trash browser.  Restoring puts the document back in the library but does not
 * reinstate its folder memberships — Mendeley drops those on trash, and saying
 * so beats letting the user wonder where their folders went.
 */
export default function TrashView({
  docs,
  onClose,
  onRestore,
  restoringId,
  onPurge,
  onPurgeAll,
  onOpen,
  openId
}: Props) {
  const t = useI18n()
  const [q, setQ] = useState('')
  // A bin can hold years of deletions. Filtering it is cheap next to drawing
  // it, so the box answers the key on this frame and the list catches up.
  const deferredQuery = useDeferredValue(q)

  const rows = useMemo(() => {
    const s = normaliseQuery(deferredQuery)
    if (!s) return docs
    return docs.filter((d) =>
      queryMatches(
        normaliseQuery(
          [d.title, d.source, d.citation_key, (d.authors ?? []).map((a) => a.last_name ?? '').join(' ')]
            .join(' ')
        ),
        s,
        true
      )
    )
  }, [docs, deferredQuery])

  // One press for the next window, shared with the annotation, full-text and
  // references panes. The filter is the answer's identity, so widening the
  // window can never survive a new search.
  const [page, setPage] = useState<ResultPage>(() => firstPage(deferredQuery))
  const limit = shownLimit(page, deferredQuery, rows.length)
  const more = nextPage(page, deferredQuery, rows.length)

  // This is the longest sentence in the pane head and the first to be cut in
  // a narrow right column; the tooltip keeps its two instructions readable.
  const headStat = t('{shown} / {total} 条 · 点一行看 PDF 或详情 · 恢复后需重新归入文件夹', {
    shown: rows.length,
    total: docs.length
  })

  return (
    <div className="pane pane-mid">
      <div className="pane-head">
        <span>{t('回收站')}</span>
        <span className="grow" />
        <span className="pane-head-stat" title={headStat}>{headStat}</span>
        {onPurgeAll && (
          <button
            className="danger pane-head-btn"
            disabled={!docs.length}
            title={t('逐条彻底删除回收站里的全部文献，云端记录一并删除，不可恢复；筛选不影响范围')}
            onClick={onPurgeAll}
          >
            {t('清空回收站')}
          </button>
        )}
        <button className="pane-head-btn" onClick={onClose}>
          {t('返回库')}
        </button>
      </div>
      <div className="pane-search">
        <input
          aria-label={t('在回收站里筛选')}
          placeholder={t('在回收站里筛选')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        {q && (
          <button
            className="search-clear"
            title={t('清空搜索')}
            aria-label={t('清空搜索')}
            onClick={() => setQ('')}
          >
            ×
          </button>
        )}
      </div>
      <div className="folders trash-list">
        {rows.slice(0, limit).map((d) => {
          const openHint = t(
            d.localPdf
              ? '{title}　点一下打开 PDF'
              : '{title}　没有本地文件，点一下看详情',
            { title: d.title ?? '' }
          )
          return (
            <div
              key={d.id}
              // which paper a row is cannot be asked by position: the same
              // class carries the duplicate group's rows too, and a check that
              // names one has to be able to name it
              data-id={d.id}
              className={'trash-row' + (d.id === openId ? ' open' : '')}
              title={openHint}
              // The row is a container, not a button. An ARIA button role makes
              // its children presentational to a screen reader, so 恢复 and
              // 彻底删除 inside it could not be reached at all. The open press
              // is a real button now: it owns Enter/Space and the focus ring,
              // while the whole row still answers a mouse click.
              onClick={() => onOpen(d)}
            >
              <button
                type="button"
                className="trash-row-open"
                aria-label={openHint}
                aria-current={d.id === openId ? 'true' : undefined}
                onClick={(e) => {
                  e.stopPropagation()
                  onOpen(d)
                }}
              >
                <span className="t">{d.title || t('(无标题)')}</span>
                <span className="n">
                  {d.authors?.[0]?.last_name ?? ''}
                  {d.year ? ` ${d.year}` : ''}
                  {t(d.localPdf ? ' · 有PDF' : ' · 无PDF')}
                </span>
              </button>
              <button
                className="pane-head-btn"
                disabled={restoringId != null}
                aria-busy={restoringId === d.id || undefined}
                // the row opens the paper, so this one has to say it is not
                // the row: pressing 恢复 and having the right pane jump to a
                // different paper is the sort of surprise that makes people
                // stop pressing buttons in a list they are using to decide
                onClick={(e) => {
                  e.stopPropagation()
                  onRestore(d.id)
                }}
              >
                {restoringId === d.id ? t('恢复中…') : t('恢复')}
              </button>
              {onPurge && (
                <button
                  className="danger pane-head-btn"
                  title={t('不可恢复，云端记录也会一并删除')}
                  onClick={(e) => {
                    e.stopPropagation()
                    onPurge(d.id)
                  }}
                >
                  {t('彻底删除')}
                </button>
              )}
            </div>
          )
        })}
        {!rows.length && (
          <div className="empty">
            {deferredQuery ? t('没有匹配的文献') : t('回收站是空的')}
          </div>
        )}
        {more && (
          <div className="ft-more-pager">
            <button className="ft-empty-action" onClick={() => setPage(more)}>
              {t('再显示 {n} 篇…', { n: remainingCount(page, deferredQuery, rows.length) })}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
