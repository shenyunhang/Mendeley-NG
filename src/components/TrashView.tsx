import { useMemo, useState } from 'react'
import type { Doc } from '../../shared/types'
import { normaliseQuery } from '../lib/searchScope'
import { queryMatches } from '../lib/searchMatch'
import { useI18n } from '../lib/i18nContext'

interface Props {
  docs: Doc[]
  onClose: () => void
  onRestore: (id: string) => void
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
  onPurge,
  onPurgeAll,
  onOpen,
  openId
}: Props) {
  const t = useI18n()
  const [q, setQ] = useState('')

  const rows = useMemo(() => {
    const s = normaliseQuery(q)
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
  }, [docs, q])

  return (
    <div className="pane pane-mid">
      <div className="pane-head">
        <span>{t('回收站')}</span>
        <span className="grow" />
        <span className="pane-head-stat">
          {t('{shown} / {total} 条 · 点一行看 PDF 或详情 · 恢复后需重新归入文件夹', {
            shown: rows.length,
            total: docs.length
          })}
        </span>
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
      <div style={{ padding: '6px 8px', flex: '0 0 auto' }}>
        <input
          style={{ width: '100%' }}
          aria-label={t('在回收站里筛选')}
          placeholder={t('在回收站里筛选')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      <div className="folders trash-list">
        {rows.map((d) => (
          <div
            key={d.id}
            // which paper a row is cannot be asked by position: the same
            // class carries the duplicate group's rows too, and a check that
            // names one has to be able to name it
            data-id={d.id}
            className={'trash-row' + (d.id === openId ? ' open' : '')}
            title={t(
              d.localPdf
                ? '{title}　点一下打开 PDF'
                : '{title}　没有本地文件，点一下看详情',
              { title: d.title ?? '' }
            )}
            // A row that opens a paper on click is a button to the keyboard
            // as well; the buttons inside it keep their own presses.
            role="button"
            tabIndex={0}
            aria-pressed={d.id === openId}
            onClick={() => onOpen(d)}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget) return
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                onOpen(d)
              }
            }}
          >
            <span className="t">{d.title || t('(无标题)')}</span>
            <span className="n">
              {d.authors?.[0]?.last_name ?? ''}
              {d.year ? ` ${d.year}` : ''}
              {t(d.localPdf ? ' · 有PDF' : ' · 无PDF')}
            </span>
            <button
              className="pane-head-btn"
              // the row opens the paper, so this one has to say it is not
              // the row: pressing 恢复 and having the right pane jump to a
              // different paper is the sort of surprise that makes people
              // stop pressing buttons in a list they are using to decide
              onClick={(e) => {
                e.stopPropagation()
                onRestore(d.id)
              }}
            >
              {t('恢复')}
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
        ))}
        {!rows.length && (
          <div className="empty">
            {q ? t('没有匹配的文献') : t('回收站是空的')}
          </div>
        )}
      </div>
    </div>
  )
}
